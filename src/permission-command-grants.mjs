import { randomUUID } from 'node:crypto';

// Approval is granted only by the existing permission question. The UI can
// inspect and forget this writer's grants. No commands are persisted or run here.
export function createCommandGrants() {
  const byAgent = new Map();
  return {
    prepare(request, input, actor, mode) {
      // Capture this approval scope before asking. A reset detaches it, so
      // an answer to an older prompt cannot grant future access again.
      const agentId = actor?.id;
      let grants = byAgent.get(agentId);
      if (!grants) byAgent.set(agentId, grants = new Map());
      // Execution options (including cwd, shell and environment) must
      // match too. Never normalize whitespace in the command.
      const key = JSON.stringify([actor?.chatRevision, mode, request.grantKey, input]);
      return {
        allowed: grants.has(key),
        remember() {
          if (!grants.has(key)) grants.set(key, { id: randomUUID(), command: request.command });
        },
      };
    },
    reset(agentId) {
      if (agentId === undefined) byAgent.clear();
      else byAgent.delete(agentId);
    },
    review(agentId, forgetId) {
      const grants = byAgent.get(agentId);
      if (forgetId) {
        const entry = grants && [...grants].find(([, value]) => value.id === forgetId);
        if (!entry) throw new Error('That approval is no longer active. Reopen permissions.');
        grants.delete(entry[0]);
      }
      return { commands: Array.from(grants?.values() ?? [], ({ id, command }) => ({ id, command })) };
    },
  };
}
