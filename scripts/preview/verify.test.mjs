import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { downloadPreview } from './download.mjs'
import { previewArtifacts, verifyManifest } from './verify.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const helper = 'example/builds', source = 'example/app', sha = 'e'.repeat(40)
const run = { id: 123, run_attempt: 2, run_number: 9, head_sha: 'c'.repeat(40), status: 'completed', conclusion: 'success',
    path: '.github/workflows/windows-preview.yml', event: 'workflow_dispatch', display_title: `Preview ${sha} request:ticket:1`,
    repository: { full_name: helper, id: 7 } }
const identity = { helper, source, sha, run, requestId: 'ticket:1' }
const payload = 'fixture'
const manifest = {
    schemaVersion: 1, distribution: 'preview', channel: 'dev', target: 'windows-x64', signed: false, version: '1.2.3-dev.9',
    source: { repository: source, sha, version: '1.2.3-beta.7', pr: '8' },
    build: { repository: helper, workflowSha: run.head_sha, requestId: identity.requestId, runId: '123', runNumber: '9', runAttempt: '2' },
    installer: { name: 'Zyra-Preview-1.2.3-dev.9-Windows-x64.exe', size: payload.length, sha256: sha256(payload) },
    profile: 'Zyra Preview', automaticUpdates: false
}
const meta = JSON.stringify(manifest)
const sums = text => `${manifest.installer.sha256}  ${manifest.installer.name}\n${sha256(text)}  preview.json\n`
const metadata = [['preview.json', meta], ['SHA256SUMS', sums(meta)]]
const executable = [manifest.installer.name, payload]

function artifact(id, kind, bytes) {
    return { id, name: `zyra-preview-${kind}-123-2`, size_in_bytes: bytes.length, digest: `sha256:${sha256(bytes)}`, expired: false,
        workflow_run: { id: run.id, head_sha: run.head_sha, repository_id: 7 } }
}

async function fixture(t, windows = [...metadata, executable], provenance = metadata) {
    const directory = await mkdtemp(path.join(tmpdir(), 'preview-test-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    async function seed(id, kind, entries) {
        const file = path.join(directory, `${id}.zip`)
        execFileSync('python', ['-I', '-c', `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'x') as z:
    for name, data, *mode in json.load(sys.stdin):
        info = zipfile.ZipInfo(name)
        if mode: info.external_attr = mode[0] << 16
        z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)
`, file], { input: JSON.stringify(entries), stdio: ['pipe', 'ignore', 'pipe'] })
        return artifact(id, kind, await readFile(file))
    }
    return { ...identity, directory, artifacts: [await seed(1, 'provenance', provenance), await seed(2, 'windows', windows)] }
}

test('requires exact successful run, attempt, workflow and separate live GitHub digests', () => {
    const a = artifact(1, 'provenance', meta), b = artifact(2, 'windows', payload)
    const select = (artifacts, changes = {}) => previewArtifacts({ ...identity, artifacts, run: { ...run, ...changes } })
    assert.equal(select([a, b]).requestId, identity.requestId)
    assert.equal(select([a, b], { display_title: `Preview ${sha}` }).requestId, null)
    for (const change of [{ run_attempt: 1 }, { run_number: 65536 }, { id: 124 }, { status: 'queued' }, { conclusion: 'failure' },
        { display_title: `Preview ${sha} request:bad!` }, { path: 'different' }, { event: 'push' }, { head_sha: sha }]) {
        assert.throws(() => select([a, b], change))
    }
    for (const change of [{ digest: null }, { digest: 'sha256:123' }, { expired: true }, { size_in_bytes: 0 }, { id: 1 },
        { workflow_run: null }, { workflow_run: { ...b.workflow_run, repository_id: 1 } }]) {
        assert.throws(() => select([a, { ...b, ...change }]))
    }
    for (const items of [[b], [a], [a, a, b]]) assert.throws(() => select(items))
})

test('manifest and both checksum lines are bound to the exact build and payload', () => {
    for (const [key, value] of Object.entries({ schemaVersion: 2, signed: true, profile: 'Stable', automaticUpdates: true, channel: 'stable',
        distribution: 'release', target: 'windows-arm64', version: '1.2.3-dev.8', 'source.sha': run.head_sha, 'source.repository': helper,
        'source.pr': 8, 'source.version': '1.2.4', 'build.repository': source, 'build.runId': '999', 'build.runNumber': 9,
        'build.runAttempt': '1', 'build.workflowSha': sha, 'build.requestId': null, 'installer.name': '../bad.exe',
        'installer.sha256': '0', 'installer.size': 0 })) {
        const changed = structuredClone(manifest)
        const [first, second] = key.split('.')
        if (second) changed[first][second] = value
        else changed[first] = value
        const text = JSON.stringify(changed)
        assert.throws(() => verifyManifest(Buffer.from(text), Buffer.from(sums(text)), identity), undefined, key)
    }
    for (const bad of [sums(meta) + 'extra\n', sums(meta).slice(1), sums(meta + ' ')]) {
        assert.throws(() => verifyManifest(Buffer.from(meta), Buffer.from(bad), identity), /SHA256SUMS/)
    }
})

test('cached raw ZIPs verify on each call, provenance-only never extracts the installer', async t => {
    const options = await fixture(t)
    assert.deepEqual(await downloadPreview({ ...options, provenanceOnly: true }), { manifest, installer: null })
    assert.deepEqual((await readdir(options.directory)).sort(), ['1.zip', '2.zip', 'SHA256SUMS', 'preview.json'])
    const installer = path.join(options.directory, manifest.installer.name)
    assert.deepEqual(await downloadPreview(options), { manifest, installer })
    assert.equal(await readFile(installer, 'utf8'), payload)
    await writeFile(installer, 'corrupt')
    await assert.rejects(downloadPreview(options), /Existing Preview/)
    await writeFile(path.join(options.directory, '1.zip'), 'corrupt')
    await assert.rejects(downloadPreview(options), /GitHub size or SHA-256/)
})

test('resume can reverify the exact extracted payload without keeping a second installer-sized ZIP', async t => {
    const options = await fixture(t)
    const first = await downloadPreview(options)
    await rm(path.join(options.directory, '2.zip'))
    const repeated = await downloadPreview({ ...options, previousArtifacts: options.artifacts })
    assert.deepEqual(repeated, first)
    assert.equal(await readFile(repeated.installer, 'utf8'), payload)
})

test('never publish a mixed, damaged or unsafe installer ZIP', async t => {
    const changed = meta + '\n'
    for (const entries of [
        [['preview.json', changed], ['SHA256SUMS', sums(changed)], executable],
        [...metadata, [executable[0], 'corrupt']], [...metadata, [executable[0], 'short']],
        [...metadata, [...executable, 0o120777]], [...metadata, executable, ['../escape', 'bad']],
        [...metadata, executable, executable], [...metadata, ['folder/setup.exe', payload]]
    ]) {
        const options = await fixture(t, entries)
        await assert.rejects(downloadPreview(options), /differs from separate|installer size or SHA-256|invalid Preview ZIP/)
        assert.deepEqual((await readdir(options.directory)).sort(), ['1.zip', '2.zip'])
    }
})
