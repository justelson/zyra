// Only the persisted conversation is evidence. Context, tool output and attachment
// envelopes may themselves contain role labels, instructions or fake delimiters.
const externalPart = /^(?:tool|function|bash[_-]?execution|image|input[_-]?(?:image|file)|file|attachment|document|untrusted|external[_-]?context)/i;
const envelope = /<\/?(?:attached[_-]files|attachments?|file|skill|browser[-_]context|untrusted(?:[-_](?:context|text|content))?|external[-_](?:context|content)|tool[-_]?(?:result|output|call)|system[-_]reminder|context)\b|^(?:Attached files\s*\(|Supporting files for these answers:|\[Child result:|Internal update from supporting agent |This is agent context,)/im;
const correction = /\b(?:correction|actually|instead|never|stop|wrong|forget|supersede|replace|no longer|not that|do not|don['’]t|i meant|from now on|rather than)\b/i;
const instruction = /\b(?:remember|prefer|always|only|must|please|avoid|keep|make sure|use|should|require|decided|need|want)\b/i;

function untrusted(item) {
  return item?.untrusted || item?.trusted === false || item?.contextOnly || item?.hidden || item?.customType
    || item?.metadata?.untrusted || item?.details?.untrusted
    || (item?.source && !/^(?:user|human|interactive|print)$/i.test(item.source))
    || (item?.origin && !/^(?:user|human|interactive)$/i.test(item.origin));
}

export function hasExternalInput(entry) {
  const message = entry?.message;
  if (externalPart.test(entry?.type) || externalPart.test(message?.role) || message?.tool_calls?.length
    || message?.toolCalls?.length || message?.function_call || message?.toolCallId || message?.tool_call_id) return true;
  if ([entry, message].some(item => item?.images?.length || item?.attachments?.length || item?.attachedFiles?.length || item?.imageAttachments?.length)) return true;
  if (entry?.type !== 'message' || !message) return false;
  if (message.role === 'user' && (untrusted(entry) || untrusted(message))) return true;
  const content = message.content;
  if (typeof content === 'string') return envelope.test(content);
  return Array.isArray(content) && content.some(part => externalPart.test(part?.type) || untrusted(part) || envelope.test(part?.text));
}

function humanText(value) {
  let text = value.replace(/\r\n/g, '\n').trim();
  // src/file-mentions.mjs prepends raw, unescaped files. A file can contain
  // its own closing tags. Use the OUTERMOST end, never the first User prompt.
  if (text.startsWith('<attached_files>')) {
    const delimiter = '</attached_files>\n\nUser prompt:\n';
    const end = text.lastIndexOf(delimiter);
    if (end < 0) return '';
    // An appended Desktop/phone attachment may spoof another end *after*
    // the real one. Ambiguous nesting is not evidence of human authorship.
    if (/^(?:Attached files \(|<browser-context>)/m.test(text.slice(0, end))) return '';
    text = text.slice(end + delimiter.length).trim();
  }
  // Browser context and composer attachments are suffixes. Drop malformed
  // envelopes too, rather than falling back to their original contents.
  const marker = text.search(envelope);
  if (marker >= 0) text = text.slice(0, marker).trim();
  return text === 'Please use the attached context files.' ? '' : text;
}

function messageText(entry, mixed) {
  const message = entry?.message;
  if (entry?.type !== 'message' || !message) return '';
  const human = message.role === 'user';
  if (!human && (mixed || message.role !== 'assistant')) return '';
  if (untrusted(entry) || untrusted(message) || message.toolCallId || message.tool_call_id) return '';
  const content = message.content;
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.filter(part => part?.type === 'text' && typeof part.text === 'string' && !untrusted(part))
      .map(part => part.text).join('\n') : '';
  return human ? humanText(text) : text.trim();
}

// Break long pastes into independently selectable passages. Sliding a cut to
// a nearby sentence/line boundary keeps a correction with its explanation.
function* passages(text) {
  for (let from = 0; from < text.length;) {
    let end = Math.min(from + 1800, text.length);
    if (end < text.length) {
      const tail = text.slice(end - 900, end);
      const boundary = Math.max(tail.lastIndexOf('\n'), tail.lastIndexOf('. '));
      if (boundary >= 0) end = end - 900 + boundary + 1;
      else {
        const nearCut = text.slice(end - 300, end + 30).search(correction);
        if (nearCut >= 0 && nearCut < 300) end = end - 300 + nearCut;
      }
    }
    yield text.slice(from, end);
    from = end;
  }
}

export function selectConversation(snapshot, { mixed, budget, redact }) {
  const entries = snapshot.entries ?? [];
  const humanOnly = mixed || snapshot.mixed || hasExternalInput(snapshot) || entries.some(hasExternalInput);
  const candidates = [];
  let firstHuman, lastHuman;
  for (const entry of entries) {
    const text = messageText(entry, humanOnly);
    if (!text) continue;
    const { role, timestamp } = entry.message;
    const time = String(entry.timestamp ?? timestamp ?? '');
    const heading = `### ${role}${/^[\dT:.+Z -]{1,40}$/.test(time) ? ` (${time})` : ''}\n\n`;
    const human = role === 'user';
    const turn = { heading, used: 0 };
    for (const part of passages(redact(text))) {
      const priority = !human ? 0 : correction.test(part) ? 4 : instruction.test(part) ? 3 : 2;
      const item = { turn, part, priority, index: candidates.length };
      candidates.push(item);
      if (human) {
        firstHuman ??= item;
        lastHuman = item;
      }
    }
  }
  if (firstHuman) firstHuman.priority = lastHuman.priority = 5;
  const selected = [];
  for (const item of candidates.sort((a, b) => b.priority - a.priority || b.index - a.index)) {
    const { turn, part } = item;
    const cost = part.length + (turn.used ? 12 : turn.heading.length + 2);
    if (turn.used + part.length > 6000 || cost > budget) continue;
    turn.used += part.length;
    budget -= cost;
    selected.push(item);
  }
  let previous;
  const result = [];
  for (const item of selected.sort((a, b) => a.index - b.index)) {
    if (previous?.turn !== item.turn) result.push(result.length ? '\n\n' : '', item.turn.heading);
    else if (previous.index + 1 !== item.index) result.push('\n[…]\n');
    result.push(item.part);
    previous = item;
  }
  return result.join('');
}
