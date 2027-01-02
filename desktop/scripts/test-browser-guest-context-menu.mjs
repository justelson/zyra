import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import electron from 'electron'

const desktop = resolve(import.meta.dirname, '..')
const root = await mkdtemp(join(tmpdir(), 'zyra-context-menu-'))
try {
    const main = join(root, 'main.cjs')
    await build({
        entryPoints: [join(desktop, 'scripts/fixtures/browser-guest-context-menu.ts')], outfile: main,
        platform: 'node', format: 'cjs', bundle: true, packages: 'external',
        alias: { '@shared': join(desktop, 'src/shared') },
        define: { 'import.meta.url': JSON.stringify(pathToFileURL(main).href) },
        // Electron ignores NODE_PATH. Resolve only installed dependencies of this checkout.
        banner: { js: `module.paths.unshift(${JSON.stringify(join(desktop, 'node_modules'))});
            function abortFixture(...errors) { console.error(...errors); require('electron').app.exit(1) }
            require('electron').dialog.showErrorBox = abortFixture;
            try {` },
        footer: { js: '} catch (error) { abortFixture(error) }' }
    })
    const env = {
        ...process.env, APPDATA: root, LOCALAPPDATA: root,
        HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root, ZYRA_MENU_FIXTURE: root
    }
    delete env.ELECTRON_RUN_AS_NODE
    const code = await new Promise((done, reject) => {
        const child = spawn(electron, [
            `--user-data-dir=${root}`, '--disable-background-networking', '--disable-component-update',
            '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--noerrdialogs', main
        ], { cwd: root, env, windowsHide: true, stdio: 'inherit' })
        const timer = setTimeout(() => { console.error('Guest menu fixture timed out'); child.kill() }, 60_000)
        child.once('error', error => { clearTimeout(timer); reject(error) })
        child.once('exit', status => { clearTimeout(timer); done(status) })
    })
    assert.equal(code, 0, 'hidden Electron guest menu workflow')
} finally {
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
}
