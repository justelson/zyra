import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { getAgentServerPaths } from '../../src/agent-server/paths.mjs'
import { RUNTIME_ACTIVATION_VERSION } from '../../src/agent-server/runtime-revision.mjs'
import { createDeploymentReport } from '../runtime-deployment.mjs'
import { readDesktop, updatePreview } from './install.mjs'

const target = { version: '1.2.3-dev.10', sourceSha: 'a'.repeat(40), sourceRepository: 'example/project', runId: '1234' }
const previous = { ...target, version: '1.2.3-dev.9', runId: '1233' }
const contents = 'inert fixture'
const manifest = {
    schemaVersion: 1, distribution: 'preview', channel: 'dev', target: 'windows-x64', profile: 'Zyra Preview', automaticUpdates: false,
    version: target.version, source: { sha: target.sourceSha, repository: target.sourceRepository }, build: { runId: target.runId, runNumber: '10' },
    installer: { name: `Zyra-Preview-${target.version}-Windows-x64.exe`, size: contents.length, sha256: createHash('sha256').update(contents).digest('hex') }
}

async function temporary(t) {
    const directory = await mkdtemp(path.join(await realpath(tmpdir()), 'preview-test-'))
    t.after(() => rm(directory, { force: true, recursive: true }))
    return directory
}

test('reads main-process identity in an actual ASAR, invalidates cached headers and rejects mixed files', async t => {
    const directory = await temporary(t)
    const { createPackage } = createRequire(new URL('../../desktop/package.json', import.meta.url))('@electron/asar')
    const file = async (name, data = contents) => {
        const full = path.join(directory, name)
        await mkdir(path.dirname(full), { recursive: true })
        await writeFile(full, typeof data === 'string' ? data : JSON.stringify(data))
    }
    await file('Zyra Preview.exe')
    await file('Uninstall Zyra Preview.exe')
    await file('resources/zyra-runtime/src/agent-server/update-maintenance.mjs')
    const pack = async ({ version, sourceSha, sourceRepository, runId }, distribution = 'preview') => {
        await file('resources/zyra-runtime/zyra-runtime-manifest.json', { version })
        await file('resources/zyra-tui/manifest.json', { version, sourceSha, channel: 'preview' })
        await file('source/package.json', { name: 'zyra-desktop', version, main: './out/main/index.js' })
        await file('source/out/main/index.js', `var define_ZYRA_BUILD_METADATA_default = { distribution: "${distribution}", sourceSha: "${sourceSha}", sourceRepository: "${sourceRepository}", runId: "${runId}" }; throw Error('must never execute')`)
        await createPackage(path.join(directory, 'source'), path.join(directory, 'resources', 'app.asar'))
    }
    await pack(previous)
    assert.deepEqual(await readDesktop(directory, previous.version), previous)
    await pack(target)
    assert.deepEqual(await readDesktop(directory, target.version), target)
    await assert.rejects(readDesktop(directory, previous.version))
    await file('resources/zyra-tui/manifest.json', { channel: 'preview', version: target.version, sourceSha: 'b'.repeat(40) })
    await assert.rejects(readDesktop(directory, target.version))
    await pack(target, 'stable')
    await assert.rejects(readDesktop(directory, target.version))
})

async function fixture(t) {
    const directory = await temporary(t)
    const installer = path.join(directory, manifest.installer.name)
    await writeFile(installer, contents)
    const options = { stateDirectory: directory, channel: 'desktop' }
    const { namespaceId } = getAgentServerPaths(options)
    const revision = 'b'.repeat(64)
    const activity = { activeTurns: 0, backgroundChats: 0, attention: 0, requests: 0, workspaceRequests: 0, externalTools: 0 }
    const status = { activationVersion: RUNTIME_ACTIVATION_VERSION, runtimeRevision: revision, activity,
        instance: { channel: options.channel, namespaceId, instanceId: randomUUID(), runtimeRevision: revision } }
    const now = Date.now()
    const report = (observation = status, age = 0) => createDeploymentReport({ desiredRevision: revision, channel: options.channel,
        expectedNamespaceId: namespaceId, now: new Date(now).toISOString(), observation: {
            confirmed: true, observedAt: new Date(now - age).toISOString(), status: observation
        } })
    const events = []
    const io = { options, desktop: async () => events.includes('launch') ? target : previous, status: async () => status,
        inspect: async () => report(), space: async () => 5 * 1024 ** 3, wait: async () => {},
        launch: async file => { assert.equal(file, installer); events.push('launch'); return 0 } }
    const run = overrides => updatePreview({ manifest, installer, onStage: (stage, details) => {
        assert.doesNotThrow(() => JSON.stringify(details)); events.push(stage)
    }, ...overrides }, io)
    return { io, run, events, status, report, installer }
}

