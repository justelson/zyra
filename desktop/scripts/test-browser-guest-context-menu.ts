import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mock } from 'bun:test'

const actions: unknown[] = []
let menu: Electron.MenuItemConstructorOptions[] = []
let anchor: unknown
mock.module('electron', () => ({
    clipboard: { writeText: (value: string) => actions.push(['clipboard', value]) },
    Menu: { buildFromTemplate: (items: typeof menu) => ({
        popup: ({ window }: { window: unknown }) => { menu = items; anchor = window }
    }) }
}))
const { registerBrowserGuestContextMenu } = await import('../src/main/browser-guest-context-menu')
let owner = { isDestroyed: () => false } as Electron.BrowserWindow
let destroyed = false
const page = Object.assign(new EventEmitter(), {
    id: 42, isDestroyed: () => destroyed, getURL: () => 'https://example.test/',
    navigationHistory: { canGoBack: () => true, canGoForward: () => false, goBack: () => actions.push('back') },
    copyImageAt: (x: number, y: number) => actions.push(['image', x, y]),
    ...Object.fromEntries(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'reload'].map(key => [key, () => actions.push(key)]))
})
registerBrowserGuestContextMenu(page as unknown as Electron.WebContents, () => owner, (window, id, url, active) => {
    assert.equal(window, owner)
    actions.push([id, url, active])
})
const show = (overrides = {}) => {
    menu = []
    page.emit('context-menu', {}, { editFlags: {}, selectionText: '', linkURL: '', ...overrides })
    assert.equal(anchor, owner)
}
const find = (label: string) => menu.find(item => item.label === label)
const click = (label: string) => {
    const item = find(label)
    assert.ok(item?.click && item.enabled !== false, label)
    Reflect.apply(item.click, item, [])
}
const selectionText = 'a & b?# 雪'
show({ selectionText, editFlags: { canCopy: true } })
assert.deepEqual(actions, [])
click('Copy')
click('Search Google in new tab')
assert.deepEqual(actions.splice(0), ['copy', [42, 'https://www.google.com/search?q=a+%26+b%3F%23+%E9%9B%AA', true]])
const editFlags = { canUndo: true, canRedo: true, canCut: true, canCopy: true, canPaste: true, canSelectAll: true }
show({ isEditable: true, editFlags, selectionText })
for (const label of ['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select all']) click(label)
assert.deepEqual(actions.splice(0), ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'])
show({ isEditable: true, editFlags, selectionText, formControlType: 'input-password' })
assert.ok(!find('Search Google in new tab') && !find('Copy') && !find('Cut'))
show({ isEditable: true, editFlags: { canPaste: false } })
for (const label of ['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select all']) assert.equal(find(label)?.enabled, false)
for (const linkURL of ['file:///C:/x.html', 'javascript:alert(1)', 'zyra-local://file/x', 'data:,a', 'https://user:pass@example.test/']) {
    show({ linkURL })
    assert.ok(!find('Open link in new tab') && !find('Copy link address'))
}
const linkURL = 'https://example.test/path?q=1'
show({ linkURL, mediaType: 'image', hasImageContents: true, x: 12, y: 18 })
click('Open link in new tab')
click('Open link in background tab')
click('Copy link address')
click('Copy image')
assert.deepEqual(actions.splice(0), [[42, linkURL, true], [42, linkURL, false], ['clipboard', linkURL], ['image', 12, 18]])
owner = { isDestroyed: () => false } as Electron.BrowserWindow
click('Open link in new tab')
show()
click('Back')
click('Reload')
assert.equal(find('Forward')?.enabled, false)
destroyed = true
click('Reload')
assert.deepEqual(actions, ['back', 'reload'])
console.log('Guest context actions, edit permissions, owner/session routing and stale menu guards: ok')
