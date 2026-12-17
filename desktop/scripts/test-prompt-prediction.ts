import assert from 'node:assert/strict'
import initSqlJs from 'sql.js/dist/sql-asm.js'
import { readPredictionDialogue, parsePrediction, predictionPrompt, PromptPredictions } from '../src/main/assistant/prompt-prediction'

const SQL = await initSqlJs()
const db = new SQL.Database()
db.run('CREATE TABLE assistant_messages(id TEXT, thread_id TEXT, role TEXT, text TEXT, turn_id TEXT, provider_item_id TEXT, streaming INTEGER, phase TEXT, created_at INTEGER, timeline_sequence INTEGER)')
const add = (id: number, role: string, text: string, phase = '', thread = 'chat', streaming = 0) =>
    db.run('INSERT INTO assistant_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [String(id), thread, role, text, 'turn', 'item', streaming, phase, id, id])
const read = (turnId = 'turn') => readPredictionDialogue(db, 'chat', { turnId, assistantMessageId: null })
add(1, 'user', 'how fast is it')
add(2, 'tool', 'hidden tool result')
add(3, 'assistant', 'hidden status', 'commentary')
add(4, 'assistant', 'hidden stream', '', 'chat', 1)
add(5, 'user', 'hidden other chat', '', 'other')
assert.deepEqual(read(), [])
add(6, 'assistant', 'it took a second', 'final_answer')
const dialogue = read()
assert.deepEqual(dialogue.map(line => line.text), ['how fast is it', 'it took a second'])
assert.deepEqual(read('previous'), [])
assert.deepEqual(readPredictionDialogue(db, 'chat', { turnId: 'different', assistantMessageId: 'item' }), dialogue)
const prompt = predictionPrompt(dialogue)
assert.doesNotMatch(prompt, /hidden/)
assert.match(prompt, /rhythm/)
for (let i = 7; i < 110; i++) add(i, i % 2 ? 'user' : 'assistant', 'x'.repeat(2000))
add(110, 'assistant', 'begin' + 'x'.repeat(5000) + 'end')
const long = read()
assert.equal(long[0].text, 'how fast is it')
assert.match(long.at(-1)!.text, /^begin.*end$/)
assert.ok(long.reduce((n, line) => n + line.text.length, 0) <= 23200)
db.close()

assert.equal(parsePrediction(' "what about next time" '), 'what about next time')
for (const invalid of [undefined, '', '<none>', 'Prediction: hello', 'ok\nmore', '/send', 'a'.repeat(181), 'x\u202ey']) {
    assert.equal(parsePrediction(invalid), null)
}
let calls = 0
const predictions = new PromptPredictions()
const generate = async () => { calls++; return 'how fast' }
assert.deepEqual(await Promise.all([predictions.once('turn', generate), predictions.once('turn', generate)]), ['how fast', 'how fast'])
assert.equal(await predictions.once('turn', generate), null)
assert.equal(calls, 1)
assert.equal(await predictions.once('later', async () => { throw Error('offline') }), null)
console.log('Prediction context, filtering and once per completion: passed')
