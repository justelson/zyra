// Private, ordered worker stdout only. Public events, journals, reconnects and
// legacy/direct bridge clients continue to receive ordinary complete messages.
const LIMIT = 128 * 1024;
function textPart(content) {
  const p = Array.isArray(content) && content.length === 1 && content[0];
  return p?.type === 'text' && typeof p.text === 'string' && Object.keys(p).length === 2 ? p.text : null;
}
function candidate(packet) {
  const e = packet?.event, m = e?.message, d = e?.assistantMessageEvent;
  if (packet?.type !== 'event' || e?.type !== 'message_update' || !m?.id || m.role !== 'assistant' || d?.type !== 'text_delta' || typeof d.delta !== 'string') return null;
  const text = textPart(m.content);
  if (text === null || text.length > LIMIT || (d.partial && textPart(d.partial.content) !== text)) return null;
  return { id: m.id, text };
}
export function bridgeTextEncoder() {
  let last;
  return packet => {
    const prev = last; last = candidate(packet);
    if (!last || !prev || last.id !== prev.id) return packet;
    const { event, ...envelope } = packet;
    const { message, assistantMessageEvent: delta, ...rest } = event;
    if (last.text.length !== prev.text.length + delta.delta.length || !last.text.endsWith(delta.delta) || !last.text.startsWith(prev.text)) return packet;
    return { ...envelope, type: 'bridge.text.v1', event: { ...rest, message: { ...message, content: undefined }, assistantMessageEvent: delta.partial ? { ...delta, partial: { ...delta.partial, content: undefined } } : delta } };
  };
}
export function bridgeTextDecoder() {
  let last;
  return packet => {
    if (packet?.type !== 'bridge.text.v1') { last = candidate(packet); return packet; }
    const e = packet.event, d = e?.assistantMessageEvent;
    if (!last || e?.message?.id !== last.id || typeof d?.delta !== 'string' || last.text.length + d.delta.length > LIMIT) throw new Error('Invalid private bridge text sequence.');
    last = { id: last.id, text: last.text + d.delta };
    const content = () => [{ type: 'text', text: last.text }];
    return { ...packet, type: 'event', event: { ...e, message: { ...e.message, content: content() }, assistantMessageEvent: d.partial ? { ...d, partial: { ...d.partial, content: content() } } : d } };
  };
}
