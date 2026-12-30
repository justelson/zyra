import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const directory = await mkdtemp(join(tmpdir(), 'zyra-browser-drafts-'))
try {
    const source = name => join(desktop,'src',name)
    const defaults = JSON.stringify(source('shared/preferences/default-settings.ts'))
    const settings = "import {DEFAULT_DEVICE_SETTINGS} from " + defaults + ";const settings={...DEFAULT_DEVICE_SETTINGS,assistantBrowserNewTabBackgroundMode:'off'};export const getThemeAppearance=()=> 'dark',useSettings=()=>({settings, updateSettings:async()=>{}})"
    await build({ entryPoints:['scripts/fixtures/browser-drafts.tsx'], outfile:join(directory,'workspace.js'), bundle:true, format:'iife', jsx:'automatic', platform:'browser',
        loader: { '.svg':'dataurl','.png':'dataurl','.css':'empty','.woff2':'dataurl' },
        define: { 'import.meta.hot':'undefined','import.meta.env.DEV':'true' },
        alias:{ '@':source('renderer/src'), '@shared':source('shared') },
        plugins:[{name:'isolated-settings',setup(builder){
            builder.onLoad({ filter:/[\\/]lib[\\/]settings\.tsx$/ },()=>({contents:settings,loader:'tsx',resolveDir:desktop}))
            builder.onLoad({ filter:/[\\/]assistant-store-hooks\.tsx?$/ },()=>({contents:'export const useAssistantStoreActions=()=>({})',loader:'tsx'}))
            builder.onLoad({ filter:/settings-route-loaders\.tsx?$/ },()=>({contents:'export const preloadSettingsRoute=()=>{}',loader:'tsx'}))
        }}] })
    const html = join(directory,'index.html')
    await writeFile(html,'<div id="root"></div><script src="workspace.js"></script>')
    const harness = join(directory, 'main.cjs')
    await writeFile(harness, `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, 'profile'))});app.disableHardwareAcceleration();const timer=setTimeout(()=>app.exit(1),20000);app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,callback)=>callback({cancel:true}));win.webContents.on('console-message',event=>{console.log(event.message);if(event.message.includes('BROWSER_DRAFTS_PASS')){clearTimeout(timer);app.exit(0)}if(event.message.includes('BROWSER_DRAFTS_FAIL'))app.exit(1)});await win.loadFile(${JSON.stringify(html)})}).catch(error=>{console.error(error);app.exit(1)});`)
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    const linuxCI = process.platform === 'linux' && Boolean(process.env.CI)
    const virtual = linuxCI && !process.env.DISPLAY
    const args = [...(linuxCI ? ['--no-sandbox'] : []), harness]
    const code = await new Promise((done, reject) => {
        const child = spawn(virtual ? 'xvfb-run' : electron, virtual ? ['--auto-servernum', electron, ...args] : args, { cwd: desktop, env, stdio: 'inherit', windowsHide: true })
        child.once('error', reject); child.once('exit', code => done(code ?? 1))
    })
    assert.equal(code, 0, 'rendered drafts')
} finally {
    await rm(directory, { recursive: true, force: true })
}
