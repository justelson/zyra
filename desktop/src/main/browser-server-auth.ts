import { BrowserWindow, WebContentsView, type AuthInfo, type WebContents } from 'electron'
import { addNativeWindowView } from './native-view-layers'
import { secureSite } from './browser-site-rules'
import { pauseSensitiveBrowser } from './browser-sensitive-handoff'

// A local, scriptless document. No website, app preload, extension, general IPC handler or provider sees this form.
const markup = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<style>
:root{color-scheme:light dark;font:13px/1.45 system-ui}*{box-sizing:border-box}body{margin:0;background:transparent}
form{padding:16px;border-radius:12px;border:1px solid light-dark(#d6dce5,#42454c);background:light-dark(#fff,#242529);color:light-dark(#182130,#f4f5f8)}
h1{margin:0;font-size:16px}bdi{display:block;overflow-wrap:anywhere;font-weight:600;margin:3px 0 12px}label{display:block;margin-top:8px}
input,button{font:inherit;color:inherit;border:1px solid light-dark(#ccd2da,#53565f);padding:7px 11px;border-radius:7px;background:transparent}
input{display:block;width:100%;margin-top:3px}button{cursor:pointer}button:disabled{opacity:.55}footer{display:flex;gap:8px;justify-content:flex-end;margin-top:15px}
button[type=submit]{background:#245ec1;border-color:transparent;color:white}small{display:block;margin:10px 0 0} :focus-visible{outline:2px solid #659ffc;outline-offset:1px}
</style></head><body><form autocomplete="off"><h1>Sign in to server</h1><bdi></bdi>
<label>Username<input required maxlength="512" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
<label>Password<input type="password" maxlength="4096" autocomplete="off"></label>
<small>Manual sign-in. Control and recording are paused.</small>
<footer><button type="button">Cancel</button><button type="submit" disabled>Sign in</button></footer></form></body></html>`
const formURL = `data:text/html;charset=utf-8,${encodeURIComponent(markup)}`
type Answer = (username?: string, password?: string) => void

function serverOrigin(navigation: string, url: string, info: AuthInfo) {
    if (!navigation || url !== navigation || info.isProxy !== false || !/^(basic|digest)$/i.test(info.scheme)) return null
    const origin = secureSite(url)
    if (!origin) return null
    const parsed = new URL(origin)
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80))
    return parsed.hostname === info.host.toLowerCase() && port === info.port ? origin : null
}

/** The login event has no frame ID. Only the exact outstanding main-frame navigation may ask, never a subresource or proxy. */
export class BrowserServerAuth {
    private active = new Map<WebContents, { page: WebContents; cancel: () => void }>()

    has(owner: WebContents) { return this.active.has(owner) }
    cancel(owner: WebContents, page?: WebContents) {
        const pending = this.active.get(owner)
        if (pending && (!page || pending.page === page)) pending.cancel()
    }

    register(page: WebContents, ownerOf: () => WebContents, eligible: () => boolean) {
        let navigation = ''
        let attempts: number[] = []
        page.on('did-start-navigation', event => {
            if (!event.isMainFrame || event.isSameDocument) return
            this.cancel(ownerOf(), page)
            navigation = event.url
        })
        const end = () => { navigation = ''; this.cancel(ownerOf(), page) }
        page.on('did-navigate', end).on('did-stop-loading', end).on('render-process-gone', end).once('destroyed', end)
        page.on('login', (event, details, info, callback) => {
            event.preventDefault()
            const owner = ownerOf()
            const window = BrowserWindow.fromWebContents(owner)
            const origin = serverOrigin(navigation, details.url, info)
            attempts = attempts.filter(time => Date.now() - time < 30_000)
            const valid = () => owner === ownerOf() && eligible() && navigation === details.url && page.isLoadingMainFrame()
            if (!origin || !window || this.has(owner) || attempts.length >= 3 || !valid()) { callback(); return }
            attempts.push(Date.now())
            this.show(window, page, origin, valid, callback)
        })
    }

    private show(window: BrowserWindow, page: WebContents, origin: string, valid: () => boolean, callback: Answer) {
        const owner = window.webContents
        pauseSensitiveBrowser(page)
        const view = new WebContentsView({ webPreferences: {
            partition: 'zyra-server-sign-in', sandbox: true, nodeIntegration: false, contextIsolation: true,
            spellcheck: false, devTools: false, backgroundThrottling: false, webviewTag: false
        } })
        const form = view.webContents
        form.setWindowOpenHandler(() => ({ action: 'deny' }))
        form.on('will-navigate', event => event.preventDefault())
        view.setBackgroundColor('#00000000')
        const layout = () => {
            const bounds = window.getContentBounds()
            const width = Math.min(400, Math.max(1, bounds.width - 12))
            view.setBounds({ x: Math.round((bounds.width - width) / 2), y: 48, width, height: Math.min(340, Math.max(1, bounds.height - 54)) })
        }
        const expires = Date.now() + 90_000
        const cancel = () => finish()
        const current = () => this.active.get(owner)?.cancel === cancel && Date.now() < expires && valid() && !form.isDestroyed()
        const timer = setInterval(() => { if (!current()) cancel() }, 200)
        const finish = (answer?: string[]) => {
            if (this.active.get(owner)?.cancel !== cancel) return
            const accepted = answer?.length === 2 && current() && form.getURL() === formURL
            this.active.delete(owner)
            clearInterval(timer)
            window.off('resize', layout)
            if (!window.isDestroyed()) window.contentView.removeChildView(view)
            if (!form.isDestroyed()) form.close({ waitForBeforeUnload:false })
            try { if (accepted && answer) callback(answer[0],answer[1]); else callback() } catch { /* Challenge already closed. */ }
        }
        this.active.set(owner, { page, cancel })
        form.once('destroyed', cancel).once('render-process-gone', cancel)
        window.on('resize', layout)
        layout()
        addNativeWindowView(window, view, 'overlay')
        void form.loadURL(formURL).then(async () => {
            if (!current() || form.getURL() !== formURL) return cancel()
            form.focus()
            // The only result flows directly from this transient trusted view to this one login callback.
            const answer = await form.executeJavaScriptInIsolatedWorld(994, [{ code: `new Promise(resolve => {
                const form = document.querySelector('form'), [user,password] = form.querySelectorAll('input')
                const [cancel,submit] = form.querySelectorAll('button')
                form.querySelector('bdi').textContent = ${JSON.stringify(origin)}
                const finish = answer => { form.reset(); resolve(answer) }
                cancel.onclick = () => finish(null)
                document.onkeydown = e => { if (e.key === 'Escape') finish(null); if (e.repeat && e.key === 'Enter') e.preventDefault() }
                form.onsubmit = e => { e.preventDefault(); if (!submit.disabled) finish([user.value,password.value]) }
                setTimeout(() => { submit.disabled = false },350)
                user.focus()
            })` }], false)
            finish(answer)
        }).catch(cancel)
    }
}
