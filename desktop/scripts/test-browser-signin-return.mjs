import { build } from 'esbuild'
import electron from 'electron'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'signin-check-'))
try {
    const outfile = join(root, 'main.cjs')
    await build({ entryPoints: ['scripts/browser-signin-fixture.cjs'], outfile, platform: 'node', bundle: true,
        external: ['electron'], plugins: [{ name: 'isolated-shell', setup(builder) {
            builder.onResolve({ filter: /(?:electron-log|browser-input-ownership|keybindings|trusted-ipc|browser-guest-context-menu|browser-preview-.*handlers|trusted-guest-registry|browser-threat-protection-service)$/ }, () => ({ path: 'shell', namespace: 'fixture' }))
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
                const noop = () => {}
                module.exports = {
                    debug: noop, warn: noop, error: noop, isBackgroundBrowserInput: () => true,
                    mayActivateBrowserShell: () => false, setBackgroundBrowserPage: noop,
                    registerBrowserGuestContextMenu: noop, registerBrowserPermissionTarget: noop,
                    trustedBrowserGuests: {findByGuestId: noop}, getGlobalBrowserSession: noop,
                    getBrowserThreatProtectionService: noop, inheritBrowserPreviewPresentation: async () => {},
                    isSafeBrowserNavigationUrl: url => global.allowed.has(new URL(url).origin)
                }` }))
        }}] })
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawnSync(electron, [`--user-data-dir=${root}`, '--disable-background-networking', '--no-proxy-server', outfile], { env, stdio: 'inherit', timeout: 45000 })
    process.exitCode = child.status ?? 1
} finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
