import assert from 'node:assert/strict'
import { mock, spyOn } from 'bun:test'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import * as filesystem from 'node:fs/promises'
import initSqlJs, { type Database } from 'sql.js/dist/sql-asm.js'

const fs = { ...filesystem }
const temporary = await fs.mkdtemp(join(tmpdir(), 'zyra-file-delete-index-'))
const project = join(temporary, 'project')
const deleted = join(project, 'removed_%folder')
const similar = join(project, 'removed_Xfolder')
const databasePath = join(temporary, 'profile', 'file-index', 'file-index.sqlite')
const reads: string[] = []
const warnings: unknown[] = []
let liveDatabase: Database | undefined
let committed = 0
let exported = -1
async function waitFor(done: () => boolean, operation: string) {
    const deadline = performance.now() + 15_000
    while (!done()) {
        if (performance.now() >= deadline) assert.fail(`Timed out waiting for ${operation}: ${JSON.stringify(warnings)}`)
        await Bun.sleep(20)
    }
}
let heartbeat: ReturnType<typeof setInterval> | undefined
const safePath = (path: string) => {
    const absolute = resolve(path)
    assert.ok(absolute.startsWith(resolve(temporary) + '/'.replace('/', process.platform === 'win32' ? '\\' : '/')), 'only generated fixture descendants may be deleted')
    return absolute
}
mock.module('electron', () => ({ app: { getPath: () => join(temporary, 'profile') }, shell: {
    trashItem: async (path: string) => fs.rm(safePath(path), { recursive: true, force: false })
} }))
mock.module('electron-log', () => ({ default: { info() {}, debug() {}, error(...args: unknown[]) { warnings.push(args) }, warn(...args: unknown[]) { warnings.push(args) } } }))
mock.module('node:fs/promises', () => ({ ...fs, readdir: async (...args: Parameters<typeof fs.readdir>) => {
    reads.push(resolve(String(args[0])))
    return fs.readdir(...args)
}, writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
    const revision = committed
    await fs.writeFile(...args)
    if (args[0] === databasePath) exported = revision
} }))
mock.module('../src/main/services/project-discovery-service', () => ({ invalidateScanProjectsCache() {} }))
// Exercise the export path even on Bun versions that now provide node:sqlite.
mock.module('../src/main/assistant/native-sqlite-adapter', () => ({
    async openNativeSqliteDatabase() { throw new Error('node:sqlite unavailable in the export fixture') }
}))

