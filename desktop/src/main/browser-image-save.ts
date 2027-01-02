import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { basename, extname, isAbsolute, join } from 'node:path'
import { dialog, type BrowserWindow, type DownloadItem, type WebContents } from 'electron'
import { getBrowserThreatProtectionService } from './browser-threat-protection-service'

const extensions = new Map<string, string[]>([
    ['image/png', ['png']], ['image/apng', ['apng', 'png']], ['image/jpeg', ['jpg', 'jpeg', 'jfif']],
    ['image/webp', ['webp']], ['image/gif', ['gif']], ['image/avif', ['avif']], ['image/bmp', ['bmp']],
    ['image/x-icon', ['ico']], ['image/vnd.microsoft.icon', ['ico']], ['image/svg+xml', ['svg']],
    ['image/tiff', ['tif', 'tiff']]
])

export function isBrowserContextLink(value: string): boolean {
    if (!/^https?:\/\//i.test(value) || /[\u0000-\u001f\u007f]/.test(value)) return false
    try {
        const link = new URL(value)
        return !link.username && !link.password
    } catch { return false }
}

export function isBrowserImageSource(value: string, frameOrigin: string): boolean {
    if (!value || value.length > 2_097_000) return false // Leave space for the request tag below Chromium's URL limit.
    if (isBrowserContextLink(value)) return true
    if (value.startsWith('blob:')) {
        const inner = value.slice(5)
        return isBrowserContextLink(inner) && new URL(inner).origin === frameOrigin
    }
    const data = /^data:(image\/[a-z0-9.+-]+)(?:;[^,]*)?,./i.exec(value)
    return !!data && extensions.has(data[1].toLowerCase())
}

function imageName(item: DownloadItem, extension: string): string {
    const filename = isBrowserContextLink(item.getURL()) ? item.getFilename() : 'image'
    // Never trust a Content-Disposition path, double extension, RTL override or device name.
    const stem = basename(filename, extname(filename)).replace(/[^\p{L}\p{N} _-]/gu, '_').slice(0, 64).trim()
    return `${!stem || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem) ? 'image' : stem}.${extension}`
}

function validDestination(path: string, allowed: string[]): boolean {
    if (!isAbsolute(path) || !allowed.includes(extname(path).slice(1).toLowerCase())) return false
    if (process.platform === 'win32' && path.slice(2).includes(':')) return false
    const existing = lstatSync(path, { throwIfNoEntry: false })
    return !existing || (existing.isFile() && !existing.isSymbolicLink())
}

type ImageRequest = { url: string; parent: BrowserWindow; isCurrent: () => boolean; release: () => void }

/** One outstanding native Save As per guest. A same-URL page download must never inherit the user's destination. */
export class BrowserImageSaves {
    private readonly pending = new WeakMap<WebContents, ImageRequest>()

    request(page: WebContents, parent: BrowserWindow, source: string, frameOrigin: string, isCurrent: () => boolean): void {
        if (!isCurrent() || !isBrowserImageSource(source, frameOrigin)) return
        if (isBrowserContextLink(source) && getBrowserThreatProtectionService()?.checkUrl(source)) return
        // Chromium retains the original fragment in getURLChain(), even across redirects,
        // without sending it to the server. Use the guest's own network and blob context.
        const url = `${source.split('#', 1)[0]}#zyra-save-image=${randomUUID()}`
        this.pending.get(page)?.release()
        const release = () => {
            clearTimeout(timer)
            page.removeListener('destroyed', release)
            this.pending.delete(page)
        }
        const timer = setTimeout(release, 30_000).unref()
        page.once('destroyed', release)
        this.pending.set(page, { url, parent, isCurrent, release })
        try { page.downloadURL(url) } catch { release() }
    }

    /** undefined = ordinary download; null = reject/cancel, never fall back to auto-save. */
    choosePath(page: WebContents, item: DownloadItem, downloadsRoot: string): string | null | undefined {
        const chain = item.getURLChain()
        const original = chain[0] || item.getURL()
        if (!/#zyra-save-image=[a-f0-9-]{36}$/.test(original)) return undefined
        const request = this.pending.get(page)
        if (request?.url !== original) return null
        request.release()
        const allowed = extensions.get(item.getMimeType().toLowerCase())
        if (!allowed || !request.isCurrent() || chain.slice(1).some(url =>
            !isBrowserContextLink(url) || getBrowserThreatProtectionService()?.checkUrl(url)
        )) return null
        // DownloadItem.setSavePath and preventDefault must happen synchronously in will-download.
        const path = dialog.showSaveDialogSync(request.parent, {
            title: 'Save image as',
            defaultPath: join(downloadsRoot, imageName(item, allowed[0])),
            filters: [{ name: 'Image', extensions: allowed }],
            properties: ['showOverwriteConfirmation', 'dontAddToRecent']
        })
        return path && request.isCurrent() && validDestination(path, allowed) ? path : null
    }
}
