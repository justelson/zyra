import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { ViewerNavigator } from '../src/renderer/src/components/ui/file-preview/ViewerNavigator'
import { openViewerPin, readViewerPins, toggleViewerPin, viewerPinRoot } from '../src/renderer/src/components/ui/file-preview/viewerPins'
import type { PreviewModalLayoutProps } from '../src/renderer/src/components/ui/file-preview/previewModalLayout.types'

const storage = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', { value: {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value)
} })
const file = { path: 'C:\\Demo\\docs\\a.md', name: 'a.md', type: 'md' as const }
const root = viewerPinRoot(file.path, 'C:/demo/')
assert.equal(root, 'c:/demo/')
assert.equal(viewerPinRoot(file.path), 'c:/demo/docs/')
assert.equal(viewerPinRoot('/project-two/a.md', '/project'), '/project-two/')
for (const path of ['../a', 'https://example.test/a', 'C:/demo/../a', 'C:/demo/.', 'C:/demo/a\0b', 'C:/demo/']) {
    assert.equal(viewerPinRoot(path), '')
    assert.deepEqual(toggleViewerPin(root, [], path), [])
}
assert.deepEqual(toggleViewerPin(root, [], 'C:/demo2/outside.md'), [])
assert.equal(storage.size, 0)
const tabs = ['a', 'b', 'c'].map(id => ({ id, file: { ...file, name: `${id}.md`, path: `C:/demo/docs/${id}.md` } }))
const calls: string[] = []
const layout = {
    file, projectPath: 'C:/Demo', previewTabs: tabs, activePreviewTabId: 'a',
    mode: 'preview', leftPanelOpen: true, sourceContent: '# Heading',
    onSelectPreviewTab(id: string) { calls.push(id) },
    async onOpenLinkedPreview(target: { path: string; name: string }, ext: string) { calls.push(`${target.path}:${target.name}:${ext}`) }
} as PreviewModalLayoutProps
function render(props: Partial<PreviewModalLayoutProps> = {}, hasEditor = false) {
    return renderToStaticMarkup(<ViewerNavigator layout={{ ...layout, ...props }} editor={hasEditor ? {} as never : null}><input aria-label="Existing search"/></ViewerNavigator>)
}
assert.match(render(), /Existing search/)
assert.match(render(), />Open files</)
assert.doesNotMatch(render({ previewTabs: tabs.slice(0, 2) }), />Open files</)
assert.match(render(), /aria-label="Outline"/, 'rendered Markdown can navigate without Monaco')
assert.doesNotMatch(render({ rightPanelOpen: true, isExpanded: true }), /aria-label="Outline"/)
assert.match(render({ file: { ...file, type: 'code' } }, true), /aria-label="Outline"/)
assert.doesNotMatch(render({ file: { ...file, type: 'image' } }), /aria-label="Outline"/)
assert.doesNotMatch(render(), />Pinned</)
toggleViewerPin(root, [], file.path)
assert.deepEqual(readViewerPins(root), [file.path])
assert.deepEqual(readViewerPins('c:/another/'), [])
assert.match(render(), />Pinned</)
assert.match(render(), /Unpin current file/)
await openViewerPin(file.path, layout)
await openViewerPin(file.path, { ...layout, previewTabs: [] })
assert.deepEqual(calls, ['a', `${file.path}:a.md:md`])
toggleViewerPin(root, readViewerPins(root), tabs[0].file.path)
assert.deepEqual(readViewerPins(root), [])
assert.match(render(), /Pin current file/)
console.log('Viewer navigator rendering, pin isolation and reopening passed')
