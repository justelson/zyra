import { fork, spawn } from 'node:child_process'
import { randomBytes, randomInt } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { developmentEnvironment } from '../../src/development-launcher.mjs'

const root = resolve(import.meta.dirname, '../..')
const desktop = join(root, 'desktop')
const cli = join(desktop, 'node_modules/electron-vite/dist/cli.mjs')
const runtime = join(root, 'src/agent-server/main.mjs')

// Start from OS essentials, not a copy of the invoking shell. In particular no
// host/authority, provider credentials, Electron flags, Vite defines or npm hooks.
function environment(home, inherited) {
    const env = {}
    for (const [name, value] of Object.entries(inherited)) {
        if (/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|LANG|LC_ALL|TERM|SHELL|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS)$/i.test(name)) {
            env[name.toUpperCase()] = value
        }
    }
    const temp = join(home, 'temp')
    const appData = join(home, 'a')
    // Use XDG_CONFIG_HOME on macOS too: Library/Application Support would
    // exceed the platform's Unix socket path limit for this namespace.
    const platform = process.platform === 'darwin' ? 'linux' : process.platform
    return developmentEnvironment({ root, cwd: home, home, platform, env: {
        ...env, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: join(home, 'local'),
        TEMP: temp, TMP: temp, TMPDIR: temp, XDG_CONFIG_HOME: appData, XDG_CACHE_HOME: join(home, 'cache'),
        XDG_DATA_HOME: join(home, 'data'), XDG_STATE_HOME: join(home, 'state'),
        ZYRA_DEV_INSTANCE_SUFFIX: 'local-' + randomBytes(5).toString('hex'),
        ZYRA_AGENT_DIR: join(home, '.zyra/agent'), PI_CODING_AGENT_DIR: join(home, '.pi/agent'),
        ZYRA_NODE_EXECUTABLE: process.execPath, ZYRA_DISABLE_AUTO_UPDATE: '1', ZYRA_ANALYTICS_ENABLED: '0'
    } })
}

// Keep Desktop's actual plugins and renderer graph. Its normal HMR client is
// pinned to 5174 even when Vite falls through to a different server port.
function viteConfig(port, browserPort) {
    return `import config from '../../electron.vite.config.ts'
import { join } from 'node:path'
for (const target of [config.main, config.preload, config.renderer]) target.envDir = process.env.HOME
config.renderer.cacheDir = join(__dirname, 'cache')
Object.assign(config.renderer.server, {
    host: '127.0.0.1', port: ${port}, strictPort: true, hmr: { clientPort: ${port} }
})
// Keep the normal source browser/extension origin (47822) free.
config.main.plugins.unshift({
    name: 'zyra:local-browser-origin', enforce: 'pre',
    transform(code, id) {
        if (!id.endsWith('/src/main/index.ts')) return
        const binding = 'clientPort: 47_822'
        if (!code.includes(binding)) throw new Error('Check local preview browser port isolation.')
        return code.replace(binding, 'clientPort: ${browserPort}')
    }
})
export default config
`
}

// On Windows Electron can obtain appData from Known Folders regardless of
// APPDATA. Set it before *any* Desktop imports (including logging and setup).
const entry = `import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
const env = process.env
const profile = join(env.APPDATA, 'Zyra-dev-' + env.ZYRA_DEV_INSTANCE_SUFFIX)
try {
    app.setPath('home', env.HOME)
    // Windows cannot resolve shell folders in a fresh disposable USERPROFILE.
    for (const name of ['documents', 'downloads', 'desktop', 'pictures', 'music', 'videos']) {
        app.setPath(name, join(env.HOME, name))
    }
    app.setPath('appData', env.APPDATA)
    app.setPath('userData', profile)
    app.setPath('sessionData', join(profile, 'session'))
    app.setPath('crashDumps', join(profile, 'crashes'))
    app.setAppLogsPath(join(profile, 'logs'))
    app.setAppPath(join(env.ZYRA_ROOT, 'desktop'))
    if (app.isPackaged || join(app.getPath('appData'), 'Zyra-dev-' + env.ZYRA_DEV_INSTANCE_SUFFIX, 'assistant', 'agent-server') !== env.ZYRA_STATE_DIR) {
        throw new Error('Unexpected local preview identity')
    }
    // A console interrupt may reach Vite without reaching GUI Electron.
    const active = join(env.HOME, 'preview.active')
    if (!existsSync(active)) throw new Error('Preview closed')
    setInterval(() => { if (!existsSync(active)) app.quit() }, 500).unref()
    await import('./main/index.js')
} catch (error) {
    console.error(error)
    app.exit(1)
}
`

