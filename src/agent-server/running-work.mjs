import { AgentServerProtocolError } from './protocol.mjs';

const live = new Set(['queued','starting','running','waiting']);

// Query only existing owners. Looking at this list must never attach another
// client, start a detached worker or reset an otherwise idle chat's lifetime.
export async function runningWork(server, client, input = {}) {
  if (!client.canControl) throw new AgentServerProtocolError('Running work requires verified Desktop authority.', 'AGENT_SERVER_AUTH_FAILED');
  const sessions = [...new Set(server.sessions.values())].filter(s =>
    !s.parentOwner && !s.disposed && !s.revocationPromise && s.connectedResult && s.worker.isAlive());
  const jobs = [];
  if (input.stop) {
    const { sessionKey, jobId, startedAt, attemptId } = input.stop;
    const owner = sessions.find(s => s.sessionKey === sessionKey);
    if (!owner || typeof jobId !== 'string' || !jobId || !Number.isFinite(Date.parse(startedAt))) throw new Error('That work is no longer available.');
    if (jobId.startsWith('agent:')) {
      if (!attemptId) throw new Error('The agent attempt is missing.');
      await owner.request(client, 'agents.stop', { agentRunId:jobId.slice(6), expectedAttemptId:attemptId });
    } else {
      await owner.request(client, 'managed_bash.stop', { jobId, expectedStartedAt:startedAt });
    }
  }
  for (const session of sessions) {
    if (!session.managedJobIds.size && !session.backgroundFleetActive) continue;
    server.pluginAuthority.assertAllowed(session.sessionKey, session.pluginSkillSources);
    const { jobs: commands, workerBytes } = await session.worker.request('managed_bash.list', {}, { timeoutMs:5000 });
    const owner = { sessionKey:session.sessionKey, chatTitle:session.connectedResult.sessionName || 'Untitled chat', workerBytes };
    for (const job of commands) {
      if (job.status !== 'running' && !job.cleanupFailed) continue;
      jobs.push({ ...job, ...owner });
    }
    for (const run of Object.values(session.latestFleetSnapshot?.agents ?? {})) {
      if (!live.has(run.status) || !run.attemptId) continue;
      jobs.push({ ...owner, kind:'agent', jobId:'agent:' + run.agentRunId, command:run.label, ownerAgentRunId:run.agentRunId,
        attemptId:run.attemptId, startedAt:run.startedAt || run.createdAt, status:'running', background:true,
        tokens:run.usage?.totalTokens, phase:run.status });
    }
  }
  return { jobs };
}
