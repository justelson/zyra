import assert from 'node:assert/strict'
import { pairOpenCodeModels, modelRouteLabel } from '../src/renderer/src/pages/assistant/assistant-model-groups'
const prefix = 'opencode-harness/openai/gpt-6.3-astra'
const fast = prefix + '-fast'
const ultra = prefix + '-ultrafast'
const other = ['openai-codex/gpt-6.3-astra', 'other/model-fast', 'opencode-harness/provider/solo-fast', 'opencode-harness/another-provider/gpt-6.3-astra-fast']
const { models, routes } = pairOpenCodeModels([fast, prefix, ...other, ultra].map(id => ({id})))
assert.deepEqual(models.map(model => model.id), [prefix, ...other])
for (const id of [prefix, fast, ultra]) assert.deepEqual(routes.get(id), {standard: prefix, fast, ultrafast: ultra})
for (const id of other) assert.equal(routes.has(id), false)
const ultraOnly = pairOpenCodeModels([{id: prefix}, {id: prefix + '-ultra-fast'}])
assert.deepEqual(ultraOnly.routes.get(prefix), {standard: prefix, ultrafast: prefix + '-ultra-fast'})
assert.equal(modelRouteLabel(prefix),'OpenCode')
assert.equal(modelRouteLabel(other[0]),'ChatGPT')
console.log('OpenCode speed routes: Fast, Ultra Fast, missing tiers, unpaired models and provider separation OK')