test('manifest-only inspection and exact build reuse never launch or record stages; stale observations cannot prove readiness', async t => {
    const { run, io, events, report, status } = await fixture(t)
    const inspect = () => run({ installer: undefined, inspectOnly: true })
    assert.equal((await inspect()).installed, false)
    io.desktop = async () => target
    assert.equal((await inspect()).serverActive, true)
    io.inspect = async () => report(status, 6000)
    assert.equal((await run()).serverActive, false)
    io.inspect = async () => { throw Error('private diagnostic') }
    const result = await inspect()
    assert.equal(result.installed, true)
    assert.equal(result.serverActive, false)
    assert.doesNotMatch(JSON.stringify(result), /private diagnostic/)
    assert.deepEqual(events, [])
})

test('rejects unsafe installer, Stable, downgrade, identity conflict, insufficient space and unknown installation', async t => {
    const { run, io, installer, events } = await fixture(t)
    await assert.rejects(run({ installer: path.basename(installer) }), /verified/)
    await assert.rejects(run({ manifest: { ...manifest, distribution: 'stable' } }), /metadata/)
    io.space = async () => Math.floor(2.3 * 1024 ** 3)
    assert.match((await run()).reason, /space/)
    await writeFile(installer, 'other fixture')
    await assert.rejects(run(), /verified/)
    for (const desktop of [{ ...target, runId: '1235' }, { ...target, sourceSha: 'c'.repeat(40) }, { ...target, version: '1.2.3-dev.11' }, null]) {
        io.desktop = async () => desktop
        assert.equal((await run()).installed, false)
    }
    assert.deepEqual(events, [])
})

test('all six workload counters, unknown fields, missing activity, changed instance or disconnected runtime block launch', async t => {
    const { run, io, events, status } = await fixture(t)
    for (const key of Object.keys(status.activity)) {
        io.status = async () => ({ ...status, activity: { ...status.activity, [key]: 1 } })
        assert.match((await run()).reason, /busy/)
    }
    for (const activity of [null, {}, { ...status.activity, requests: -1 }, { ...status.activity, other: 0 }]) {
        io.status = async () => ({ ...status, activity })
        assert.match((await run()).reason, /unknown/)
    }
    io.status = async () => ({ ...status, instance: { ...status.instance, instanceId: randomUUID() } })
    assert.match((await run()).reason, /unknown/)
    io.inspect = async () => null
    assert.match((await run()).reason, /unverified/)
    assert.deepEqual(events, [])
})

test('an external upgrade during preflight prevents a stale launch', async t => {
    const { run, io, events } = await fixture(t)
    let reads = 0
    io.desktop = async () => ++reads === 1 ? previous : target
    assert.match((await run()).reason, /changed/)
    assert.deepEqual(events, [])
})

test('durably stages before launch; aborts on failed persistence and reports installer failure', async t => {
    const { run, io, events } = await fixture(t)
    await assert.rejects(run({ onStage() { throw Error('write failed') } }), /write failed/)
    assert.deepEqual(events, [])
    io.launch = async () => 1
    const failure = await run()
    assert.equal(failure.installed, false)
    assert.equal(failure.setup.exitCode, 1)
    assert.deepEqual(events, ['installing', 'installer-exited'])
})

test('requires exact source, repository, version and run after exit 0', async t => {
    for (const conflict of [previous, { ...target, runId: '999' }, { ...target, sourceSha: 'c'.repeat(40) }, { ...target, sourceRepository: 'other/project' }]) {
        const { run, io, events } = await fixture(t)
        io.desktop = async () => events.includes('launch') ? conflict : previous
        const result = await run()
        assert.equal(result.installed, false)
        assert.equal(result.serverActive, false)
        assert.deepEqual(events, ['installing', 'launch', 'installer-exited'])
    }
})

test('a fresh post-install runtime observation is required separately; delayed readiness is rechecked', async t => {
    for (const ready of [false, true]) {
        const { run, io, events, report } = await fixture(t)
        let calls = 0
        io.inspect = async () => ++calls === 1 || (calls > 2 && ready) ? report() : report(null)
        const result = await run()
        assert.equal(result.installed, true)
        assert.equal(result.serverActive, ready)
        assert.ok(calls >= 3)
        assert.deepEqual(events, ['installing', 'launch', 'installer-exited', 'app-installed'])
    }
})
