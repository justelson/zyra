// A finished turn is distinct from an inbox chat explicitly or automatically settled.
export function watchChatSettlement(client, id, busy, onChange) {
  let settled = false, revision = 0, pending = null, disposed = false;
  function update(value) {
    if (disposed || settled === value) return;
    settled = value;
    onChange();
  }
  function refresh() {
    revision++;
    if (pending || disposed) return pending;
    pending = (async () => {
      let read;
      do {
        read = revision;
        try {
          const { chat } = await client.request("catalog.get", { session: id });
          if (read === revision) update(!busy() && chat?.settled === true);
        } catch { /* Keep the last confirmed state until reconnect. */ }
      } while (!disposed && read !== revision && !busy());
    })().finally(() => { pending = null; });
    return pending;
  }
  function changed({ change }) {
    if (change?.canonicalChatId !== id && !change?.settlementDue) return;
    if (!busy() && (change.metadata || change.settlementDue || change.canonicalMessage || change.presence)) void refresh();
  }
  client.on("catalog-changed", changed);
  void refresh();
  return {
    refresh,
    started() { revision++; update(false); },
    isSettled: () => !busy() && settled,
    async setSettled(value) {
      const { chat } = await client.request("catalog.update", { session: id, settled: value });
      if (typeof chat?.settled !== "boolean") throw new Error("The host did not confirm the chat status.");
      revision++;
      update(!busy() && chat.settled);
      return settled;
    },
    dispose() { disposed = true; client.off("catalog-changed", changed); },
  };
}
