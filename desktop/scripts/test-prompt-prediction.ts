import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAssistantMessageEventStream } from '../../src/runtime/providers/src/utils/event-stream.js'
import { createPredictionTurn, installPromptPredictions, parseSuggestions } from '../../src/prompt-predictions.mjs'
import { PromptPredictions } from '../src/main/assistant/prompt-prediction'

const marker = '[[zyra-next]]'
const tail = marker + JSON.stringify(['what about a new chat', 'how much faster'])
const turn = createPredictionTurn()
let calls = 0
const session = { zyraPredictionTurn: turn as any, agent: {
    streamFunction: async (_model: unknown, context: any) => {
        calls++
        assert.equal(context.systemPrompt.includes(marker), !!session.zyraPredictionTurn)
        const stream = createAssistantMessageEventStream()
        const partial: any = { role: 'assistant', content: [{ type: 'text', text: '' }], stopReason: 'stop',
            usage: { input: 900, cacheRead: 8100, output: 100, cacheWrite: 0 } }
        stream.push({ type: 'start', partial })
        for (const delta of context.parts) {
            partial.content[0].text += delta
            stream.push({ type: 'text_delta', contentIndex: 0, partial, delta })
        }
        stream.push({ type: 'text_end', contentIndex: 0, partial, content: partial.content[0].text })
        if (context.tool) partial.content.push({ type: 'toolCall', id: 'tool', arguments: { value: marker } })
        stream.push({ type: 'done', reason: 'stop', message: partial })
        stream.end()
        return stream
    }
} }
installPromptPredictions(session)
const run = async (parts: string[], tool = false) => {
    const hidden = session.zyraPredictionTurn && parts.join('').includes('\n' + marker)
    const stream = await session.agent.streamFunction({}, { systemPrompt: 'fixed prefix', parts, tool })
    const result = stream.result()
    let text = ''
    for await (const event of stream) {
        if (event.type === 'text_delta') text += event.delta
        if ('partial' in event && hidden) assert.ok(!event.partial.content[0].text.includes(marker))
        if (event.type === 'text_end' && hidden) assert.ok(!event.content.includes(marker))
    }
    return { text, message: await result }
}
for (let i = 0; i < marker.length + 1; i++) {
    const { text, message } = await run(['done\n', tail.slice(0, i), tail.slice(i)])
    assert.equal(text.trim(), 'done')
    assert.equal(message.content[0].text, 'done')
    assert.deepEqual(turn.suggestions, ['what about a new chat', 'how much faster'])
}
assert.equal(calls, marker.length + 1)
assert.equal((await run(['done\n  ', ...tail])).text.trim(), 'done')
assert.deepEqual(turn.suggestions, ['what about a new chat', 'how much faster'])
assert.equal(turn.cacheRead, 8100 * calls)
assert.equal(turn.hits, calls)
assert.equal((await run(['ordinary [', 'link](path)'])).text, 'ordinary [link](path)')
assert.deepEqual(turn.suggestions, [])
assert.equal((await run(['describe ', marker, ' here'])).text, 'describe ' + marker + ' here')
const tool = await run(['progress\n', tail], true)
assert.deepEqual(turn.suggestions, [])
assert.equal(tool.message.content[1].arguments.value, marker)
assert.deepEqual(parseSuggestions(marker + '[invalid'), [])
assert.deepEqual(parseSuggestions(marker + JSON.stringify(['one','ONE?', '/send','two','three','four','five','six'])), ['one','two','three','four','five'])
session.zyraPredictionTurn = undefined
assert.equal((await run(['plain ', tail])).text, 'plain ' + tail)

const dir = await mkdtemp(join(tmpdir(), 'zyra-prediction-'))
try {
    const path = join(dir, 'usage.json')
    const tracker = new PromptPredictions(path, async () => true)
    const settle = tracker.begin('thread', 'synthetic-turn')
    const reading = tracker.read('thread', 'synthetic-turn')
    settle({ ...turn, suggestions: ['private text', 'alternative'] })
    settle()
    assert.deepEqual((await reading).suggestions, ['private text','alternative'])
    await tracker.read('thread', 'synthetic-turn', 'shown')
    await tracker.read('thread', 'synthetic-turn', 'shown')
    await tracker.read('thread', 'synthetic-turn', 2)
    await tracker.read('thread', 'synthetic-turn', 2)
    await tracker.read('thread', 'synthetic-turn', { preview: 1 })
    await tracker.read('thread', 'synthetic-turn', 'dismissed')
    await tracker.flush()
    const saved = await readFile(path, 'utf8')
    assert.doesNotMatch(saved, /synthetic-turn|private text|alternative"/)
    const reopened = new PromptPredictions(path, async () => true)
    const stats = await reopened.summary({ harness:'zyra', days:7 }, new Date())
    assert.equal(stats?.shown, 1)
    assert.equal(stats?.accepted, 1)
    assert.equal(stats?.alternatives, 1)
    assert.equal(stats?.cacheRead, turn.cacheRead)
    assert.equal(stats?.requests, calls - 1)
    assert.equal(await reopened.summary({ harness:'codex' }, new Date()), undefined)
    assert.equal(stats?.dismissed, 1)
    assert.deepEqual(await reopened.read('thread', 'synthetic-turn'), { suggestions: ['private text', 'alternative'], index: 1, dismissed: true })
    assert.deepEqual((await reopened.read('other', 'synthetic-turn')).suggestions, [])
    assert.deepEqual((await reopened.read('thread', 'wrong-turn')).suggestions, [])
    await reopened.read('thread', 'synthetic-turn', 'restored')
    await reopened.read('thread', 'synthetic-turn', { preview: 4 })
    await reopened.read('thread', 'synthetic-turn', 2)
    assert.equal((await reopened.summary({}, new Date()))?.accepted, 1)
    const again = new PromptPredictions(path, async () => true)
    assert.deepEqual(await again.read('thread', 'synthetic-turn'), { suggestions: ['private text', 'alternative'], index: 1, dismissed: false })
    const late = again.begin('thread', 'late')
    const stale = again.read('thread', 'late')
    const latest = again.begin('thread', 'latest')
    latest({ suggestions: ['fresh'] })
    late({ suggestions: ['too late'] })
    assert.deepEqual((await stale).suggestions, [])
    assert.deepEqual((await again.read('thread', 'latest')).suggestions, ['fresh'])
    again.previews.clear('thread')
    await again.flush()
    assert.deepEqual((await again.read('thread', 'latest')).suggestions, [])
} finally { await rm(dir, { recursive: true, force: true }) }
console.log('Single-response prediction, chunk boundaries, tool preservation, usage and privacy passed')
