export const CODEX_MODES = ["normal", "fast", "ultrafast"];

// OpenCode exposes distinct model routes. Never manufacture a provider ID.
export function openCodeRoutes(runtime, model = runtime.session?.model) {
  if (model?.provider !== "opencode-harness") return null;
  const models = runtime.session.modelRegistry?.getAvailable?.() ?? [];
  const ids = new Set(models.filter(item => item.provider === model.provider).map(item => item.id));
  const normal = model.id.replace(/-(ultra-?fast|fast)$/, "");
  if (!ids.has(normal)) return null;
  const fast = normal + "-fast";
  const ultra = [normal + "-ultrafast", normal + "-ultra-fast"].find(id => ids.has(id));
  return { normal, ...(ids.has(fast) ? { fast } : {}), ...(ultra ? { ultrafast: ultra } : {}) };
}

export function responseSpeeds(runtime, model = runtime.session?.model) {
  const routes = openCodeRoutes(runtime, model);
  if (routes) return Object.keys(routes);
  if (model?.provider !== "openai-codex") return ["normal"];
  const tiers = model.zyraModelInfo?.serviceTiers ?? model.serviceTiers
    ?? runtime.session?.modelRegistry?.zyraOpenAIModelCatalog?.get(model.provider)?.find(entry => entry.id === model.id)?.serviceTiers;
  return CODEX_MODES.filter(speed => speed === "normal" || Array.isArray(tiers) && tiers.includes(speed));
}

export function selectedSpeed(runtime) {
  const model = runtime.session?.model;
  const routes = openCodeRoutes(runtime);
  if (routes) return Object.keys(routes).find(speed => routes[speed] === model.id) ?? "normal";
  if (model?.provider !== "openai-codex") return "normal";
  const tier = runtime.codexServiceTierState?.value ?? runtime.codexServiceTier;
  return tier === "priority" ? "fast" : tier === "default" || !tier ? "normal" : tier;
}
