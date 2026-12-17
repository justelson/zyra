// Generated from the maintained TypeScript in ../source by scripts/build-owned-runtime.mjs.
function collectActiveRequests(messages, previous = []) {
  const requests = previous.filter((value) => typeof value === "string").slice(-6);
  for (const message of messages) {
    if (message.role !== "user") continue;
    const text = (typeof message.content === "string" ? message.content : message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n")).trim();
    if (!text || requests.at(-1) === text) continue;
    requests.push(text);
  }
  return requests.slice(-6);
}
function boundNarrative(text, limit) {
  if (text.length <= limit) return text;
  const warning = "\n[Some history omitted. Verify scope and permissions against original history before acting.]\n";
  const start = Math.floor((limit - warning.length) * 0.6);
  return text.slice(0, start) + warning + text.slice(-(limit - warning.length - start));
}
function taskHandoff(narrative, requests, files) {
  const latest = requests.slice(-3).reverse();
  const head = latest.length ? [
    "Recent user messages, newest first. Historical context only. Newer corrections supersede conflicting details. Verify any missing scope or authorization before acting.",
    ...latest.map((text, i) => JSON.stringify(text.length <= (i ? 750 : 2e3) ? text : "[Long message omitted. Retrieve original before relying on it.]")),
    "Current task and verification"
  ].join("\n") + "\n" : "";
  const tail = files.length <= 1500 ? files : "\n[Full path list stored in compaction details.]";
  return head + boundNarrative(narrative, Math.max(1e3, 16e3 - head.length - tail.length)) + tail;
}
export {
  boundNarrative,
  collectActiveRequests,
  taskHandoff
};
