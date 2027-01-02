import { freemem, totalmem } from 'node:os';

// A soft residency target, never an admission limit for foreground connects.
export class SessionResourceCoordinator {
  constructor(server, { free = freemem, total = totalmem, residentTarget = 8 } = {}) {
    Object.assign(this, { server, free, total, residentTarget });
  }

  underPressure() {
    const owners = new Set(this.server.sessions.values());
    let resident = 0;
    for (const session of owners) if (!session.parentOwner && !session.disposed) resident++;
    return resident >= this.residentTarget || this.free() < Math.min(this.total() * 0.1, 1024 ** 3);
  }

  sweep() {
    const s = this.server;
    if (s.updateMaintenance || s.retiring || !this.underPressure()) return;
    // Drop at most one worker per sample; give released memory time to settle.
    if (s.sessionWorkerPool?.spare) {
      s.sessionWorkerPool.cancelPreparation('Released prepared worker under resource pressure.');
      return;
    }
    if (s.pendingRequests || s.threads.starting.size || s.canonicalMessageQueues.size || s.appRequests.size || s.desktopWorkspaceRequests.size) return;
    const externalOwners = new Set(Array.from(s.externalTools.sessions.values(), tool => tool.chat.canonicalChatId));
    const sessions = new Set(s.sessions.values());
    const parents = new Set(Array.from(sessions, session => session.parentOwner));
    for (const session of sessions) {
      if (parents.has(session) || session.parentOwner || !session.idleTimer || !session.connectedResult || session.noSession || session.revocationPromise
          || s.memoryQueue.active?.session === session || s.draftOwner?.session === session || !session.canIdle() || session.hasBackgroundWork()
          || externalOwners.has(session.sessionKey) || session.foregroundPromptRequests || session.activeRequestContext
          || session.worker.pending?.size || session.pendingUserInputRequestIds.size || session.userInputContinuationWaiters.size || session.controlOwners.size
          || session.pendingAttentionEvents.size || session.pendingOperationEvents.size || session.pendingToolEvents.size || session.queueState.steering.length || session.queueState.followUp.length) continue;
      session.dispose('Detached idle worker released under resource pressure.');
      s.removeSession(session);
      return;
    }
  }
}
