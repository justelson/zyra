import assert from 'node:assert/strict'
import { pairOpenCodeModels, modelRouteLabel } from '../src/renderer/src/pages/assistant/assistant-model-groups'
const prefix = 'opencode-harness/openai/gpt-6.3-astra'
const rows = [prefix + '-fast', prefix, 'openai-codex/gpt-6.3-astra', 'other/model-fast', 'opencode-harness/provider/solo-fast'].map((id, index) => ({model:{id}, index}))
const paired = pairOpenCodeModels(rows,false)
assert.equal(paired.length,4)
assert.equal(paired[0].fast?.model.id,prefix+'-fast')
assert.equal(paired[0].model.id,prefix)
assert.equal(modelRouteLabel(prefix),'OpenCode')
assert.equal(modelRouteLabel(rows[2].model.id),'ChatGPT')
assert.deepEqual(pairOpenCodeModels(rows,true).map(item => item.index),[0,1,2,3,4])
console.log('Model route pairing, unpaired Fast, provider labels and search indexes OK')
