// node desktop/scripts/test-claude-settings.mjs [--screenshots]
// Disposable renderer only: no Zyra main, preload, account store or network.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import electron from 'electron'
import postcss from 'postcss'
import tailwind from 'tailwindcss'
import config from '../tailwind.config.js'

const desktop = resolve(import.meta.dirname, '..')
const renderer = join(desktop, 'src/renderer/src')
const directory = await mkdtemp(join(tmpdir(), 'zyra-claude-settings-'))
const captures = process.argv.includes('--screenshots') ? resolve(desktop, '../docs.local/reviews/claude-subscription') : ''
try {
    const entry = join(desktop, 'scripts/fixtures/claude-settings.tsx')
    const bundle = await build({
        entryPoints: [entry], bundle: true, write: false, format: 'iife', jsx: 'automatic', platform: 'browser',
        outfile: join(directory, 'fixture.js'), loader: { '.svg': 'dataurl', '.png': 'dataurl' },
        define: { 'import.meta.hot': 'undefined', 'import.meta.env.DEV': 'false', 'process.env.NODE_ENV': '"production"' },
        alias: { '@': renderer, '@shared': join(desktop, 'src/shared') },
        plugins: [{ name: 'isolated-connections', setup(builder) {
            builder.onResolve({ filter: /^@\/lib\/settings$/ }, () => ({ path: 'settings', namespace: 'fixture' }))
            builder.onResolve({ filter: /settings-route-loaders$/ }, () => ({ path: 'routes', namespace: 'fixture' }))
            builder.onResolve({ filter: /(ProviderModelsPage|AccountSettings|UsageSettings)$/ }, args =>
                args.kind === 'dynamic-import' ? { path: 'other-tab', namespace: 'fixture' } : null)
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
                contents: path === 'settings' ? 'export function useSettings(){return window.fixtureSettings()}'
                    : path === 'routes' ? 'export function preloadSettingsRoute(){}' : 'export default function OtherTab(){return null}',
                loader: 'js', resolveDir: desktop
            }))
        } }]
    })
    await writeFile(join(directory, 'fixture.js'), bundle.outputFiles.find(file => file.path.endsWith('.js')).contents)
    const css = postcss.parse(await readFile(join(renderer, 'index.css'), 'utf8'))
    css.walkAtRules('import', rule => rule.remove())
    const styles = await postcss([tailwind({ ...config, content: [entry, join(renderer, 'onboarding/{ConnectOpenAiStep,ProviderSetupDialog,ProviderHelpDialog}.tsx'),
        join(renderer, 'pages/settings/*.{ts,tsx}'), join(renderer, 'pages/settings/providers/*.{ts,tsx}'),
        join(renderer, 'pages/assistant/{AssistantModelPicker,RouteMark}.tsx'),
        join(renderer, 'components/ui/{AnimatedHeight,FileActionsMenu*,ModelProviderForm,ConfirmModal}.tsx')
    ] })]).process(css.toString(), { from: undefined })
    const font = await readFile(resolve(desktop, '../extensions/zyra-browser-control/assets/font.woff2'))
    await writeFile(join(directory, 'fixture.css'), [await readFile(join(renderer, 'styles/theme-tokens.css'), 'utf8'), styles.css,
        bundle.outputFiles.find(file => file.path.endsWith('.css')).text,
        `@font-face{font-family:SettingsReview;src:url(data:font/woff2;base64,${font.toString('base64')}) format('woff2');font-weight:200 800}:root{--font-ui:SettingsReview,Segoe UI,sans-serif}html,body,#root{margin:0;height:100%;font-family:var(--font-ui);background:var(--settings-bg);color:var(--settings-text)}`
    ].join('\n'))
    await writeFile(join(directory, 'index.html'), '<!doctype html><html class="dark"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; font-src data:; img-src data:"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>')
    if (captures) await mkdir(captures, { recursive: true })
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const code = await new Promise((accept, reject) => {
        const child = spawn(electron, [join(desktop, 'scripts/fixtures/claude-settings-electron.cjs'), directory, captures], { env, stdio: 'inherit', windowsHide: true })
        child.once('error', reject); child.once('exit', accept)
    })
    assert.equal(code, 0, 'Claude subscription renderer interactions pass')
} finally {
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('zyra-claude-settings-')) throw new Error('Unexpected fixture cleanup path')
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
