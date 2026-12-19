import assert from 'node:assert/strict'
import { handleQuickLookKey, quickLookPosition } from '../src/renderer/src/components/ui/file-preview/previewQuickLook'
import type { DevScopeFileTreeNode } from '../src/shared/contracts/devscope-project-contracts'
import { handleFileSelectionShortcut } from '../src/renderer/src/components/ui/file-preview/previewFileSelectionKeyboard'

const file = (name: string, type: 'file' | 'directory' = 'file'): DevScopeFileTreeNode => ({ name, path: `/demo/${name}`, type, isHidden: false })
const nodes = [file('z.ts'), file('folder.txt', 'directory'), file('opaque.xyzabc'), file('README'), file('A.PNG')]
const selection = new Set([nodes[3].path])
function press(dataset: DOMStringMap | null, overrides = {}) {
    let preview = '', consumed = false
    const container = { closest: () => null }
    const target = dataset ? { dataset, closest: () => null } : container
    const event = {
        key: ' ', nativeEvent: {}, target, currentTarget: container,
        preventDefault() { consumed = true }, stopPropagation() {}, ...overrides
    } as unknown as Parameters<typeof handleFileSelectionShortcut>[0]
    handleFileSelectionShortcut(event, nodes, selection, () => assert.fail('unexpected selection change'), () => [], undefined, path => { preview = path })
    return { preview, consumed }
}
const card = { explorerPath: nodes[0].path }
assert.deepEqual(press(card), { preview: nodes[0].path, consumed: true })
assert.equal(press({ explorerDetailsRow: nodes[4].path }).preview, nodes[4].path)
assert.equal(press(null).preview, nodes[3].path)
assert.deepEqual(press(card, { repeat: true }), { preview: '', consumed: true })
for (const overrides of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { nativeEvent: { isComposing: true } }, { defaultPrevented: true }, { key: 'Enter' }]) {
    assert.equal(press(card, overrides).consumed, false)
}
for (const dataset of [{}, { explorerPath: nodes[1].path }, { explorerDetailsRow: nodes[2].path }]) assert.equal(press(dataset).consumed, false)

const middle = quickLookPosition(nodes, nodes[3].path)!
assert.equal(middle.previous, nodes[0].path)
assert.equal(middle.next, nodes[4].path)
assert.equal(quickLookPosition(nodes, nodes[0].path)?.previous, null)
assert.equal(quickLookPosition(nodes, nodes[4].path)?.next, null)
assert.equal(quickLookPosition([...nodes].reverse(), nodes[3].path)?.previous, nodes[4].path)
assert.equal(quickLookPosition(nodes, '/removed'), null)
assert.equal(quickLookPosition(nodes, nodes[1].path), null)
const refreshed = { ...nodes[3], modifiedAt: 42 }
assert.equal(quickLookPosition([refreshed], middle.node.path)?.node, refreshed)

function command(key: string, repeat = false) {
    const actions: (string | null)[] = []
    const event = { key, repeat, nativeEvent: {}, preventDefault() {}, stopPropagation() {} } as unknown as Parameters<typeof handleQuickLookKey>[0]
    handleQuickLookKey(event, middle, path => actions.push(path), () => actions.push('open'))
    return actions
}
for (const key of ['Escape', ' ']) assert.deepEqual(command(key), [null])
for (const key of ['ArrowLeft', 'ArrowUp']) assert.deepEqual(command(key), [middle.previous])
for (const key of ['ArrowRight', 'ArrowDown']) assert.deepEqual(command(key), [middle.next])
assert.deepEqual(command('Enter'), ['open'])
assert.deepEqual(command(' ', true), [])
assert.deepEqual(command('Enter', true), [])
console.log('Explorer Quick Look shortcut, ordering, refresh, navigation and dismissal passed')
