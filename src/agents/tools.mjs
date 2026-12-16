import { Type } from "typebox";
import { defineZyraTool } from "./define-zyra-tool.mjs";

export function createFleetTools(holder) {
  const agentTool = defineZyraTool({
    name: "agent",
    label: "Agent fleet",
    description: "Delegate supporting work with action=spawn and task. Inherit model, effort and parent permissions by default. Specify a short label for display and assign different files to parallel writers. Use type=explorer for read-only research. Use models only to choose overrides. Use message for context without starting work, followup for more work, interrupt to stop work while preserving the agent, list or wait for results. Reserve thread:start for independent user-facing conversations. Respect custom agent, scope and workflow limits.",
    parameters: Type.Object({
      action: Type.Union(["models", "spawn", "message", "followup", "interrupt", "list", "send", "wait", "status", "stop", "retry", "resume"].map((value) => Type.Literal(value))),
      agentRunId: Type.Optional(Type.String()),
      agent: Type.Optional(Type.String()),
      task: Type.Optional(Type.String({ description: 'Assignment for spawn or followup.' })),
      type: Type.Optional(Type.Union(['default','explorer','worker'].map(value => Type.Literal(value)))),
      name: Type.Optional(Type.String()),
      task_name: Type.Optional(Type.String()),
      taskName: Type.Optional(Type.String()),
      displayName: Type.Optional(Type.String()),
      message: Type.Optional(Type.String()),
      maxTurns: Type.Optional(Type.Integer({ minimum:1, maximum:100 })),
      maxTokens: Type.Optional(Type.Integer({ minimum:1 })),
      contextFork: Type.Optional(Type.Boolean()),
      prompt: Type.Optional(Type.String()),
      label: Type.Optional(Type.String()),
      model: Type.Optional(Type.String()),
      provider: Type.Optional(Type.String()),
      modelQuery: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Number()),
      fallbackModels: Type.Optional(Type.Array(Type.String())),
      effort: Type.Optional(Type.String()),
      interrupt: Type.Optional(Type.Boolean({ description: 'For send: stop the current work and replace it with this instruction. Omit to send without interrupting.' })),
      tools: Type.Optional(Type.Array(Type.String())),
      controlLease: Type.Optional(Type.Object({
        parentGrantId: Type.String(),
        targetId: Type.String(),
        capabilities: Type.Array(Type.String()),
        expiresAt: Type.String(),
        maxActions: Type.Number(),
        allowedOrigins: Type.Optional(Type.Array(Type.String())),
        allowedExecutableIdentities: Type.Optional(Type.Array(Type.String())),
      })),
      successCriteria: Type.Optional(Type.Array(Type.String())),
      permissionMode: Type.Optional(Type.String()),
      isolation: Type.Optional(Type.Union([Type.Literal("shared"), Type.Literal("worktree")])),
      readScope: Type.Optional(Type.Array(Type.String())),
      writeScope: Type.Optional(Type.Array(Type.String())),
      background: Type.Optional(Type.Boolean()),
      timeoutMs: Type.Optional(Type.Number()),
    }),
    async execute(_id, params, signal) {
      const controller = requireController(holder);
      const value = await executeAgentAction(controller, params, signal);
      const response = toolResult(value);
      if (value?.agentRunId && controller.status) {
        const run = controller.status(value.agentRunId);
        // UI identity belongs in tool details, outside the model's result text.
        if (run?.agentRunId) response.details.agentIdentity = {
          agentRunId:run.agentRunId, agentId:run.agentId, label:run.label, type:run.type, role:run.role,
          definitionName:run.definitionName, originalGoal:String(run.originalGoal || run.goal || '').slice(0,1000),
        };
      }
      return response;
    },
  });

  const workflowTool = defineZyraTool({
    name: "workflow",
    label: "Workflow runtime",
    description: "Run and control a durable sandboxed workflow. Workflow JavaScript has no Node, filesystem, shell, credential, or network access.",
    parameters: Type.Object({
      action: Type.Union(["run", "pause", "resume", "status", "stop", "restart", "save"].map((value) => Type.Literal(value))),
      workflowRunId: Type.Optional(Type.String()),
      name: Type.Optional(Type.String()),
      args: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
      approved: Type.Optional(Type.Boolean()),
      scope: Type.Optional(Type.Union([Type.Literal("personal"), Type.Literal("project")])),
    }),
    execute: async (_id, params) => toolResult(await executeWorkflowAction(requireWorkflow(holder), params)),
  });
  return [agentTool, workflowTool];
}

