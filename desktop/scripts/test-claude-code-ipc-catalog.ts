import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { isAssistantModelCatalogRefreshDue } from '../src/main/assistant/model-catalog-refresh-policy'

// Like test-model-catalog-refresh-flow, run the production service methods without
// loading the Electron/SQLite/SDK application graph or constructing a live host.
const source = readFileSync(new URL('../src/main/assistant/service.ts', import.meta.url), 'utf8')
const methods = ['refreshAuthProvider', 'refreshProviderCatalog', 'listModels'].map(name => {
    const match = source.match(new RegExp(`^    (?:async )?${name}\\([\\s\\S]*?^    }$`, 'm'))
    assert.ok(match, name)
    return match[0]
})
const code = ts.transpileModule(`class Catalog { ${methods.join('\n')} }`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
const Catalog = new Function('isAssistantModelCatalogRefreshDue', 'areAssistantModelListsEqual', 'nowIso', 'log', `${code}; return Catalog`)(
    isAssistantModelCatalogRefreshDue, (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b), () => '', { warn() {} }
)
const provider = 'claude-code'
const saved = { id: 'claude-code/fixture', label: 'Fixture' }
const auth: string[] = [], discovery: boolean[][] = [], updates: unknown[] = []
const stale = Promise.withResolvers<{ models: unknown[]; authoritative: true }>()
let connected = true
const service = Object.assign(new Catalog(), {
    state: { snapshot: { knownModels: [{ id: 'fixture/previous' }] } },
    ensureReady: async () => {},
    runtime: {
        refreshAuthProvider: async (id: string) => {
            auth.push(id)
            if (!connected) throw Error('One live chat is unavailable')
        },
        listModelsWithProvenance: async (force: boolean, skipAvailability: boolean) => {
            discovery.push([force, skipAvailability])
            if (discovery.length === 1) return stale.promise
            return { models: connected ? [saved] : [], authoritative: true }
        }
    },
    appendEvent(type: string, _time: string, payload: { models: unknown[] }) {
        assert.equal(type, 'models.updated')
        updates.push(payload.models)
        service.state.snapshot.knownModels = payload.models
    }
})
const flush = () => new Promise<void>(resolve => setImmediate(resolve))
await service.listModels(false)
const change = service.refreshProviderCatalog(provider)
await flush()
assert.deepEqual(auth, [provider])
assert.equal(discovery.length, 1, 'an older discovery must drain before the post-connect refresh')
stale.resolve({ models: service.state.snapshot.knownModels, authoritative: true })
await change
await flush()
assert.deepEqual(updates, [[saved]], 'fresh host catalog replaces stale metadata despite the normal refresh cooldown')
connected = false
await service.refreshProviderCatalog(provider)
await flush()
assert.deepEqual(auth, [provider, provider])
assert.deepEqual(updates, [[saved], []], 'disconnect removes the last model even if live chat invalidation failed')
assert.deepEqual(discovery, [[true, true], [true, true], [true, true]], 'force host discovery without availability probes')
console.log('Claude Code IPC catalog: stale discovery, refresh, removal and live-chat failure isolation: ok')
