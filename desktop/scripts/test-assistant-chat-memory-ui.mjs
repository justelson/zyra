// node desktop/scripts/test-assistant-chat-memory-ui.mjs [--screenshots]
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electron from 'electron'
import postcss from 'postcss'
import tailwind from 'tailwindcss'
import config from '../tailwind.config.js'

const desktop = resolve(import.meta.dirname, '..')
const directory = await mkdtemp(join(tmpdir(), 'zyra-memory-ui-'))
const screenshots = process.argv.includes('--screenshots') ? await mkdtemp(join(tmpdir(), 'zyra-memory-captures-')) : null
try {
    // Only replace preferences and unrelated heavyweight Markdown/tool/attachment leaves.
    await writeFile(join(directory, 'settings.ts'), `export function useSettings(){return {settings:{assistantMemoryEnabled:window.master},preferencesHydrated:true}}`)
    await writeFile(join(directory, 'markdown.tsx'), `export default function Markdown({content}){return <div>{content}</div>} export function prepareMarkdownRender(){} export function prewarmMarkdownRenders(){}`)
    await writeFile(join(directory, 'unused.tsx'), `export default function Attachment(){return null} export function TimelineToolCallList(){return null}`)
    const bundle = await build({ absWorkingDir: desktop, entryPoints: ['scripts/fixtures/assistant-chat-memory.tsx'],
        jsx: 'automatic', format: 'iife', platform: 'browser', bundle: true, write: false, metafile: true, logLevel: 'silent',
        outfile: join(directory, 'fixture.js'), nodePaths: [join(desktop, 'node_modules')],
        alias: { '@': join(desktop, 'src/renderer/src'), '@shared': join(desktop, 'src/shared'),
            '@/lib/settings': join(directory, 'settings.ts'), '@/components/ui/MarkdownRenderer': join(directory, 'markdown.tsx') },
        plugins: [{ name: 'unused-children', setup(builder) {
            builder.onResolve({ filter: /^\.\/Assistant(AttachmentPreviewModal|TimelineToolCalls)$/ }, () => ({ path: join(directory, 'unused.tsx') }))
        } }], define: { 'import.meta.env.DEV': 'false', 'import.meta.hot': 'undefined' },
        loader: { '.svg': 'dataurl', '.png': 'dataurl', '.ico': 'dataurl', '.woff2': 'dataurl' } })
    const content = Object.keys(bundle.metafile.inputs).filter(path => !path.includes('node_modules')).map(path => resolve(desktop, path))
    const tokens = await readFile(join(desktop, 'src/renderer/src/styles/theme-tokens.css'), 'utf8')
    const css = (await readFile(join(desktop, 'src/renderer/src/index.css'), 'utf8')).replace(/^@import[^\n]+\n/gm, '')
    const styles = await postcss([tailwind({ ...config, content })]).process(css, { from: undefined })
    await writeFile(join(directory, 'fixture.js'), bundle.outputFiles.find(file => file.path.endsWith('.js')).contents)
    await writeFile(join(directory, 'index.html'), `<!doctype html><meta charset="utf-8"><style>${tokens}${styles.css}body{margin:0;background:var(--color-bg);color:var(--color-text)}</style><div id="root"></div><script src="fixture.js"></script>`)
    await writeFile(join(directory, 'main.cjs'), `
        const { app, BrowserWindow } = require('electron'), path = require('node:path'), fs = require('node:fs')
        app.disableHardwareAcceleration()
        app.setPath('userData', path.join(__dirname, 'profile'))
        const timeout = setTimeout(() => app.exit(1), 25000)
        app.whenReady().then(async () => {
            const win = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, width: 840, height: 700,
                webPreferences: { offscreen: true, sandbox: true, backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } })
            const wc = win.webContents
            wc.session.webRequest.onBeforeRequest((request, done) => done({ cancel: !/^(file|data|blob):/.test(request.url) }))
            wc.on('console-message', event => { if (event.level === 'error') console.error(event.message) })
            wc.on('paint', () => {})
            await win.loadFile(path.join(__dirname,'index.html'))
            await wc.executeJavaScript('window.verify()')
            console.log('PASS: composer switches, draft, delayed reply, rejection, disclosure range/ownership and collapse')
            const shots = ${JSON.stringify(screenshots)}
            for (const [width, draft, enabled] of [[840,false,true],[360,false,true],[360,true,false],[360,true,true]]) {
                win.setContentSize(width,680)
                await wc.executeJavaScript('window.review(' + draft + ',' + enabled + ')')
                if (win.isFocused() || win.isVisible() || win.isFocusable()) throw Error('Window isolation failed')
                if (shots) {
                    const frame = await wc.capturePage(undefined, { stayHidden: true, stayAwake: true })
                    if (frame.isEmpty()) throw Error('Empty capture')
                    fs.writeFileSync(path.join(shots,[width,draft?'draft':'chat',enabled?'on':'off'].join('-')+'.png'),frame.toPNG())
                }
            }
            console.log('PASS: 840/360 px, disabled master, restored choices, hidden and nonfocusable')
            clearTimeout(timeout); win.destroy(); app.quit()
        }).catch(error => { console.error(error); app.exit(1) })`)
    const env = { ...process.env, HOME: directory, USERPROFILE: directory, APPDATA: directory, LOCALAPPDATA: directory }
    delete env.ELECTRON_RUN_AS_NODE
    const code = await new Promise((done, reject) => {
        const child = spawn(electron, [join(directory, 'main.cjs')], { env, cwd: directory, stdio: 'inherit', windowsHide: true })
        child.once('error', reject)
        child.once('exit', done)
    })
    if (code !== 0) {
        if (screenshots) await rm(screenshots, { recursive: true, force: true })
        throw Error('Chat memory UI fixture failed')
    }
    if (screenshots) console.log('Synthetic screenshots:', screenshots)
} finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 4 })
}
