// A hint about a local draft may open a socket. It must never become a
// provider request, a token refresh, or an account-pool reservation.
export function createChatGptPreconnect(pool, registry, env = process.env) {
  let lookup;
  let pending;

  function stopLookup() {
    lookup?.abort();
    lookup = undefined;
  }

  function cancel() {
    stopLookup();
    pending?.cancel();
    pending = undefined;
  }

  async function start(model, sessionId, tier, transport) {
    if (/^(?:1|true|yes)$/i.test(env.ZYRA_OFFLINE ?? '') || !sessionId ||
        !['auto', 'websocket', 'websocket-cached'].includes(transport) ||
        model?.provider !== 'openai-codex' || model.api !== 'openai-codex-responses') return false;
    const advertised = registry.zyraOpenAIModelCatalog?.get(model.provider)?.find(entry => entry.id === model.id);
    if (!advertised || !['default', 'priority', 'ultrafast'].includes(tier) ||
        (tier !== 'default' && !advertised.serviceTiers?.includes(tier === 'priority' ? 'fast' : tier))) return false;

    stopLookup();
    const controller = new AbortController();
    lookup = controller;
    try {
      const [credential, provider] = await Promise.all([
        pool.peekAvailableCredential(model.id, sessionId, controller.signal),
        import('./runtime/providers/src/api/openai-codex-responses.js'),
      ]);
      if (controller.signal.aborted || !credential?.access) return false;
      if (pending?.sessionId !== sessionId) pending?.cancel();
      pending = { sessionId, cancel: () => provider.cancelOpenAICodexPreconnect(sessionId) };
      return await provider.preconnectOpenAICodexWebSocket(model, { apiKey: credential.access, sessionId, tier });
    } catch {
      // Send does its own admission and reports actionable provider errors.
      return false;
    } finally {
      if (lookup === controller) lookup = undefined;
    }
  }

  return { start, stopLookup, cancel };
}
