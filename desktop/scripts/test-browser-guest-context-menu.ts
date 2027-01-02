import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mock } from 'bun:test'
import { setBackgroundBrowserPage } from '../src/main/browser-input-ownership'
import { pauseSensitiveBrowser, handBackSensitiveBrowser } from '../src/main/browser-sensitive-handoff'

const actions: unknown[] = []
let menu: Electron.MenuItemConstructorOptions[] = []
let anchor: unknown
mock.module('electron', () => ({
    dialog: {},
    clipboard: { writeText: (value: string) => actions.push(['clipboard', value]) },
    Menu: { buildFromTemplate: (items: typeof menu) => ({
        popup: ({ window }: { window: unknown }) => { menu = items; anchor = window }
    }) }
}))
mock.module('../src/main/browser-download-service', () => ({
    getBrowserDownloadService: () => ({ saveImageAs: (guest: Electron.WebContents, parent: unknown, url: string) => {
        assert.equal(guest, page)
        assert.equal(parent, anchor)
        actions.push(['save', url])
    } })
}))
mock.module('../src/main/browser-threat-protection-service', () => ({ getBrowserThreatProtectionService: () => null }))
const { registerBrowserGuestContextMenu } = await import('../src/main/browser-guest-context-menu')
let owner = { isDestroyed: () => false } as Electron.BrowserWindow
let destroyed = false
let documentUrl = 'https://example.test/'
const frame = { isDestroyed: () => false, detached: false, url: documentUrl, origin: 'https://example.test' }
const page = Object.assign(new EventEmitter(), {
    id: 42, isDestroyed: () => destroyed, getURL: () => documentUrl,
    navigationHistory: { canGoBack: () => true, canGoForward: () => false, goBack: () => actions.push('back') },
    copyImageAt: (x: number, y: number) => actions.push(['image', x, y]),
    executeJavaScriptInIsolatedWorld: async () => true,
    ...Object.fromEntries(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'reload'].map(key => [key, () => actions.push(key)]))
})
const guest = page as unknown as Electron.WebContents
registerBrowserGuestContextMenu(guest, () => owner, (window, id, url, active) => {
    assert.equal(window, owner)
    actions.push([id, url, active])
})
registerBrowserGuestContextMenu(guest, () => owner, () => assert.fail('duplicate registration'))
assert.equal(page.listenerCount('context-menu'), 1)
const show = (overrides = {}) => {
    menu = []
    page.emit('context-menu', {}, { frame, formControlType: 'none', editFlags: {}, selectionText: '', linkURL: '', srcURL: '', ...overrides })
    assert.equal(anchor, owner)
    assert.ok(!menu.some((item, i) => item.type === 'separator' && (!i || i === menu.length - 1 || menu[i - 1].type === 'separator')))
}
const find = (label: string) => menu.find(item => item.label === label)
const search = () => menu.find(item => item.label?.startsWith('Search for '))
const click = (item: string | Electron.MenuItemConstructorOptions | undefined) => {
    if (typeof item === 'string') item = find(item)
    assert.ok(item?.click && item.enabled !== false, item?.label)
    Reflect.apply(item.click, item, [])
}
const selectionText = 'a & b?# 雪'
show({ selectionText, editFlags: { canCopy: true } })
assert.equal(search()?.label, process.platform === 'darwin' ? 'Search for “a & b?# 雪”' : 'Search for “a && b?# 雪”')
assert.deepEqual(actions, [])
click('Copy')
click(search())
assert.deepEqual(actions.splice(0), ['copy', [42, 'https://www.google.com/search?q=a+%26+b%3F%23+%E9%9B%AA', true]])
const long = `  first\r\n\tsecond\u202e\u0000${'👩‍💻'.repeat(40)} end & # +  `
show({ selectionText: long, editFlags: { canCopy: false } })
assert.match(search()?.label || '', /^Search for “first second (👩‍💻)+…”$/u)
click(search())
assert.deepEqual(actions.splice(0), [[42, `https://www.google.com/search?${new URLSearchParams({ q: long })}`, true]])
for (const text of ['', ' \r\t\n', '\u200b\u202e\u0000']) {
    show({ selectionText: text })
    assert.ok(!search())
}
const editFlags = { canUndo: true, canRedo: true, canCut: true, canCopy: true, canPaste: true, canSelectAll: true }
show({ isEditable: true, editFlags, selectionText })
await new Promise(resolve => setImmediate(resolve))
assert.ok(search())
for (const label of ['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select all']) click(label)
assert.deepEqual(actions.splice(0), ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'])
show({ isEditable: true, editFlags, selectionText, formControlType: 'input-password' })
assert.ok(!search() && !find('Copy') && !find('Cut'))
show({ isEditable: true, selectionText, editFlags: { canCopy: false, canPaste: false } })
assert.ok(!search())
for (const label of ['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select all']) assert.equal(find(label)?.enabled, false)
const image = { mediaType: 'image', hasImageContents: true, x: 12, y: 18, srcURL: 'https://static.example.test/a.png' }
for (const url of ['file:///C:/x.html', 'javascript:alert(1)', 'zyra-local://file/x', 'data:,a', 'data:text/html,not-image', 'https://user:pass@example.test/', 'blob:https://other.test/image', 'https://host/\r\nx']) {
    show({ ...image, linkURL: url, srcURL: url })
    assert.ok(!find('Open link in new tab') && !find('Copy link address') && !find('Save image as…'))
}
for (const srcURL of ['data:image/png;base64,AA==', 'blob:https://example.test/image']) {
    show({ ...image, srcURL })
    assert.ok(find('Save image as…') && find('Copy image'))
}
for (const invalid of [{ hasImageContents: false }, { mediaType: 'video' }]) {
    show({ ...image, ...invalid })
    assert.ok(!find('Copy image') && !find('Save image as…'))
}
const linkURL = 'https://example.test/path?q=1'
show({ ...image, linkURL, selectionText, editFlags })
assert.deepEqual(actions, [])
assert.ok(search())
click('Open link in new tab')
click('Open link in background tab')
click('Copy link address')
click('Save image as…')
click('Copy image')
assert.deepEqual(actions.splice(0), [[42, linkURL, true], [42, linkURL, false], ['clipboard', linkURL], ['save', image.srcURL], ['image', 12, 18]])
owner = { isDestroyed: () => false } as Electron.BrowserWindow
click('Open link in new tab')
click('Save image as…')
show({ selectionText })
const previous = search()
show({ ...image, selectionText })
click(previous)
page.emit('did-start-navigation', { isMainFrame: true })
click(search())
click('Copy image')
show({ ...image, selectionText })
frame.detached = true
click('Save image as…')
frame.detached = false
const epoch = pauseSensitiveBrowser(guest).epoch
click(search())
show({ ...image, selectionText })
assert.ok(!search() && !find('Copy image') && !find('Save image as…'))
assert.ok(handBackSensitiveBrowser(guest, epoch))
show({ selectionText, frame: { ...frame, url: 'https://accounts.example.test/login' } })
assert.ok(!search())
show({ selectionText })
documentUrl = 'https://example.test/callback?code=example'
click(search())
show({ selectionText })
assert.ok(!search())
setBackgroundBrowserPage(guest, true)
show({ selectionText })
assert.equal(menu.length, 0)
setBackgroundBrowserPage(guest, false)
show()
click('Back')
click('Reload')
assert.equal(find('Forward')?.enabled, false)
destroyed = true
click('Reload')
assert.deepEqual(actions, ['back', 'reload'])
console.log('Guest menu actions, full query vs preview, edit permissions, owner/session routing and stale guards: ok')
