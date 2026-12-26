import assert from 'node:assert/strict'
import fs, { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { mapReleaseWork, runResourceStages, runtimeFileConcurrency } from './release/resource-work.mjs'
import { buildRuntimeManifest, RUNTIME_METADATA_FILES, RUNTIME_SOURCE_DIRECTORIES } from './release/runtime-contract.mjs'
import { copyRuntimeTree } from './release/runtime-source-copy.mjs'

const originalOrder = ['tui', 'extension', 'runtime', 'node', 'sidecar']
const stages = run => Object.fromEntries(originalOrder.map(name => [name, () => run(name)]))

test('only Windows Preview overlaps independent resources, with exactly two jobs at once', async () => {
    for (const [platform, distribution] of [['windows', 'preview'], ['windows', 'stable'], ['windows', undefined],
        ['macos', 'preview'], ['linux', 'preview']]) {
        let active = 0
        let peak = 0
        const seen = []
        const preview = platform === 'windows' && distribution === 'preview'
        await runResourceStages(platform, distribution, stages(async name => {
            seen.push(name)
            peak = Math.max(peak, ++active)
            await tick()
            active--
        }), () => {})
        assert.equal(active, 0)
        assert.equal(peak, preview ? 2 : 1)
        if (preview) {
            assert.deepEqual(seen.slice(0, 2), ['runtime', 'tui'])
            assert.deepEqual(seen.toSorted(), originalOrder.toSorted())
        } else assert.deepEqual(seen, originalOrder)
    }
    assert.equal(runtimeFileConcurrency('win32', 'preview'), 4)
    assert.equal(runtimeFileConcurrency('win32', 'stable'), 1)
    assert.equal(runtimeFileConcurrency('linux', 'preview'), 1)
})

test('failure stops queued work and drains started jobs before reporting the original error', async () => {
    const events = []
    const failure = new Error('runtime failed')
    const pending = runResourceStages('windows', 'preview', stages(async name => {
        events.push(name)
        if (name === 'runtime') throw failure
        await tick()
        events.push(name + ' finished')
        throw new Error('later error')
    }), () => {})
    await assert.rejects(pending, error => error === failure)
    assert.deepEqual(events, ['runtime', 'tui', 'tui finished'])
})

test('runtime work stays bounded and returns results in source order', async () => {
    let active = 0
    let peak = 0
    const inputs = Array.from({ length: 20 }, (_, index) => index)
    const result = await mapReleaseWork(inputs, 4, async index => {
        peak = Math.max(peak, ++active)
        if (index === 0) await tick()
        await tick()
        active--
        return String(index)
    })
    assert.equal(peak, 4)
    assert.deepEqual(result, inputs.map(String))
})

test('concurrent source staging preserves metadata, file contents and empty folders, and rejects links', async t => {
    const temp = await mkdtemp(path.join(tmpdir(), 'zyra-resource-preparation-'))
    t.after(() => rm(temp, { recursive: true, force: true }))
    const source = path.join(temp, 'source')
    const output = path.join(temp, 'output')
    await mkdir(output)
    const directories = [...RUNTIME_SOURCE_DIRECTORIES, 'themes']
    for (const directory of directories) await mkdir(path.join(source, directory), { recursive: true })
    await mkdir(path.join(source, 'src', 'nested', 'empty'), { recursive: true })
    for (const file of RUNTIME_METADATA_FILES) await writeFile(path.join(source, file), '{}')
    for (let index = 0; index < 9; index++) {
        await writeFile(path.join(source, 'src', 'nested', index + '.mjs'), String(index), { mode: 0o755 })
    }
    // Hold the first group at the copy boundary. A serial implementation
    // cannot release the barrier, even on a fast local filesystem.
    const copy = fs.copyFile
    const barrier = Promise.withResolvers()
    let active = 0, peak = 0
    const timeout = setTimeout(() => barrier.resolve(), 3000)
    const mock = t.mock.method(fs, 'copyFile', async (...args) => {
        peak = Math.max(peak, ++active)
        if (active === 4) barrier.resolve()
        try {
            await barrier.promise
            return await copy(...args)
        } finally {
            active--
        }
    })
    syncBuiltinESMExports()
    try {
        await copyRuntimeTree(source, output, 'src', 4)
    } finally {
        clearTimeout(timeout)
        mock.mock.restore()
        syncBuiltinESMExports()
    }
    assert.equal(peak, 4, 'the source copy obeys the requested parallelism')
    for (const entry of [...directories, ...RUNTIME_METADATA_FILES]) {
        if (entry !== 'src') await copyRuntimeTree(source, output, entry, 4)
    }
    const original = await buildRuntimeManifest(source, 1)
    assert.equal(original.sourceFiles.length, RUNTIME_METADATA_FILES.length + 9)
    assert.deepEqual(await buildRuntimeManifest(output, 4), original)
    assert.ok((await stat(path.join(output, 'src', 'nested', 'empty'))).isDirectory())
    const file = 'src/nested/5.mjs'
    assert.equal(await readFile(path.join(output, file), 'utf8'), '5')
    assert.equal((await stat(path.join(output, file))).mode, (await stat(path.join(source, file))).mode)
    await symlink(path.join(source, 'themes'), path.join(source, 'src', 'linked'), 'junction')
    await assert.rejects(copyRuntimeTree(source, output, 'src', 4), /symlinks are not supported/)
})
