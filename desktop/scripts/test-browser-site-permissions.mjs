import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import electron from 'electron'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = await mkdtemp(join(tmpdir(), 'zyra-site-permissions-'))
try {
    const main = join(root, 'main.cjs')
    await build({
        entryPoints: [join(desktop, 'scripts/fixtures/browser-site-permissions.ts')], outfile: main,
        bundle: true, platform: 'node', format: 'cjs', external: ['electron'],
        plugins: [{ name: 'isolated-browser-services', setup(b) {
            const services = {
                'browser-adblock-service': 'export const getBrowserAdBlockService = () => null',
                'browser-download-service': 'export const getBrowserDownloadService = () => ({attachSession(){}, registerTarget(){}, transferTargetOwner(){}})',
                'browser-local-file-service': 'export const ensureBrowserLocalFileProtocol = () => {}',
                'browser-profile-data': 'export class BrowserProfileData {}',
                'browser-preview-developer-handlers': 'export async function inheritBrowserPreviewPresentation(){}; export function openBrowserPreviewDevTools(){}',
                'browser-background-service': 'export const getBrowserBackgroundService = () => null',
                'browser-threat-protection-service': 'export const getBrowserThreatProtectionService = () => null',
                'protected-media-service': 'export const getProtectedMediaStatus = () => null, initializeProtectedMedia = () => {}',
                'browser-new-tab-service': 'export const fetchGoogleBrowserSearchSuggestions = () => null',
                'browser-favicon-service': 'export const getBrowserPageIcon = () => null',
                'browser-link-preview': 'export const fetchBrowserLinkPreview = () => null',
                'electron-log': 'export default console'
            }
            b.onResolve({ filter: /.*/ }, ({ path }) => {
                const name = path.split('/').at(-1)
                if (Object.hasOwn(services, name)) return { path: name, namespace: 'fixture' }
            })
            b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: services[path], loader: 'js' }))
        } }]
    })
    await build({
        stdin: { contents: `import {contextBridge} from 'electron'; import { createBrowserSiteAdapter } from './src/preload/adapters/browser-site-adapter'; import { createNativeOverlayAdapter } from './src/preload/adapters/native-overlay-adapter'; contextBridge.exposeInMainWorld('devscope',{browserSite:createBrowserSiteAdapter(), ...(location.search === '?native' ? createNativeOverlayAdapter() : {})})`, resolveDir: desktop },
        outfile: join(root, 'preload.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron']
    })
    await build({
        stdin: { contents: `import {createRoot} from 'react-dom/client'; import {BrowserSiteControls} from './src/renderer/src/components/BrowserSiteControls'; createRoot(document.getElementById('root')).render(<BrowserSiteControls tabId={location.search === '?popup' ? 'popup' : 'tab'} />)`, loader: 'tsx', resolveDir: desktop },
        outfile: join(root, 'ui.js'), jsx: 'automatic', format: 'iife', bundle: true, platform: 'browser',
        alias: { '@shared': join(desktop, 'src/shared'), '@': join(desktop, 'src/renderer/src') },
        define: { 'import.meta.hot': 'false', 'process.env.NODE_ENV': '"production"' }
    })
    await writeFile(join(root, 'index.html'), `<link rel="stylesheet" href="ui.css"><style>
        * { box-sizing:border-box } body { margin:0; padding:18px; background:#15161a; font:13px 'Segoe UI'; color:#eee;
        --color-card:#25262a; --color-text:#f2f2f2; --color-text-secondary:#c7c9ce; --surface-divider:#ffffff25; --accent-primary:#7db7ff; --surface-hover:#ffffff15 }
        body.light {background:#f3f4f8;--color-card:white;--color-text:#101113;--color-text-secondary:#56595e;--surface-divider:#0002;--accent-primary:#1454af;--surface-hover:#0001}
        button {border:none;background:none} #root{display:flex}</style><div id="root"></div><script src="ui.js"></script>`)
    const env = { ...process.env, ZYRA_PERMISSION_FIXTURE: root }
    if (process.argv.includes('--screenshots')) {
        env.ZYRA_PERMISSION_IMAGES = join(desktop, '../docs.local/reviews/claude-subscription/site-permissions')
        await mkdir(env.ZYRA_PERMISSION_IMAGES, {recursive:true})
    } else delete env.ZYRA_PERMISSION_IMAGES
    delete env.ELECTRON_RUN_AS_NODE
    for (const phase of ['initial', 'restart']) {
        const code = await new Promise((done, reject) => {
            const child = spawn(electron, [main, phase], { env, windowsHide: true, stdio: 'inherit' })
            const timeout = setTimeout(() => { console.error(`Site fixture timed out (${phase})`); child.kill() }, 65000)
            child.once('error', reject)
            child.once('exit', code => { clearTimeout(timeout); done(code) })
        })
        assert.equal(code, 0, `Browser site permissions fixture (${phase})`)
    }
} finally {
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
}
