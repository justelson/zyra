import { prepareSkillPromptContext } from './skill-prompt-context.mjs';

/** Turn-specific app context is appended to history, never spliced into the reusable system prefix. */
export function hiddenTurnContext(customType, text, details = {}) {
  if (typeof text !== 'string' || !text.trim()) return null;
  return { role: 'custom', customType, content: [{ type: 'text', text }], display: false, details, timestamp: Date.now() };
}

import { mediaCapabilities } from './media-capabilities.mjs';

export function runtimeTurnContext(runtime, now = new Date()) {
  const session = runtime.session;
  const model = session?.model;
  if (!model?.provider || !model.id) return null;
  const effort = runtime.thinkingState?.value ?? session.thinkingLevel;
  const {input, output, audio, video} = mediaCapabilities(model);
  const media = session.getActiveToolNames?.().includes('read');
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  const identity = JSON.stringify(`${model.provider}/${model.id}`.slice(0, 180));
  return hiddenTurnContext('zyra_runtime_facts', [
    `Active route/model: ${identity}; effort: ${effort ?? 'default'}; context window: ${Number(model.contextWindow) || 'unknown'}.`,
    `Turn start: ${local} ${Intl.DateTimeFormat().resolvedOptions().timeZone} (${now.toISOString()}). Model inputs: ${input.join(', ')}. Outputs: ${output.join(', ')}. Only use formats supported by this route.`,
    'Answer current model, provider and time questions from these facts without tool calls. Do not infer account status.',
    ...(media ? [`For requested local recordings use read(path, mediaQuestion) first. Audio: ${audio}; video: ${video}. Report limitations; samples are not continuous playback.`] : []),
  ].join('\n'));
}

export function skillTurnContext(prompt, expandedPrompt) {
  const context = prepareSkillPromptContext(prompt, expandedPrompt);
  return context ? hiddenTurnContext(context.customType, context.content, context.details) : null;
}

export function estimateContextContributions(session) {
  const size = value => Math.ceil((typeof value === 'string' ? value : JSON.stringify(value ?? '')).length / 4);
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const totals = { instructions: size(session?.systemPrompt ?? ''), tools: size(session?.agent?.state?.tools?.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters })) ?? []), history: 0, toolOutputs: 0, memory: 0, skills: 0, applicationContext: 0 };
  for (const message of messages) {
    const key = message.role === 'toolResult' ? 'toolOutputs' : message.customType === 'zyra_layered_memory_context' ? 'memory' : message.customType === 'zyra_skill_context' ? 'skills' : message.role === 'custom' ? 'applicationContext' : 'history';
    totals[key] += size(message.content);
  }
  return { estimated: true, method: 'characters/4; excludes provider hidden content', tokens: totals };
}
