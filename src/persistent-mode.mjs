import { nativeReasoningValue } from './reasoning-choices.mjs';

const positiveSeconds = value => Number.isSafeInteger(value) && value > 0 && value <= 86400;
export function codexModePolicy(raw, efforts) {
  const budget = raw.model_messages?.persistent_turn_budget;
  const persistent = efforts.includes('variant:persistent') && positiveSeconds(budget?.budget_seconds);
  const ultra = efforts.includes('variant:ultra');
  const ordinary = efforts.filter(e => !['variant:persistent', 'variant:ultra'].includes(e)).map(nativeReasoningValue);
  const requested = raw.multi_agent_reasoning_effort;
  return {
    ...(persistent ? { persistentBudget: {
      seconds: budget.budget_seconds,
      refreshSeconds: positiveSeconds(budget.refresh_interval_seconds) ? budget.refresh_interval_seconds : budget.budget_seconds,
    } } : {}),
    ...(ultra ? { ultraEffort: ordinary.includes(requested) ? requested : ordinary.includes('max') ? 'max' : ordinary.at(-1) || 'medium' } : {}),
  };
}

export function directCodex(model) {
  return model?.api === 'openai-codex-responses' && model.provider === 'openai-codex';
}

export function wireEffort(model, choice) {
  if (directCodex(model)) {
    if (choice === 'variant:persistent') return 'disabled';
    if (choice === 'variant:ultra') {
      const info = model.zyraModelInfo ?? model;
      return info.ultraEffort || codexModePolicy({}, model.zyraSupportedEfforts).ultraEffort;
    }
  }
  return nativeReasoningValue(choice);
}

// A budget belongs to one accepted turn, including steering and compaction.
// Provider instructions are not copied into UI metadata or the chat history.
export function persistentTurn(model, choice, startedAt = Date.now()) {
  if (!directCodex(model) || choice !== 'variant:persistent') return null;
  const policy = (model.zyraModelInfo ?? model).persistentBudget;
  if (!positiveSeconds(policy?.seconds) || !model.zyraSupportedEfforts?.includes(choice)) {
    throw new Error('Persistent mode needs a current ChatGPT model catalog. Refresh models or turn Persistent off.');
  }
  const deadline = startedAt + policy.seconds * 1000;
  const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
  return { startedAt, deadline, signal, refreshMs: policy.refreshSeconds * 1000 };
}

export function persistentInstructions(turn, now = Date.now()) {
  if (now >= turn.deadline || turn.signal.aborted) throw new Error('Persistent task deadline reached. Work stopped.');
  const checkpoint = turn.startedAt + Math.floor((now - turn.startedAt) / turn.refreshMs) * turn.refreshMs;
  return [
    'Persistent mode. Deadline ' + new Date(turn.deadline).toISOString() + '. Time checkpoint ' + new Date(checkpoint).toISOString() + '.',
    'Keep the requested outcome, latest corrections, scope limits and unfinished checks in view. Preserve approved behavior. Keep research-only tasks read-only.',
    'After interruptions, verify receipts and active jobs before continuing. Never replay an uncertain side effect or assume a previous permission still applies.',
    'If another authorized step could materially finish or verify this task, take it. Test the result in its intended workflow. Stop once verified, cancelled, blocked or out of time. Report remaining gaps. Do not spend time merely to fill the budget.',
  ].join('\n');
}
