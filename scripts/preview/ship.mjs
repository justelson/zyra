import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, statfsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { checkout, config, createClient, fullSha, root } from './dispatch.mjs'
import { assertIdentity, locate, monitor, summary } from './monitor.mjs'
import { exclusive, receipt } from './state.mjs'

const help = `Zyra · personal Windows Preview (never Stable)
  npm run preview:ship -- --dry-run   Check the source and plan without changing anything
  npm run preview:ship                Reuse or request HEAD, watch, download and verify
  npm run preview:ship -- --install   Also request native upgrade and verify runtime
  npm run preview:status              Inspect the receipt, hosted run and step timings
  npm run preview:resume              Continue an existing delivery; never dispatch
  npm run preview:local               Isolated Electron development session

  --pr N          Require the exact open source PR head
  --sha SHA       Select a full SHA for status/resume, or explicitly choose committed HEAD
  --no-wait       Return a hosted build link only, without downloading or installing
  --retry         Ship only: explicitly request a new build after a terminal run
  --install       Ship/resume only: request installation with the normal consent dialog
  --inspect       Status only: verify hosted metadata and inspect the installed Preview
  --offline       Status only: read last local receipt without querying GitHub
  --json          Machine-readable result (use npm run --silent to suppress npm's banner)

Requires Node 22, gh authenticated to GitHub.com, and Python 3.8+ as python for ZIPs.
See docs/development/shipping.md.`

export function parse(argv) {
    const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: {
        ...Object.fromEntries(['help', 'json', 'install', 'inspect', 'dry-run', 'offline', 'no-wait', 'retry'].map(k => [k, { type: 'boolean' }])),
        pr: { type: 'string' }, sha: { type: 'string' }
    } })
    if (values.help) return { help: true }
    const [command] = positionals
    if (positionals.length !== 1 || !['ship', 'resume', 'status'].includes(command)) throw new Error('Choose ship, resume or status. See --help.')
    if (values.sha !== undefined && !fullSha(values.sha)) throw new Error('Use the full 40-character lowercase SHA.')
    if (values.pr !== undefined && (!/^[1-9]\d*$/.test(values.pr) || !Number.isSafeInteger(Number(values.pr)))) throw new Error('Invalid PR number.')
    if ((command !== 'ship' && values.retry) || (command !== 'status' && (values.offline || values.inspect)) ||
        (command === 'status' && (values.install || values['dry-run'] || values['no-wait'] || values.pr)) ||
        (values.offline && values.inspect) || (values.install && values['no-wait'])) throw new Error('Incompatible Preview options. See --help.')
    return { ...values, pr: Number(values.pr) || null, command, dry: values['dry-run'], noWait: values['no-wait'] }
}

const download = async args => (await import('./download.mjs')).downloadPreview(args)
const install = async args => (await import('./install.mjs')).installPreview(args)

