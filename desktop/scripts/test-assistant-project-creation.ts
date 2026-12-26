import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { addProjectDraftFolder, projectCreationCandidate, projectCreationInput, projectFolderKey } from '../src/renderer/src/lib/projects/project-creation-draft'
import { PROJECT_CATALOG_CHANGED, subscribeProjectCatalog } from '../src/renderer/src/lib/projects/project-catalog-events'

assert.deepEqual(projectCreationInput('  Example   Project ', []), { name: 'Example Project', folders: [] })
assert.throws(() => projectCreationInput('   ', []), /project name/)
assert.throws(() => projectCreationInput('x'.repeat(121), []), /120/)
const paths = addProjectDraftFolder(addProjectDraftFolder([], ' C:/Projects/app '), 'C:/Projects/docs')
assert.deepEqual(projectCreationInput('App', paths), { name: 'App', folders: [{ path: 'C:/Projects/app', access: 'read-write' }, { path: 'C:/Projects/docs', access: 'read-write' }] })
assert.throws(() => addProjectDraftFolder(paths, 'c:\\PROJECTS\\APP\\'), /already included/)
assert.throws(() => addProjectDraftFolder([], ' '), /folder path/)
assert.throws(() => addProjectDraftFolder(Array.from({ length: 32 }, (_, i) => `/fixture/${i}`), '/fixture/another'), /32/)
assert.notEqual(projectFolderKey('/work/Project'), projectFolderKey('/work/project'))
assert.equal(projectFolderKey('C:\\Projects\\App\\'), 'c:/projects/app')
assert.equal(projectCreationCandidate({ candidateId: 'candidate', candidatePath: 'C:/Projects/App' }, ['c:/projects/app']), 'candidate')
assert.equal(projectCreationCandidate({ candidateId: 'candidate', candidatePath: 'C:/Projects/App' }, []), undefined)

const source = (file: string) => readFileSync(resolve(import.meta.dir, '../src', file), 'utf8')
const rail = source('renderer/src/pages/assistant/AssistantConnectedSessionsRail.tsx')
assert.match(rail, /await requestProjectCreation\(\)/)
assert.doesNotMatch(rail, /createProjectSessionResult\(/, 'New Project cannot bypass the reviewed setup through the legacy folder-only path')
assert.match(rail, /if \(!project\) return[\s\S]*createAssistantChatAndNavigate/)
assert.match(source('renderer/src/App.tsx'), /<ProjectCreationProvider>[\s\S]*<AppContent/)
const settings = source('renderer/src/pages/settings/ProjectsSettings.tsx')
assert.match(settings, /await requestProjectCreation\(\)/)
assert.doesNotMatch(settings, /createEmptyProject|newProjectName/)
const conversation = source('renderer/src/pages/assistant/AssistantConversationPane.tsx')
assert.match(conversation, /chooseProjectFolder\(requestProjectCreation\)/)
assert.match(settings, /candidateId: candidate.id, candidatePath: candidate.path/, 'detected-folder review remains available in Settings')
assert.match(conversation, /onCreateProject=\{composerIsCentered \? handleCreateNewChatProject : undefined\}/)
assert.doesNotMatch(conversation, /detectedProjectChoices|handleImportDetectedProject/)
assert.doesNotMatch(conversation, /actions\.(?:chooseProjectPath|createProjectSession)\(/)
const dialog = source('renderer/src/components/projects/ProjectCreationDialog.tsx')
assert.match(dialog, /showModal\(\)/)
assert.match(dialog, /nameRef.current\?\.focus\(\)/)
assert.match(dialog, /<NativeOverlayPortal\b[\s\S]*onReady=[\s\S]*showModal\(\)[\s\S]*<\/dialog><\/NativeOverlayPortal>/, 'project setup opens in the ready native overlay above the retained page')
assert.match(dialog, /if \(!busy\) onClose\(\)/)
assert.match(dialog, /role="alert"/)
assert.doesNotMatch(dialog, /project-creation-hint|project-creation-empty|line-clamp|truncate/)
assert.doesNotMatch(source('renderer/src/components/projects/project-creation.css'), /border-(?:top|bottom|block):/, 'Project setup uses spacing rather than section dividers')
const form = source('renderer/src/lib/projects/useProjectCreationForm.ts')
assert.match(form, /if \(operation.current\) return/)
assert.match(form, /setFolders\(paths.reduce\(addProjectDraftFolder, folders\)\)/, 'all selected folders pass through the canonical draft validator')
assert.match(form, /createProject\(input, projectCreationCandidate/)
assert.equal((form.match(/assistant\.createProject\(/g) || []).length, 1)
assert.match(source('renderer/src/pages/assistant/useAssistantProjectCatalog.ts'), /revision === requestRevision.current/)
assert.match(source('renderer/src/lib/projects/project-creation.tsx'), /if \(project\) notifyProjectCatalogChanged\(\)/)

// The rail and the conversation can mount together. A notification always
// starts a fresh read, even when the previous request is still pending.
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
let requests = 0
const target = Object.assign(new EventTarget(), {
    devscope: { assistant: { listProjects: () => { requests++; return new Promise(() => {}) } } }
})
Object.defineProperty(globalThis, 'window', { configurable: true, value: target })
try {
    const rail: Promise<unknown>[] = []
    const pane: Promise<unknown>[] = []
    const stopRail = subscribeProjectCatalog(request => rail.push(request))
    const stopPane = subscribeProjectCatalog(request => pane.push(request))
    assert.equal(requests, 1)
    assert.equal(rail[0], pane[0])
    const event = new Event(PROJECT_CATALOG_CHANGED)
    target.dispatchEvent(event)
    target.dispatchEvent(event)
    assert.equal(requests, 3)
    assert.equal(rail[1], pane[1])
    assert.equal(rail[2], pane[2])
    assert.notEqual(rail[1], rail[2])
    stopRail()
    target.dispatchEvent(event)
    assert.equal(rail.length, 3)
    assert.equal(pane.length, 4)
    stopPane()
    target.dispatchEvent(event)
    assert.equal(requests, 4, 'the last subscriber releases the listener')
    const stopFirst = subscribeProjectCatalog(() => {})
    await Promise.resolve()
    const stopSecond = subscribeProjectCatalog(() => {})
    assert.equal(requests, 6, 'a later mount must not reuse a stale in-flight request')
    stopFirst()
    stopSecond()
} finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
}
console.log('Project setup draft validation, canonical folder deduplication, cancellation wiring, creation entry points, catalog refresh and dialog contracts: ok')
