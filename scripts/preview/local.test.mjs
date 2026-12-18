import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { getAgentServerPaths } from '../../src/agent-server/paths.mjs'
import { developmentEnvironment } from '../../src/development-launcher.mjs'
import { withPreview, withRuntime } from './local.mjs'

const launcher = join(import.meta.dirname, 'local.mjs')
const desktop = join(import.meta.dirname, '../../desktop')
const inherited = {
    Path: process.env.PATH, HOME: 'personal', USERPROFILE: 'personal', APPDATA: 'personal',
    XDG_CONFIG_HOME: 'personal', ZYRA_DEV_INSTANCE_SUFFIX: 'old', ZYRA_STATE_DIR: 'personal',
    ZYRA_AGENT_SERVER_CHANNEL: 'personal', ZYRA_DATA_ROOT: 'personal', ZYRA_ROOT: 'personal',
    pi_coding_agent_dir: 'personal', ZYRA_BROWSER_ASSISTANT_BRIDGE_DESCRIPTOR: 'personal',
    NODE_OPTIONS: 'personal', ELECTRON_RUN_AS_NODE: '1', ELECTRON_ENTRY: 'personal',
    ZYRA_BUILD_DISTRIBUTION: 'preview', ZYRA_FAST_BUILD: '1', OPENAI_API_KEY: 'personal',
    GITHUB_TOKEN: 'personal', RENDERER_VITE_TOKEN: 'personal', CODEX_HOME: 'personal'
}

test('dry run does not allocate a profile, start Vite or forward arguments', t => {
    const dir = mkdtempSync(join(tmpdir(), 'local-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const run = args => spawnSync(process.execPath, [launcher, ...args], {
        env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir, ZYRA_STATE_DIR: 'personal' },
        cwd: dir, encoding: 'utf8', timeout: 5000, windowsHide: true
    })
    const result = run(['--dry-run'])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /electron-vite dev/i)
    assert.match(result.stdout, /HMR/)
    assert.doesNotMatch(result.stdout, /personal/)
    assert.equal(run(['--dry-run', '--user-data-dir=personal']).status, 1)
    assert.deepEqual(readdirSync(dir), [])
})

test('private profile, runtime, browser bridge, dev output and cleanup are per launch', async () => {
    let first
    await assert.rejects(withPreview(async plan => {
        first = plan
        const { env, profile, directory, output, args } = plan
        assert.equal(env.PATH, inherited.Path)
        assert.ok(!Object.values(env).includes('personal'))
        for (const key of ['ELECTRON_RUN_AS_NODE', 'ZYRA_FAST_BUILD', 'ZYRA_BUILD_DISTRIBUTION']) assert.ok(!(key in env))
        assert.equal(env.HOME, directory)
        assert.equal(env.USERPROFILE, directory)
        assert.equal(env.ZYRA_DATA_ROOT, directory)
        assert.equal(env.ZYRA_STATE_DIR, join(profile, 'assistant', 'agent-server'))
        assert.equal(env.ZYRA_AGENT_SERVER_CHANNEL, 'desktop')
        assert.equal(env.ZYRA_BROWSER_ASSISTANT_BRIDGE_DESCRIPTOR, join(profile, 'browser-assistant-bridge.json'))
        assert.equal(developmentEnvironment({ root: env.ZYRA_ROOT, home: directory, platform: 'linux', env }).ZYRA_STATE_DIR, env.ZYRA_STATE_DIR)
        assert.equal(args[0], join(desktop, 'node_modules/electron-vite/dist/cli.mjs'))
        assert.equal(args[1], 'dev')
        assert.ok(args.includes('--user-data-dir=' + profile))
        assert.equal(dirname(output), join(desktop, 'tmp'))
        const paths = getAgentServerPaths({ stateDirectory: env.ZYRA_STATE_DIR, channel: env.ZYRA_AGENT_SERVER_CHANNEL })
        writeFileSync(join(profile, 'synthetic'), 'one')
        await withPreview(async other => {
            assert.notEqual(other.output, output)
            assert.notEqual(other.env.ZYRA_DEV_INSTANCE_SUFFIX, env.ZYRA_DEV_INSTANCE_SUFFIX)
            assert.notEqual(getAgentServerPaths({ stateDirectory: other.env.ZYRA_STATE_DIR, channel: 'desktop' }).endpoint, paths.endpoint)
            assert.ok(!existsSync(join(other.profile, 'synthetic')))
        }, inherited)
        assert.equal(readFileSync(join(profile, 'synthetic'), 'utf8'), 'one')
        throw new Error('fixture failure')
    }, inherited), /fixture failure/)
    assert.ok(!existsSync(first.directory) && !existsSync(first.output))
    assert.equal(inherited.ZYRA_STATE_DIR, 'personal')
})

