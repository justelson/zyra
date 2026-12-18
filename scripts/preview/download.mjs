import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, rename, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { fileSize, matchesFile, previewArtifacts, validTransfer, verifyArchive } from './verify.mjs'

const chunkSize = 4 * 1024 * 1024
const workers = 6
class Retry extends Error {}
class NoRanges extends Error {}

async function githubToken() {
    try {
        const { stdout } = await promisify(execFile)('gh', ['auth', 'token', '--hostname', 'github.com'], { timeout: 15_000, windowsHide: true })
        if (stdout.trim()) return stdout.trim()
    } catch { /* Never surface subprocess output. */ }
    throw new Error('Preview download requires gh authenticated to github.com')
}

// Only GitHub sees Authorization. Never pass the Location to a subprocess,
// follow a second redirect, or surface raw HTTP errors (including their causes).
async function request(url, headers, signal) {
    try { return await fetch(url, { headers, redirect: 'manual', signal }) }
    catch { throw new Retry('Preview artifact connection failed or timed out') }
}

function httpFailure(status) {
    const ErrorType = status === 408 || status === 429 || status >= 500 ? Retry : Error
    return new ErrorType(`Preview artifact request failed (HTTP ${status})`)
}

async function locate(helper, id, token) {
    const response = await request(`https://api.github.com/repos/${helper}/actions/artifacts/${id}/zip`,
        { Authorization: `Bearer ${token}` }, AbortSignal.timeout(30_000))
    await response.body?.cancel().catch(() => {})
    if (response.status !== 302) throw httpFailure(response.status)
    const url = URL.parse(response.headers.get('location'))
    if (!url || url.protocol !== 'https:' || url.port || url.username || url.password
        || !['.blob.core.windows.net', '.actions.githubusercontent.com', '.githubusercontent.com'].some(suffix => url.hostname.endsWith(suffix))) {
        throw new Error('Unexpected GitHub artifact redirect')
    }
    return url
}

async function save(response, output, expected, progress) {
    async function* checkedBytes() {
        let received = 0
        try {
            for await (const block of response.body) {
                received += block.length
                if (received > expected) throw new Error()
                yield block
                progress(received)
            }
        } catch { throw new Retry('Preview artifact transfer interrupted or oversized') }
        if (received !== expected) throw new Retry('Truncated Preview artifact transfer')
    }
    await pipeline(checkedBytes(), createWriteStream(output, { flags: 'wx' }))
}

function downloader(helper, artifact, token, pause) {
    // Share each short-lived redirect across workers; invalidate only the
    // generation that failed so simultaneous 403s cause just one refresh.
    let location
    const total = artifact.size_in_bytes
    return async (output, range, progress, signal) => {
        for (let attempt = 0; ; attempt++) {
            signal?.throwIfAborted()
            const current = location ??= locate(helper, artifact.id, token)
            let response
            try {
                const url = await current
                const headers = { 'Accept-Encoding': 'identity' }
                if (range) headers.Range = `bytes=${range.start}-${range.end}`
                const timeout = AbortSignal.timeout(range ? 90_000 : 900_000)
                response = await request(url, headers, signal ? AbortSignal.any([timeout, signal]) : timeout)
                const { status } = response
                if (status === 401 || status === 403) throw new Retry('GitHub artifact link expired or denied')
                if (range && (status === 200 || status === 416)) throw new NoRanges()
                if (status !== (range ? 206 : 200)) throw httpFailure(status)
                const length = range?.length ?? total
                const contentLength = response.headers.get('content-length')
                if (range && response.headers.get('content-range') !== `bytes ${range.start}-${range.end}/${total}`
                    || contentLength !== null && contentLength !== String(length)
                    || (response.headers.get('content-encoding') ?? 'identity') !== 'identity') {
                    throw new Error('Invalid Preview artifact response length, encoding or Content-Range')
                }
                await save(response, output, length, progress)
                return
            } catch (error) {
                if (!(error instanceof Retry) || attempt >= 3 || signal?.aborted) throw error
                if (current === location && (!response || [401, 403].includes(response.status) || attempt === 1)) location = null
                await rm(output, { force: true })
            } finally {
                await response?.body?.cancel().catch(() => {})
            }
            await pause(500 * 2 ** attempt)
        }
    }
}

