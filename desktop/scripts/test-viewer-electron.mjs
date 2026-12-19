// Real renderer interaction test. No running Zyra process, account or dev profile required.
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electron from 'electron'
import { createServer } from 'vite'
import tailwindcss from 'tailwindcss'
import theme from '../tailwind.config.js'
import { monacoEditorStylesPlugin } from './maint/monaco-editor-styles.mjs'

const desktop = resolve(import.meta.dirname, '..')
const renderer = join(desktop, 'src/renderer/src')
const fixture = join(desktop, 'scripts/fixtures/viewer')
const services = join(fixture, 'services.ts')
const scratch = await mkdtemp(join(tmpdir(), 'zyra-viewer-test-'))
let server
try {
    server = await createServer({
        root: desktop, configFile: false, logLevel: 'error', publicDir: false,
        cacheDir: join(desktop, 'node_modules/.vite-viewer-test'),
        plugins: [monacoEditorStylesPlugin()],
        esbuild: { jsx: 'automatic' }, worker: { format: 'es' },
        optimizeDeps: { exclude: ['@silurus/ooxml'], entries: ['scripts/fixtures/viewer/index.html'],
            include: ['@milkdown/kit/core', '@milkdown/kit/preset/commonmark', '@milkdown/kit/preset/gfm', '@milkdown/kit/plugin/clipboard', '@milkdown/kit/plugin/history', '@milkdown/kit/plugin/indent', '@milkdown/kit/prose/commands', '@milkdown/kit/prose/model', '@milkdown/kit/prose/view', '@milkdown/kit/prose/history'] },
        resolve: { alias: [
            { find: /^@\/lib\/(settings|useWindowChrome|product-analytics|assistant\/(assistant-store-core|assistant-store-hooks|selectors))$/, replacement: services },
            { find: 'decode-named-character-reference', replacement: join(desktop,'node_modules/decode-named-character-reference/index.js') },
            { find: '@', replacement: renderer }, { find: '@shared', replacement: join(desktop,'src/shared') }
        ] },
        css: { postcss: { plugins: [tailwindcss({ ...theme, content: [join(renderer, 'components/ui/**/*.{ts,tsx}').replaceAll('\\','/')] })] } },
        server: { host: '127.0.0.1', port: 0, watch: null }
    })
    await server.listen()
    const url = new URL('/scripts/fixtures/viewer/index.html', server.resolvedUrls.local[0])
    const env = { ...process.env, ZYRA_VIEWER_TEST_URL:url.href, ZYRA_VIEWER_TEST_DIR:scratch }; delete env.ELECTRON_RUN_AS_NODE
    const args = [join(fixture,'electron.cjs')]
    if (process.argv.includes('--screenshots')) args.push('--screenshots')
    const child = spawn(electron, args, { cwd: desktop, windowsHide: true, stdio: 'inherit', env })
    const code = await new Promise((ok, fail) => { child.once('exit',ok);child.once('error',fail) })
    if (code !== 0) throw Error(`Viewer test exited ${code}`)
} finally {
    await server?.close()
    await rm(scratch, {recursive:true, force:true, maxRetries:5})
}
