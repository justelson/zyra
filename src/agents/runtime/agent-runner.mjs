import { ChildSessionHost } from "./child-session-host.mjs";

export class AgentRunner {
  constructor(options = {}) {
    this.sessionFactory = options.sessionFactory;
  }

  async run(run, options = {}) {
    if (options.signal?.aborted) throw abortError(options.signal.reason);
    const host = new ChildSessionHost({
      factory: this.sessionFactory,
      maxTurns: run.maxTurns,
      maxTokens: run.maxTokens,
      timeoutMs: run.timeoutMs,
      initialUsage: run.usage,
      onEvent: options.onSessionEvent,
      onProgress: options.onHeartbeat,
      onUsage: options.onUsage,
      onActivity: options.onActivity,
    });
    try {
      const linked = await host.open({
        cwd: run.cwd,
        agentRunId: run.agentRunId,
        label: run.label,
        inheritedPolicy: run.inheritedPolicy,
        sessionFile: options.sessionFile,
        parentSessionFile: options.parentSessionFile,
        model: options.model,
        effort: run.effort,
        tools: run.tools,
        permissionMode: run.permissionMode,
        readScope: run.readScope,
        writeScope: run.writeScope,
        successCriteria: run.successCriteria,
        instructions: options.instructions,
        controlClient: options.controlClient,
        threadClient: options.threadClient,
        controlLease: options.controlLease,
      });
      if (options.signal?.aborted) throw abortError(options.signal.reason);
      await options.onLinked?.({ ...linked, host });
      if (options.directUserInput !== undefined) {
        const result = await host.run(options.directUserInput, { signal: options.signal });
        return { ...result, host };
      }
      const result = options.threadMessage
        ? await host.send(options.threadMessage.text, options.threadMessage)
        : await host.run(buildDelegatedPrompt(run), { signal: options.signal, delegation: {
        messageId: `agent-delegation:${run.attemptId}`,
        senderThreadId: options.senderThreadId || run.parentAgentRunId || run.fleetId,
        senderCanonicalThreadId: options.senderCanonicalThreadId,
        senderLabel: options.senderLabel || 'Zyra',
        recipientThreadId: linked.sessionId,
        text: run.goal,
        origin: 'delegation',
        taskLabel: run.label,
        createdAt: new Date().toISOString(),
      } });
      return { ...result, host };
    } catch (error) {
      // Capture billed requests before disposing the failed/cancelled session.
      // The controller persists this even when no successful result is returned.
      try {
        const partial = host.resultSnapshot();
        error.usage = partial.usage;
        if (host.lastAssistantText) error.partial = host.lastAssistantText;
      } catch { /* Opening may have failed before linking. */ }
      host.dispose();
      throw error;
    }
  }
}

function abortError(reason) {
  const error = new Error(`Child agent cancelled${reason ? `: ${reason}` : ""}.`);
  error.name = "AbortError";
  return error;
}

export function buildDelegatedPrompt(run) {
  return [
    `Delegated goal: ${run.goal}`,
    run.successCriteria?.length ? `Success criteria:\n${run.successCriteria.map((item) => `- ${item}`).join("\n")}` : "",
    run.readScope?.length ? `Read scope:\n${run.readScope.map((item) => `- ${item}`).join("\n")}` : "",
    run.writeScope?.length ? `Write scope:\n${run.writeScope.map((item) => `- ${item}`).join("\n")}` : "",
    run.controlLease ? `Delegated control lease: ${run.controlLease.grantId}\nTarget: ${run.controlLease.targetId}\nCapabilities: ${run.controlLease.capabilities.join(", ")}\nExpires: ${run.controlLease.expiresAt}` : "",
    run.tools?.includes('bash') ? 'Run the relevant checks using the parent permission policy.' : 'No shell is available. Verify using your allowed tools and return exact commands for the parent to run. Do not report a completed edit as blocked solely because the parent must run its checks.',
    `Attempt: ${run.attempt} (${run.attemptId})`,
    "Others may edit this workspace. Work on the assigned files, preserve concurrent changes and re-read before editing.",
    "If blocked, start your final response with Blocked: and explain why. Use Partial: if work remains.",
    "Return only the bounded work result and evidence. Parent policy remains authoritative.",
  ].filter(Boolean).join("\n\n");
}
