import assert from 'node:assert/strict'
import {
    createPreviewIndexSearch, previewSearchRoots, rankPreviewSearch, searchLoadedPreviewTree,
    type PreviewFileSearchEntry
} from '../src/renderer/src/components/ui/file-preview/previewFileSearchRank'

const file = (path: string) => ({ path, name: path.split(/[\\/]/).pop()!, type: 'file' as const, isHidden: false })
const indexed = (path: string): PreviewFileSearchEntry => ({
    ...file(path), depth: 9, parentPath: null, extension: 'ts', relativePath: 'covering-root/old-path'
})
const roots = previewSearchRoots([
    { path: 'C:\\App\\', label: 'App' }, { path: 'c:/app', label: 'Duplicate' },
    { path: '/work/app', label: 'App' }, { path: '/work/app/lib', label: 'Library' },
    { path: 'relative', label: 'Invalid' }, { path: '/work/app/../other', label: 'Invalid' },
    { path: 'C:/', label: 'Drive' }
])
assert.deepEqual(roots.map(root => root.path), ['C:/App', '/work/app', '/work/app/lib'])
assert.notEqual(roots[0].label, roots[1].label)
const options = {
    roots, query: 'main.ts', showHidden: false, limit: 20,
    priorityPaths: ['c:/app/main.ts.old', '/work/app/lib/main.ts', '/else/main.ts'],
    loadedTree: [file('C:/App/main.ts.old'), file('C:/App/other-main.ts'), file('/else/main.ts')]
}
assert.deepEqual(rankPreviewSearch(options).map(entry => entry.name), ['main.ts.old', 'other-main.ts'])
const rows = [
    'c:\\APP\\MAIN.ts.old', 'C:/App/src/main.ts', '/work/app/lib/main.ts', '/work/app/src/main.ts',
    '/work/App/main.ts', '/work/app2/main.ts', 'C:/App/../secret/main.ts', 'C:/App/.cache/main.ts'
].map(indexed)
const ranked = rankPreviewSearch({ ...options, indexed: rows })
assert.deepEqual(ranked.map(entry => entry.path), [
    '/work/app/lib/main.ts', 'C:/App/src/main.ts', '/work/app/src/main.ts', 'C:/App/main.ts.old', 'C:/App/other-main.ts'
])
assert.equal(ranked[0].searchRootPath, '/work/app/lib')
assert.equal(ranked[0].relativePath, 'main.ts')
assert.deepEqual(rankPreviewSearch({ ...options, indexed: [...rows].reverse(), limit: 3 }), ranked.slice(0, 3))
assert.equal(rankPreviewSearch({ ...options, roots: [], indexed: rows }).length, 0)
assert.equal(rankPreviewSearch({ ...options, query: '' }).length, 0)
assert.equal(rankPreviewSearch({ ...options, indexed: rows, showHidden: true }).length, 6)
assert.equal(searchLoadedPreviewTree([file('C:/App/src/Main.ts')], 'C:/App', 'C:/App/src', 'main', false, 10)[0].relativePath, 'src/Main.ts')

const search = createPreviewIndexSearch()
const scopes = previewSearchRoots(Array.from({ length: 7 }, (_, i) => ({ path: `/root${i}`, label: `Project ${i}` })))
let inFlight = 0
let peak = 0
const response = await search(scopes, async scope => {
    peak = Math.max(peak, ++inFlight)
    await new Promise(resolve => setTimeout(resolve, scope === '/root0' ? 10 : 0))
    inFlight--
    if (scope === '/root1') throw new Error('Unavailable')
    return [indexed(`${scope}/main.ts`), indexed('/root1/unrelated-main.ts')]
}, () => true)
assert.equal(peak, 3)
assert.equal(response?.error, 'Unavailable')
assert.deepEqual(response?.indexed?.map(entry => entry.path), scopes.filter(root => root.order !== 1).map(root => `${root.path}/main.ts`))
let current = true
let calls = 0
const stale = await search(scopes, async scope => {
    calls++
    await Promise.resolve()
    current = false
    return [indexed(`${scope}/main.ts`)]
}, () => current)
assert.equal(stale, null)
assert.ok(calls > 0 && calls <= 3, 'superseded queries stop scheduling roots')
console.log('Explorer project search checks passed')
