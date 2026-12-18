import { randomUUID, createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { config, fullSha } from './dispatch.mjs'

function save(file, value) {
    const temp = `${file}.${randomUUID()}.tmp`
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temp, file)
}

// A local process lock, released by the OS even on cancellation. No stale PID guessing.
export async function exclusive(key, work) {
    const name = `zyra-preview-${createHash('sha256').update(key).digest('hex').slice(0, 24)}`
    const address = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` :
        process.platform === 'linux' ? `\0${name}` : join(tmpdir(), name)
    const server = createServer(socket => socket.destroy())
    await new Promise((resolve, reject) => {
        server.once('error', err => reject(err.code === 'EADDRINUSE' ? new Error('Preview delivery already running. Use preview:status.') : err))
        server.listen(address, resolve)
    })
    try { return await work() } finally { server.close() }
}

export function receipt(home, sha) {
    if (!fullSha(sha)) throw new Error('Expected a full lowercase commit SHA.')
    const directory = join(home, sha)
    const file = join(directory, 'delivery.json')
    return {
        file,
        load() {
            let record
            try { record = JSON.parse(readFileSync(file, 'utf8')) } catch (e) {
                if (e.code === 'ENOENT') return null
                throw new Error('Unreadable Preview receipt. Inspect before continuing.')
            }
            const validId = id => Number.isSafeInteger(id) && id > 0
            if (record.schema !== 1 || record.sha !== sha || Object.entries(config).some(([k, v]) => record[k] !== v) ||
                !fullSha(record.workflowSha) || (record.pr != null && !validId(record.pr)) ||
                (record.runId != null && !validId(record.runId)) || (record.attempt != null && !validId(record.attempt)) ||
                (!record.runId && !record.requestId) || (record.requestId && !/^[a-zA-Z0-9][a-zA-Z0-9.:_-]{0,127}$/.test(record.requestId))) {
                throw new Error('Preview receipt identity mismatch. Inspect before continuing.')
            }
            return record
        },
        update(record, stage, fields = {}) {
            mkdirSync(directory, { recursive: true })
            const now = new Date().toISOString()
            if (stage !== record.stage) record.timeline.push({ stage, at: now })
            Object.assign(record, fields, { stage, updatedAt: now })
            save(file, record)
            if (record.runId && record.attempt) {
                save(join(directory, `${record.runId}-${record.attempt}.json`), record)
            }
        },
        folder(run) { return join(directory, `${run.id}-${run.run_attempt}`) }
    }
}
