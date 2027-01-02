import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleMemoryGetOverview, handleMemoryGetJobStatus, handleMemoryGetModelPreference, handleMemorySetModelPreference, handleMemoryGetPolicy, handleMemorySetPolicy, handleMemoryClearSavedMemory } from '../src/main/ipc/handlers/memory-handlers'
const root = await mkdtemp(join(tmpdir(), 'zyra-memory-overview-'))
const previous = process.env.ZYRA_DATA_ROOT
try {
    process.env.ZYRA_DATA_ROOT = root
    const memory = join(root, '.zyra', 'memory')
    await mkdir(memory, { recursive: true })
    await writeFile(join(memory, 'memory_summary.md'), 'Fixture durable memory')
    await writeFile(join(memory, 'notes.md'), 'Fixture notes')
    const result = await handleMemoryGetOverview()
    assert.equal(result.success, true)
    if (!result.success) throw new Error(result.error)
    assert.equal(result.overview.rootPath, root)
    assert.equal(result.overview.memoryDirectory, memory)
    assert.equal(result.overview.memoryLayers[0].id, 'memory_summary')
    assert.equal(result.overview.memoryLayers[0].content, 'Fixture durable memory')
    const defaultModelPreference = await handleMemoryGetModelPreference()
    assert.ok(defaultModelPreference.success && defaultModelPreference.preference === 'auto')
    const savedModelPreference = await handleMemorySetModelPreference('openai/gpt-5.6-luna')
    assert.ok(savedModelPreference.success && savedModelPreference.preference === 'openai/gpt-5.6-luna')
    const persistedModelPreference = await handleMemoryGetModelPreference()
    assert.ok(persistedModelPreference.success && persistedModelPreference.preference === 'openai/gpt-5.6-luna')
    const invalidModelPreference = await handleMemorySetModelPreference('openai/ bad model')
    assert.equal(invalidModelPreference.success, false)
    const defaults = { allowToolChats: false, minRemainingPercent: 25, consolidationModel: 'auto' }
    assert.deepEqual(await handleMemoryGetPolicy(), { success: true, policy: defaults })
    assert.equal((await handleMemorySetPolicy({ dataRoot: root, allowToolChats: true })).success, false)
    assert.equal((await handleMemorySetPolicy({ minRemainingPercent: '0' })).success, false)
    const policy = { allowToolChats: true, minRemainingPercent: 0, consolidationModel: 'anthropic/sonnet' }
    assert.deepEqual(await handleMemorySetPolicy(policy), { success: true, policy })
    for (const invalid of [true, undefined, 'delete', { confirmation: 'delete-saved-memory', root }]) {
        assert.equal((await handleMemoryClearSavedMemory(invalid)).success, false)
    }
    process.env.ZYRA_DATA_ROOT = join(root, 'another-host')
    assert.deepEqual(await handleMemoryGetPolicy(), { success: true, policy: defaults })
    assert.deepEqual(await handleMemoryGetModelPreference(), { success: true, preference: 'auto' })
    const other = await handleMemoryGetOverview()
    assert.ok(other.success && !other.overview.memoryLayers.length)
    await mkdir(join(root, 'another-host', '.zyra'), { recursive: true })
    await symlink(memory, join(root, 'another-host', '.zyra', 'memory'), 'junction')
    assert.equal((await handleMemoryGetOverview()).success, false, 'Do not inspect another host through a linked memory directory')
    process.env.ZYRA_DATA_ROOT = root
    assert.deepEqual(await handleMemoryGetPolicy(), { success: true, policy })
    const intact = await handleMemoryGetOverview()
    assert.ok(intact.success && intact.overview.memoryLayers.length === 2)
    const statusDirectory = join(root, 'assistant', 'agent-server')
    await mkdir(statusDirectory, { recursive: true })
    const file = join(statusDirectory, 'memory-jobs.json')
    await writeFile(file, JSON.stringify({ phase: 'running', queued: 2, pid: process.pid, lastSuccessAt: 12345, lastError: 'private diagnostic' }))
    const status = handleMemoryGetJobStatus(root)
    assert.ok(status.success)
    if (!status.success) throw new Error(status.error)
    assert.equal(status.status.phase, 'running'); assert.equal(status.status.lastSuccessAt, 12345)
    assert.ok(!JSON.stringify(status).includes('private diagnostic'))
    await writeFile(file, JSON.stringify({ phase: 'low_quota', queued: 1, pid: process.pid }))
    const paused = handleMemoryGetJobStatus(root)
    assert.ok(paused.success && paused.status.phase === 'low_quota' && paused.status.queued === 1)
    await writeFile(file, JSON.stringify({ phase: 'running', queued: 2, pid: 2147483646, lastSuccessAt: 12345 }))
    const stopped = handleMemoryGetJobStatus(root)
    assert.ok(stopped.success && stopped.status.phase === 'offline' && stopped.status.queued === 0 && stopped.status.lastSuccessAt === 12345)
    console.log('Memory Settings reads the server data root and persists the shared model preference: ok')
} finally {
    if (previous === undefined) delete process.env.ZYRA_DATA_ROOT
    else process.env.ZYRA_DATA_ROOT = previous
    await rm(root, { recursive: true, force: true })
}
