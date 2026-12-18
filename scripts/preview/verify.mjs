import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { link, lstat, mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'

const maxBytes = 600_000_000
const repository = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/(?!\.{1,2}$)[a-zA-Z0-9_.-]{1,100}$/
const commit = /^[a-f0-9]{40}$/
const positive = value => Number.isSafeInteger(value) && value > 0
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export function validTransfer(helper, item, limit = maxBytes) {
    return typeof helper === 'string' && repository.test(helper) && positive(item.id)
        && positive(item.size_in_bytes) && item.size_in_bytes <= limit
        && typeof item.digest === 'string' && /^sha256:[a-f0-9]{64}$/.test(item.digest)
}

export function previewArtifacts({ helper, source, sha, run, artifacts, provenanceOnly }) {
    if (typeof helper !== 'string' || !repository.test(helper) || typeof source !== 'string' || !repository.test(source)
        || helper.toLowerCase() === source.toLowerCase() || typeof sha !== 'string' || !commit.test(sha)) {
        throw new Error('Expected distinct helper/source repositories and exact source SHA')
    }
    if (!positive(run.id) || !positive(run.run_attempt) || !positive(run.run_number) || run.run_number > 65535
        || typeof run.head_sha !== 'string' || !commit.test(run.head_sha)
        || run.repository?.full_name !== helper || !positive(run.repository.id)
        || (run.head_repository && run.head_repository.full_name !== helper)
        || run.path !== '.github/workflows/windows-preview.yml' || run.event !== 'workflow_dispatch'
        || run.status !== 'completed' || run.conclusion !== 'success') {
        throw new Error('Expected a successful Windows Preview workflow run in the helper repository')
    }
    const title = /^Preview ([a-f0-9]{40})(?: request:([A-Za-z0-9][A-Za-z0-9._:-]{0,127}))?$/.exec(run.display_title)
    if (title?.[1] !== sha) throw new Error('Unexpected Preview run title or source SHA')
    function select(kind, limit) {
        const name = `zyra-preview-${kind}-${run.id}-${run.run_attempt}`
        const matches = artifacts.filter(item => item.name === name)
        const [item] = matches
        if (matches.length !== 1 || item.expired !== false || !validTransfer(helper, item, limit)
            || item.workflow_run?.id !== run.id || item.workflow_run.head_sha !== run.head_sha
            || item.workflow_run.repository_id !== run.repository.id) {
            throw new Error(`Expected one non-expired ${name} artifact with matching workflow, size and GitHub SHA-256 digest`)
        }
        return item
    }
    const provenance = select('provenance', 1024 * 1024)
    const windows = provenanceOnly ? null : select('windows', maxBytes)
    if (windows?.id === provenance.id) throw new Error('Separate provenance and installer artifacts required')
    return { provenance, windows, requestId: title[2] ?? null }
}

// Match the producer in desktop/scripts/release/build-preview.mjs, including
// nullable fields, string run identifiers and both lines of the checksum file.
export function verifyManifest(meta, sums, { helper, source, sha, run, requestId }) {
    const manifest = JSON.parse(meta.toString('utf8'))
    const sourceVersion = manifest?.source?.version
    const core = typeof sourceVersion === 'string' && /^(\d+\.\d+\.\d+)(?:-(?:alpha|beta|dev)\.\d+)?$/.exec(sourceVersion)?.[1]
    const pr = manifest?.source?.pr
    const size = manifest?.installer?.size, digest = manifest?.installer?.sha256
    if (!core || sourceVersion.length > 100 || (pr !== null && !(typeof pr === 'string' && /^[1-9]\d*$/.test(pr)))
        || !positive(size) || size > maxBytes || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
        throw new Error('Invalid source or installer metadata')
    }
    const version = `${core}-dev.${run.run_number}`
    const name = `Zyra-Preview-${version}-Windows-x64.exe`
    const expected = {
        schemaVersion: 1, distribution: 'preview', channel: 'dev', target: 'windows-x64', signed: false, version,
        source: { repository: source, sha, version: sourceVersion, pr },
        build: { repository: helper, workflowSha: run.head_sha, requestId, runId: String(run.id),
            runNumber: String(run.run_number), runAttempt: String(run.run_attempt) },
        installer: { name, size, sha256: digest }, profile: 'Zyra Preview', automaticUpdates: false
    }
    if (!isDeepStrictEqual(manifest, expected)) throw new Error('Preview manifest identity mismatch')
    if (!sums.equals(Buffer.from(`${digest}  ${name}\n${sha256(meta)}  preview.json\n`))) throw new Error('Invalid Preview SHA256SUMS')
    return manifest
}

export async function fileSize(file) {
    const info = await lstat(file).catch(error => {
        if (error.code !== 'ENOENT') throw error
    })
    if (!info) return null
    if (!info.isFile()) throw new Error('Refusing non-regular Preview file')
    return info.size
}

export async function matchesFile(file, size, digest) {
    if (await fileSize(file) !== size) return false
    const hash = createHash('sha256')
    for await (const block of createReadStream(file)) hash.update(block)
    return hash.digest('hex') === digest
}

async function publish(staged, destination, size, digest) {
    // Exclusive publication; a repeated verification never overwrites another file.
    try { await link(staged, destination) }
    catch (error) {
        if (error.code !== 'EEXIST') throw error
        if (!await matchesFile(destination, size, digest)) throw new Error('Existing Preview file differs from verified artifact')
    }
}

export async function verifyArchive(zip, directory, identity, reference = null) {
    const staging = await mkdtemp(path.join(directory, '.verify-'))
    try {
        const script = fileURLToPath(new URL('./extract.py', import.meta.url))
        const args = ['-I', script, zip, staging]
        if (reference) {
            const { name, size } = reference.manifest.installer
            args.push(name, String(size))
        }
        try { await promisify(execFile)('python', args, { timeout: 120_000, windowsHide: true }) }
        catch (error) {
            if (error.code === 'ENOENT') throw new Error('Preview ZIP verification requires Python 3.8+ on PATH as python')
            throw new Error('Unsafe or invalid Preview ZIP, or Python extraction failed')
        }
        const metaFile = path.join(staging, 'preview.json'), sumsFile = path.join(staging, 'SHA256SUMS')
        const meta = await readFile(metaFile), sums = await readFile(sumsFile)
        if (reference && (!reference.meta.equals(meta) || !reference.sums.equals(sums))) {
            throw new Error('Installer ZIP differs from separate provenance')
        }
        const manifest = verifyManifest(meta, sums, identity)
        const payload = path.join(staging, 'payload')
        const { name, size, sha256: digest } = manifest.installer
        if (reference && !await matchesFile(payload, size, digest)) throw new Error('Preview installer size or SHA-256 mismatch')
        const installer = reference ? path.join(directory, name) : null
        if (reference || identity.provenanceOnly) {
            await publish(metaFile, path.join(directory, 'preview.json'), meta.length, sha256(meta))
            await publish(sumsFile, path.join(directory, 'SHA256SUMS'), sums.length, sha256(sums))
            if (installer) await publish(payload, installer, size, digest)
        }
        return { manifest, installer, meta, sums }
    } finally {
        await rm(staging, { recursive: true, force: true })
    }
}
