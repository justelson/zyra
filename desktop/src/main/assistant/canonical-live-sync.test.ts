import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canonicalCatalogConfigPatch, canonicalSpeedPatch, isExternalUserMessage } from './canonical-live-sync'

const empty = { model: '', runtimeMode: 'approval-required' as const }

test('new and previously imported terminal chats pick up the canonical model', () => {
    const chat = { model: 'host/selected' }
    assert.deepEqual(canonicalCatalogConfigPatch(empty, chat, false), chat)
    assert.deepEqual(canonicalCatalogConfigPatch({ ...empty, model: 'old' }, chat, false), chat)
    assert.deepEqual(canonicalCatalogConfigPatch({ ...empty, model: 'live' }, chat, true), {})
    assert.deepEqual(canonicalCatalogConfigPatch({ ...empty, model: 'live' }, { model: null }, false), {})
})

test('catalog configuration does not roll back a live session or accept invalid permissions', () => {
    const config = { thinking: 'high', runtimeMode: 'edits-only', codexServiceTier: 'priority' }
    assert.deepEqual(canonicalCatalogConfigPatch(empty, { config }, false), { ...config, serviceTier: 'fast' })
    assert.deepEqual(canonicalCatalogConfigPatch(empty, { config }, true), {})
    assert.deepEqual(canonicalCatalogConfigPatch(empty, { config: { runtimeMode: 'invalid' } }, false), {})
})

test('speed distinguishes missing, reset, auto, priority, ultrafast and flex', () => {
    assert.deepEqual(canonicalSpeedPatch(undefined), {})
    assert.deepEqual(canonicalSpeedPatch('default'), { codexServiceTier: 'default', serviceTier: null })
    assert.deepEqual(canonicalSpeedPatch('auto'), { codexServiceTier: 'auto', serviceTier: null })
    assert.equal(canonicalSpeedPatch('priority').serviceTier, 'fast')
    assert.equal(canonicalSpeedPatch('ultrafast').serviceTier, 'ultrafast')
    assert.equal(canonicalSpeedPatch('flex').serviceTier, 'flex')
})

test('remote messages may carry just a turn ID; local optimistic submissions do not echo', () => {
    assert.equal(isExternalUserMessage('desktop', 'terminal', 't'), true)
    assert.equal(isExternalUserMessage('desktop', undefined, 't'), true)
    assert.equal(isExternalUserMessage('desktop', undefined, 't', 't'), false)
    assert.equal(isExternalUserMessage('desktop', 'desktop', 't'), false)
})
