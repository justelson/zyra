import { clipboard, Menu, type BrowserWindow, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { isAuthenticationBrowserUrl } from '../shared/browser-url-sanitization'
import { getBrowserDownloadService } from './browser-download-service'
import { isBrowserImageSource, isBrowserContextLink } from './browser-image-save'
import { isBackgroundBrowserInput } from './browser-input-ownership'
import { sensitiveBrowserState } from './browser-sensitive-handoff'

const registered = new WeakSet<WebContents>()
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function searchPreview(text: string): string {
    const line = text.replace(/[\p{Bidi_Control}\u200b\ufeff]/gu, '').replace(/[\s\p{Cc}]+/gu, ' ').trim()
    let preview = ''
    let count = 0
    for (const { segment } of graphemes.segment(line)) {
        if (++count > 36 || preview.length + segment.length > 96) {
            if (preview) preview = `${preview.trimEnd()}…`
            break
        }
        preview += segment
    }
    // Electron interprets ampersands as native menu mnemonics outside macOS.
    return process.platform === 'darwin' ? preview : preview.replaceAll('&', '&&')
}

// Chromium reports OTP, payment and custom masked fields as ordinary text inputs.
// Inspect metadata only, in isolation. A field we cannot inspect gets no search action.
const fieldAllowsSearch = String.raw`(() => {
    let field = document.activeElement
    while (field) {
        if (field.localName === 'iframe') { field = field.contentDocument?.activeElement; continue }
        if (field.shadowRoot?.activeElement) { field = field.shadowRoot.activeElement; continue }
        if (!field.matches('input,textarea,[role=textbox]') && !field.isContentEditable) return false
        const mask = getComputedStyle(field).getPropertyValue('-webkit-text-security')
        if (mask && mask !== 'none') return false
        const hints = [field.type, field.name, field.id, field.autocomplete, field.placeholder, field.getAttribute('aria-label')].join(' ')
        return !/password|passcode|one[\s_-]?time|verification[\s_-]?code|security[\s_-]?code|card[\s_-]?number|cc-|secret|credential|token|\b(otp|totp|pin|cvv|cvc|mfa|2fa)\b/i.test(hints)
    }
    return false
})()`

async function canSearchField(page: WebContents): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        return await Promise.race([
            page.executeJavaScriptInIsolatedWorld(992, [{ code: fieldAllowsSearch }], false),
            new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 250) })
        ]) === true
    } catch { return false } finally { clearTimeout(timer) }
}

/** The popup owns the edit target and native UI; the opening tab owns new tabs. */
export function registerBrowserGuestContextMenu(
    page: WebContents,
    resolveOwner: () => BrowserWindow | null,
    requestTab: (owner: BrowserWindow, guestId: number, url: string, activate: boolean) => void,
    sourceGuestId = page.id,
    popupWindow?: BrowserWindow
): void {
    if (registered.has(page)) return
    registered.add(page)
    let generation = 0
    let menuFrame: Electron.WebFrameMain | null = null
    page.on('did-start-navigation', event => {
        if (event.isMainFrame || !event.frame || event.frame === menuFrame) generation++
    })
    page.on('render-process-gone', () => { generation++ })
    page.on('context-menu', async (event, params) => {
        const current = ++generation
        if (event.defaultPrevented || page.isDestroyed() || isBackgroundBrowserInput(page)) return
        const owner = resolveOwner()
        if (!owner || owner.isDestroyed()) return
        const menuWindow = popupWindow || owner
        const { editFlags, isEditable, linkURL, selectionText, srcURL, x, y, frame } = params
        if (menuWindow.isDestroyed() || !frame || frame.isDestroyed() || frame.detached) return
        menuFrame = frame
        const documentUrl = page.getURL()
        const privacy = sensitiveBrowserState(page)
        const password = params.formControlType === 'input-password'
        const sensitive = password || privacy.paused || isAuthenticationBrowserUrl(documentUrl) || isAuthenticationBrowserUrl(frame.url)
        const isCurrent = () => current === generation && !page.isDestroyed() && !owner.isDestroyed()
            && !menuWindow.isDestroyed() && !frame.isDestroyed() && !frame.detached
            && !isBackgroundBrowserInput(page) && resolveOwner() === owner && page.getURL() === documentUrl
            && sensitiveBrowserState(page).epoch === privacy.epoch
        const field = isEditable || params.formControlType.startsWith('input-') || params.formControlType === 'text-area'
        const searchable = !sensitive && selectionText && (!field || (editFlags.canCopy && await canSearchField(page)))
        if (!isCurrent()) return
        const items: MenuItemConstructorOptions[] = []
        const separate = () => {
            if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' })
        }
        const add = (label: string, action: () => void, enabled = true) => {
            items.push({ label, enabled, click: () => { if (enabled && isCurrent()) action() } })
        }

        if (isBrowserContextLink(linkURL)) {
            add('Open link in new tab', () => requestTab(owner, sourceGuestId, linkURL, true))
            add('Open link in background tab', () => requestTab(owner, sourceGuestId, linkURL, false))
            add('Copy link address', () => clipboard.writeText(linkURL))
        }
        if (!sensitive && params.mediaType === 'image' && params.hasImageContents) {
            separate()
            const origin = frame.origin
            if (isBrowserImageSource(srcURL, origin)) {
                add('Save image as…', () => getBrowserDownloadService().saveImageAs(page, menuWindow, srcURL, origin, isCurrent))
            }
            add('Copy image', () => page.copyImageAt(x, y))
        }
        separate()

        if (isEditable) {
            add('Undo', () => page.undo(), editFlags.canUndo === true)
            add('Redo', () => page.redo(), editFlags.canRedo === true)
            separate()
            if (!password) add('Cut', () => page.cut(), editFlags.canCut === true)
        }
        if (!password && (isEditable || selectionText)) add('Copy', () => page.copy(), editFlags.canCopy === true)
        if (isEditable) add('Paste', () => page.paste(), editFlags.canPaste === true)
        if (searchable) {
            const preview = searchPreview(selectionText)
            if (preview) add(`Search for “${preview}”`, () => {
                const search = new URL('https://www.google.com/search')
                search.searchParams.set('q', selectionText)
                requestTab(owner, sourceGuestId, search.href, true)
            })
        }
        if (isEditable || editFlags.canSelectAll) add('Select all', () => page.selectAll(), editFlags.canSelectAll === true)
        separate()
        const history = page.navigationHistory
        add('Back', () => history.goBack(), history.canGoBack())
        add('Forward', () => history.goForward(), history.canGoForward())
        add('Reload', () => page.reload())
        Menu.buildFromTemplate(items).popup({ window: menuWindow })
    })
}
