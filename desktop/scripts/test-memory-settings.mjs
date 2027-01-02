// node desktop/scripts/test-memory-settings.mjs [--screenshots]
// Only the memory Settings routes, in a disposable profile. No Zyra startup or SDK.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import electron from 'electron'
import postcss from 'postcss'
import tailwind from 'tailwindcss'
import config from '../tailwind.config.js'

const desktop = resolve(import.meta.dirname, '..')
const renderer = join(desktop, 'src/renderer/src')
const entry = join(import.meta.dirname, 'fixtures/memory-settings.tsx')
// Chromium expands a Windows 8.3 TEMP alias when it navigates. Use the same
// canonical path for the bundle and the exact trusted file URL, never a prefix.
const dir = await mkdtemp(join(await realpath(tmpdir()), 'zyra-memory-settings-'))
const captures = process.argv.includes('--screenshots') ? await mkdtemp(join(tmpdir(), 'zyra-memory-captures-')) : ''
try {
    if (captures) console.log('Synthetic captures:', captures)
    const runtime = join(dir, 'src/memory')
    await mkdir(runtime, { recursive: true })
    for (const file of ['memory-policy.mjs', 'zyra-memory-model-preferences.mjs', 'memory-actions.mjs', 'memory-privacy.mjs']) {
        const url = pathToFileURL(resolve(desktop, '../src/memory', file)).href
        await writeFile(join(runtime, file), `export * from ${JSON.stringify(url)}`)
    }
    const nodeBundle = { bundle: true, platform: 'node', format: 'cjs', external: ['electron'] }
    await build({ ...nodeBundle, outfile: join(dir, 'preload.cjs'), stdin: { resolveDir: desktop, contents: `
        import { contextBridge } from 'electron'
        import { createMemoryAdapter } from './src/preload/adapters/memory-adapter'
        contextBridge.exposeInMainWorld('fixtureMemory', createMemoryAdapter().memory)` } })
    await build({ ...nodeBundle, outfile: join(dir, 'main.cjs'), entryPoints: [join(import.meta.dirname, 'fixtures/memory-settings-electron.cjs')],
        plugins: [{ name: 'isolated-runtime-root', setup(builder) {
            builder.onResolve({ filter: /\/zyra-root$/ }, ({ path }) => ({ path, namespace: 'fixture' }))
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const resolveZyraRoot = () => __dirname' }))
        } }] })
    await build({ entryPoints: [entry], bundle: true, outfile: join(dir, 'fixture.js'), format: 'iife', jsx: 'automatic',
        loader: { '.svg': 'dataurl', '.png': 'dataurl' }, alias: { '@': renderer, '@shared': join(desktop, 'src/shared') },
        define: { 'import.meta.hot': 'undefined', 'import.meta.env.DEV': 'false', 'process.env.NODE_ENV': '"production"' },
        plugins: [{ name: 'synthetic-settings', setup(builder) {
            builder.onResolve({ filter: /^@\/lib\/settings$|settings-route-loaders$/ }, ({ path }) => ({ path, namespace: 'fixture' }))
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
                contents: 'export const useSettings = () => window.fixtureSettings(); export function preloadSettingsRoute() {}'
            }))
        } }] })
    const css = postcss.parse(await readFile(join(renderer, 'index.css'), 'utf8'))
    css.walkAtRules('import', rule => rule.remove())
    const styles = await postcss([tailwind({ ...config, content: [entry,
        join(renderer, 'pages/settings/{*Memory*,Settings*,settings-layout,ModelCompactionSettings,ChatDefaultModelPicker}.tsx'),
        join(renderer, 'pages/assistant/{AssistantModelPicker,RouteMark}.tsx')] })]).process(css.toString(), { from: undefined })
    const font = await readFile(resolve(desktop, '../extensions/zyra-browser-control/assets/font.woff2'))
    await writeFile(join(dir, 'fixture.css'), [await readFile(join(renderer, 'styles/theme-tokens.css'), 'utf8'), styles.css,
        `@font-face{font-family:SettingsReview;src:url(data:font/woff2;base64,${font.toString('base64')}) format('woff2');font-weight:200 800}
        :root{--font-ui:SettingsReview,Segoe UI,sans-serif}html,body,#root{margin:0;height:100%;font-family:var(--font-ui);background:var(--settings-bg);color:var(--settings-text)}`
    ].join('\n'))
    await writeFile(join(dir, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src data:; img-src data:"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>`)
    const env = { ...process.env, ZYRA_DATA_ROOT: join(dir, 'data') }
    delete env.ELECTRON_RUN_AS_NODE
    const code = await new Promise((accept, reject) => {
        const child = spawn(electron, [join(dir, 'main.cjs'), captures, `--user-data-dir=${join(dir, 'profile')}`], { env, stdio: 'inherit', windowsHide: true })
        child.once('error', reject); child.once('exit', accept)
    })
    assert.equal(code, 0, 'Hidden memory Settings checks')
} finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
}
