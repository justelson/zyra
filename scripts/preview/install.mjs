import { execFile, spawn } from 'node:child_process'
import { lstat, readFile, statfs } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'
import semver from 'semver'
import { projectRuntimeActivity } from '../../src/agent-server/connection-status.mjs'
import { getAgentServerPaths } from '../../src/agent-server/paths.mjs'
import { createDeploymentReport, inspectDeployment } from '../runtime-deployment.mjs'
import { matchesFile } from './verify.mjs'

const desktopRequire = createRequire(new URL('../../desktop/package.json', import.meta.url))
const devVersion = value => typeof value === 'string' && /^\d+\.\d+\.\d+-dev\.[1-9]\d*$/.test(value) && semver.valid(value) === value
const pending = reason => ({ installed: false, serverActive: false, reason })

function checkTarget(meta) {
    if (meta?.schemaVersion !== 1 || meta.distribution !== 'preview' || meta.channel !== 'dev'
        || meta.target !== 'windows-x64' || meta.profile !== 'Zyra Preview' || meta.automaticUpdates !== false
        || !devVersion(meta.version) || meta.version.split('-dev.')[1] !== meta.build?.runNumber
        || typeof meta.build.runId !== 'string' || !/^[1-9]\d*$/.test(meta.build.runId) || !/^[a-f0-9]{40}$/.test(meta.source?.sha)
        || !/^[\w-]+\/[\w.-]+$/.test(meta.source.repository)
        || meta.installer?.name !== `Zyra-Preview-${meta.version}-Windows-x64.exe`
        || !Number.isSafeInteger(meta.installer.size) || meta.installer.size <= 0 || !/^[a-f0-9]{64}$/.test(meta.installer.sha256)) {
        throw new Error('Expected verified Windows Dev Preview metadata.')
    }
}

async function regular(file) {
    const info = await lstat(file)
    if (!info.isFile() || !info.size) throw new Error('Missing Preview file.')
}

async function checkDirectories(dir) {
    for (let current = dir; current !== path.dirname(current); current = path.dirname(current)) {
        if (!(await lstat(current)).isDirectory()) throw new Error('Redirected Preview directory.')
    }
}

async function registeredVersion() {
    const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = fileURLToPath(new URL('./install.ps1', import.meta.url))
    const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-File', script], { windowsHide: true })
    return stdout.trim()
}

// Read the compiled main-process define, never import or launch installed code.
// ASAR caches headers by name; an in-place update reuses that exact filename.
export async function readDesktop(directory, registration) {
    const resources = path.join(directory, 'resources')
    const root = path.join(resources, 'zyra-runtime')
    const tui = path.join(resources, 'zyra-tui')
    const archive = path.join(resources, 'app.asar')
    await checkDirectories(path.join(root, 'src', 'agent-server'))
    await checkDirectories(tui)
    const runtime = path.join(root, 'zyra-runtime-manifest.json')
    const terminal = path.join(tui, 'manifest.json')
    for (const file of [archive, runtime, terminal, path.join(directory, 'Zyra Preview.exe'),
        path.join(directory, 'Uninstall Zyra Preview.exe'), path.join(root, 'src', 'agent-server', 'update-maintenance.mjs')]) await regular(file)
    const asar = desktopRequire('@electron/asar')
    asar.uncache(archive)
    const pkg = JSON.parse(asar.extractFile(archive, 'package.json', false).toString())
    const main = asar.extractFile(archive, path.join('out', 'main', 'index.js'), false).toString()
    const definitions = [...main.matchAll(/\bdefine_ZYRA_BUILD_METADATA_default\s*=\s*\{\s*distribution:\s*"preview",\s*sourceSha:\s*"([a-f0-9]{40})",\s*sourceRepository:\s*"([\w-]+\/[\w.-]+)",\s*runId:\s*"([1-9]\d*)"\s*\}/g)]
    const bundle = JSON.parse(await readFile(terminal, 'utf8'))
    if (pkg.name !== 'zyra-desktop' || pkg.main !== './out/main/index.js' || !devVersion(pkg.version)
        || pkg.version !== registration || definitions.length !== 1 || bundle.channel !== 'preview'
        || bundle.version !== pkg.version || bundle.sourceSha !== definitions[0][1]
        || JSON.parse(await readFile(runtime, 'utf8')).version !== pkg.version) throw new Error('Inconsistent Preview identity.')
    const [, sourceSha, sourceRepository, runId] = definitions[0]
    return { version: pkg.version, sourceSha, sourceRepository, runId }
}

async function freeBytes(directory) {
    const { bsize, bavail } = await statfs(directory)
    return bsize * bavail
}

// runtime:inspect deliberately omits activity. Take a separate, read-only
// observation immediately before setup. Native preflight still owns consent.
async function readStatus(options) {
    const { ZyraAgentServerClient } = await import('../../src/agent-server/client.mjs')
    const client = new ZyraAgentServerClient({ ...options, autoStart: false, verifyRuntimeRevision: false,
        requiredMethods: ['server.status'], heartbeat: false, surface: 'runtime-inspection', authorities: [], authorityProof: '' })
    try { return await client.request('server.status', { identityOnly: true }, { timeoutMs: 5000 }) }
    finally { client.close() }
}

