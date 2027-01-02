// node desktop/scripts/test-settings-model-picker.mjs [--screenshots]
// Bundle only the settings consumers. Never start Zyra, its preload or a provider.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import electron from 'electron'
import postcss from 'postcss'
import tailwind from 'tailwindcss'
import config from '../tailwind.config.js'

const desktop = resolve(import.meta.dirname, '..')
const renderer = join(desktop, 'src/renderer/src')
const fixtures = join(desktop, 'scripts/fixtures')
const captures = process.argv.includes('--screenshots') ? resolve(desktop, '../docs.local/reviews/claude-subscription/pickers') : ''
const dir = await mkdtemp(join(tmpdir(), 'zyra-settings-picker-'))
try {
    const entry = join(fixtures, 'settings-model-picker.tsx')
    await build({
        entryPoints: [entry], bundle: true, outfile: join(dir, 'fixture.js'), format: 'iife', jsx: 'automatic',
        loader: { '.svg': 'dataurl', '.png': 'dataurl' }, alias: { '@': renderer, '@shared': join(desktop, 'src/shared') },
        define: { 'import.meta.hot': 'undefined', 'import.meta.env.DEV': 'false', 'process.env.NODE_ENV': '"production"' },
        plugins: [{ name: 'synthetic-settings', setup(builder) {
            builder.onResolve({ filter: /^@\/lib\/settings$|settings-route-loaders$/ }, ({ path }) => ({ path, namespace: 'fixture' }))
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
                contents: 'export const useSettings = () => window.fixtureSettings(); export function preloadSettingsRoute() {}'
            }))
        } }]
    })
    const css = postcss.parse(await readFile(join(renderer, 'index.css'), 'utf8'))
    css.walkAtRules('import', rule => rule.remove())
    const styles = await postcss([tailwind({ ...config, content: [entry, join(renderer, 'pages/settings/*.{ts,tsx}'),
        join(renderer, 'pages/assistant/{AssistantModelPicker,RouteMark}.tsx'), join(renderer, 'pages/settings/providers/PickerVisibility.tsx')] })]).process(css.toString(), { from: undefined })
    const font = await readFile(resolve(desktop, '../extensions/zyra-browser-control/assets/font.woff2'))
    await writeFile(join(dir, 'fixture.css'), [await readFile(join(renderer, 'styles/theme-tokens.css'), 'utf8'), styles.css,
        `@font-face{font-family:SettingsReview;src:url(data:font/woff2;base64,${font.toString('base64')}) format('woff2');font-weight:200 800}
        :root{--font-ui:SettingsReview,Segoe UI,sans-serif}html,body,#root{margin:0;height:100%;font-family:var(--font-ui);background:var(--settings-bg);color:var(--settings-text)}`
    ].join('\n'))
    await writeFile(join(dir, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src data:; img-src data:"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>`)
    if (captures) await mkdir(captures, { recursive: true })
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const code = await new Promise((accept, reject) => {
        const child = spawn(electron, [join(fixtures, 'settings-model-picker-electron.cjs'), dir, captures], { env, stdio: 'inherit', windowsHide: true })
        child.once('error', reject); child.once('exit', accept)
    })
    assert.equal(code, 0, 'Settings picker renderer checks')
} finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
