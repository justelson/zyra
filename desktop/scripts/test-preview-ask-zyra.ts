import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import type { AssistantSession } from '../src/shared/assistant/contracts'
import { markdownSelectionContext, previewAskRoot } from '../src/renderer/src/components/ui/file-preview/previewAskPolicy'
import { appendContextDraft, requestAssistantContextFile, subscribeCodeContext } from '../src/renderer/src/pages/assistant/assistant-code-context'
import { subscribeAssistantComposerFocus } from '../src/renderer/src/pages/assistant/assistant-composer-focus'

const file = { path: 'C:/repo/doc.md', type: 'md' as const, name: 'doc.md' }
const session = { id: 'a', workingRoot: 'C:/repo' } as AssistantSession
assert.equal(previewAskRoot(session, 'a', file)?.access, 'read-write')
assert.equal(previewAskRoot(session, 'b', file), undefined)
assert.equal(previewAskRoot(session, null, file), undefined)
assert.equal(previewAskRoot({ ...session, archived: true }, 'a', file), undefined)
for (const path of ['c:/repo2/doc.md', 'c:/repo/../other/doc.md', 'https://example.org/doc.md']) {
    assert.equal(previewAskRoot(session, 'a', { ...file, path }), undefined)
}
const scoped = { ...session, chatScope: { roots: [{ path: 'C:/repo', access: 'read-write' }, { path: 'C:/repo/docs', access: 'read-only' }] } } as AssistantSession
assert.equal(previewAskRoot(scoped, 'a', { ...file, path: 'c:\\repo\\docs\\doc.md' })?.access, 'read-only')
const context = markdownSelectionContext(file, '# One **two**', 'One two')
assert.ok(context.content?.endsWith('\n\nOne two'))
assert.ok(!context.content?.includes('Lines:'))
assert.throws(() => markdownSelectionContext(file, '', ' '))
assert.throws(() => markdownSelectionContext(file, '', 'X'.repeat(64001)))

const snapshot = { selectedSessionId: 'a' }
mock.module('@/lib/assistant/assistant-store-core', () => ({ assistantStore: { getState: () => ({ snapshot }) } }))
const events: string[] = []
Object.assign(globalThis, { window: { dispatchEvent: (e: CustomEvent) => events.push(`${e.type}:${e.detail}`), requestAnimationFrame: (fn: () => void) => fn() } })
const stopOther = subscribeCodeContext('b', () => assert.fail('cross-chat attachment'))
const stopFocus = subscribeAssistantComposerFocus(caret => { events.push(`focused:${caret}`); return true }, 'a')
const options = { validate: () => true, onAttached: (id: string) => events.push(`docked:${id}`), draft: 'Edit this: ' }
await assert.rejects(requestAssistantContextFile(context, 'b', options))
await assert.rejects(requestAssistantContextFile(context, 'a', { ...options, validate: () => false }))
assert.deepEqual(events, [])
await requestAssistantContextFile(context, 'a', options)
assert.deepEqual(events, ['docked:a', 'zyra:show-code-context:a', 'focused:end'])
let text = 'My draft'
const stop = subscribeCodeContext('a', (file, draft) => {
    assert.equal(file, context)
    if (draft) text = appendContextDraft(text, draft)
})
assert.equal(text, 'My draft\n\nEdit this: ')
await requestAssistantContextFile(context, 'a', { ...options, draft: undefined })
assert.equal(text, 'My draft\n\nEdit this: ')
stop(); stopOther(); stopFocus()
console.log('Preview ask: scope, read-only, rendered snapshot, delayed composer, focus and session isolation passed')