async function parallel(parts, output, download, progress) {
    let done = 0
    const pending = []
    for (const part of parts) {
        if (await fileSize(part.file) === part.length) done += part.length
        else pending.push(part)
    }
    progress(done)
    const controller = new AbortController()
    async function worker() {
        while (!controller.signal.aborted && pending.length) {
            const part = pending.shift()
            const temp = `${output}.${part.start}`
            try {
                await download(temp, part, () => {}, controller.signal)
                await rename(temp, part.file)
                progress(done += part.length)
            } catch (error) {
                controller.abort(error)
                await rm(temp, { force: true })
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(workers, pending.length) }, worker))
    controller.signal.throwIfAborted()
    async function* merge() {
        for (const part of parts) yield* createReadStream(part.file)
    }
    await pipeline(merge(), createWriteStream(output, { flags: 'wx' }))
}

// The caller selects this artifact from the run's REST metadata. Chunks are
// atomically completed and scoped to ID + digest. Only a whole-file GitHub
// digest match promotes a ZIP; resumes and cache hits get the same check.
export async function transferZip({ directory, helper, artifact, kind, onProgress }, token = githubToken, pause = sleep) {
    if (!validTransfer(helper, artifact)) throw new Error('Invalid GitHub artifact metadata')
    const { id, size_in_bytes: total, digest } = artifact
    const hash = digest.slice(7)
    const zip = path.join(directory, `${id}.zip`)
    let last = -Infinity
    const progress = done => {
        if (done !== total && done >= last && done - last < chunkSize) return
        last = done
        onProgress({ kind, done, total })
    }
    if (await fileSize(zip) !== null) {
        if (!await matchesFile(zip, total, hash)) throw new Error(`Cached ${id}.zip failed GitHub size or SHA-256 verification`)
        progress(total)
        return zip
    }
    const download = downloader(helper, artifact, await token(), pause)
    const parts = []
    if (total > chunkSize) {
        for (let start = 0; start < total; start += chunkSize) {
            const length = Math.min(chunkSize, total - start)
            parts.push({ start, end: start + length - 1, length, file: path.join(directory, `.${id}-${hash}-${start}.part`) })
        }
    }
    const output = `${zip}.${randomUUID()}.tmp`
    const clearParts = () => Promise.all(parts.map(part => rm(part.file, { force: true })))
    try {
        if (parts.length) {
            try { await parallel(parts, output, download, progress) }
            catch (error) {
                if (!(error instanceof NoRanges)) throw error
                await download(output, null, progress)
            }
        } else await download(output, null, progress)
        if (!await matchesFile(output, total, hash)) {
            await clearParts()
            throw new Error(`Downloaded ${id}.zip failed GitHub size or SHA-256 verification`)
        }
        await rename(output, zip)
        await clearParts()
        return zip
    } finally {
        await rm(output, { force: true })
    }
}

export async function downloadPreview({ directory, helper, artifacts, run, source, sha, onProgress = () => {}, provenanceOnly = false, previousArtifacts = [] }) {
    const { provenance, windows, requestId } = previewArtifacts({ helper, source, sha, run, artifacts, provenanceOnly })
    if (!path.isAbsolute(directory)) throw new Error('Expected an absolute Preview download directory')
    await mkdir(directory, { recursive: true })
    if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a regular Preview directory')
    const identity = { helper, source, sha, run, requestId, provenanceOnly }
    const transfer = (kind, artifact) => transferZip({ directory, helper, artifact, kind, onProgress })
    const reference = await verifyArchive(await transfer('provenance', provenance), directory, identity)
    if (!windows) return { manifest: reference.manifest, installer: null }
    const expected = reference.manifest.installer
    const zip = path.join(directory, `${windows.id}.zip`)
    const cached = await fileSize(zip) !== null
    const verifiedBefore = [windows, provenance].every(item => previousArtifacts.some(old =>
        old.id === item.id && old.name === item.name && old.digest === item.digest))
    const executable = path.join(directory, expected.name)
    // A receipt alone never authorizes an executable: recheck both remote artifact
    // digests, the independent provenance ZIP and the actual bytes on every reuse.
    if (!cached && verifiedBefore && await matchesFile(executable, expected.size, expected.sha256)) {
        await verifyArchive(path.join(directory, `${provenance.id}.zip`), directory, { ...identity, provenanceOnly: true })
        return { manifest: reference.manifest, installer: executable }
    }
    const disk = await statfs(directory)
    const required = (cached ? expected.size : windows.size_in_bytes + Math.max(windows.size_in_bytes, expected.size)) + 128 * 1024 ** 2
    if (disk.bavail * disk.bsize < required) throw new Error(`Free at least ${Math.ceil(required / 1024 ** 2)} MiB on the download volume, then resume.`)
    const { manifest, installer } = await verifyArchive(await transfer('windows', windows), directory, identity, reference)
    // Discard only a newly fetched, fully verified redundant transfer. Preserve
    // existing archives and interrupted parts for recovery.
    if (!cached) await rm(zip, { force: true })
    return { manifest, installer }
}
