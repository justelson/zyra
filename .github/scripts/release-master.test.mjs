import assert from 'node:assert/strict'
import { test } from 'node:test'
import { syncRelease } from './release-master.mjs'

const repository = 'justelson/zyra'
const base = 'a'.repeat(40)
const commit = 'b'.repeat(40)
const newer = 'c'.repeat(40)
const tag = 'v1.2.3'
const stable = { id: 42, tag_name: tag, draft: false, prerelease: false, published_at: '2026-11-01T00:00:00Z', target_commitish: commit }
const event = { repository, eventName: 'release', action: 'published', ref: 'refs/tags/' + tag, release: stable, eventSha: commit }
const manual = { repository, eventName: 'workflow_dispatch', ref: 'refs/heads/master' }
const ref = (sha, type = 'commit') => ({ object: { sha, type } })

function fixture(options = {}) {
    const writes = []
    let tip = options.tip ?? base
    let reads = 0
    const api = (path, update) => {
        if (update) {
            writes.push({ path, update })
            assert.equal(path, '/git/refs/heads/master')
            assert.deepEqual(update, { sha: commit, force: false })
            if (options.block) throw new Error('protected branch')
            tip = options.after ?? commit
            return ref(tip)
        }
        if (!path) return { full_name: repository, default_branch: options.branch ?? 'master' }
        if (path === '/releases/latest') return stable
        if (path === '/releases/42') return { ...stable, ...options.live }
        if (path === '/git/ref/tags/' + tag) {
            reads++
            if (options.movedOn === reads) return ref(newer)
            if (options.annotated) return ref('d'.repeat(40), 'tag')
            return ref(commit, options.type)
        }
        if (path === '/git/tags/' + 'd'.repeat(40)) return ref('e'.repeat(40), 'tag')
        if (path === '/git/tags/' + 'e'.repeat(40)) return ref(commit)
        if (path === '/git/ref/heads/master') return ref(reads === 2 && options.race ? newer : tip)
        if (path === '/compare/' + tip + '...' + commit + '?per_page=1') {
            if (options.diverged) return { status: 'diverged', merge_base_commit: { sha: newer } }
            if (tip === newer) return { status: 'behind', merge_base_commit: { sha: commit } }
            return { status: 'ahead', merge_base_commit: { sha: options.badBase ?? base } }
        }
        for (const file of ['package.json', 'desktop/package.json']) {
            if (path === '/contents/' + file + '?ref=' + commit) {
                const version = options.mismatch === file ? '1.2.4' : '1.2.3'
                return { encoding: 'base64', content: Buffer.from(JSON.stringify({ version })).toString('base64') }
            }
        }
        assert.fail('Unexpected API call ' + path)
    }
    return { run: (input = event) => syncRelease(input, api), writes }
}

test('stable publication advances only master and verifies its new tip', () => {
    for (const options of [{}, { annotated: true }, { live: { target_commitish: 'preview/next' } }]) {
        const { run, writes } = fixture(options)
        const result = run()
        assert.equal(result.before, base)
        assert.equal(result.after, commit)
        assert.equal(writes.length, 1)
    }
})

test('a later push never becomes the source for an older release', () => {
    const { run } = fixture({ live: { target_commitish: 'preview/next' } })
    assert.equal(run({ ...event, release: { ...stable, target_commitish: 'preview/next' } }).after, commit)
})

test('a retry or an older tag already on master never rolls back work', () => {
    for (const tip of [commit, newer]) {
        const { run, writes } = fixture({ tip })
        assert.equal(run().after, tip)
        assert.deepEqual(writes, [])
    }
})

test('manual checks never write, even if master is behind', () => {
    const { run, writes } = fixture()
    assert.equal(run(manual).after, base)
    assert.throws(() => run({ ...manual, ref: 'refs/heads/other' }))
    assert.deepEqual(writes, [])
})

test('reject other events, non-stable releases, mismatched tags and wrong repositories', () => {
    for (const change of [
        { repository: 'someone/zyra' }, { action: 'edited' }, { eventName: 'push' },
        { ref: 'refs/heads/master' }, { eventSha: newer },
        ...[{ id: -1 }, { draft: true }, { prerelease: true }, { published_at: null },
            { tag_name: 'v1.2.3-beta' }, { tag_name: 'latest' }, { target_commitish: newer }]
            .map(fields => ({ release: { ...stable, ...fields } }))
    ]) {
        const { run, writes } = fixture()
        assert.throws(() => run({ ...event, ...change }))
        assert.deepEqual(writes, [])
    }
})

test('check live release, tag, versions, ancestry and concurrent pushes before writing', () => {
    for (const options of [
        { live: { draft: true } }, { live: { prerelease: true } }, { live: { id: 41 } },
        { live: { tag_name: 'v1.2.2' } }, { live: { target_commitish: newer } },
        { type: 'tree' }, { mismatch: 'package.json' }, { mismatch: 'desktop/package.json' },
        { movedOn: 1 }, { movedOn: 2 }, { branch: 'main' }, { diverged: true },
        { badBase: newer }, { race: true }
    ]) {
        const { run, writes } = fixture(options)
        assert.throws(() => run())
        assert.deepEqual(writes, [])
    }
})

test('never force a rejected update or report success without live evidence', () => {
    for (const options of [{ block: true }, { after: base }, { movedOn: 3 }]) {
        const { run, writes } = fixture(options)
        assert.throws(() => run())
        assert.equal(writes.length, 1)
    }
    assert.equal(fixture({ after: newer }).run().after, newer)
})
