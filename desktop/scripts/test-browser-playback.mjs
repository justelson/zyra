import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

// Opt-in only: the ordinary policy test must never contact a video service.
const live = process.argv.includes('--live')
const require = createRequire(import.meta.url)
const root = await mkdtemp(join(tmpdir(), 'zyra-playback-'))
try {
    const main = join(root, 'main.cjs')
    await build({
        entryPoints: [fileURLToPath(new URL('fixtures/browser-playback.ts', import.meta.url))], outfile: main,
        bundle: true, platform: 'node', format: 'cjs', external: ['electron'],
        plugins: [{ name: 'isolated-playback', setup(b) {
            b.onResolve({ filter: /^@ghostery\/adblocker-electron$/ }, ({ path }) => ({ path: require.resolve(path), external: true }))
            b.onResolve({ filter: /^electron-log$/ }, () => ({ path: 'quiet', namespace: 'private' }))
            b.onLoad({ filter: /.*/, namespace: 'private' }, () => ({ contents: 'export default {debug(){},warn(){}}' }))
        } }]
    })
    const env = { ...process.env, ZYRA_PLAYBACK_ROOT: root }
    delete env.ELECTRON_RUN_AS_NODE
    // Never forward web/Chromium diagnostics, URLs or cookies from this process.
    const code = await new Promise((resolve, reject) => {
        const child = spawn(electron, live ? [main, '--live'] : [main], { env, stdio: ['ignore','pipe','ignore'], windowsHide: true })
        let pending = ''
        child.stdout.setEncoding('utf8').on('data', text => {
            const lines = (pending + text).split(/\r?\n/)
            pending = lines.pop()
            for (const line of lines) if (line.startsWith('PLAYBACK:')) console.log(line)
        })
        const timer = setTimeout(() => child.kill(), live ? 240_000 : 30_000)
        child.once('exit', code => { clearTimeout(timer); resolve(code) })
        child.once('error', reject)
    })
    if (code !== 0) throw Error(`Playback diagnostic incomplete (exit ${code})`)
} finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) }
