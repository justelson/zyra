// Private response trailer. Only the initiating desktop receives its parsed values.
// Keep this instruction constant across turns so the prompt prefix stays reusable.
const marker = '[[zyra-next]]'
const guidance = [
  'Zyra prompt prediction is enabled. Finish your answer normally. Only after the final answer, append one private line: [[zyra-next]] followed by a JSON array of 1 to 5 distinct messages the USER is most likely to type next, best first.',
  'Infer their unfinished goal and likely reaction, including corrections or challenges. Write in their language, voice, rhythm, casing and shorthand. No imitation typos, filler, generic prompts, labels or near duplicates. Keep each brief, one line, at most 180 characters. Prefer one strong guess to weak alternatives.',
  'Never invent personal facts, grant permission, make commitments, or answer approvals. Use [] if finished or uncertain. Omit the line for tool calls, progress updates and exact-format replies. Never put it in code or refer to it in your answer.'
].join(' ')

function split(text, streaming = false, startOfLine = true) {
  // A literal marker mentioned inline is part of the answer.
  const at = text.includes(marker) ? text.search(startOfLine ? /^[ \t]*\[\[zyra-next\]\]/m : /\n[ \t]*\[\[zyra-next\]\]/) : -1
  if (at >= 0) return { visible: text.slice(0, at).trimEnd(), tail: text.slice(at).trimStart() }
  // A marker may straddle chunks. Hold only its possible prefix.
  if (streaming) {
    for (let n = Math.min(text.length, marker.length - 1); n > 0; n--) {
      if (text.endsWith(marker.slice(0, n))) return { visible: text.slice(0, -n) }
    }
  }
  return { visible: text }
}

export function parseSuggestions(tail) {
  if (!tail || tail.length > 4096) return []
  let values
  try { values = JSON.parse(tail.slice(marker.length).trim()) } catch { return [] }
  if (!Array.isArray(values)) return []
  const unique = new Map()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (!text || text.length > 180 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text)
      || /^(?:<|\/|\x60{3}|(?:user|assistant|suggestion|prediction|next prompt)\s*[:：]|(?:none|null|n\/a)[.!]?$)/i.test(text)) continue
    const key = text.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '')
    if (key && !unique.has(key)) unique.set(key, text)
    if (unique.size === 5) break
  }
  return [...unique.values()]
}

function clean(message, streaming) {
  if (!Array.isArray(message?.content)) return message
  return { ...message, content: message.content.map(block => block.type === 'text'
    ? { ...block, text: split(block.text, streaming).visible } : block) }
}

function finish(message, turn) {
  const blocks = message?.content || []
  const trailer = blocks.filter(block => block.type === 'text').map(block => split(block.text).tail).find(Boolean)
  const cleaned = clean(message, false)
  const final = message?.stopReason === 'stop' && !blocks.some(block => block.type === 'toolCall')
    && cleaned.content.some(block => block.type === 'text' && block.text.trim())
  turn.suggestions = final ? parseSuggestions(trailer) : []
  turn.outputChars += trailer?.length || 0
  const usage = message?.usage
  if (usage && [usage.input, usage.output, usage.cacheRead, usage.cacheWrite].some(n => n > 0)) {
    turn.metered++
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      if (Number.isSafeInteger(usage[key]) && usage[key] >= 0) turn[key] += usage[key]
    }
    if (Number.isSafeInteger(usage.cacheRead) && usage.cacheRead >= 0) {
      turn.cacheSamples++
      if (usage.cacheRead > 0) turn.hits++
    }
  }
  return cleaned
}

export function createPredictionTurn() {
  return { suggestions: [], outputChars: 0, requests: 0, metered: 0, input: 0, output: 0,
    cacheRead: 0, cacheWrite: 0, cacheSamples: 0, hits: 0, guidanceChars: guidance.length + 2 }
}

// Pi consumes both the async iterator and result(). Sanitize both, including
// snapshots on non-text events. Never mutate the provider's shared partial.
async function filteredStream(response, turn) {
  const source = await response
  const result = source.result().then(message => finish(message, turn))
  return {
    result: () => result,
    async *[Symbol.asyncIterator]() {
      const pending = new Map()
      const lineStart = new Map()
      for await (const event of source) {
        if (event.type === 'done') { yield { ...event, message: clean(event.message, false) }; continue }
        if (event.type === 'error') { yield { ...event, error: clean(event.error, false) }; continue }
        const next = { ...event, partial: clean(event.partial, true) }
        const i = event.contentIndex
        if (event.type === 'text_delta') {
          if (pending.get(i) === null) continue
          const raw = (pending.get(i) || '') + event.delta
          const { visible, tail } = split(raw, true, lineStart.get(i) !== false)
          if (visible) lineStart.set(i, /\n[ \t]*$/.test(visible) || (lineStart.get(i) !== false && /^[ \t]*$/.test(visible)))
          pending.set(i, tail ? null : raw.slice(visible.length))
          if (!visible) continue
          next.delta = visible
        } else if (event.type === 'text_end') {
          if (pending.get(i)) yield { ...next, type: 'text_delta', content: undefined, delta: pending.get(i) }
          next.content = split(event.content || '').visible
          pending.delete(i)
        }
        yield next
      }
    }
  }
}

export function installPromptPredictions(session) {
  const agent = session?.agent
  if (typeof agent?.streamFunction !== 'function') return
  const stream = agent.streamFunction
  agent.streamFunction = (model, context, options) => {
    const turn = session.zyraPredictionTurn
    if (!turn) return stream(model, context, options)
    turn.requests++
    const systemPrompt = [context.systemPrompt, guidance].filter(Boolean).join('\n\n')
    return filteredStream(stream(model, { ...context, systemPrompt }, options), turn)
  }
}
