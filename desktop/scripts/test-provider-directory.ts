import assert from 'node:assert/strict'
import { groupAssistantModels } from '../src/renderer/src/pages/assistant/assistant-model-groups'
import { providerDirectory as directory } from '../src/renderer/src/pages/settings/providers/provider-directory'
import { change, snapshot, startSample } from '../src/renderer/src/reviews/provider-workspace/samples'

const empty = startSample('empty')
const groups = groupAssistantModels([
    { id: 'custom-studio/model', providerLabel: ' LM Studio ' },
    { id: 'custom-other/model', providerLabel: ' ' },
    { id: 'openai-codex/model', providerLabel: 'Ignored alias' }
])
assert.equal(groups.find(group => group.id === 'custom-studio')?.label, 'LM Studio')
assert.equal(groups.find(group => group.id === 'custom-other')?.label, 'custom-other')
assert.equal(groups[0].label, 'ChatGPT')
assert.equal(directory(snapshot(empty)).entries.length, 0)
const first = change(empty, { type: 'add', kind: 'openai-codex' })
const setup = change(first, { type: 'add', kind: 'openai-codex' })
const view = directory(snapshot(setup))
assert.equal(view.entries.length, 1)
assert.equal(view.entries[0].accounts.length, 2)
assert.equal(view.available.some(option => option.id === 'openai-codex'), false)
assert.equal(view.selected?.id, setup.defaultModel)

const next = change(setup, { type: 'primary', id: setup.accounts[1].id })
assert.equal(next.accounts[0].primary, false)
assert.equal(next.accounts[1].primary, true)
assert.equal(next.defaultModel, first.defaultModel)
const withKey = change(next, { type: 'add', kind: 'openai' })
assert.equal(change(withKey, { type: 'add', kind: 'openai' }), withKey)
const keyed = directory(snapshot(withKey))
assert.equal(keyed.current?.id, 'openai-codex')
assert.equal(keyed.entries.find(e => e.id === 'openai')?.current, false)
const newDefault = change(withKey, { type: 'model', id: keyed.entries[1].models[0].id })
assert.equal(newDefault.accounts[1].primary, true)
const removed = change(newDefault, { type: 'remove', id: 'openai' })
assert.equal(directory(snapshot(removed)).selected, undefined, 'no silent change of billing source')
assert.equal(removed.defaultModel, newDefault.defaultModel)
const last = change(next, { type: 'forget', id: next.accounts[1].id })
assert.equal(last.accounts[0].primary, true)
assert.equal(last.accounts.length, 1)
assert.equal(change(last, { type: 'visibility', id: first.defaultModel }), last)
const legacy = { ...snapshot(last), accounts: null }
assert.equal(directory(legacy).current?.state, 'ready')
assert.equal(directory({ ...legacy, accounts: [] }).entries.length, 0)
assert.equal(directory({ ...legacy, models: [] }).current?.state, 'ready')
assert.equal(directory({ ...legacy, models: [] }).selected, undefined)
const broken = startSample('attention')
const attention = directory(snapshot(broken))
assert.equal(attention.current?.state, 'needs-sign-in')
assert.equal(attention.entries.at(-1)?.state, 'unverified')
assert.equal(attention.usable.every(model => model.id.startsWith('opencode-harness/')), true)
const fixed = change(broken, { type: 'account', id: broken.accounts[0].id, patch: { state: 'ready' } })
assert.ok(directory(snapshot(fixed)).selected)
const many = directory(snapshot(startSample('busy')))
assert.equal(many.entries[0].accounts.length, 24)
assert.equal(many.entries.filter(entry => entry.id.startsWith('custom-')).length, 10)
assert.ok(many.available.some(option => option.id === 'custom'))
assert.equal(many.entries.filter(entry => entry.id === 'openai').length, 1)
assert.equal(many.entries.filter(entry => entry.current).length, 1)
const dupes = { ...legacy, models: [...legacy.models, ...legacy.models, { id: 'invalid', label: 'ignore' }] }
assert.deepEqual(directory(dupes).usable, legacy.models)
console.log('Provider directory passed: empty, active, multiple accounts, legacy status, recovery, missing models, stable defaults, catalog deduplication and long lists.')