test('installed electron-vite resolves the real Desktop config without building or serving', {
    skip: !existsSync(join(desktop, 'node_modules/electron-vite/dist/index.mjs'))
}, () => withPreview(({ config, output, env }) => {
    const check = `
        import { resolveConfig } from 'electron-vite'
        import assert from 'node:assert/strict'
        import { readFileSync } from 'node:fs'
        import { join } from 'node:path'
        const [configFile, outDir] = process.argv.slice(1)
        const { config } = await resolveConfig({ configFile, build: { outDir } }, 'serve')
        const { server, cacheDir, envDir } = config.renderer
        assert.equal(server.host, '127.0.0.1')
        assert.equal(server.strictPort, true)
        assert.notEqual(server.port, 5174)
        assert.equal(server.hmr.clientPort, server.port)
        assert.equal(cacheDir, join(outDir, 'cache'))
        assert.equal(envDir, process.env.HOME)
        for (const target of ['main', 'preload']) assert.equal(config[target].build.outDir, join(outDir, target))
        const source = readFileSync('src/main/index.ts', 'utf8')
        const plugin = config.main.plugins.find(p => p.name === 'zyra:local-browser-origin')
        assert.doesNotMatch(plugin.transform(source, '/src/main/index.ts'), /clientPort: 47_822/)
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', check, config, output], {
        cwd: desktop, env, windowsHide: true, timeout: 15000, encoding: 'utf8'
    })
    assert.equal(result.status, 0, result.stderr)
}))

test('disposable agent owns only this state directory and releases it on exit', {
    skip: process.env.ZYRA_TEST_LOCAL_RUNTIME !== '1'
}, () => withPreview(async plan => {
    const paths = getAgentServerPaths({ stateDirectory: plan.env.ZYRA_STATE_DIR, channel: 'desktop' })
    await withRuntime(plan, pid => {
        assert.equal(JSON.parse(readFileSync(paths.lockFile, 'utf8')).pid, pid)
        assert.equal(JSON.parse(readFileSync(paths.descriptorFile, 'utf8')).pid, pid)
    })
    assert.ok(!existsSync(paths.lockFile) && !existsSync(paths.descriptorFile))
}))

// Explicit opt-in only. This Electron fixture has no BrowserWindow, renderer,
// Desktop main bundle, networking or account/agent initialization.
test('hidden Electron applies paths before main imports', {
    skip: process.env.ZYRA_TEST_LOCAL_ELECTRON !== '1'
}, () => withPreview(({ args, env, output, profile }) => {
    const resultFile = join(output, 'result.json')
    mkdirSync(join(output, 'main'))
    writeFileSync(join(output, 'main/index.js'), `
        import { app } from 'electron'
        import { homedir } from 'node:os'
        import { writeFileSync } from 'node:fs'
        writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({
            home: homedir(), user: app.getPath('userData'), appData: app.getPath('appData'),
            session: app.getPath('sessionData'), logs: app.getPath('logs'), app: app.getAppPath()
        }))
        app.exit(0)
    `)
    const binary = join(desktop, 'node_modules/electron/dist', readFileSync(join(desktop, 'node_modules/electron/path.txt'), 'utf8').trim())
    const result = spawnSync(binary, [output, args.at(-1), '--no-error-dialogs'], {
        cwd: desktop, env,
        windowsHide: true, timeout: 15000, encoding: 'utf8'
    })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(readFileSync(resultFile, 'utf8')), {
        home: env.HOME, user: profile, appData: env.APPDATA, session: join(profile, 'session'), logs: join(profile, 'logs'), app: desktop
    })
}))
