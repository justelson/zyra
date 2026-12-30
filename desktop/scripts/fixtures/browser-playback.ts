import { app, BrowserWindow, session, type Session } from 'electron'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { BrowserAdBlockService, ZyraElectronBlocker } from '../../src/main/browser-adblock-service'
import { writeFile } from 'node:fs/promises'

const root = process.env.ZYRA_PLAYBACK_ROOT!
app.setPath('userData', join(root, 'disposable'))
app.commandLine.appendSwitch('disable-background-networking')
app.on('window-all-closed', () => {})
const report = (result: object) => console.log('PLAYBACK:' + JSON.stringify(result))
const watch = 'https://www.youtube.com/watch?v=jNQXAC9IVRw' // short public spoken clip
function category(url: string) {
    const { hostname, pathname } = new URL(url)
    if (hostname.endsWith('.googlevideo.com')) return pathname.startsWith('/videoplayback') ? 'transport' : 'cdn'
    if (hostname.endsWith('.doubleclick.net') || hostname.endsWith('.googlesyndication.com')) return 'ad'
    if (pathname.endsWith('/player')) return 'player'
    if (pathname.endsWith('/base.js')) return 'playerScript'
    return 'other'
}

type FilterSample = { lookups: number; selectedScripts: number; appliedStyles: boolean }
async function trial(s: Session, mode: string, run: number, filter: FilterSample) {
    const requests: Record<string, number> = {}
    const count = (name: string) => { requests[name] = (requests[name] ?? 0) + 1 }
    s.webRequest.onCompleted(d => count(category(d.url) + ':' + Math.trunc(d.statusCode / 100) + 'xx'))
    s.webRequest.onErrorOccurred(d => count(category(d.url) + (d.error === 'net::ERR_BLOCKED_BY_CLIENT' ? ':blocked' : ':failed')))
    const window = new BrowserWindow({ show: false, focusable: false, width: 1240, height: 780,
        webPreferences: { session: s, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    const page = window.webContents
    page.setAudioMuted(true)
    page.setWindowOpenHandler(() => ({ action: 'deny' }))
    let navigations = 0, aborted = false, failed = false, firstMs = 0, seekRequested = false, afterSeek = false, interrupted = false, wall = false
    let previous = 0, mediaError = 0, buffering = 0, stalls = 0, lastFrames = 0, playerError = false
    page.on('did-navigate', () => { navigations++ })
    const started = Date.now()
    void page.loadURL(watch).catch(error => {
        if (error?.code === 'ERR_ABORTED' || error?.errno === -3) aborted = true
        else failed = true
    })
    try {
        while (Date.now() - started < 22_000 && !failed) {
            await delay(250)
            if (!page.getURL().startsWith('https://www.youtube.com/watch')) continue
            const info = await page.executeJavaScriptInIsolatedWorld(995, [{ code: `(() => {
                const player = document.getElementById('movie_player')
                const video = player?.querySelector('video')
                const visible = el => !!el?.getClientRects().length
                const issue = /experiencing interruptions/i.test(player?.innerText || '')
                const error = visible(document.querySelector('.ytp-error-content-wrap'))
                const wall = !!document.querySelector('ytd-consent-bump-v2-lightbox, tp-yt-paper-dialog ytd-consent-bump-v2-lightbox') || /sign in to confirm|before you continue|verify you.re human/i.test(document.querySelector('.ytp-error, ytd-enforcement-message-view-model')?.textContent || '')
                if (!video || player.classList.contains('ad-showing')) return {issue,error,wall}
                if (!globalThis.monitor || monitor.video !== video) {
                    const m = globalThis.monitor = {video, buffering:0, stalls:0, seeked:false}
                    video.addEventListener('seeked',()=>m.seeked=true)
                    video.addEventListener('waiting',()=>m.buffering++)
                    video.addEventListener('stalled',()=>m.stalls++)
                    video.muted = true
                    void video.play().catch(()=>{})
                }
                return { issue,wall,error,seeked:monitor.seeked,time:video.currentTime, frames:video.getVideoPlaybackQuality().totalVideoFrames,
                    buffering:monitor.buffering,stalls:monitor.stalls,code:video.error?.code || 0 }
            })()` }], true).catch(() => null)
            if (!info) continue
            interrupted ||= info.issue; wall ||= info.wall; playerError ||= info.error
            if (wall) break
            if (info.time == null) continue
            mediaError ||= info.code
            buffering = Math.max(buffering, info.buffering); stalls = Math.max(stalls, info.stalls)
            if (!firstMs && info.time > previous && previous > 0 && info.frames > lastFrames) firstMs = Date.now() - started
            if (seekRequested && info.seeked && info.time > 8.5 && info.time > previous && info.frames > lastFrames) afterSeek = true
            if (firstMs && !seekRequested && info.time >= 2) {
                seekRequested = await page.executeJavaScriptInIsolatedWorld(995, [{ code: 'monitor.seeked=false;monitor.video.currentTime=8;true' }], true).catch(() => false)
            }
            lastFrames = info.frames; previous = info.time
            if (afterSeek && info.time >= 12) break
        }
        filter.appliedStyles = await page.executeJavaScriptInIsolatedWorld(995, [{ code: `!!document.querySelector('style[data-zyra-youtube-cosmetics]')` }]).catch(() => false)
        report({ mode,run,navigations,aborted,failed,firstMs,seekRequested,afterSeek,interrupted,wall,playerError,mediaError,buffering,stalls,filter,requests })
        const expectedStyle = mode === 'styles' || mode === 'full'
        const verified = filter.appliedStyles === expectedStyle && (filter.selectedScripts > 0) === (mode === 'full')
        return verified && firstMs > 0 && afterSeek && !interrupted && !mediaError && !playerError && !wall
    } finally {
        window.destroy()
        s.webRequest.onCompleted(null); s.webRequest.onErrorOccurred(null)
    }
}
async function startup(s: Session) {
    // No network: emulate a watch document already playing by the time the initial preferences arrive.
    const cache = join(root, 'controlled.bin')
    await writeFile(cache, ZyraElectronBlocker.parse('||ad.fixture.invalid^').serialize())
    let loads = 0, banners = 0
    s.protocol.handle('https', request => {
        if (request.url === watch) loads++
        if (request.url.startsWith('https://ad.fixture.invalid/')) banners++
        return new Response('<p>Controlled fixture</p>', { headers: { 'content-type': 'text/html', 'access-control-allow-origin': '*' } })
    })
    const window = new BrowserWindow({ show: false, focusable: false, webPreferences: { session:s, sandbox:true, contextIsolation:true, backgroundThrottling:false } })
    let resolve!: (snapshot: object) => void
    const settings = new Promise<object>(done => { resolve = done })
    const service = new BrowserAdBlockService({ subscribe() {}, get: () => settings, async updateSurfaceFromMain() {} } as never, cache, () => {})
    service.attachSession(s)
    // Exercise the late-start path too: the finite budget must not abandon a pending navigation.
    const early = Date.now()
    await service.prepareYouTubeNavigation(s)
    if (Date.now() - early > 3000) throw Error('Unbounded first-load barrier')
    await window.loadURL(watch)
    resolve({ settings: { assistantBrowserAdBlockEnabled: true } })
    for (let i=0; i<100 && !service.status().ready; i++) await delay(20)
    await delay(400)
    const coldLoads = loads
    const ad = () => window.webContents.executeJavaScript(`fetch('https://ad.fixture.invalid/banner.js',{cache:'no-store'}).then(()=>true,()=>false)`)
    const blocked = !await ad() && banners === 0
    await service.setEnabled(false)
    await delay(450)
    const allowed = await ad() && banners === 1
    const toggleLoads = loads - coldLoads
    await service.setEnabled(true)
    await delay(450)
    const reenabledLoads = loads - coldLoads - toggleLoads
    const blockedAgain = !await ad() && banners === 1
    report({ coldLoads,toggleLoads,reenabledLoads,blocked,allowed,blockedAgain })
    window.destroy()
    return coldLoads === 1 && toggleLoads === 1 && reenabledLoads === 1 && blocked && allowed && blockedAgain
}

async function run() {
    await app.whenReady()
    report({electron:process.versions.electron,chromium:process.versions.chrome})
    const s = session.fromPartition('persist:playback')
    s.setUserAgent(s.getUserAgent().replace(/Electron\/[\d.]+\s*/g, ''))
    s.setPermissionCheckHandler(() => false)
    s.setPermissionRequestHandler((_page,_permission,callback) => callback(false))
    s.on('will-download', event => event.preventDefault())
    if (!process.argv.includes('--live')) return startup(s)
    const service = new BrowserAdBlockService({ subscribe() {}, async get() { return { settings: {} } }, async updateSurfaceFromMain() {} } as never, join(root,'engine.bin'), () => {})
    service.attachNetworkOnlySession(s)
    let complete = true
    // Test process only. Keep the same session, list bytes and network hooks. Record
    // counts only; the styles pass withholds scriptlets from the normal injector.
    const lookup = ZyraElectronBlocker.prototype.getCosmeticsFilters
    let sample: FilterSample | undefined
    let stylesOnly = false
    ZyraElectronBlocker.prototype.getCosmeticsFilters = function (options) {
        const rules = lookup.call(this, options)
        if (!sample || options.domain !== 'youtube.com') return rules
        sample.lookups++
        if (stylesOnly) return { ...rules, scripts: [] }
        if (rules.active !== false) sample.selectedScripts += new Set(rules.scripts).size
        return rules
    }
    for (const mode of ['off', 'network', 'styles', 'full']) {
        stylesOnly = mode === 'styles'
        if (stylesOnly) { service.detachNetworkOnlySession(s); service.attachSession(s) }
        try { await service.setEnabled(mode !== 'off', true) }
        catch {
            report({mode,filterUnavailable:true})
            if (mode !== 'off') { complete = false; continue }
        }
        await s.clearCache()
        for (const attempt of [1,2]) {
            sample = { lookups: 0, selectedScripts: 0, appliedStyles: false }
            if (!await trial(s, mode, attempt, sample)) complete = false
            sample = undefined
        }
    }
    return complete
}
run().then(ok => app.exit(ok ? 0 : 2), () => { report({ diagnosticError:true }); app.exit(1) })
