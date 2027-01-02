// Explicit, interactive smoke. No live network or visible window without the respective flags.
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'zyra-fullscreen-'))
const focusOnly = process.argv.includes('--focus-only')
const fixture = name => join(desktop, 'scripts/fixtures/browser-fullscreen' + name)
const source = name => join(desktop, 'src', name)
const output = name => join(dir, name)
const services = {
    'electron-log': 'export default {debug(){},info(){},warn(){},error:console.error}',
    'agent-control': 'export function bindTrustedBrowserTarget(){};export function transferTrustedBrowserTargetOwner(){}',
    'browser-threat-protection-service': 'export const getBrowserThreatProtectionService=()=>null',
    'browser-extension-manager': 'export const getBrowserExtensionManager=()=>({ loadEnabled:async()=>{} })',
    'browser-web-store-install': 'export class BrowserWebStoreInstall{}',
    'browser-preview-developer-handlers': 'export function assertBrowserPreviewDeveloperTransferable(){};export function transferBrowserPreviewDeveloperOwner(){}',
    'browser-local-file-service': 'export const authorizeBrowserLocalAddress=()=>{},chooseBrowserLocalFile=()=>{},getBrowserLocalFilePresentation=()=>null,isAuthorizedBrowserLocalFileUrl=()=>false,revokeBrowserLocalFilesForTab=()=>{}',
    'browser-preview-handlers': `import {session} from 'electron'
        export const getGlobalBrowserSession=()=>session.fromPartition('fullscreen-test')
        export const getNamedBrowserSession=()=>{throw Error('Unexpected named profile')}
        export const profileSession=getGlobalBrowserSession
        export const isSafeBrowserNavigationUrl=url=>['127.0.0.1','www.youtube.com'].includes(new URL(url).hostname)
        export const registerBrowserPermissionTarget=page=>{page.setAudioMuted(true);page.setWindowOpenHandler(()=>({action:'deny'}))}
        export const createIncognitoBrowserSession=()=>{},disposeIncognitoBrowserSession=()=>{},scheduleGlobalBrowserProfileFlush=()=>{},transferBrowserPermissionTargetOwner=()=>{}`
}
const isolated = { name: 'test-services', setup(builder) {
    builder.onResolve({ filter: /.*/ }, ({path}) => {
        const name = path.split('/').pop()
        if (Object.hasOwn(services, name)) return { path: name, namespace: 'fixture' }
    })
    builder.onLoad({ filter: /.*/, namespace:'fixture' }, ({path}) => ({ contents: services[path], resolveDir: desktop }))
} }
try {
    const common = { bundle: true, platform: 'node', format: 'cjs', external: ['electron'] }
    await build({ ...common, entryPoints: [focusOnly ? join(desktop, 'scripts/fixtures/browser-focus-main.cjs') : fixture('-main.cjs')], outfile: output('main.cjs'), plugins: [isolated] })
    await build({ ...common, entryPoints: [fixture('-preload.cjs')], outfile: output('preload.cjs') })
    const defaults = JSON.stringify(source('shared/preferences/default-settings.ts'))
    const settings = "import {DEFAULT_DEVICE_SETTINGS} from " + defaults + ";const settings={...DEFAULT_DEVICE_SETTINGS,assistantBrowserNewTabBackgroundMode:'off'};export const getThemeAppearance=()=> 'dark',useSettings=()=>({settings, updateSettings:async()=>{}})"
    await build({ entryPoints:[fixture('.tsx')], outfile:output('workspace.js'), bundle:true, format:'iife', jsx:'automatic', platform:'browser',
        loader: { '.svg':'dataurl','.png':'dataurl','.css':'empty','.woff2':'dataurl' },
        define: { 'import.meta.hot':'undefined','import.meta.env.DEV':'true', ...(focusOnly ? {'process.env.NODE_ENV':'"production"'} : {}) },
        alias:{ '@':source('renderer/src'), '@shared':source('shared') },
        plugins:[{name:'isolated-settings',setup(builder){
            if (focusOnly) builder.onLoad({filter:/[\\/]FileEntryIcon\.tsx$/},()=>({contents:'export const FileEntryIcon=()=>null'}))
            builder.onLoad({ filter:/[\\/]lib[\\/]settings\.tsx$/ },()=>({contents:settings,loader:'tsx',resolveDir:desktop}))
            builder.onLoad({ filter:/[\\/]assistant-store-hooks\.tsx?$/ },()=>({contents:'export const useAssistantStoreActions=()=>({})',loader:'tsx'}))
            builder.onLoad({ filter:/settings-route-loaders\.tsx?$/ },()=>({contents:'export const preloadSettingsRoute=()=>{}',loader:'tsx'}))
        }}] })
    if (focusOnly && !process.argv.includes('--screenshots')) {
        // Only slot geometry and focusability matter; avoid compiling the app stylesheet.
        await writeFile(output('workspace.css'), `.flex{display:flex}.flex-col{flex-direction:column}.flex-1{flex:1}.relative{position:relative}.absolute{position:absolute}.inset-0{inset:0}.h-screen{height:100vh}.h-10{height:40px}.hidden{display:none}.invisible{visibility:hidden}.overflow-hidden{overflow:hidden}.min-h-0{min-height:0}.min-w-0{min-width:0}aside[role=dialog],section[aria-label="Browser downloads"]{width:310px;right:0;bottom:0}`)
    } else {
        const {default:postcss} = await import('postcss')
        const {default:tailwind} = await import('tailwindcss')
        const {default:config} = await import('../tailwind.config.js')
        const css = postcss.parse(await readFile(source('renderer/src/index.css'),'utf8'))
        css.walkAtRules('import',rule=>rule.remove())
        const styles = await postcss([tailwind({...config,content:[source('renderer/src/pages/assistant/AssistantBrowser*.tsx'),fixture('.tsx')]})]).process(css.toString(),{from:undefined})
        await writeFile(output('workspace.css'),await readFile(source('renderer/src/styles/theme-tokens.css'),'utf8')+'\n'+styles.css)
    }
    await writeFile(output('index.html'),'<!doctype html><html class="dark"><head><link rel="stylesheet" href="workspace.css"><title>Zyra Dev Light · Browser fullscreen test</title></head><body style="margin:0"><div id="root"></div><script src="workspace.js"></script></body></html>')
    await writeFile(output('player.html'),await readFile(fixture('-player.html')))
    const env = {...process.env}
    delete env.ELECTRON_RUN_AS_NODE
    const args = focusOnly ? process.argv.slice(2).filter(item=>item==='--screenshots') : process.argv.slice(2).filter(item=>['--visible','--youtube','--trace','--maximized'].includes(item))
    process.exitCode = await new Promise((done,reject)=>{
        const child=spawn(electron,[output('main.cjs'),...args],{cwd:desktop,env,stdio:'inherit',windowsHide:!args.includes('--visible'),shell:false})
        child.once('error',reject); child.once('exit',code=>done(code??1))
    })
} finally {
    if(dirname(resolve(dir))!==resolve(tmpdir())||!basename(dir).startsWith('zyra-fullscreen-'))throw new Error('Unexpected fullscreen test path')
    await rm(dir,{recursive:true,force:true,maxRetries:4})
}
