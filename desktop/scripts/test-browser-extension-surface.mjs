import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import electron from 'electron'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const root = await mkdtemp(join(tmpdir(), 'zyra-extension-surface-'))
try {
    const main = join(root, 'main.cjs')
    await build({entryPoints:[join(desktop,'scripts/fixtures/browser-extension-surface.ts')],outfile:main,
        bundle:true, platform:'node', format:'cjs', external:['electron','better-sqlite3','node-pty'],
        define:{'import.meta.url':JSON.stringify(pathToFileURL(main).href)},
        plugins:[{name:'disposable-sessions',setup(b) {
            b.onResolve({filter:/browser-preview-handlers$/},()=>({path:join(desktop,'scripts/fixtures/accessory-browser-native-services.ts')}))
        }}]})
    await build({stdin:{contents:`import {contextBridge} from 'electron'
        import {createBrowserViewAdapter} from './src/preload/adapters/browser-view-adapter'
        import {createProjectsAdapter} from './src/preload/adapters/projects-adapter'
        import {createNativeOverlayAdapter} from './src/preload/adapters/native-overlay-adapter'
        const {listBrowserExtensions,requestBrowserExtensionReview,onBrowserExtensionReview,approveBrowserExtensionFromWebStore,discardBrowserExtensionFromWebStore,inspectBrowserExtensionFromWebStore}=createProjectsAdapter()
        contextBridge.exposeInMainWorld('devscope',{...createBrowserViewAdapter(),...createNativeOverlayAdapter(),listBrowserExtensions,requestBrowserExtensionReview,onBrowserExtensionReview,approveBrowserExtensionFromWebStore,discardBrowserExtensionFromWebStore,inspectBrowserExtensionFromWebStore})`,resolveDir:desktop},
        bundle:true,platform:'node',external:['electron'],outfile:join(root,'preload.cjs')})
    await build({stdin:{contents:`import {createRoot} from 'react-dom/client'
        import {ExtensionReviewHost} from './src/renderer/src/components/ExtensionReviewHost'
        import {AssistantBrowserExtensionButton} from './src/renderer/src/pages/assistant/AssistantBrowserExtensionButton'
        createRoot(document.body).render(<><AssistantBrowserExtensionButton className=""/><ExtensionReviewHost tabId={location.hash.slice(1)}/><ExtensionReviewHost/></>)`,loader:'tsx',resolveDir:desktop},
        outfile:join(root,'shell.js'),bundle:true,jsx:'automatic',platform:'browser',define:{'import.meta.hot':'false','process.env.NODE_ENV':'"production"'},
        alias:{'@':join(desktop,'src/renderer/src'),'@shared':join(desktop,'src/shared')}})
    await writeFile(join(root,'shell.html'),`<!doctype html><link rel="stylesheet" href="shell.css"><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;position:relative;font:14px system-ui;--color-card:#242628;--color-text:white;--accent-primary:#3567cd;--surface-divider:#8884}</style><body><script src="shell.js"></script></body>`)
    const env = {...process.env, ZYRA_SURFACE_ROOT:root}
    if (process.argv.includes('--screenshots')) {
        env.ZYRA_EXTENSION_REVIEW_SHOTS = join(desktop, '../docs.local/reviews/shared-chats-browser')
        await mkdir(env.ZYRA_EXTENSION_REVIEW_SHOTS, {recursive:true})
    }
    delete env.ELECTRON_RUN_AS_NODE
    for (const phase of ['listing','restart']) {
        const status = await new Promise((done,reject)=>{
            const child = spawn(electron,[main,phase,`--user-data-dir=${join(root,'profile')}`],{env,windowsHide:true,stdio:'inherit'})
            const limit = setTimeout(() => {
                console.error(`Hidden extension surface timed out: ${phase}`)
                child.kill()
            }, 120_000)
            child.once('error',reject)
            child.once('exit',code=>{clearTimeout(limit);done(code)})
        })
        assert.equal(status,0,`Browser review surface: ${phase}`)
    }
} finally { await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:150}) }