export async function deliver(options, {
    client = createClient(), home = join(root, 'docs.local', 'preview'), current = checkout,
    transfer = download, upgrade = install, report = () => {}, wait
} = {}) {
    const tree = current()
    const sha = options.sha || tree.sha
    const store = receipt(home, sha)
    const disk = statfsSync(root)
    const initial = { sha, dirty: tree.dirty, receipt: store.file, freeBytes: disk.bavail * disk.bsize }
    const writing = options.command !== 'status' && !options.dry
    const execute = async () => {
        const prior = store.load()
        const source = { branch: tree.branch, sha, pr: options.pr ?? prior?.pr ?? null }
        const mustMatch = options.command === 'ship' || options.install
        if (mustMatch && sha !== tree.sha) throw new Error('Ship and install require the checked-out commit.')
        if (options.command === 'ship' && tree.dirty && !options.sha && !options.dry) {
            throw new Error('Uncommitted work would be excluded. Commit the intended changes first, or explicitly select the full HEAD with --sha.')
        }
        if (options.offline) return { ...initial, stage: prior?.stage || 'not-recorded', local: prior }
        if (!options.noWait && (options.command !== 'status' || options.inspect) && transfer === download) {
            try {
                execFileSync('python', ['-I', '-c', 'import sys,zipfile,zlib;sys.exit(sys.version_info < (3,8))'],
                    { stdio: 'ignore', windowsHide: true, timeout: 10000 })
            } catch { throw new Error('ZIP verification requires Python 3.8+ on PATH as python.') }
        }
        if (!writing) {
            if (mustMatch) client.verifySource(source)
            const run = locate(client, sha, prior)
            const result = { ...initial, local: prior, stage: prior?.stage || run?.status || 'not-found',
                remote: run ? summary(run) : null, jobs: run ? client.jobs(run) : [] }
            if (options.dry) {
                result.plan = options.command === 'ship' && tree.dirty && !options.sha ? 'blocked: uncommitted changes' :
                    options.retry ? 'explicit retry' : run ? 'reuse' : prior ? 'recover request' : options.command === 'ship' ? 'dispatch' : 'no existing request'
                result.installRequested = Boolean(options.install)
            }
            if (options.inspect) {
                if (!run || run.conclusion !== 'success' || run.status !== 'completed') throw new Error('Inspect requires a successful build.')
                if (prior) assertIdentity(run, prior)
                const directory = mkdtempSync(join(tmpdir(), 'preview-inspect-'))
                try {
                    const { manifest } = await transfer({ ...config, directory, artifacts: client.artifacts(run.id), run, sha, provenanceOnly: true })
                    result.inspection = await upgrade({ manifest, inspectOnly: true })
                } finally { rmSync(directory, { recursive: true, force: true }) }
            }
            return result
        }
        if (options.install && process.platform !== 'win32' && upgrade === install) throw new Error('Preview installation requires Windows.')
        if (mustMatch) client.verifySource(source)
        const { state, run } = await monitor({ client, source, store, prior, options, report, wait })
        const result = () => ({ ...initial, stage: state.stage, remote: summary(run), installer: state.installer,
            version: state.manifest?.version, installation: state.installation, jobs: state.jobs })
        if (options.noWait) return result()
        const artifacts = client.artifacts(run.id)
        const start = Date.now()
        const unresolvedSetup = Boolean(state.setupInFlight)
        store.update(state, 'verifying-download')
        const transferArgs = { ...config, directory: store.folder(run), artifacts, run, sha, previousArtifacts: state.artifacts }
        let lastPercent = -10
        const onProgress = ({ kind, done, total }) => {
            if (kind !== 'windows') return
            const percent = Math.floor(done * 100 / total)
            if (percent >= lastPercent + 10 || percent === 100) {
                report(`Installer ${percent}% · ${Math.round(total / 1048576)} MiB`)
                lastPercent = percent
            }
        }
        if (options.install) {
            const { manifest } = await transfer({ ...transferArgs, provenanceOnly: true })
            if (source.pr && String(manifest.source.pr) !== String(source.pr)) throw new Error('Unexpected artifact PR scope.')
            const inspection = await upgrade({ manifest, inspectOnly: true })
            if (inspection.installed) {
                const fresh = client.run(run.id)
                assertIdentity(fresh, state)
                if (fresh.conclusion !== 'success') throw new Error('Build is no longer successful.')
                store.update(state, inspection.serverActive ? 'runtime-verified' : 'activation-pending', {
                    manifest, installation: inspection, alreadyInstalled: true, setupInFlight: false
                })
                return result()
            }
            if (unresolvedSetup) {
                store.update(state, 'install-unconfirmed', { installation: inspection })
                throw new Error('A previous installer launch is unresolved. Check Setup and preview:status --inspect; no second installer started.')
            }
        }
        const { manifest, installer } = await transfer({ ...transferArgs, onProgress })
        if (!installer || (source.pr && String(manifest.source.pr) !== String(source.pr))) throw new Error('Unexpected artifact or PR scope.')
        const fresh = client.run(run.id)
        assertIdentity(fresh, state)
        if (fresh.status !== 'completed' || fresh.conclusion !== 'success') throw new Error('Build is no longer successful.')
        store.update(state, 'verified', { manifest, installer, transferMs: Date.now() - start, alreadyInstalled: false, installation: null,
            artifacts: artifacts.filter(a => a.name.endsWith(`-${run.id}-${run.run_attempt}`)).map(({ id, name, digest }) => ({ id, name, digest })) })
        report(`Verified ${manifest.version} · ${manifest.installer.sha256}`)
        if (!options.install) return result()
        await exclusive('windows-x64-install', async () => {
            const now = current()
            if (now.sha !== sha || now.branch !== tree.branch || (!options.sha && now.dirty)) {
                throw new Error('Checkout changed or has uncommitted work. Installer kept; recheck before explicit resume --install.')
            }
            client.verifySource(source)
            const onStage = (stage, details) => {
                store.update(state, stage, { installProgress: details, setupInFlight: stage === 'installing' })
                report(stage)
            }
            const installation = await upgrade({ installer, manifest, onStage })
            const stage = !installation.installed ? 'install-pending' : !installation.serverActive ? 'activation-pending' : 'runtime-verified'
            store.update(state, stage, { installation })
        })
        return result()
    }
    return writing ? exclusive(`${config.helper}:${sha}`, execute) : execute()
}

function describe(result) {
    const { remote, jobs, inspection, local } = result
    const lines = [`${result.sha.slice(0, 12)} · ${result.stage}${result.plan ? ` · ${result.plan}` : ''}`]
    if (result.dirty) lines.push('Working tree has changes outside the committed SHA.')
    if (result.freeBytes < 3 * 1024 ** 3) lines.push(`Low space: ${(result.freeBytes / 1024 ** 3).toFixed(1)} GiB free on the checkout volume.`)
    if (remote) lines.push(`Dev.${remote.number} attempt ${remote.attempt} · ${remote.conclusion || remote.status} · ${remote.url}`)
    for (const job of jobs || []) {
        const slow = job.steps.filter(s => !['success', 'skipped'].includes(s.status) || s.seconds >= 30)
        lines.push(`${job.name}: ${job.status}`, ...slow.map(s => `  ${s.name}: ${s.seconds == null ? s.status : `${s.seconds}s ${s.status}`}`))
    }
    if (result.installer || local?.installer) lines.push(`Installer: ${result.installer || local.installer}`)
    if (result.installation || inspection) lines.push(JSON.stringify(inspection || result.installation))
    if (local || result.installer || result.stage === 'building') lines.push(`Receipt: ${result.receipt}`)
    return lines.join('\n')
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    const json = process.argv.includes('--json')
    try {
        const options = parse(process.argv.slice(2))
        if (options.help) console.log(help)
        else {
            const result = await deliver(options, { report: message => { if (!json) console.error(message) } })
            const pending = options.install && !options.dry && result.stage !== 'runtime-verified'
            console.log(json ? JSON.stringify({ ok: !pending, ...result }) : describe(result))
            if (pending) process.exitCode = 2
        }
    } catch (error) {
        const message = error.message.split('\n')[0]
        if (json) console.log(JSON.stringify({ ok: false, error: message }))
        else console.error(`Preview: ${message}`)
        process.exitCode = 1
    }
}
