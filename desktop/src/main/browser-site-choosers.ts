import { desktopCapturer, type Session, type WebContents, type WebFrameMain } from 'electron'
import { basename } from 'node:path'
import type { DeviceKind, SiteChoiceKind } from '../shared/browser-site-access'
import { secureSite } from './browser-site-rules'

export type SiteOption = { id: string; label: string }
export type ChoiceRequest = {
    capability: SiteChoiceKind
    options: SiteOption[]
    select: (id?: string) => void
}
export type ChoiceHost = {
    eligible: (frame: WebFrameMain | null, origin?: string) => boolean
    choose: (frame: WebFrameMain, request: ChoiceRequest) => boolean
    permitted: (kind: DeviceKind, origin: string, id: string) => boolean
}

function clean(label: string | undefined, fallback: string) {
    return label?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 120) || fallback
}

// Electron supplies only a WebContents for these requests. Never assign a child frame's request to its parent.
function unambiguousTop(page: WebContents) {
    if (!page || page.isDestroyed() || page.mainFrame.frames.length) return null
    return page.mainFrame
}

export function fileRequest(page: WebContents, details: Electron.FilesystemPermissionRequest, callback: (allowed: boolean) => void): ChoiceRequest | null {
    // Chromium may report isMainFrame=false for a top-level file-system request. Require an exact, unambiguous URL.
    const frame = unambiguousTop(page)
    if (!frame || frame.url !== details.requestingUrl || !details.filePath || typeof details.isDirectory !== 'boolean'
        || !['readable', 'writable'].includes(details.fileAccessType ?? '')) return null
    const name = clean(basename(details.filePath), '')
    if (!name) return null
    return {
        capability: details.fileAccessType === 'writable' ? 'file-write' : 'file-read',
        options: [{ id: 'item', label: `${details.isDirectory ? 'Folder' : 'File'}: ${name}` }],
        select: id => callback(id === 'item')
    }
}

// No preview pixels or system audio. Only the main process sees source identifiers.
async function displayOptions() {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false })
    return sources.filter(s => /^(screen|window):/.test(s.id)).map(source => ({
        id: source.id, label: source.id.startsWith('screen:') ? `Entire screen · ${clean(source.name, 'Display')}` : `Window · ${clean(source.name, 'Untitled')}`
    }))
}

function settleDisplay(callback: (streams: Electron.Streams) => void, video?: SiteOption) {
    // Electron 43 aborts the page request on an empty stream and can then throw synchronously.
    try { callback(video ? { video: { id: video.id, name: video.label } } : {}) } catch { /* Cancelled or stale. */ }
}

export function installSiteChoosers(session: Session, host: ChoiceHost, listSources = displayOptions) {
    const usb = (event: Electron.Event, { frame, deviceList }: Electron.SelectUsbDeviceDetails, callback: (id?: string) => void) => {
        event.preventDefault()
        if (!frame || !host.eligible(frame) || !host.choose(frame, {
            capability: 'usb', select: callback,
            options: deviceList.map(d => ({ id: d.deviceId, label: clean(d.productName, 'USB device') }))
        })) callback()
    }
    const hid = (event: Electron.Event, { frame, deviceList }: Electron.SelectHidDeviceDetails, callback: (id?: string | null) => void) => {
        event.preventDefault()
        if (!frame || !host.eligible(frame) || !host.choose(frame, {
            capability: 'hid', select: callback,
            options: deviceList.map(d => ({ id: d.deviceId, label: clean(d.name, 'HID device') }))
        })) callback()
    }
    const serial = (event: Electron.Event, ports: Electron.SerialPort[], page: WebContents, callback: (id: string) => void) => {
        event.preventDefault()
        const frame = unambiguousTop(page)
        if (!frame || !host.eligible(frame) || !host.choose(frame, {
            capability: 'serial', select: id => callback(id || ''),
            options: ports.map(port => ({ id: port.portId, label: clean(port.displayName, clean(port.portName, 'Serial port')) }))
        })) callback('')
    }
    session.on('select-usb-device', usb)
    session.on('select-hid-device', hid)
    session.on('select-serial-port', serial)
    session.setDevicePermissionHandler(({ deviceType, device, origin }) => {
        const id = 'portId' in device ? device.portId : device.deviceId
        return !!id && host.permitted(deviceType, origin, id)
    })
    session.setDisplayMediaRequestHandler((request, callback) => {
        const { frame, securityOrigin } = request
        if (!request.userGesture || !request.videoRequested || !frame || !host.eligible(frame, securityOrigin)) return settleDisplay(callback)
        const token = frame.frameToken
        void listSources().then(options => {
            if (!host.eligible(frame, securityOrigin) || frame.frameToken !== token || !host.choose(frame, {
                capability: 'display-capture', options,
                select: id => settleDisplay(callback, options.find(source => source.id === id))
            })) settleDisplay(callback)
        }).catch(() => settleDisplay(callback))
    })
    return () => {
        session.removeListener('select-usb-device', usb)
        session.removeListener('select-hid-device', hid)
        session.removeListener('select-serial-port', serial)
        session.setDevicePermissionHandler(() => false)
        session.setDisplayMediaRequestHandler((_request, callback) => settleDisplay(callback))
    }
}

export function registerBluetoothChooser(page: WebContents, host: ChoiceHost) {
    page.on('select-bluetooth-device', (event, devices, callback) => {
        event.preventDefault()
        const frame = unambiguousTop(page)
        if (!frame || !host.eligible(frame) || !host.choose(frame, {
            capability: 'bluetooth', select: id => callback(id || ''),
            options: devices.map(device => ({ id: device.deviceId, label: clean(device.deviceName, 'Bluetooth device') }))
        })) callback('')
    })
}

// A pre-check lets Chromium open a chooser; it is never a device grant. USB/HID supply no page in Electron 43.
export function canRequestDevice(session: Session, origin: string, details: Electron.PermissionCheckHandlerHandlerDetails, pages: Iterable<WebContents>, page: WebContents | null) {
    const expected = secureSite(origin)
    if (!expected || secureSite(details.securityOrigin) !== expected || details.embeddingOrigin && secureSite(details.embeddingOrigin) !== expected) return false
    for (const candidate of pages) {
        if (page && candidate !== page || candidate.isDestroyed() || candidate.session !== session) continue
        const frame = candidate.mainFrame
        if (secureSite(frame.origin) === expected && secureSite(frame.url) === expected) return true
    }
    return false
}
