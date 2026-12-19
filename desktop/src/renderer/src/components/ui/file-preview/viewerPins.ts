import { getParentFolderPath } from '../../../lib/filesystem/fileSystemPaths'
import { getFileExtension } from '../../../lib/utils'
import { loadShortcuts, storeShortcuts } from '../../../pages/assistant/assistant-files-priorities'
import { getPathName, normalizePathKey } from './previewNavigationSidebar.tree'
import type { PreviewModalLayoutProps } from './previewModalLayout.types'

function validFile(path: string) {
    const key = normalizePathKey(path)
    const absolute = /^(?:[a-z]:\/|\/(?!\/)|\/\/[^/]+\/[^/]+\/)\S/i.test(key)
    return absolute && !/(?:^|\/)\.{1,2}(?:\/|$)|[\u0000-\u001f]|\/$/.test(key)
        && !/[:*?"<>|]/.test(key.replace(/^[a-z]:/i, ''))
}

// Match the tree's project root, falling back to the containing folder for standalone files.
export function viewerPinRoot(path: string, projectPath?: string) {
    if (!validFile(path)) return ''
    const project = normalizePathKey(projectPath || '').replace(/\/+$/, '') + '/'
    if (projectPath && normalizePathKey(path).startsWith(project)) return project
    const parent = getParentFolderPath(path)
    return parent ? normalizePathKey(parent).replace(/\/+$/, '') + '/' : ''
}

function withinRoot(root: string, path: string) {
    return !!root && validFile(path) && normalizePathKey(path).startsWith(root)
}

export function readViewerPins(root: string) {
    if (!root) return []
    return loadShortcuts(`zyra:viewer:pins:${root}`)
        .filter(item => item.type === 'file' && withinRoot(root, item.path))
        .map(item => item.path)
}

export function toggleViewerPin(root: string, paths: string[], path: string) {
    if (!withinRoot(root, path)) return paths
    const rest = paths.filter(other => normalizePathKey(other) !== normalizePathKey(path))
    const next = rest.length < paths.length ? rest : [path, ...paths].slice(0, 32)
    storeShortcuts(`zyra:viewer:pins:${root}`, next.map(path => ({ type: 'file', path })))
    return next
}

export function openViewerPin(path: string, layout: Pick<PreviewModalLayoutProps, 'previewTabs' | 'onSelectPreviewTab' | 'onOpenLinkedPreview'>) {
    const tab = layout.previewTabs.find(tab => normalizePathKey(tab.file.path) === normalizePathKey(path))
    if (tab) return layout.onSelectPreviewTab(tab.id)
    const name = getPathName(path)
    return layout.onOpenLinkedPreview?.({ path, name }, getFileExtension(name))
}
