import { AcpError } from './acp-stdio.mjs';

const unsafeAuth = 'This connection requires a CLI account, not an API key or cloud credentials.';
const invalidCatalog = 'The agent returned an invalid ACP model or mode list.';
const unsafeMode = 'The agent could not confirm a supervised permission mode.';
const wrongModel = 'The agent did not confirm the selected model.';
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

export function agentPolicy({ provider, launch }) {
  const grok = provider === 'grok-build';
  if (!grok && provider !== 'antigravity') throw new AcpError('Unsupported ACP provider.');
  const forbidden = grok ? /^(XAI_API_KEY|GROK_API_KEY|GROK_CODE_XAI_API_KEY)$/i :
    /^(GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_GENAI_USE_VERTEXAI|GOOGLE_CLOUD_(PROJECT|LOCATION|QUOTA_PROJECT))$/i;
  if (Object.keys(launch?.env ?? {}).some(key => forbidden.test(key) && launch.env[key])) throw new AcpError(unsafeAuth);
  if (Array.isArray(launch?.args) && launch.args.some(arg => /^--(?:always-approve|dangerously-skip-permissions|permission-mode|yolo|api-key|login)(?:=|$)/i.test(arg))) {
    throw new AcpError('Unsafe ACP launch arguments.');
  }
  return {
    grok,
    // Grok's permission mode overrides persisted defaults. Its ACP session
    // modes (agent / plan / ask) are a separate control.
    args: grok ? ['--no-auto-update', '--permission-mode', 'default', 'agent', 'stdio'] : ['acp'],
    login: grok ? 'Sign in with grok login first.' : 'Sign in with agy or agy acp --login first.',
    cancelMeta: grok ? { cancelTrigger: 'ctrl_c' } : undefined,
    drain: grok,
  };
}

// Auth methods are *choices*, not evidence of the selected credential. ACP
// auth/status is optional; a model list alone is never proof of account auth.
function checkAuth(info, policy) {
  const auth = info?.auth ?? info?._meta?.auth;
  const state = info?.state ?? auth?.status ?? info?.authStatus ?? info?._meta?.authStatus;
  if (['unauthenticated', 'logged_out', 'signed_out', 'expired'].includes(state) ||
      info?.authenticated === false || info?._meta?.authenticated === false || info?.authRequired === true) {
    throw new AcpError(policy.login);
  }
  const active = [info?.methodId, info?.authMethod, info?.authMethodId, auth, auth?.type, auth?.methodId,
    info?._meta?.authMethod, info?._meta?.authMethodId];
  const methods = [...active, info?._meta?.defaultAuthMethodId];
  if (Array.isArray(info?.accounts)) {
    for (const account of info.accounts) {
      if (account?.active === true) methods.push(account.label, account.description);
    }
  }
  if (methods.some(id => typeof id === 'string' && /api[ _.-]?key|vertex[ _-]?ai|agent[ _-]platform|application default credentials/i.test(id))) {
    throw new AcpError(unsafeAuth);
  }
  return active.some(id => policy.grok ? id === 'cached_token' : ['oauth-personal', 'oauth-business'].includes(id));
}

async function initialize(request, policy) {
  const init = await request('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'zyra', version: '1' },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, session: { tokenUsage: {} } },
    ...(policy.grok && { _meta: { clientType: 'extension' } }),
  });
  if (init.protocolVersion !== 1) throw new AcpError('The agent does not support ACP version 1.');
  let verified = checkAuth(init, policy);
  const methods = init.authMethods ?? [];
  if (!Array.isArray(methods)) throw new AcpError(policy.login);
  if (init.agentCapabilities?.auth?.status != null) {
    const status = await request('auth/status', {});
    const account = checkAuth(status, policy);
    verified ||= status.state === 'authenticated' && account;
  }
  if (policy.grok) {
    if (!methods.some(m => m?.id === 'cached_token' && (m.type ?? 'agent') === 'agent')) throw new AcpError(policy.login);
    // grok-shell advertises xai.api_key only if a key or per-model BYOK
    // credential is available. An expired cached_token can fall through to it.
    if (init._meta?.grokShell === true && methods.some(m => m?.id === 'xai.api_key')) throw new AcpError(unsafeAuth);
    const result = await request('authenticate', { methodId: 'cached_token', _meta: { headless: true } });
    if (result.success === false) throw new AcpError(policy.login);
    checkAuth(result, policy);
    verified = true;
  } else if (methods.length && !methods.some(m => ['oauth-personal', 'oauth-business', 'terminal-login'].includes(m?.id))) {
    throw new AcpError(policy.login);
  }
  // agy acp reuses a CLI login. Calling authenticate(oauth-personal) may
  // open a browser, even for discovery. Let session/new reject a missing login.
  return { init, verified };
}

function optionFor(config, category) {
  if (!Array.isArray(config)) throw new AcpError(invalidCatalog);
  const matches = config.filter(o => o?.category === category || o?.id === category);
  if (!matches.length) return;
  const [option] = matches;
  if (matches.length !== 1 || !nonempty(option.id) || option.type !== 'select' || !Array.isArray(option.options)) {
    throw new AcpError(invalidCatalog);
  }
  const choices = option.options.flatMap(item => Array.isArray(item?.options) ? item.options : [item]);
  if (choices.some(item => !nonempty(item?.value))) throw new AcpError(invalidCatalog);
  return { configId: option.id, current: option.currentValue, choices };
}