// A regular Desktop connection can spawn a detached server that outlives
// Electron. Start this fresh namespace under our own IPC lifetime instead.
const serverEntry = `import { runZyraAgentServer } from ${JSON.stringify(pathToFileURL(runtime).href)}
if (!process.connected || !process.env.ZYRA_STATE_DIR) throw new Error('Missing preview supervisor')
await runZyraAgentServer(['--channel', 'desktop'])
process.once('disconnect', () => process.emit('SIGTERM'))
if (process.connected) process.send('ready')
else process.emit('SIGTERM')
`

export async function withPreview(run, inherited = process.env) {
    // Keep the profile outside Vite's filesystem allowlist. Short POSIX paths
    // leave room for the canonical server's Unix socket, including on macOS.
    const base = process.platform === 'win32' ? tmpdir() : '/tmp'
    const directory = mkdtempSync(join(base, 'zyra-'))
    let output
    try {
        const env = environment(directory, inherited)
        writeFileSync(join(directory, 'preview.active'), '')
        const profile = join(env.APPDATA, 'Zyra-dev-' + env.ZYRA_DEV_INSTANCE_SUFFIX)
        env.ZYRA_BROWSER_ASSISTANT_BRIDGE_DESCRIPTOR = join(profile, 'browser-assistant-bridge.json')
        for (const dir of [env.TEMP, env.LOCALAPPDATA, env.ZYRA_STATE_DIR,
            ...['documents', 'downloads', 'desktop', 'pictures', 'music', 'videos'].map(name => join(env.HOME, name)), ...['session', 'logs', 'crashes'].map(name => join(profile, name))]) {
            mkdirSync(dir, { recursive: true })
        }
        // ESM external dependencies resolve through desktop/node_modules. Never
        // empty the usual desktop/out or share a running source Vite's cache.
        const parent = join(desktop, 'tmp')
        mkdirSync(parent, { recursive: true })
        output = mkdtempSync(join(parent, 'local-'))
        const config = join(output, 'local.config.mjs')
        const server = join(output, 'server.mjs')
        const version = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version
        writeFileSync(join(output, 'package.json'), JSON.stringify({ name: 'zyra-local', version, type: 'module', main: 'entry.mjs' }))
        writeFileSync(join(output, 'entry.mjs'), entry)
        writeFileSync(config, viteConfig(randomInt(20000, 30000), randomInt(30000, 40000)))
        writeFileSync(server, serverEntry)
        const args = [cli, 'dev', '--config', config, '--outDir', output, '--entry', output, '--', '--user-data-dir=' + profile]
        return await run({ args, env, directory, profile, output, config, server })
    } finally {
        for (const path of [directory, output]) {
            if (!path) continue
            try { rmSync(path, { recursive: true, force: true, maxRetries: 5 }) }
            catch (error) { console.warn(`Preview cleanup incomplete at ${path}: ${error.message}`) }
        }
    }
}

export async function withRuntime({ env, server }, run) {
    const agent = fork(server, [], { cwd: env.HOME, env, windowsHide: true, execArgv: [] })
    const stopped = once(agent, 'exit')
    try {
        await Promise.race([once(agent, 'message'), stopped.then(() => { throw new Error('Local agent startup failed') })])
        return await run(agent.pid)
    } finally {
        if (agent.connected) agent.disconnect()
        await stopped
    }
}

async function start(plan) {
    const { env, args, profile } = plan
    console.log(`Local UI preview • disposable profile: ${profile}\nRenderer HMR enabled. Quit Electron to discard preview data.`)
    const close = () => rmSync(join(env.HOME, 'preview.active'), { force: true })
    process.once('SIGINT', close)
    process.once('SIGTERM', close)
    try {
        return await withRuntime(plan, async () => {
            // Skip dev-runner's global zyra-dev command registration entirely.
            const vite = spawn(process.execPath, args, { cwd: desktop, env, stdio: 'inherit' })
            const [code] = await once(vite, 'exit')
            return code ?? 1
        })
    } finally {
        process.off('SIGINT', close)
        process.off('SIGTERM', close)
    }
}

async function main(args) {
    if (args.length === 1 && args[0] === '--dry-run') {
        console.log('Local preview (dry run): electron-vite dev • loopback renderer HMR • fresh temporary Zyra-dev-local-* profile, home and desktop agent namespace. No launch or changes.')
        return 0
    }
    if (args.length) throw new Error('Usage: npm run preview:local [-- --dry-run]')
    const electron = join(desktop, 'node_modules/electron')
    if (!existsSync(cli) || !existsSync(join(electron, 'path.txt')) || !existsSync(join(electron, 'dist', readFileSync(join(electron, 'path.txt'), 'utf8').trim()))) {
        throw new Error('Install Desktop dependencies including the Electron binary before running preview:local.')
    }
    return withPreview(start)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    try { process.exitCode = await main(process.argv.slice(2)) }
    catch (error) { console.error(error.message); process.exitCode = 1 }
}