async function executeAgentAction(controller, params, signal) {
  params = { ...params, prompt: params.task ?? params.prompt ?? params.message };
  switch (params.action) {
    case "models":
      return controller.delegationModelOptions(params);
    case "spawn":
      return controller.spawn({ ...params, goal: requiredPrompt(params) });
    case "message":
      return controller.inform(requiredId(params), requiredPrompt(params));
    case "followup":
      return controller.followup(requiredId(params), requiredPrompt(params));
    case "list":
      return Object.values(controller.status().agents).map(({ agentRunId, label, status, selectedModel, effort, outcome }) =>
        ({ agentRunId, label, status, selectedModel, effort, outcome }));
    case "interrupt": return controller.stop(requiredId(params), 'Interrupted by parent.', { kind:'interrupted', source:'agent', threadId:controller.rootThreadId });
    case "send":
      if (params.interrupt) return controller.interruptAndSend(requiredId(params), requiredPrompt(params));
      return controller.send(requiredId(params), requiredPrompt(params));
    case "wait":
      return controller.wait(requiredId(params), { timeoutMs: params.timeoutMs, signal });
    case "status":
      return controller.status(params.agentRunId);
    case "stop":
      return controller.stop(requiredId(params), 'Stopped by another agent.', { kind: 'stopped', source: 'agent', threadId: controller.rootThreadId });
    case "retry":
      return controller.retry(requiredId(params), { ...budgetOverrides(params), ...(params.prompt ? { goal:params.prompt } : {}) });
    case "resume":
      return controller.resume(requiredId(params), params.prompt, budgetOverrides(params));
    default:
      throw new Error(`Unknown agent action: ${params.action}.`);
  }
}

async function executeWorkflowAction(runtime, params) {
  switch (params.action) {
    case "run":
      if (!params.name) throw new Error("workflow run requires name.");
      return runtime.run(params.name, params.args ?? {}, { approved: params.approved === true });
    case "pause": return runtime.pause(requiredWorkflowId(params));
    case "resume": return runtime.resume(requiredWorkflowId(params));
    case "status": return params.workflowRunId ? runtime.status(params.workflowRunId) : runtime.listRuns();
    case "stop": return runtime.stop(requiredWorkflowId(params));
    case "restart": return runtime.restart(requiredWorkflowId(params), { args: params.args });
    case "save": return runtime.save(requiredWorkflowId(params), { scope: params.scope });
    default: throw new Error(`Unknown workflow action: ${params.action}.`);
  }
}

function requireController(holder) {
  if (!holder?.controller) throw new Error("Agent fleet is still initializing.");
  return holder.controller;
}

function requireWorkflow(holder) {
  if (!holder?.workflowRuntime) throw new Error("Workflow runtime is still initializing.");
  return holder.workflowRuntime;
}

function budgetOverrides({ maxTokens, maxTurns, timeoutMs }) {
  return { ...(maxTokens ? { maxTokens } : {}), ...(maxTurns ? { maxTurns } : {}), ...(timeoutMs ? { timeoutMs } : {}) };
}

function requiredId(params) {
  if (!params.agentRunId) throw new Error(`${params.action} requires agentRunId.`);
  return params.agentRunId;
}

function requiredWorkflowId(params) {
  if (!params.workflowRunId) throw new Error(`${params.action} requires workflowRunId.`);
  return params.workflowRunId;
}

function requiredPrompt(params) {
  if (!params.prompt) throw new Error(`${params.action} requires prompt.`);
  return params.prompt;
}

function toolResult(value) {
  const text = JSON.stringify(value);
  return { content: [{ type: "text", text: text.length > 50 * 1024 ? `${text.slice(0, 50 * 1024)}\n[truncated]` : text }], details: { fleet: true } };
}
