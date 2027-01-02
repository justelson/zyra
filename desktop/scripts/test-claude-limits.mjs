// node desktop/scripts/test-claude-limits.mjs [--screenshots]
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
const directory = await mkdtemp(join(tmpdir(), 'zyra-claude-limits-'))
const screenshots = process.argv.includes('--screenshots') ? resolve(desktop, '../docs.local/reviews/claude-limits/screenshots') : null
try {
    await build({
        absWorkingDir: desktop, entryPoints: ['scripts/fixtures/claude-limits.tsx'], outfile: join(directory, 'fixture.js'),
        bundle: true, platform: 'browser', jsx: 'automatic', format: 'iife',
        define: { 'import.meta.env.DEV': 'false', 'import.meta.hot': 'undefined', 'process.env.NODE_ENV': '"test"' },
        alias: { '@': renderer, '@shared': join(desktop, 'src/shared') },
        loader: { '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'dataurl', '.ogg': 'dataurl' },
        plugins: [{ name: 'limits-only', setup(builder) {
            builder.onResolve({ filter: /^@\/lib\/settings$/ }, () => ({ path: 'settings', namespace: 'fixture' }))
            builder.onResolve({ filter: /(settings-route-loaders|ProviderConnections|ProviderModelsPage|UsageSettings)$/ }, () => ({ path: 'other', namespace: 'fixture' }))
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ resolveDir: desktop, contents: path === 'settings'
                ? `import { useState } from 'react'; export function useSettings() {
                    const [settings, set] = useState({assistantUsageDisplayMode:'used', assistantDefaultModel:''})
                    return {settings, updateSettings: patch => set(previous => ({...previous, ...patch}))}
                }`
                : 'export default function Unused(){};export function preloadSettingsRoute(){}' }))
        } }]
    })
    const css = postcss.parse(await readFile(join(renderer, 'index.css'), 'utf8'))
    css.walkAtRules('import', rule => rule.remove())
    const styles = await postcss([tailwind({ ...config, content: [renderer.replaceAll('\\', '/') + '/pages/settings/**/*.{ts,tsx}'] })]).process(css, { from: undefined })
    const tokens = await readFile(join(renderer, 'styles/theme-tokens.css'), 'utf8')
    const font = await readFile(resolve(desktop, '../extensions/zyra-browser-control/assets/font.woff2'), 'base64')
    await writeFile(join(directory, 'app.css'), `${tokens}\n${styles.css}\n@font-face{font-family:Review;src:url(data:font/woff2;base64,${font});font-weight:200 800}:root{--font-ui:Review, sans-serif}body{background:var(--settings-bg);color:var(--settings-text);font-family:var(--font-ui)}main{height:100vh;overflow:auto}`)
    await writeFile(join(directory, 'index.html'), '<!doctype html><html class="dark"><meta charset="utf-8"><link rel="stylesheet" href="app.css"><link rel="stylesheet" href="fixture.css"><main></main><script src="fixture.js"></script></html>')
    if (screenshots) await mkdir(screenshots, { recursive: true })
    await writeFile(join(directory, 'main.cjs'), `
        const { app, BrowserWindow, session } = require('electron')
        const { writeFile } = require('node:fs/promises')
        const { join } = require('node:path')
        const output = ${JSON.stringify(screenshots)}
        app.disableHardwareAcceleration()
        app.commandLine.appendSwitch('force-device-scale-factor', '1')
        app.setPath('userData', join(__dirname, 'profile'))
        app.setPath('sessionData', join(__dirname, 'session'))
        setTimeout(() => app.exit(1), 30000).unref()
        app.whenReady().then(async () => {
            session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !/^(file|data):/.test(request.url) }))
            const win = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, frame: false, useContentSize: true, width: 1080, height: 880,
                webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
            const web = win.webContents
            web.on('console-message', e => { if (e.level === 'error') console.error(e.message) })
            web.on('paint', () => {})
            web.startPainting()
            await win.loadFile(join(__dirname, 'index.html'))
            await web.executeJavaScript('window.limitsTest.run()')
            for (const [name, width, height] of [['both',1080,1620], ['wide',1080,730], ['extra-usage',1080,730], ['narrow',390,800], ['empty',1080,620], ['empty-narrow',390,690]]) {
                await web.executeJavaScript('Promise.resolve(window.limitsTest.clear())')
                win.setContentSize(width, height)
                await web.executeJavaScript('window.limitsTest.preview(' + JSON.stringify(name) + ',' + width + ')')
                if (!output) continue
                web.invalidate()
                await new Promise(resolve => setTimeout(resolve, 180))
                const image = await web.capturePage(undefined, { stayHidden: true, stayAwake: true })
                if (image.isEmpty()) throw Error('Empty screenshot')
                await writeFile(join(output, name + '.png'), image.toPNG())
            }
            if (win.isVisible() || win.isFocused()) throw Error('Fixture took desktop focus')
            win.destroy()
            app.quit()
        }).catch(error => { console.error(error); app.exit(1) })`)
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    const ciLinux = process.platform === 'linux' && process.env.CI
    const virtual = ciLinux && !process.env.DISPLAY
    const args = [...(ciLinux ? ['--no-sandbox'] : []), join(directory, 'main.cjs')]
    const code = await new Promise((accept, reject) => {
        const child = spawn(virtual ? 'xvfb-run' : electron, virtual ? ['--auto-servernum', electron, ...args] : args, { env, stdio: 'inherit', windowsHide: true })
        child.once('error', reject); child.once('exit', accept)
    })
    assert.equal(code, 0, 'Claude Limits renderer checks')
    console.log('PASS: Claude subscription reports, refresh, expiry, provider isolation and wide/narrow Limits layouts')
} finally {
    await rm(directory, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 })
}
