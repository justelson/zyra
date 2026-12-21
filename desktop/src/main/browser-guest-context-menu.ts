import { clipboard, Menu, type BrowserWindow, type MenuItemConstructorOptions, type WebContents } from 'electron'

function safeLink(value: string): boolean {
    if (!/^https?:\/\//i.test(value) || /[\u0000-\u001f\u007f]/.test(value)) return false
    try {
        const link = new URL(value)
        return !link.username && !link.password
    } catch { return false }
}

/** Main Browser tabs only. Keep every action bound to the originating guest, never the focused shell. */
export function registerBrowserGuestContextMenu(
    page: WebContents,
    resolveOwner: () => BrowserWindow,
    requestTab: (owner: BrowserWindow, guestId: number, url: string, activate: boolean) => void
): void {
    page.on('context-menu', (event, params) => {
        if (event.defaultPrevented || page.isDestroyed()) return
        const owner = resolveOwner()
        if (owner.isDestroyed()) return
        const documentUrl = page.getURL()
        const { editFlags, isEditable, linkURL, selectionText, x, y } = params
        const items: MenuItemConstructorOptions[] = []
        const separate = () => {
            if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' })
        }
        const add = (label: string, action: () => void, enabled = true) => {
            items.push({ label, enabled, click: () => {
                if (!enabled || page.isDestroyed() || owner.isDestroyed() || resolveOwner() !== owner || page.getURL() !== documentUrl) return
                action()
            } })
        }

        if (safeLink(linkURL)) {
            add('Open link in new tab', () => requestTab(owner, page.id, linkURL, true))
            add('Open link in background tab', () => requestTab(owner, page.id, linkURL, false))
            add('Copy link address', () => clipboard.writeText(linkURL))
        }
        if (params.mediaType === 'image' && params.hasImageContents) add('Copy image', () => page.copyImageAt(x, y))
        separate()

        const password = params.formControlType === 'input-password'
        if (isEditable) {
            add('Undo', () => page.undo(), editFlags.canUndo === true)
            add('Redo', () => page.redo(), editFlags.canRedo === true)
            separate()
            if (!password) add('Cut', () => page.cut(), editFlags.canCut === true)
        }
        if (!password && (isEditable || selectionText)) add('Copy', () => page.copy(), editFlags.canCopy === true)
        if (isEditable) add('Paste', () => page.paste(), editFlags.canPaste === true)
        if (isEditable || editFlags.canSelectAll) add('Select all', () => page.selectAll(), editFlags.canSelectAll === true)
        if (!password && editFlags.canCopy && selectionText.trim()) {
            add('Search Google in new tab', () => {
                const search = new URL('https://www.google.com/search')
                search.searchParams.set('q', selectionText.trim())
                requestTab(owner, page.id, search.href, true)
            })
        }
        separate()
        const history = page.navigationHistory
        add('Back', () => history.goBack(), history.canGoBack())
        add('Forward', () => history.goForward(), history.canGoForward())
        add('Reload', () => page.reload())
        Menu.buildFromTemplate(items).popup({ window: owner })
    })
}