try {
    await fs.mkdir(join(temporary, 'profile'), { recursive: true })
    await fs.mkdir(join(deleted, 'nested'), { recursive: true })
    await fs.writeFile(join(deleted, 'nested', 'obsolete.ts'), '')
    await fs.mkdir(join(similar, 'deep'), { recursive: true })
    await fs.writeFile(join(similar, 'deep', 'preserved.ts'), 'keep')
    const deepSiblings: string[] = []
    for (let index = 0; index < 12; index++) {
        const deep = join(project, `sibling-${index}`, 'deep')
        deepSiblings.push(deep)
        await fs.mkdir(deep, { recursive: true })
        await Promise.all(Array.from({ length: 24 }, (_, file) => fs.writeFile(join(deep, `kept-${index}-${file}.ts`), 'keep')))
    }
    await fs.writeFile(join(project, 'package.json'), '{"name":"fixture-project"}')
    const index = await import('../src/main/services/file-index-service')
    const handler = await import('../src/main/ipc/handlers/file-tree-write-handlers')
    assert.equal((await index.indexFilesAcrossFolders([project])).success, true)
    const search = (term: string, scopePath = project) => index.searchIndexedPaths({ scopePath, term, includeFiles: true, includeDirectories: true, includeAncestors: true, showHidden: true, limit: 1000 })
    assert.equal((await search('obsolete')).entries.length, 1)
    assert.equal((await search('kept-')).entries.length, 288)
    const retained = await search('preserved')
    const SQL = await initSqlJs()
    const queries = spyOn(SQL.Database.prototype, 'exec')
    const counts = () => queries.mock.calls.filter(([sql]) => /SELECT COUNT\(\*\)\s+FROM file_index_entries/i.test(sql)).length
    try {
        const find = (term: string, limit: number) => index.searchIndexedPaths({
            scopePath: project, term, limit, includeDirectories: false, extensionFilters: ['.TS']
        })
        const short = await find('kept-0-', 5) // 24 matches for 30 SQL candidates.
        const connection = queries.mock.contexts[0]
        assert.ok(connection instanceof SQL.Database, 'the fixture must use the SQL.js export backend')
        liveDatabase = connection
        assert.equal(short.entries.length, 5)
        assert.equal(short.totalMatched, 24, 'report all matches before the visible slice')
        assert.ok(short.ancestors.some(entry => resolve(entry.path) === resolve(deepSiblings[0]!)))
        assert.equal((await find('absent', 5)).totalMatched, 0)
        assert.equal((await find('removed_%folder', 5)).totalMatched, 1, 'underscores and percent signs are literal')
        assert.equal((await find('', 5)).totalMatched, 5, 'an empty term only counts the visible page')
        assert.equal(counts(), 0, 'partial SQL pages do not need a second scan')
        for (const [limit, expectedCounts] of [[4, 1], [3, 2]] as const) {
            const full = await find('kept-0-', limit)
            assert.deepEqual(full.entries, short.entries.slice(0, limit))
            assert.equal(full.totalMatched, 24)
            assert.equal(counts(), expectedCounts, 'an exact or exceeded candidate cap requires a full count')
            assert.deepEqual(await find('kept-0-', limit), full)
            assert.equal(counts(), expectedCounts, 'cache hits do not recount')
        }
    } finally {
        queries.mockRestore()
    }
    const live = liveDatabase
    const run = live.run.bind(live)
    live.run = (...args: Parameters<typeof run>) => {
        const result = run(...args)
        if (args[0] === 'COMMIT') committed++
        return result
    }
    const deleteAndRefresh = async (path: string) => {
        const before = committed
        assert.equal((await handler.handleDeleteFileSystemItem({} as never, path)).success, true)
        await waitFor(() => committed > before, 'the queued deletion transaction')
    }
    reads.length = 0
    const started = performance.now()
    let previousHeartbeat = started
    let maxHeartbeatGapMs = 0
    let heartbeatCount = 0
    heartbeat = setInterval(() => {
        const now = performance.now()
        maxHeartbeatGapMs = Math.max(maxHeartbeatGapMs, now - previousHeartbeat)
        previousHeartbeat = now
        heartbeatCount += 1
    }, 10)
    await deleteAndRefresh(deleted)
    assert.equal((await search('obsolete')).entries.length, 0, 'deleted descendants disappear from cached indexed search')
    assert.deepEqual((await search('preserved')).entries, retained.entries, 'wildcard characters in deleted names do not remove a neighboring subtree')
    assert.equal((await search('kept-')).entries.length, 288, 'all deep sibling entries survive')
    assert.ok(reads.some(path => path === resolve(project)), 'the immediate parent metadata is refreshed')
    assert.equal(reads.some(path => [...deepSiblings, join(similar, 'deep')].some(deep => path === resolve(deep) || path.startsWith(resolve(deep) + '\\') || path.startsWith(resolve(deep) + '/'))), false, 'deletion queue never recursively enumerates sibling subtrees')
    assert.ok(reads.length <= 18, `deletion work stays at parent/direct-child scope, observed ${reads.length} reads`)
    const deletionReads = reads.length
    const rootSearch = () => index.searchIndexedPaths({ roots: [project], includeFiles: true, includeDirectories: true, showHidden: true, limit: 500 })
    assert.equal((await rootSearch()).entries.find(entry => resolve(entry.path) === resolve(project))?.isProject, true)
    // Register a child separately between refreshes. It must keep ownership of its subtree.
    assert.equal((await index.indexFilesAcrossFolders([similar])).success, true)
    const clearChildEntry = () => {
        live.run('DELETE FROM file_index_entries WHERE path = ?', [similar])
        assert.deepEqual(live.exec('SELECT path FROM file_index_entries WHERE path = ?', [similar]), [])
    }
    const ownership = (db: Database) => db.exec('SELECT root_path, parent_path, depth FROM file_index_entries WHERE path = ?', [similar])[0]?.values
    const rootReads = (calls: [string, ...unknown[]][]) => calls.filter(([sql]) => /FROM file_index_roots\b/i.test(sql)).length

    // SQL.js reopens the connection on export, which would drop a TEMP trigger.
    await waitFor(() => exported === committed, 'the child registration export')
    live.run('CREATE TABLE saved_child_root AS SELECT * FROM file_index_roots WHERE root_path = ?', [similar])
    for (const schema of ['temp', 'main']) {
        const path = join(project, `${schema}-trigger.ts`)
        await fs.writeFile(path, '')
        clearChildEntry()
        live.run('DELETE FROM file_index_roots WHERE root_path = ?', [similar])
        // Inserting the parent changes the most specific root for a later sibling.
        live.run(`
            CREATE ${schema === 'temp' ? 'TEMP' : ''} TRIGGER register_child AFTER INSERT ON main.file_index_entries
            WHEN NEW.parent_path IS NULL
            BEGIN INSERT OR IGNORE INTO file_index_roots SELECT * FROM saved_child_root; END
        `)
        const refresh = spyOn(SQL.Database.prototype, 'exec')
        try {
            await deleteAndRefresh(path)
            assert.ok(rootReads(refresh.mock.calls) > 3, `${schema} trigger requires fresh root reads`)
            assert.deepEqual(ownership(live), [[similar, null, 0]], `${schema} trigger registers the child during refresh`)
        } finally {
            refresh.mockRestore()
            live.run(`DROP TRIGGER ${schema}.register_child`)
        }
    }
    live.run('DROP TABLE saved_child_root')
    clearChildEntry()
    assert.deepEqual(live.exec('SELECT root_path FROM file_index_roots WHERE root_path = ?', [similar])[0]?.values, [[similar]])
    reads.length = 0
    const refresh = spyOn(SQL.Database.prototype, 'exec')
    try {
        await deleteAndRefresh(join(project, 'package.json'))
        const rootAfterMarkerDelete = (await rootSearch()).entries.find(entry => resolve(entry.path) === resolve(project))
        assert.equal(rootAfterMarkerDelete?.isProject, false, 'deleting a marker refreshes immediate parent project metadata')
        const lookups = rootReads(refresh.mock.calls)
        assert.ok(lookups > 0 && lookups <= 3, `expected at most two refresh lookups and one search lookup, got ${lookups}`)
    } finally {
        refresh.mockRestore()
    }
    assert.equal(warnings.length, 0, JSON.stringify(warnings))
    await waitFor(() => exported === committed, 'the marker deletion export')
    clearInterval(heartbeat)
    assert.ok(heartbeatCount > 20, 'the main-loop analogue keeps servicing timers through deletion and export')
    const database = new SQL.Database(await fs.readFile(databasePath))
    try {
        assert.deepEqual(ownership(database), [[similar, null, 0]], 'the longest matching root still owns a direct child')
        const target = resolve(deleted).replace(/\\/g, '/').toLowerCase()
        const plan = database.exec('EXPLAIN QUERY PLAN DELETE FROM file_index_entries WHERE normalized_path = ? OR (normalized_path >= ? AND normalized_path < ?)', [target, target + '/', target + '0'])
        console.log('INFO: literal subtree DELETE plan:', JSON.stringify(plan[0]?.values))
    } finally { database.close() }
    console.log('PASS: bounded deletion reads=' + deletionReads + ', heartbeat samples=' + heartbeatCount + ', max gap=' + Math.round(maxHeartbeatGapMs) + 'ms including legacy export')
    console.log(`PASS: actual delete handler and queued index invalidation preserve deep siblings without recursive refresh (${Math.round(performance.now() - started)}ms including debounce/export waits)`)
} finally {
    clearInterval(heartbeat)
    try {
        // A failed assertion can leave the service's debounced export pending.
        if (liveDatabase) await waitFor(() => exported === committed, 'outstanding fixture export')
    } finally {
        liveDatabase?.close()
        if (dirname(resolve(temporary)) !== resolve(tmpdir()) || !basename(temporary).startsWith('zyra-file-delete-index-')) throw new Error('Unexpected deletion fixture cleanup path')
        await fs.rm(temporary, { recursive: true, force: true })
    }
}
