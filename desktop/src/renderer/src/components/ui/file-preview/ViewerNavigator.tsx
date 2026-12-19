import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import type { editor as MonacoEditor } from 'monaco-editor'
import { Files, ListTree, Pin, PinOff } from 'lucide-react'
import { getPathName, normalizePathKey } from './previewNavigationSidebar.tree'
import type { PreviewModalLayoutProps } from './previewModalLayout.types'
import { openViewerPin, readViewerPins, toggleViewerPin, viewerPinRoot } from './viewerPins'

const Outline = lazy(async () => ({ default: (await import('./PreviewOutlinePanel')).PreviewOutlinePanel }))

const choice = 'h-6 rounded px-2 hover:bg-[var(--surface-hover)] aria-pressed:bg-[var(--surface-active)] aria-pressed:text-sparkle-text'
const row = 'h-8 min-w-0 flex-1 truncate rounded-lg px-2 text-left text-xs text-sparkle-text hover:bg-[var(--surface-hover)] aria-[current=true]:bg-[var(--surface-active)]'
const pinButton = 'grid size-6 shrink-0 place-items-center rounded hover:bg-[var(--surface-hover)] hover:text-sparkle-text'

type ViewerNavigatorProps = {
    layout: PreviewModalLayoutProps
    editor: MonacoEditor.IStandaloneCodeEditor | null
    children: ReactNode
}

export function ViewerNavigator({ layout, editor, children }: ViewerNavigatorProps) {
    const { file, projectPath, mode, previewTabs, activePreviewTabId, navigatorRevealRequestId } = layout
    const root = file.type !== 'directory' && layout.onOpenLinkedPreview ? viewerPinRoot(file.path, projectPath) : ''
    const [stored, setStored] = useState(() => ({ root, paths: readViewerPins(root) }))
    if (stored.root !== root) setStored({ root, paths: readViewerPins(root) })
    const paths = stored.root === root ? stored.paths : []
    const current = normalizePathKey(file.path)
    const pinned = paths.some(path => normalizePathKey(path) === current)
    const toggle = (path: string) => setStored({ root, paths: toggleViewerPin(root, paths, path) })
    const pinLabel = pinned ? 'Unpin current file' : 'Pin current file'
    const tabs = previewTabs.filter(tab => tab.file.type !== 'directory')
    const content = mode === 'edit' || layout.isDirty ? layout.draftContent : layout.sourceContent
    const canOutline = !(layout.isExpanded && layout.rightPanelOpen) && !layout.previewBody && !file.readError && !layout.loading
        && !!content && ((file.type === 'md' && mode === 'preview') || (!!editor && ['md', 'code', 'json', 'html'].includes(file.type)))
    const [outline, setOutline] = useState(false)
    useEffect(() => {
        if (navigatorRevealRequestId) setOutline(false)
    }, [navigatorRevealRequestId])
    const showOutline = outline && canOutline && layout.leftPanelOpen && !navigatorRevealRequestId

    const footer = (summary?: ReactNode) => (canOutline || root) && <div data-viewer-navigator-footer="" className="flex h-8 min-w-0 shrink-0 items-center gap-1 border-t border-[var(--surface-divider)] px-1">
            {canOutline ? <>
                <button type="button" className={choice} title="Files" aria-label="Files" aria-pressed={!showOutline} onClick={() => setOutline(false)}><Files size={14}/></button>
                <button type="button" className={choice} title="Outline" aria-label="Outline" aria-pressed={showOutline} onClick={() => setOutline(true)}><ListTree size={15}/></button>
            </> : <Files className="mx-2" size={14} aria-label="Files"/>}
            {summary}
            {root && (pinned || (!file.readError && !layout.loading)) && <button type="button" title={pinLabel} aria-label={pinLabel} className={`${pinButton} ml-auto`} onClick={() => toggle(file.path)}>
                {pinned ? <PinOff size={13}/> : <Pin size={13}/>}
            </button>}
        </div>
    return <div className="flex h-full min-h-0 flex-col overflow-hidden text-[11px] text-sparkle-text-secondary">
        {/* Keep the search query, tree expansion and scroll state when consulting the outline. */}
        <div className={showOutline ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
            {(tabs.length >= 3 || paths.length > 0) && <div className="project-surface-scrollbar max-h-[35%] shrink-0 overflow-auto border-b border-[var(--surface-divider)] p-1">
                {tabs.length >= 3 && <details open>
                    <summary className="cursor-pointer px-1 py-1 font-medium">Open files</summary>
                    {tabs.map(tab => <button type="button" key={tab.id} className={`${row} block w-full`} title={tab.file.path}
                        aria-current={activePreviewTabId === tab.id} onClick={() => layout.onSelectPreviewTab(tab.id)}>
                        {tab.file.displayName || tab.file.name}
                    </button>)}
                </details>}
                {paths.length > 0 && <details open>
                    <summary className="cursor-pointer px-1 py-1 font-medium">Pinned</summary>
                    {paths.map(path => <div className="flex" key={path}>
                        <button type="button" className={row} title={path} aria-current={normalizePathKey(path) === current}
                            onClick={() => void openViewerPin(path, layout)}>{getPathName(path)}</button>
                        <button type="button" className={pinButton} aria-label={`Unpin ${getPathName(path)}`} title="Unpin" onClick={() => toggle(path)}><PinOff size={12}/></button>
                    </div>)}
                </details>}
            </div>}
            {children}
        </div>
        {showOutline ? <Suspense fallback={<><span className="flex-1 p-2">Loading outline…</span>{footer()}</>}>
            <Outline filePath={file.path} fileType={file.type} language={file.language} content={content} mode={mode} editor={editor} renderFooter={footer}/>
        </Suspense> : footer()}
    </div>
}
