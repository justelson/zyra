import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { config, createClient, matches } from './dispatch.mjs'
import { deliver, parse } from './ship.mjs'
import { exclusive, receipt } from './state.mjs'

const sha = 'a'.repeat(40), workflowSha = 'b'.repeat(40)
const repository = { full_name: config.helper }
const run = {
    id: 42, run_number: 17, run_attempt: 1, repository, head_repository: repository,
    head_sha: workflowSha, head_branch: config.ref, path: '.github/workflows/windows-preview.yml',
    display_title: `Preview ${sha} request:x`, event: 'workflow_dispatch', status: 'completed', conclusion: 'success',
    created_at: '2026-01-01T10:00:00Z', updated_at: '2026-01-01T10:12:30Z'
}
function setup(t) {
    const home = mkdtempSync(join(tmpdir(), 'preview-test-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const tree = { sha, branch: 'release/test', dirty: false }
    const state = { writes: 0, downloads: 0, installs: 0, tree, run: null, home, store: receipt(home, sha) }
    const client = {
        verifySource: () => {}, helperSha: () => workflowSha,
        find: (sha, token) => state.run && matches(state.run, sha, token) ? [state.run] : [],
        dispatch: record => {
            state.writes++
            assert.equal(state.store.load().requestId, record.requestId)
            state.run = { ...run, display_title: `Preview ${sha} request:${record.requestId}` }
            if (state.uncertain) throw new Error('response lost')
            return state.run.id
        },
        run: id => { assert.equal(id, state.run.id); return state.run },
        jobs: () => [{ name: 'build', status: state.run.conclusion, steps: [] }],
        artifacts: () => []
    }
    const deps = { home, current: () => ({ ...tree }), client, wait: async () => {},
        transfer: async ({ run, directory, provenanceOnly }) => {
            if (!provenanceOnly) assert.ok(directory.endsWith(`${run.id}-${run.run_attempt}`))
            state.downloads++
            if (state.interrupt) throw new Error('disconnect')
            return { installer: provenanceOnly ? null : join(directory, 'test.exe'),
                manifest: { version: '0.1.0-dev.17', installer: { sha256: 'test' }, source: { pr: null } } }
        },
        upgrade: async ({ inspectOnly, onStage }) => {
            if (!inspectOnly) { state.installs++; onStage('installing', { seconds: 1 }) }
            const installed = Boolean(state.installs || state.existing)
            return { installed, serverActive: installed && !state.busy }
        }
    }
    return Object.assign(state, { deps, client, go: (...args) => deliver(parse(args), deps) })
}

test('strict command surface and repo, SHA, helper and request validation', () => {
    for (const bad of ['status --install', 'ship --install --no-wait', 'resume --retry', 'ship --pr 0', 'ship --sha HEAD', 'status --offline --inspect', 'ship --force']) {
        assert.throws(() => parse(bad.split(' ')))
    }
    for (const wrong of [{ id: -1 }, { repository: {} }, { head_repository: {} }, { event: 'push' }, { head_branch: 'main' }, { path: 'other' }, { run_attempt: 0 }, { display_title: `Preview ${sha} request:xx` }]) {
        assert.equal(matches({ ...run, ...wrong }, sha, 'x'), false)
    }
    const calls = []
    const client = createClient((route, body) => {
        calls.push({ route, body })
        if (body) return { workflow_run_id: 42 }
        if (route.includes('pulls/')) return { state: 'open', head: { sha, repo: { full_name: 'other/fork' } } }
        if (route.includes('branches/')) return { commit: { sha: workflowSha } }
        return { total_count: 101, workflow_runs: route.endsWith('page=2') ? [run] : [] }
    })
    assert.throws(() => client.verifySource({ sha, pr: 1 }), /same-repository/)
    assert.throws(() => client.verifySource({ sha, branch: 'topic' }), /Push/)
    assert.equal(client.find(sha)[0].id, 42)
    assert.equal(client.dispatch({ sha, pr: 4, requestId: 'r' }), 42)
    assert.deepEqual(calls.at(-1), { route: `repos/${config.helper}/actions/workflows/windows-preview.yml/dispatches`,
        body: { ref: config.ref, inputs: { source_repository: config.source, source_sha: sha, source_pr: '4', request_id: 'r', target: 'windows-x64' } } })
})

test('dirty work, dry runs and status never dispatch, download or install', async t => {
    const f = setup(t)
    f.tree.dirty = true
    await assert.rejects(f.go('ship'), /Uncommitted/)
    assert.match((await f.go('ship', '--dry-run', '--install')).plan, /blocked/)
    await assert.rejects(f.go('resume'), /No matching/)
    assert.equal((await f.go('status')).stage, 'not-found')
    f.run = run
    assert.equal((await f.go('ship', '--sha', sha, '--dry-run')).plan, 'reuse')
    assert.equal((await f.go('status')).remote.hostedSeconds, 750)
    assert.equal(f.writes + f.downloads + f.installs, 0)
    assert.ok(!existsSync(f.store.file))
})

test('lost dispatch receipt reconciles the exact request without another POST', async t => {
    const f = setup(t)
    f.uncertain = true
    await assert.rejects(f.go('ship', '--install'), /unconfirmed/)
    const remote = f.run
    f.run = run
    await assert.rejects(f.go('ship'), /not yet visible/)
    f.run = remote
    assert.equal((await f.go('resume')).stage, 'verified')
    assert.equal(f.installs, 0)
    assert.equal(f.writes, 1)
    assert.equal(f.store.load().runId, run.id)
})

test('resumes interrupted downloads, re-verifies before install, distinguishes activation', async t => {
    const f = setup(t)
    f.interrupt = true
    await assert.rejects(f.go('ship', '--install'), /disconnect/)
    assert.equal(f.store.load().stage, 'verifying-download')
    f.interrupt = false
    f.busy = true
    assert.equal((await f.go('resume', '--install')).stage, 'activation-pending')
    f.busy = false
    assert.equal((await f.go('status', '--inspect')).inspection.serverActive, true)
    assert.equal(f.installs, 1)
    assert.equal((await f.go('resume', '--install')).stage, 'runtime-verified')
    assert.equal((await f.go('status', '--offline')).local.installation.serverActive, true)
    assert.equal(f.writes, 1)
})

test('interrupted installation is reconciled, never repeated blindly', async t => {
    const f = setup(t)
    f.run = run
    f.deps.upgrade = async ({ inspectOnly, onStage }) => {
        if (inspectOnly) return { installed: false, serverActive: false }
        f.installs++
        onStage('installing', {})
        throw new Error('disconnected')
    }
    await assert.rejects(f.go('ship', '--install'), /disconnected/)
    await assert.rejects(f.go('resume', '--install'), /unresolved/)
    assert.equal(f.installs, 1)
    assert.equal(f.store.load().stage, 'install-unconfirmed')
})

test('matching installed build only needs a small hosted receipt, no download or repeat install', async t => {
    const f = setup(t)
    f.run = run
    f.existing = true
    assert.equal((await f.go('ship', '--install')).stage, 'runtime-verified')
    assert.equal(f.writes + f.installs, 0)
    assert.equal(f.downloads, 1)
    f.busy = true
    assert.equal((await f.go('resume', '--install')).stage, 'activation-pending')
    assert.equal(f.installs, 0)
})

test('pinned attempt, workflow revision, source and installer checks fail closed', async t => {
    const f = setup(t)
    f.run = run
    await f.go('ship', '--no-wait')
    assert.equal(f.writes + f.downloads, 0)
    for (const change of [{ run_attempt: 2 }, { head_sha: sha }, { event: 'pull_request' }]) {
        f.run = { ...run, ...change }
        await assert.rejects(f.go('resume', '--install'), /changed|identity/)
    }
    f.run = run
    const transfer = f.deps.transfer
    f.deps.transfer = args => { f.tree.sha = workflowSha; return transfer(args) }
    await assert.rejects(f.go('resume', '--install'), /Checkout changed/)
    assert.equal(f.installs, 0)
    writeFileSync(f.store.file, '{')
    await assert.rejects(f.go('ship', '--sha', sha), /Unreadable/)
})

test('a failed check needs a separate terminal retry request', async t => {
    const f = setup(t)
    f.run = { ...run, conclusion: 'failure' }
    await assert.rejects(f.go('ship'), /failure/)
    await assert.rejects(f.go('resume'), /failure/)
    assert.equal(f.writes + f.downloads, 0)
    f.run = { ...run, status: 'queued', conclusion: null }
    await assert.rejects(f.go('ship', '--retry'), /terminal/)
    f.run = { ...run, conclusion: 'failure' }
    assert.equal((await f.go('ship', '--retry')).stage, 'verified')
    assert.equal(f.writes, 1)
})

test('a concurrent delivery cannot enter; a released lock can be reacquired', async () => {
    await exclusive('fixture', () => assert.rejects(exclusive('fixture', () => {}), /already running/))
    await exclusive('fixture', () => {})
})

test('watch resumes a queued run and never installs without a fresh flag', async t => {
    const f = setup(t)
    f.run = { ...run, status: 'queued', conclusion: null }
    assert.equal((await f.go('ship', '--no-wait')).stage, 'building')
    f.deps.wait = async () => { f.run = run }
    assert.equal((await f.go('resume')).stage, 'verified')
    assert.equal(f.writes + f.installs, 0)
})
