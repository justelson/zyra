import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import postcss from 'postcss'
import tailwind from 'tailwindcss'
import config from '../tailwind.config.js'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const directory = await mkdtemp(join(tmpdir(), 'zyra-accessory-surfaces-'))

async function run() {
    const src = join(desktop, 'src/renderer/src')
    const entry = join(desktop, 'scripts/fixtures/accessory-surfaces.tsx')
    const { metafile } = await build({
        entryPoints: [entry], outfile: join(directory, 'fixture.js'), bundle: true, format: 'iife', jsx: 'automatic',
        metafile: true, platform: 'browser', alias: { '@': src, '@shared': join(desktop, 'src/shared') },
        define: { 'import.meta.url': 'location.href', 'import.meta.hot': 'undefined', 'import.meta.env.DEV': 'false', '__ZYRA_BUILD_METADATA__': 'null' },
        loader: { '.ogg': 'empty', '.png': 'dataurl', '.svg': 'dataurl', '.ico': 'dataurl', '.woff2': 'dataurl' },
    })
    const files = Object.keys(metafile.inputs).filter(p => !p.includes('node_modules') && /\.tsx?$/.test(p)).map(p => resolve(p))
    const css = postcss.parse(await readFile(join(src, 'index.css'), 'utf8'))
    css.walkAtRules('import', rule => rule.remove())
    const styles = await postcss([tailwind({ ...config, content: files })]).process(css.toString(), { from: undefined })
    const tokens = await readFile(join(src, 'styles/theme-tokens.css'), 'utf8')
    const font = await readFile(resolve(desktop, '../extensions/zyra-browser-control/assets/font.woff2'))
    await writeFile(join(directory, 'index.html'), `<!doctype html><meta charset="utf-8">
        <style>${tokens}\n${styles.css}
        @font-face{font-family:Review;src:url(data:font/woff2;base64,${font.toString('base64')}) format('woff2');font-weight:200 800}
        html,body,#root{margin:0;height:100%;background:var(--color-bg);color:var(--color-text);font-family:Review,Segoe UI,sans-serif}</style>
        <link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>`)
    await writeFile(join(directory, 'main.cjs'), `const { app, BrowserWindow, session } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
app.disableHardwareAcceleration()
app.setPath('userData', path.join(__dirname, 'profile'))
const timeout = setTimeout(() => { console.error('Accessory review timed out'); app.exit(1) }, 65000)
app.whenReady().then(async () => {
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (_,done) => done({cancel:true}))
    const win = new BrowserWindow({ show:false, frame:false, useContentSize:true, focusable:false, skipTaskbar:true, width:1080, height:760,
        webPreferences:{ offscreen:true, sandbox:true, backgroundThrottling:false, contextIsolation:true } })
    win.webContents.on('paint',()=>{})
    win.webContents.startPainting()
    win.webContents.on('console-message', event => {
        if (event.level === 'error' || event.message.startsWith('PASS:')) console.log(event.message)
    })
    const run = code => win.webContents.executeJavaScript(code + '.catch(error=>{ console.error(error.stack); throw error })')
    await win.loadFile(path.join(__dirname, 'index.html'))
    await run('window.surfaces.run()')
    const evidence = process.env.ZYRA_SURFACE_EVIDENCE
    if (evidence) await fs.mkdir(evidence, {recursive:true})
    for (const [width,height,screens] of [
        [610,450,['profiles','profile-avatar','profile-avatar-light','profile-edit','create']], [370,350,['profiles','profile-avatar','profile-avatar-light','profile-edit','create']],
        ...[1080,390].map(width => [width,780,['portfolio','cards','menu','empty','layout','interface','arrange','wallpaper','image']])
    ]) {
        win.setContentSize(width,height)
        await wait(55)
        for (const screen of screens) {
            await run('window.surfaces.paint(' + JSON.stringify(screen) + ')')
            if (evidence) {
                win.webContents.invalidate()
                await wait(125)
                const image = await win.webContents.capturePage(undefined, {stayHidden:true, stayAwake:true})
                if (image.isEmpty()) throw Error('No pixels for ' + screen)
                await fs.writeFile(path.join(evidence,screen + '-' + width + '.png'), image.toPNG())
            }
        }
    }
    if(win.isVisible() || win.isFocused()) throw Error('Accessory test took focus')
    console.log('PASS: accessory and appearance screens at narrow and wide sizes')
    win.destroy()
    clearTimeout(timeout)
    app.quit()
}).catch(error => { console.error(error); app.exit(1) })`)
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    process.exitCode = await new Promise((done, reject) => {
        const child = spawn(electron, [join(directory, 'main.cjs')], { env, stdio: 'inherit', windowsHide: true })
        child.once('error', reject)
        child.once('exit', code => done(code ?? 1))
    })
}
try { await run() } finally {
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('zyra-accessory-surfaces-')) throw Error('Unexpected fixture directory')
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
}
