import assert from 'node:assert/strict'
import { parseSerializedAssistantMessage } from '../src/shared/assistant/message-attachments'
import { markdownSelectionContext } from '../src/renderer/src/components/ui/file-preview/previewAskPolicy'
import { attachmentFileTarget, attachmentSelection } from '../src/renderer/src/pages/assistant/assistant-attachment-navigation'
import { selectionContextFile } from '../src/renderer/src/pages/assistant/assistant-code-context'
import { buildPromptWithContextFiles } from '../src/renderer/src/pages/assistant/assistant-composer-utils'
import { acknowledgeAssistantInspectorNavigation, isAssistantInspectorNavigationForChat, requestAssistantInspectorNavigation, subscribeAssistantInspectorNavigation } from '../src/renderer/src/pages/assistant/assistant-inspector-navigation'

const selection = selectionContextFile({ filePath: 'C:/repo/src/example.ts', startLine: 42, endLine: 43, startColumn: 5, endColumn: 7,
    sourceRevision: 'revision', text: 'const x =\n  true', side: 'file', stale: true })
const attachment = { id: 'first', sessionId: 'chat', threadId: 'thread', file: selection }
const request = { workspace: 'explorer', attachment } as const
assert.equal(isAssistantInspectorNavigationForChat(request, 'chat', 'thread'), true)
assert.equal(isAssistantInspectorNavigationForChat(request, 'other', 'thread'), false)
assert.equal(isAssistantInspectorNavigationForChat(request, 'chat', 'next'), false)
const draft = { ...request, attachment: { ...attachment, sessionId: null, threadId: null } }
assert.equal(isAssistantInspectorNavigationForChat(draft, null, null), true)
assert.equal(isAssistantInspectorNavigationForChat(draft, 'chat', 'thread'), false)
requestAssistantInspectorNavigation(draft)
requestAssistantInspectorNavigation(request)
let count = 0
const stop = subscribeAssistantInspectorNavigation(received => {
    assert.equal(received, request)
    count++
    acknowledgeAssistantInspectorNavigation(received)
})
stop()
subscribeAssistantInspectorNavigation(() => assert.fail('Already consumed click'))()
assert.equal(count, 1)

const target = attachmentFileTarget(selection, selection.path)
assert.equal(target?.file.name, 'example.ts')
assert.equal(target?.ext, 'ts')
assert.equal(target?.options.focusLine, 42)
assert.equal(target?.options.focusSelection?.text, selection.selection?.text)
assert.equal(target?.options.openNavigator, undefined)
const sent = (context: typeof selection) => {
    const [entry] = parseSerializedAssistantMessage(buildPromptWithContextFiles('test', [context])).attachments
    return { id: 'timeline', path: entry.path!, name: entry.name, content: entry.content! }
}
const restored = attachmentSelection(sent(selection))
assert.equal(restored?.startColumn, 5)
assert.equal(restored?.endColumn, 7)
assert.equal(restored?.sourceRevision, 'revision')
assert.equal(restored?.stale, true)
assert.equal(restored?.text, selection.selection?.text)
assert.equal(attachmentSelection({ ...sent(selection), path: 'C:/other.ts' }), undefined)

const md = { name: 'demo.md', path: 'C:/repo/demo.md', type: 'md' as const }
const source = 'repeat\n\n## repeat repeat\n\n**Some** text'
const repeated = markdownSelectionContext(md, source, 'repeat', { start: 8, end: 24, occurrence: 1, renderedStart: 7 })
const location = attachmentSelection(sent(repeated))
assert.equal(location?.renderedMarkdown, true)
assert.equal(location?.startLine, 3)
assert.equal(location?.startColumn, 11)
assert.equal(location?.endColumn, 17)
assert.equal(location?.renderedStart, 7)
const rich = markdownSelectionContext(md, source, 'Some text', { start: 26, end: source.length, occurrence: 0, renderedStart: 0 })
assert.equal(rich.selection?.startLine, 5)
assert.equal(attachmentSelection(sent(rich))?.text, 'Some text')
assert.equal(attachmentFileTarget(rich, rich.path)?.ext, 'md')
const clipboard = { id: 'pasted', path: 'clipboard://paste.png', name: 'Screenshot.png', previewDataUrl: 'data:image/png;base64,AA==' }
for (const path of [null, undefined, clipboard.path, clipboard.previewDataUrl, 'https://example.org/image.png', 'C:/repo/../outside.txt']) {
    assert.equal(attachmentFileTarget(clipboard, path), undefined)
}
const image = attachmentFileTarget(clipboard, 'C:/cache/file.png')
assert.equal(image?.options.displayName, clipboard.name)
assert.equal(image?.file.path, 'C:/cache/file.png')
assert.equal(JSON.stringify(image).includes(clipboard.previewDataUrl), false)
console.log('Attachment navigation: chat isolation, hydration, source and rendered locations, snapshot recovery and staged images passed')

// Reproduce a renderer link and a tool chip without loading the page or Desktop.
const { openAssistantFileTarget } = await import('../src/renderer/src/pages/assistant/assistant-file-navigation')
const { assistantInspectorFileOpener } = await import('../src/renderer/src/pages/assistant/assistant-inspector-navigation')
const clicks: import('../src/renderer/src/pages/assistant/assistant-attachment-navigation').InspectorAttachment[] = []
const unsubscribe = subscribeAssistantInspectorNavigation(received => {
    assert.ok(received.workspace === 'explorer' && received.attachment)
    clicks.push(received.attachment)
    acknowledgeAssistantInspectorNavigation(received)
})
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { devscope: {
        getPathInfo: async (path: string) => ({ path, exists: !path.endsWith('missing.md'), success: true, type: path.endsWith('docs') ? 'directory' : 'file' })
    } } })
    const openPreview = assistantInspectorFileOpener('chat', 'thread')
    const click = (target: string) => openAssistantFileTarget({ target, projectPath: 'C:/repo', openPreview })
    assert.equal(await click('docs/notes%20today.md#L17'), true)
    assert.equal(clicks[0].file.path.replaceAll('\\', '/'), 'C:/repo/docs/notes today.md')
    assert.equal(clicks[0].preview?.options.focusLine, 17)
    assert.equal(clicks[0].preview?.ext, 'md')
    assert.equal(isAssistantInspectorNavigationForChat({ workspace: 'explorer', attachment: clicks[0] }, 'chat', 'other'), false)
    assert.equal(await click('docs'), true)
    assert.equal(clicks[1].preview?.options.targetKind, 'directory')
    assert.equal(clicks[1].preview?.options.openNavigator, true)
    assert.equal(await click('https://example.org/report.pdf'), false)
    assert.equal(await click('missing.md'), false)
    assert.equal(clicks.length, 2)
    await assistantInspectorFileOpener(null, null, true)(md, 'md', { startInEditMode: true, focusLine: 12 })
    assert.equal(clicks[2].preview?.inNewTab, true)
    assert.equal(clicks[2].preview?.options.startInEditMode, true)
    assert.equal(clicks[2].preview?.options.focusLine, 12)
    assert.equal(isAssistantInspectorNavigationForChat({ workspace: 'explorer', attachment: clicks[2] }, null, null), true)
} finally {
    unsubscribe()
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
}
console.log('Assistant links and file chips: scoped Explorer routing, focus, directory, external, missing, new tab passed')
