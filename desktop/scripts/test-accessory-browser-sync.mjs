import { build } from 'esbuild'
import postcss from 'postcss'
import tailwind from 'tailwindcss'
import config from '../tailwind.config.js'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const rendererSource = join(desktop, 'src/renderer/src')
const sharedSource = join(desktop, 'src/shared')
const fixture = join(desktop, 'scripts/fixtures/accessory-browser-sync.tsx')
const directory = await mkdtemp(join(tmpdir(), 'zyra-accessory-browser-sync-'))
const successMessage = 'Accessory Browser React synchronization: bounded loop, idempotence, local mutations, transfers, and bootstrap race: ok'

const resolveSource = (base, relativePath) => {
    const path = join(base, relativePath)
    for (const extension of ['', '.ts', '.tsx']) {
        if (existsSync(`${path}${extension}`)) return `${path}${extension}`
    }
    return path
}

const fixturePlugin = {
    name: 'accessory-browser-sync-fixture',
    setup(context) {
        context.onResolve({ filter: /AssistantBrowserWorkspace$/ }, () => ({ path: 'assistant-browser-workspace', namespace: 'sync-fixture' }))
        context.onResolve({ filter: /FilePreviewModal$/ }, () => ({ path: 'file-preview-modal', namespace: 'sync-fixture' }))
        context.onResolve({ filter: /file-preview\/useFilePreview$/ }, () => ({ path: 'use-file-preview', namespace: 'sync-fixture' }))
        context.onResolve({ filter: /AssistantInspectorDeveloperToast$/ }, () => ({ path: 'developer-toast', namespace: 'sync-fixture' }))
        context.onResolve({ filter: /^@\/lib\/useWindowChrome$/ }, () => ({ path: 'window-chrome', namespace: 'sync-fixture' }))
        context.onResolve({ filter: /^@\/lib\/settings$/ }, () => ({ path: 'tab-settings', namespace: 'sync-fixture' }))
        context.onResolve({ filter: /AccessoryHeaderContext$/ }, () => ({ path: 'header-context', namespace: 'sync-fixture' }))
        context.onResolve({ filter: /IncognitoIcon$/ }, () => ({ path: 'incognito-icon', namespace: 'sync-fixture' }))
        context.onResolve({ filter: /^@\// }, (args) => ({ path: resolveSource(rendererSource, args.path.slice(2)) }))
        context.onResolve({ filter: /^@shared\// }, (args) => ({ path: resolveSource(sharedSource, args.path.slice('@shared/'.length)) }))
        context.onResolve({ filter: /.*/, namespace: 'sync-fixture' }, (args) => {
            if (args.path === fixture) return { path: fixture }
            return context.resolve(args.path, { kind: args.kind, resolveDir: desktop })
        })
        context.onLoad({ filter: /.*/, namespace: 'sync-fixture' }, (args) => {
            if (args.path === 'window-chrome') return { loader: 'js', contents: 'export const useWindowChrome = () => ({ policy: { customWindowControls: true }, isMaximized: false })' }
            if (args.path === 'assistant-browser-workspace') return { loader: 'tsx', contents: `export { SyntheticAssistantBrowserWorkspace as AssistantBrowserWorkspace } from ${JSON.stringify(fixture)};` }
            if (args.path === 'file-preview-modal') return { loader: 'tsx', contents: 'export default function FilePreviewModal(){ return null }' }
            if (args.path === 'use-file-preview') return { loader: 'tsx', contents: `export function useFilePreview(){ const noop=()=>undefined; return { previewFile:null, previewTabs:[], activePreviewTabId:null, previewContent:'', loadingPreview:false, previewTruncated:false, previewSize:0, previewBytes:0, previewModifiedAt:null, previewMediaItems:[], openPreview:async()=>undefined, openPreviewInNewTab:async()=>undefined, setActivePreviewTab:noop, closePreviewTab:noop, reorderPreviewTabs:noop, closePreview:noop } }` }
            if (args.path === 'developer-toast') return { loader: 'tsx', contents: `export function useAssistantInspectorDeveloperToast(){ return { developerToast:null, showDeveloperToast:()=>undefined, dismissDeveloperToast:()=>undefined } } export function AssistantInspectorDeveloperToast(){ return null }` }
            if (args.path === 'tab-settings') return { loader: 'tsx', resolveDir: desktop, contents: `import { useState } from 'react'; export function useSettings(){ const [vertical, setVertical] = useState(false); window.fixtureSetTabOrientation = setVertical; return { settings: { assistantBrowserVerticalTabs: vertical }, updateSettings: (patch) => setVertical(patch.assistantBrowserVerticalTabs) } }` }
            if (args.path === 'header-context') return { loader: 'tsx', resolveDir: desktop, contents: `import { createPortal } from 'react-dom'; export function AccessoryHeaderPortal({children}){ return createPortal(children, document.getElementById('fixture-header-slot')) }` }
            return { loader: 'tsx', contents: 'export function IncognitoIcon(){ return null } export function AssistantBrowserPageIcon(){ return null }' }
        })
    }
}

try {
    const bundle = join(directory, 'fixture.js')
    await build({
        entryPoints: [fixture],
        outfile: bundle,
        bundle: true,
        platform: 'browser',
        format: 'iife',
        jsx: 'automatic',
        plugins: [fixturePlugin],
        logLevel: 'silent'
    })
    const css = await postcss([tailwind({ ...config, content: [join(rendererSource, 'pages/accessories/*Browser*.tsx'), join(rendererSource, 'pages/accessories/AccessoryWindowHeader.tsx'), join(desktop, 'scripts/fixtures/accessory-browser-sync.tsx'), join(rendererSource, 'components/ui/FileActionsMenu.tsx'), join(rendererSource, 'components/ui/AnchoredMenuPopover.tsx'), join(rendererSource, 'pages/settings/appearance/ZyraColorPicker.tsx')] })]).process('@tailwind base;@tailwind utilities;', { from: undefined })
    await writeFile(join(directory, 'index.html'), `<!doctype html><html><head><style>${css.css} :root{--surface-topbar:#0e1115;--surface-floating:#171c22;--settings-control:#14191f;--settings-text:#f4f7fc;--settings-text-muted:#939eac;--settings-border:#343940;--settings-border-strong:#535a63;--accent-primary:#84c2ff;--accent-contrast:#101318;--surface-divider:#26292e;--surface-hover:#1c232a;--surface-active:#22292f;--surface-inspector-tab:#15191e;--color-text:#f4f7fc;--color-text-secondary:#cad2de;--color-text-muted:#939eac;--color-card:#15191e;background:#0c1014;color:#eee;font:14px 'Segoe UI'} [data-synthetic-workspace]{flex:1;min-width:0;background:#20252b}</style><link rel="stylesheet" href="./fixture.css"></head><body><script src="./fixture.js"></script></body></html>`)
    const main = join(directory, 'main.cjs')
    await writeFile(main, `const { app, BrowserWindow } = require('electron');
app.setPath('userData',${JSON.stringify(join(directory, 'profile'))});
${process.argv.includes('--host-reduced-motion') ? "app.commandLine.appendSwitch('force-prefers-reduced-motion');" : ''}
if(process.env.ZYRA_RAIL_CAPTURE) app.disableHardwareAcceleration();
const deadline=setTimeout(()=>{console.error('Accessory Browser React synchronization test timed out');app.exit(1)},15000);
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:900,height:650,webPreferences:{offscreen:true,backgroundThrottling:false,contextIsolation:true,nodeIntegration:false,sandbox:true}});
 win.webContents.setFrameRate(60);
 win.webContents.on('paint',()=>{});
 win.webContents.on('console-message',(_event,_level,message)=>{
   // This suite animates several independent rail layouts. Bound inactivity, not the sum of all their paint times.
   if(message.startsWith('rail-capture:')) deadline.refresh();
   if(message.startsWith('rail-capture:') && process.env.ZYRA_RAIL_CAPTURE) {
     const name=message.split(':')[1];
     const sites=['horizontal-sites','expanded-sites','collapsed-sites','overflow-sites','pins-only','pins-wide'].includes(name);
     if(sites || ['compact','opening','open','menu','create','grouped','search','custom'].includes(name)) {
       win.webContents.invalidate();
       win.webContents.capturePage(sites ? {x:0,y:0,width:450,height:410} : {x:0,y:34,width:['search','create','custom'].includes(name)?328:252,height:name==='custom'?565:375}).then(image=>{
         if(image.isEmpty())throw Error('Empty frame: '+name);
         require('node:fs').writeFileSync(require('node:path').join(process.env.ZYRA_RAIL_CAPTURE,name+'.png'),image.toPNG());
       }).catch(error=>{console.error(error);app.exit(1)});
     }
   }
   console.log(message);
   if(message.startsWith('rail-failed:'))app.exit(1);
   if(message.includes(${JSON.stringify(successMessage)})){clearTimeout(deadline);app.exit(0)}
 });
 // Exercise the animated rail even when Windows has disabled system animations.
 await win.loadURL('about:blank');
 win.webContents.debugger.attach('1.3');
 await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
 await win.loadFile(${JSON.stringify(join(directory, 'index.html'))});
 setTimeout(async()=>{
   if (win.isDestroyed()) return;
   const failure=await win.webContents.executeJavaScript('globalThis.__testFailed || null').catch(error=>String(error));
   if(failure){console.error(failure);clearTimeout(deadline);app.exit(1)}
 },2500);
}).catch(error=>{console.error(error);clearTimeout(deadline);app.exit(1)});`)
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const virtual = process.platform === 'linux' && Boolean(process.env.CI) && !process.env.DISPLAY
    const args = [...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : []), main]
    process.exitCode = await new Promise((done, reject) => {
        const child = spawn(virtual ? 'xvfb-run' : electronPath, virtual ? ['--auto-servernum', electronPath, ...args] : args, {
            cwd: desktop,
            env,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            shell: false
        })
        let output = ''
        child.stdout.on('data', (chunk) => { output += String(chunk); process.stdout.write(chunk) })
        child.stderr.on('data', (chunk) => { output += String(chunk); process.stderr.write(chunk) })
        child.once('error', reject)
        child.once('exit', (code) => done(code === 0 && output.includes(successMessage) ? 0 : code || 1))
    })
} finally {
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('zyra-accessory-browser-sync-')) {
        throw new Error('Unexpected Accessory Browser synchronization cleanup path')
    }
    await rm(directory, { recursive: true, force: true })
}
