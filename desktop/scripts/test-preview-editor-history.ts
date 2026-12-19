import assert from 'node:assert/strict'
import { canRunAppShortcut } from '../src/shared/keybinding-context'
import { resolveShortcut } from '../src/shared/keybindings'
import { PreviewEditorHistory, previewShortcut, registerEditorHistory } from '../src/renderer/src/components/ui/file-preview/previewEditorHistory'

const host = { closest: (selector: string) => selector.includes('.viewer-document .ProseMirror') ? host : null } as unknown as HTMLElement
const key = (key: string, options: Partial<KeyboardEvent> = {}) => ({
    key, ctrlKey: true, metaKey: false, composedPath: () => [host], ...options
} as KeyboardEvent)
const bold = resolveShortcut({ key: 'b', control: true }, 'win32', 'app')
assert.equal(bold, 'app.sidebar')
assert.equal(canRunAppShortcut(key('b'), bold), false)
assert.equal(canRunAppShortcut(key('s'), 'app.saveFile'), true)
assert.equal(canRunAppShortcut(key('b', { altKey: true }), bold), true)
assert.equal(previewShortcut(key('e')), 'mode')
assert.equal(previewShortcut(key('z')), 'undo')
assert.equal(previewShortcut(key('Z', { shiftKey: true })), 'redo')
assert.equal(previewShortcut(key('y', { ctrlKey: false, metaKey: true })), 'redo')
for (const options of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { defaultPrevented: true }, { repeat: true }, { metaKey: true }]) {
    assert.equal(previewShortcut(key('e', options)), null)
}

const history = new PreviewEditorHistory()
const undo = () => history.fallback(key('z'), 'undo')
const redo = () => history.fallback(key('y'), 'redo')
let available: boolean | null = false
const unregister = registerEditorHistory(host, () => available)
history.sync('initial', false)
history.edit('doc')
history.edit('document')
history.sync('document', true)
available = null
assert.equal(undo(), null, 'find widget is outside the native text editor')
history.edit('code')
available = true
assert.equal(undo(), null, 'native undo goes first')
// Chromium can run microtasks between capture and target dispatch.
await Promise.resolve()
history.edit('document')
available = false
assert.equal(undo(), 'initial')
assert.equal(undo(), null)
assert.equal(redo(), 'document')
assert.equal(redo(), 'code', 'retain native redo after traversing a mode boundary')
assert.equal(undo(), 'document')
history.edit('replacement')
history.sync('replacement', true)
assert.equal(redo(), null, 'a new branch drops redo')
history.sync('external reload', false)
assert.equal(undo(), null)
assert.equal(redo(), null)
for (let i = 0; i < 30; i++) {
    history.edit(String(i))
    history.sync(String(i), true)
}
for (let i = 28; i >= 9; i--) assert.equal(undo(), String(i))
assert.equal(undo(), null, 'checkpoint count is bounded')
unregister()
assert.equal(redo(), null, 'unmounted editors cannot claim shortcuts')
console.log('Preview editor shortcuts and cross-mode history: ok')