function launch(installer) {
    // Leave both setup and the app's update dialog interactive. Never kill a
    // slow installer, start the app ourselves, or write consent/receipt files.
    return new Promise(resolve => {
        const child = spawn(installer, [], { shell: false, stdio: 'ignore' })
        child.once('error', () => resolve(null))
        child.once('exit', code => resolve(code))
    })
}

export async function updatePreview({ installer, manifest, inspectOnly = false, onStage = () => {} }, io) {
    checkTarget(manifest)
    const identity = await io.desktop().catch(() => null)
    if (!identity) return pending('Preview installation missing or identity unknown; check the existing installation.')
    const result = { installed: false, serverActive: false, desktop: identity }
    const blocked = reason => ({ ...result, reason })
    const exact = app => app?.version === manifest.version && app.sourceSha === manifest.source.sha
        && app.sourceRepository === manifest.source.repository && app.runId === manifest.build.runId
    const observe = async () => {
        const report = await io.inspect(io.options).catch(() => null)
        result.runtime = report?.runtime ?? null
        result.observedAt = report?.observedAt ?? null
        result.serverActive = result.installed && report?.stages.serverActive === 'verified'
            && result.runtime?.connection === 'fresh' && result.runtime.state === 'verified'
    }
    result.installed = exact(identity)
    if (result.installed) {
        await observe()
        return result.serverActive ? result : blocked('Check Background agent in Preview Settings and refresh status.')
    }
    if (semver.gte(identity.version, manifest.version)) return blocked('Refusing a downgrade or conflicting build of the same version.')
    if (inspectOnly) return blocked('An older Dev Preview is installed.')

    const { name, size, sha256 } = manifest.installer
    if (typeof installer !== 'string' || !path.isAbsolute(installer) || path.basename(installer) !== name
        || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(installer))
        || !await matchesFile(installer, size, sha256).catch(() => false)) throw new Error('Expected the exact verified Preview installer.')
    // Keep the existing app intact. Budget for side-by-side extraction, NSIS
    // scratch space and headroom on both the install and temporary volumes.
    result.requiredBytes = Math.max(3 * 1024 ** 3, size * 6)
    result.freeBytes = await io.space().catch(() => null)
    if (!Number.isSafeInteger(result.freeBytes) || result.freeBytes < result.requiredBytes) return blocked('Insufficient or unknown free space for a safe upgrade.')
    const before = await io.inspect(io.options).catch(() => null)
    if (before?.stages.serverActive !== 'verified') return blocked('Current Preview runtime unverified. Open Preview and check Background agent.')
    // An external update may have completed during the file and runtime checks.
    if (!isDeepStrictEqual(identity, await io.desktop().catch(() => null))) return blocked('Preview changed during preflight; inspect again.')
    const status = await io.status(io.options).catch(() => null)
    const activity = projectRuntimeActivity(status?.activity)
    const now = new Date().toISOString()
    const check = createDeploymentReport({ desiredRevision: before.runtime.desiredRevision, channel: io.options.channel,
        expectedNamespaceId: getAgentServerPaths(io.options).namespaceId, now, observation: { confirmed: true, observedAt: now, status } })
    if (!activity || Object.keys(status.activity).length !== Object.keys(activity).length
        || check.stages.serverActive !== 'verified' || check.runtime.instanceId !== before.runtime.instanceId) return blocked('Preview activity or instance unknown.')
    if (Object.values(activity).some(Boolean)) return blocked('Preview is busy. Finish work before updating.')

    const start = Date.now()
    const startedAt = new Date(start).toISOString()
    onStage('installing', { startedAt, version: manifest.version })
    const exitCode = await io.launch(installer)
    result.setup = { startedAt, exitCode, elapsedMs: Date.now() - start }
    onStage('installer-exited', result.setup)
    if (exitCode !== 0) return blocked('Setup declined, failed or did not complete. Check Preview before retrying.')
    result.desktop = await io.desktop().catch(() => null)
    result.installed = exact(result.desktop)
    if (!result.installed) return blocked('Installed Preview did not match the requested source, version and run.')
    onStage('app-installed', { ...result.setup, desktop: result.desktop })
    // Allow the native relaunch to settle. No replacement or automatic restart.
    for (let attempt = 0; attempt <= 10; attempt++) {
        if (attempt) await io.wait(3000)
        await observe()
        if (result.serverActive) return result
    }
    return blocked('Open Preview and check Background agent in Settings, then refresh status.')
}

export async function installPreview({ installer, manifest, inspectOnly = false, onStage = () => {} }) {
    const { LOCALAPPDATA, APPDATA } = process.env
    if (process.platform !== 'win32' || process.arch !== 'x64' || ![LOCALAPPDATA, APPDATA].every(dir => /^[a-z]:\\/i.test(dir))) {
        return pending('Windows x64 Preview installation required.')
    }
    const directory = path.join(LOCALAPPDATA, 'Programs', 'zyra-desktop')
    const options = { root: path.join(directory, 'resources', 'zyra-runtime'), channel: 'desktop',
        stateDirectory: path.join(APPDATA, 'Zyra Preview', 'assistant', 'agent-server') }
    return updatePreview({ installer, manifest, inspectOnly, onStage }, {
        options, launch, wait, status: readStatus,
        desktop: async () => readDesktop(directory, await registeredVersion()),
        inspect: async () => {
            await checkDirectories(options.stateDirectory)
            return inspectDeployment(options)
        },
        space: async () => Math.min(await freeBytes(directory), await freeBytes(tmpdir()))
    })
}