function modelList(state, image) {
  if (!Array.isArray(state.choices)) throw new AcpError(invalidCatalog);
  const seen = new Set();
  const models = [];
  for (const entry of state.choices) {
    const id = state.configId ? entry?.value : entry?.modelId;
    if (!nonempty(id)) throw new AcpError(invalidCatalog);
    if (seen.has(id)) continue;
    seen.add(id);
    const meta = entry._meta;
    const context = entry.contextWindow ?? meta?.contextWindow ?? meta?.contextWindowSize ?? meta?.maxContextTokens;
    const input = entry.input ?? meta?.input ?? meta?.inputModalities;
    models.push({
      id, name: nonempty(entry.name) ? entry.name : id,
      input: image && (!Array.isArray(input) || input.includes('image')) ? ['text', 'image'] : ['text'],
      ...(Number.isSafeInteger(context) && context > 0 && { contextWindow: context }),
    });
  }
  return { models, ...(seen.has(state.current) && { currentModelId: state.current }) };
}

// Config options supersede legacy selectors. They are full snapshots, not
// patches: changing the model can also change the available modes and vice versa.
export function createSession(policy) {
  let sessionId, selected, modes, config = [], legacy = { choices: [] };
  let supervised = false, verified = false, image = false;
  const model = () => optionFor(config, 'model') ?? legacy;
  const mode = () => optionFor(config, 'mode') ?? modes;
  const catalog = () => ({ ...modelList(model(), image), accountVerified: verified });

  function assertSelection() {
    if (selected && model().current !== selected) throw new AcpError(wrongModel);
    if ((supervised || (selected && mode())) && !['default', 'ask'].includes(mode()?.current)) throw new AcpError(unsafeMode);
  }

  function update(method, params) {
    if (method === 'auth/status_update') {
      const account = checkAuth(params, policy);
      verified ||= params?.state === 'authenticated' && account;
      return;
    }
    if (!sessionId || params?.sessionId !== sessionId || method !== 'session/update') return;
    const event = params.update;
    switch (event?.sessionUpdate) {
      case 'config_option_update': config = event.configOptions; break;
      case 'current_mode_update':
        if (supervised && !['default', 'ask'].includes(event.currentModeId)) throw new AcpError(unsafeMode);
        modes = { ...modes, current: event.currentModeId };
        break;
      case 'current_model_update':
        if (selected && event.currentModelId !== selected) throw new AcpError(wrongModel);
        legacy.current = event.currentModelId;
        break;
      default: return;
    }
    assertSelection();
  }

  async function start(request, cwd, discovery) {
    const auth = await initialize(request, policy);
    verified ||= auth.verified;
    image = auth.init.agentCapabilities?.promptCapabilities?.image === true;
    // Grok can advertise the catalog before opening a workspace (and its MCP servers).
    const initial = policy.grok ? auth.init._meta?.modelState : undefined;
    if (discovery && initial?.availableModels?.length) {
      legacy = { choices: initial.availableModels, current: initial.currentModelId };
      return;
    }
    await request('session/new', { cwd, mcpServers: [] }, data => {
      if (!nonempty(data.sessionId)) throw new AcpError('The agent did not open an ACP session.');
      sessionId = data.sessionId;
      const account = checkAuth(data, policy);
      verified ||= account;
      config = data.configOptions ?? [];
      const models = data.models ?? data._meta?.modelState;
      // An initialize default is not proof of the open session's selection.
      legacy = { choices: (models ?? initial)?.availableModels ?? [], current: models?.currentModelId };
      if (data.modes) modes = { choices: data.modes.availableModes, current: data.modes.currentModeId };
    });
    return sessionId;
  }

  function setOption(request, state, value) {
    return request('session/set_config_option', { sessionId, configId: state.configId, value }, result => {
      checkAuth(result, policy);
      config = result.configOptions;
    });
  }

  async function select(request, modelId, needsImage) {
    const available = () => catalog().models.find(entry => entry.id === modelId);
    if (!available()) throw new AcpError('The selected model is not available from this CLI account.');
    const control = mode();
    if (control || !policy.grok) {
      const ids = control?.choices?.map(item => control.configId ? item.value : item.id);
      const target = ids ? ['default', 'ask'].find(id => ids.includes(id)) : 'default';
      if (!target) throw new AcpError(unsafeMode);
      if (control?.current !== target) {
        if (control?.configId) {
          await setOption(request, control, target);
          if (mode()?.current !== target) throw new AcpError(unsafeMode);
        } else {
          await request('session/set_mode', { sessionId, modeId: target }, result => {
            checkAuth(result, policy);
            modes = { ...control, current: result.currentModeId ?? result.modes?.currentModeId ?? target };
          });
        }
      }
      supervised = true;
    }
    assertSelection();
    const state = model();
    if (!available()) throw new AcpError(wrongModel);
    if (state.current !== modelId) {
      if (state.configId) {
        await setOption(request, state, modelId);
        if (model().configId !== state.configId) throw new AcpError(wrongModel);
      } else {
        // The legacy setter acknowledges success with {}. Never reinterpret a
        // failed config selection as permission to try a different selector.
        await request('session/set_model', { sessionId, modelId }, result => {
          checkAuth(result, policy);
          legacy.current = result.currentModelId ?? result.models?.currentModelId ?? result.modelId ?? modelId;
        });
      }
    }
    selected = modelId;
    assertSelection();
    const entry = available();
    if (!entry) throw new AcpError(wrongModel);
    if (needsImage && !entry.input.includes('image')) throw new AcpError('The selected ACP agent does not advertise image input.');
  }
  return { start, select, update, catalog };
}
