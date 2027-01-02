import { museApprovals } from './muse-approvals.mjs';
import { museEvents } from './muse-events.mjs';
import { MuseError, protocolError, withMuseHost } from './muse-stdio.mjs';

// @muse-code/sdk 1.5.5: schema/msp/msp.d.ts + experimental/msp.schema.json
// https://github.com/meta-models/muse-code-sdk/tree/main/schema/msp
// `muse login` (browser), not `muse auth set`. The CLI owns all credentials.
async function initialize(host) {
  const hello = await host.request('initialize', {
    clientInfo: { name: 'zyra', title: 'Zyra', version: '1' },
    capabilities: { experimentalApi: true, requestedCapabilities: [], userInputDialogs: false },
  });
  const { schema } = hello;
  if (schema?.version !== 1 || typeof schema.fingerprint !== 'string' || !schema.fingerprint ||
      (schema.compatibilityEpoch !== undefined && schema.compatibilityEpoch !== 2)) {
    throw new MuseError('Incompatible Muse Session Protocol version.');
  }
  if (hello.sessionDurability !== 'ephemeral') throw new MuseError('Muse Code did not disable session logging.');
  if (hello.experimentalApi !== true) throw new MuseError('Update Muse Code to verify browser login.');
  host.notify('initialized');
  // Experimental projection of the *winning* credential lane. A stored key
  // outranks browser login even with META_API_KEY stripped. Never infer login
  // from model/list (cached), usage/read (last observation) or invoke
  // usage/refresh (mints a key). This does not prove an active paid plan.
  const { state, credentialRequired } = await host.request('account/read');
  if (state !== 'accountLogin' || credentialRequired !== true) {
    throw new MuseError('Muse Code requires browser sign-in via muse login, without an overriding API key.');
  }
}

export async function discoverMuse(opts) {
  return withMuseHost(opts, true, async host => {
    await initialize(host);
    const catalog = await host.request('model/list', {});
    if (catalog.providerId !== 'meta' || catalog.source === 'fakeCatalog' || !Array.isArray(catalog.models)) {
      throw new MuseError('Muse Code did not report a Meta model catalog.');
    }
    const models = new Map();
    let active, preferred;
    for (const row of catalog.models) {
      const id = row?.modelId;
      if (row?.providerId !== 'meta' || typeof id !== 'string' || !id.trim() || models.has(id)) continue;
      const name = typeof row.displayLabel === 'string' ? row.displayLabel.trim() || id : id;
      const contextWindow = row.contextLimit;
      // MSP's rows lack a modality field. Only advertise vision for the
      // multimodal coding families documented at dev.meta.ai/docs/models.
      const input = /^muse-(spark|wonder|ember)(-|$)/.test(id) ? ['text', 'image'] : ['text'];
      models.set(id, { id, name, input, ...(Number.isSafeInteger(contextWindow) && contextWindow > 0 && { contextWindow }) });
      if (row.isActive === true) active ??= id;
      if (row.isDefault === true) preferred ??= id;
    }
    const currentModelId = active ?? preferred;
    return { models: [...models.values()], ...(currentModelId && { currentModelId }), accountVerified: true };
  });
}

function validateSession(session, modelId) {
  if (typeof session?.sessionId !== 'string' || !session.sessionId || session.path !== '' ||
      session.modelId !== modelId || session.providerId !== 'meta' || session.activeTurnId != null) throw protocolError();
  const policy = session.permissionState;
  const axes = policy?.axes;
  if (session.approvalMode?.mode !== 'promptUnmatched' || policy?.reviewerAuthority !== 'human' ||
      policy.reviewerAttached !== false || policy.profileId === ':unrestricted' || policy.profileId === ':auto-review' ||
      (axes && (axes.filesystem !== 'sandboxed' || axes.reviewer !== 'human' || axes.approval === 'allowAll'))) {
    throw new MuseError('Muse Code requires sandboxed human approvals. Check the Ask me permission profile.');
  }
}

async function run(host, opts, events, input) {
  await initialize(host);
  const completion = Promise.withResolvers();
  const early = [];
  let buffered = 0, dispatch, sessionId;
  // An admission ACK isn't completion. Events can even arrive before the ACK;
  // don't publish them until we know the authoritative turnId.
  host.onEvent = (method, p, length) => {
    if (sessionId && p?.sessionId !== sessionId) {
      if (method.endsWith('/request') || method.startsWith('approval/')) throw protocolError();
      return;
    }
    if (['session/closed', 'view/gap', 'session/modelRouteUnserved', 'session/permissionProfileChanged',
      'session/approvalModeChanged', 'approval/reviewing', 'admission/requested'].includes(method)) {
      throw new MuseError('Muse Code session changed or lost events.');
    }
    if (method === 'session/modelChanged' && (p.modelId !== opts.modelId || p.providerId !== 'meta')) throw protocolError();
    if (!sessionId) {
      if (method.startsWith('approval/') || method.endsWith('/request')) throw protocolError();
      return;
    }
    if (dispatch) return dispatch(method, p);
    buffered += length;
    if (buffered > 10 * 1024 * 1024 || early.length >= 1024) throw protocolError();
    early.push([method, p]);
  };
  const { session } = await host.command('session/start', {
    workspaceRoot: opts.cwd, providerId: 'meta', modelId: opts.modelId, approvalMode: 'promptUnmatched',
  });
  validateSession(session, opts.modelId);
  sessionId = session.sessionId;
  opts.checkConnection();
  const { turnId } = await host.command('turn/start', { sessionId, input });
  const approvals = museApprovals(host, opts, sessionId, turnId);
  dispatch = (method, p) => {
    if (!host.active || !host.interrupt) return;
    if (method === 'turn/completed' && p.turnId === turnId) {
      host.interrupt = undefined;
      host.onEvent = undefined;
      completion.resolve(events.result(p));
    } else if (method.startsWith('approval/') || ['userInput/request', 'userInput/requested'].includes(method)) {
      approvals(method, p);
    } else events.receive(method, p, turnId);
  };
  for (const frame of early) dispatch(...frame);
  early.length = 0;
  return completion.promise;
}

export async function runMuseTurn(opts) {
  const { text, images = [], modelId } = opts;
  if (typeof modelId !== 'string' || !modelId.trim() || typeof text !== 'string' || !Array.isArray(images) ||
      (!text && !images.length) || images.some(i => typeof i?.data !== 'string' || !i.data ||
        typeof i.mimeType !== 'string' || !/^image\/[a-z0-9.+-]+$/i.test(i.mimeType))) {
    throw new MuseError('Invalid Muse Code model or input.');
  }
  const input = text ? [{ type: 'text', text }] : [];
  for (const image of images) input.push({ type: 'image', base64Data: image.data, mediaType: image.mimeType });
  const events = museEvents(opts);
  try {
    return await withMuseHost(opts, false, host => run(host, opts, events, input));
  } finally {
    events.close();
  }
}
