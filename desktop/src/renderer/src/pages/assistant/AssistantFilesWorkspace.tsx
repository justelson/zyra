import { Component, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import type { AssistantChatScopeRoot } from '@shared/assistant/contracts'
import type { AssistantUtilityExplorerStateCapsule } from '@shared/assistant/utility-window'
import FilePreviewModal from '@/components/ui/FilePreviewModal'
import { useFilePreview, type UseFilePreviewReturn } from '@/components/ui/file-preview/useFilePreview'
import type { PreviewNavigationWorkspaceState } from '@/components/ui/file-preview/PreviewNavigationSidebar'
import type { FilePreviewModalProps, FilePreviewPresentationState } from '@/components/ui/file-preview/modalTypes'
import { getFileExtension } from '@/lib/utils'
import { getPathName, normalizePathKey } from '@/components/ui/file-preview/previewNavigationSidebar.tree'
import type { AssistantDiffTarget, AssistantDiffTurn } from './assistant-diff-types'
import { owningRoot, recentChanges, type Shortcut, type WorkingFile } from './assistant-files-priorities'
import { FileScope } from './ProjectFileShortcuts'
import { ProjectDriveNavigation } from './ProjectSidebarDrives'
import { AssistantExplorerWorkspace } from './AssistantExplorerWorkspace'
import { AssistantInspectorAttachment } from './AssistantInspectorAttachment'
import type { InspectorAttachment } from './assistant-attachment-navigation'
import { captureAssistantUtilityScrollAnchor, restoreAssistantUtilityScrollAnchor } from './assistant-utility-state-capsules'
import { captureProductEvent } from '@/lib/product-analytics'
import { assistantFilesRootContext, buildAssistantFilesRoots, filesRootPathsEqual, findAssistantFilesRoot, restoreAssistantFilesRoot } from './assistant-files-roots'

export const AssistantFilesWorkspace = memo(function AssistantFilesWorkspace(props: FilesWorkspaceProps) {
    const [selection, setSelection] = useState<{ project: string; drive: string } | null>(null)
    const project = JSON.stringify([props.sessionId, props.projectPath, props.projectRoots?.map(root => root.path)])
    const drive = selection?.project === project ? selection.drive : null
    const navigation = useMemo(() => ({
        drive,
        select: (path: string | null) => setSelection(path ? { project, drive: path } : null)
    }), [project, drive])
    if (props.general) return <FilesWorkspace {...props}/>
    // Keep the project tree mounted. Local drives never join the chat roots or its saved state.
    return <ProjectDriveNavigation.Provider value={navigation}>
        <div className={drive || props.attachment ? 'hidden' : 'contents'}>
            <FilesWorkspace {...props} active={!drive && !props.attachment && props.active !== false}/>
        </div>
        {drive && <div className={props.attachment ? 'hidden' : 'contents'}>
            <FilesWorkspace key={drive} general docked active={!props.attachment && props.active !== false} projectPath={drive}/>
        </div>}
        {/* Keep linked file tabs together, but never reuse snapshot or editor state across chats. */}
        {props.attachment && props.onCloseAttachment && <AssistantInspectorAttachment
            key={props.attachment.preview ? JSON.stringify([props.attachment.sessionId, props.attachment.threadId]) : props.attachment.id}
            request={props.attachment} active={props.active !== false} onClose={props.onCloseAttachment}
            registerNavigationGuard={props.registerAttachmentGuard}/>}
    </ProjectDriveNavigation.Provider>
})

const FilesWorkspace = memo(function FilesWorkspace({
    projectPath,
    projectRoots = [],
    general = false,
    docked = !general,
    onFolderChange,
    sessionId,
    turns,
    onOpenChange,
    active = true,
    stateCapsule,
    onStateCapsuleChange,
    publishNavigatorToAppTitleBar = false,
    onPreviewOpenChange
}: FilesWorkspaceProps) {
    const preview = useFilePreview()
    const hasPreview = Boolean(preview.previewFile)
    useEffect(() => {
        onPreviewOpenChange?.(hasPreview)
        return () => onPreviewOpenChange?.(false)
    }, [hasPreview, onPreviewOpenChange])
    const roots = useMemo(() => buildAssistantFilesRoots(projectPath, projectRoots), [projectPath, projectRoots])
    const selectionContext = assistantFilesRootContext(roots, projectPath, stateCapsule)
    const restoredRootPath = restoreAssistantFilesRoot(roots, projectPath, stateCapsule)
    const [rootSelection, setRootSelection] = useState(() => ({ context: selectionContext, path: restoredRootPath }))
    const selectedRoot = rootSelection.context === selectionContext ? findAssistantFilesRoot(roots, rootSelection.path) : undefined
    const activeProjectPath = selectedRoot?.path || restoredRootPath
    const activeRoot = findAssistantFilesRoot(roots, activeProjectPath) || null
    const capsuleMatchesActiveRoot = !stateCapsule?.rootPath || filesRootPathsEqual(stateCapsule.rootPath, activeProjectPath)
    useEffect(() => {
        setRootSelection(current => current.context === selectionContext && filesRootPathsEqual(current.path, activeProjectPath)
            ? current : { context: selectionContext, path: activeProjectPath })
    }, [selectionContext, activeProjectPath])
    const modeOpenCapturedRef = useRef(false)
    const rootRef = useRef<HTMLElement | null>(null)
    const [destination, setDestination] = useState<string>()
    const initialNavigationState = useMemo<PreviewNavigationWorkspaceState>(() => destination && filesRootPathsEqual(owningRoot(roots, destination)?.path, activeProjectPath) ? { currentFolderPath: destination } : capsuleMatchesActiveRoot ? ({
        currentFolderPath: stateCapsule?.currentFolderPath,
        expandedPathKeys: stateCapsule?.expandedPaths,
        selectedPath: stateCapsule?.selectedPath
    }) : ({}), [destination, roots, activeProjectPath, capsuleMatchesActiveRoot, stateCapsule])
    const [navigationState, setNavigationState] = useState<PreviewNavigationWorkspaceState>(initialNavigationState)
    const [scrollAnchor, setScrollAnchor] = useState(stateCapsule?.scrollAnchor)
    const [previewPresentation, setPreviewPresentation] = useState<FilePreviewPresentationState | null>(() => (
        capsuleMatchesActiveRoot && stateCapsule?.activePreview ? {
            ...stateCapsule.activePreview,
            mode: stateCapsule.activePreview.mode || 'preview',
            expanded: stateCapsule.activePreview.expanded === true
        } : null
    ))
    const hydrationKey = useMemo(() => capsuleMatchesActiveRoot && stateCapsule ? JSON.stringify({
        root: stateCapsule.rootPath,
        folder: stateCapsule.currentFolderPath,
        expanded: stateCapsule.expandedPaths,
        selected: stateCapsule.selectedPath
    }) : 'default', [capsuleMatchesActiveRoot, stateCapsule])
    const hydratedPreviewPathRef = useRef<string | null>(null)
    const pendingHydrationRef = useRef(capsuleMatchesActiveRoot ? stateCapsule : undefined)
    const openPreviewRef = useRef(preview.openPreview)
    const openPreviewInNewTabRef = useRef(preview.openPreviewInNewTab)
    const closePreviewRef = useRef(preview.closePreview)
    openPreviewRef.current = preview.openPreview
    openPreviewInNewTabRef.current = preview.openPreviewInNewTab
    closePreviewRef.current = preview.closePreview

    useEffect(() => {
        if (!active) {
            modeOpenCapturedRef.current = false
            return
        }
        if (modeOpenCapturedRef.current) return
        modeOpenCapturedRef.current = true
        captureProductEvent({ event: 'zyra_v1_files', properties: { action: 'mode_open', outcome: 'completed' } })
    }, [active])

    const handleOpenPreview = useCallback<UseFilePreviewReturn['openPreview']>(
        (file, ext, options) => openPreviewRef.current(file, ext, options),
        []
    )
    const handleOpenPreviewInNewTab = useCallback<UseFilePreviewReturn['openPreviewInNewTab']>(
        (file, ext, options) => openPreviewInNewTabRef.current(file, ext, options),
        []
    )

    useEffect(() => {
        pendingHydrationRef.current = capsuleMatchesActiveRoot ? stateCapsule : undefined
        const requested = capsuleMatchesActiveRoot ? stateCapsule?.activePreview : undefined
        if (!requested || hydratedPreviewPathRef.current === requested.path || preview.previewFile?.path === requested.path) return
        hydratedPreviewPathRef.current = requested.path
        void preview.openPreview({ name: requested.name, path: requested.path }, requested.extension)
    }, [capsuleMatchesActiveRoot, preview.openPreview, preview.previewFile?.path, stateCapsule])

    useEffect(() => {
        restoreAssistantUtilityScrollAnchor(rootRef.current, capsuleMatchesActiveRoot ? stateCapsule?.scrollAnchor : undefined)
    }, [capsuleMatchesActiveRoot, stateCapsule])

    useEffect(() => {
        const pendingHydration = pendingHydrationRef.current
        if (pendingHydration) {
            const expandedPaths = navigationState.expandedPathKeys || []
            const requestedExpandedPaths = pendingHydration.expandedPaths || []
            const navigationReady = (!pendingHydration.currentFolderPath || navigationState.currentFolderPath === pendingHydration.currentFolderPath)
                && (!pendingHydration.selectedPath || navigationState.selectedPath === pendingHydration.selectedPath || preview.previewFile?.path === pendingHydration.selectedPath)
                && requestedExpandedPaths.every((path) => expandedPaths.includes(path))
            const previewReady = !pendingHydration.activePreview || preview.previewFile?.path === pendingHydration.activePreview.path
            if (!navigationReady || !previewReady) return
            pendingHydrationRef.current = undefined
        }
        const activePreview = preview.previewFile ? {
            name: preview.previewFile.name,
            path: preview.previewFile.path,
            extension: preview.previewFile.name.includes('.') ? preview.previewFile.name.split('.').pop()?.toLowerCase() || '' : '',
            ...(previewPresentation?.path === preview.previewFile.path ? {
                mode: previewPresentation.mode,
                expanded: previewPresentation.expanded
            } : {})
        } : undefined
        onStateCapsuleChange?.({
            version: 1,
            workspace: 'explorer',
            rootPath: activeProjectPath || undefined,
            currentFolderPath: navigationState.currentFolderPath,
            expandedPaths: navigationState.expandedPathKeys,
            selectedPath: activePreview?.path || navigationState.selectedPath,
            activePreview,
            scrollAnchor
        })
    }, [activeProjectPath, navigationState, onStateCapsuleChange, preview.previewFile, previewPresentation, scrollAnchor])

    useEffect(() => {
        if (!preview.previewFile) setPreviewPresentation(null)
    }, [preview.previewFile])

    useEffect(() => {
        if (active && navigationState.currentFolderPath) onFolderChange?.(navigationState.currentFolderPath)
    }, [active, navigationState.currentFolderPath, onFolderChange])
    const [recent, setRecent] = useState<{session?:string; paths:string[]}>({paths:[]})
    useEffect(() => {
        const path = preview.previewFile?.path
        if (!path || general) return
        setRecent(previous => ({ session:sessionId, paths:[path, ...(previous.session === sessionId ? previous.paths : []).filter(entry => !filesRootPathsEqual(entry, path)).slice(0,4)] }))
    }, [preview.previewFile?.path, general, sessionId])
    const working = useMemo(() => {
        const items = new Map<string, WorkingFile>()
        for (const path of recent.session === sessionId ? recent.paths : []) if (owningRoot(roots,path)) items.set(normalizePathKey(path), {path,type:'file'})
        for (const [key,item] of recentChanges(turns || [], roots, projectPath)) items.set(key,item)
        return items
    }, [recent, roots, turns, projectPath, sessionId])
    const handleRootChange = useCallback((path: string, item?: Shortcut) => {
        pendingHydrationRef.current = undefined
        hydratedPreviewPathRef.current = null
        setRootSelection({ context: selectionContext, path })
        setNavigationState({})
        setScrollAnchor(undefined)
        setPreviewPresentation(null)
        closePreviewRef.current()
        setDestination(item?.type === 'directory' ? item.path : undefined)
        if (item?.type === 'file') {
            const name = getPathName(item.path)
            void openPreviewRef.current({ name, path:item.path }, getFileExtension(name))
        }
    }, [selectionContext])
    const fileScope = useMemo(() => ({ general, visible:active, roots, active:activeRoot, working, sessionId, openChange:onOpenChange, switchLocation:handleRootChange }), [general, active, roots, activeRoot, working, sessionId, onOpenChange, handleRootChange])
    // Equivalent scope snapshots must not invalidate the memoized Files tree.
    const rootOptionsKey = JSON.stringify(roots.map(({ id, path, label, access }) => ({ id, path, label, access })))
    const rootSelector = useMemo(() => {
        const options = JSON.parse(rootOptionsKey) as Array<Pick<AssistantChatScopeRoot, 'id' | 'path' | 'label' | 'access'>>
        return options.length > 1 ? (
            <select value={activeProjectPath || ''} onChange={event => handleRootChange(event.target.value)}
                className="h-7 min-w-0 max-w-[min(240px,45vw)] rounded-md border border-[var(--surface-divider)] bg-[var(--surface-panel)] px-2 text-[10px] text-sparkle-text-secondary outline-none focus:border-[var(--accent-primary)]/45"
                aria-label="Files root" title={activeProjectPath || undefined}>
                {options.map(root => <option key={root.id} value={root.path}>{root.label}{root.access === 'read-only' ? ' · Read only' : ''}</option>)}
            </select>
        ) : null
    }, [rootOptionsKey, activeProjectPath, handleRootChange])

    return (
        <section
            ref={rootRef}
            onScrollCapture={(event) => {
                const anchor = captureAssistantUtilityScrollAnchor(event)
                if (anchor) setScrollAnchor(anchor)
            }}
            className="assistant-files-workspace relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[color-mix(in_srgb,var(--color-bg)_96%,black)]"
            aria-label="Files workspace"
        >
            <div className="relative flex min-h-0 flex-1 overflow-hidden">
            <FileScope.Provider value={fileScope}>
            <AssistantExplorerWorkspace
                key={`${activeProjectPath || 'detached'}:${hydrationKey}`}
                projectPath={activeProjectPath}
                workspaceHeaderActions={rootSelector}
                onOpenPreview={handleOpenPreview}
                onOpenPreviewInNewTab={handleOpenPreviewInNewTab}
                initialWorkspaceState={initialNavigationState}
                onWorkspaceStateChange={setNavigationState}
            />

            </FileScope.Provider>
            {preview.previewFile ? (
                <FilesPreviewBoundary resetKey={preview.previewFile.path} onClose={preview.closePreview}>
                    <FilePreviewModal
                        file={preview.previewFile}
                        previewTabs={preview.previewTabs}
                        activePreviewTabId={preview.activePreviewTabId}
                        content={preview.previewContent}
                        loading={preview.loadingPreview}
                        truncated={preview.previewTruncated}
                        size={preview.previewSize}
                        previewBytes={preview.previewBytes}
                        modifiedAt={preview.previewModifiedAt}
                        projectPath={activeProjectPath || undefined}
                        readOnly={activeRoot?.access === 'read-only'}
                        active={active}
                        chromeContext="workspace"
                        workspaceAnchor={docked ? rootRef : undefined}
                        askSessionId={!general ? sessionId : null}
                        publishNavigatorToAppTitleBar={publishNavigatorToAppTitleBar}
                        initialPresentation={stateCapsule?.activePreview ? {
                            mode: stateCapsule.activePreview.mode || 'preview',
                            expanded: stateCapsule.activePreview.expanded === true
                        } : undefined}
                        onViewStateChange={setPreviewPresentation}
                        mediaItems={preview.previewMediaItems}
                        onOpenLinkedPreview={preview.openPreview}
                        onOpenLinkedPreviewInNewTab={preview.openPreviewInNewTab}
                        onSelectPreviewTab={preview.setActivePreviewTab}
                        onClosePreviewTab={preview.closePreviewTab}
                        onReorderPreviewTabs={preview.reorderPreviewTabs}
                        onClose={preview.closePreview}
                    />
                </FilesPreviewBoundary>
            ) : null}
            </div>
        </section>
    )
})

type FilesWorkspaceProps = {
    attachment?: InspectorAttachment | null
    onCloseAttachment?: () => void
    registerAttachmentGuard?: FilePreviewModalProps['registerNavigationGuard']
    projectPath: string | null
    projectRoots?: AssistantChatScopeRoot[]
    general?: boolean
    docked?: boolean
    onFolderChange?: (path: string) => void
    sessionId?: string
    turns?: AssistantDiffTurn[]
    onOpenChange?: (target: AssistantDiffTarget) => void
    active?: boolean
    stateCapsule?: AssistantUtilityExplorerStateCapsule
    onStateCapsuleChange?: (capsule: AssistantUtilityExplorerStateCapsule) => void
    publishNavigatorToAppTitleBar?: boolean
    onPreviewOpenChange?: (open: boolean) => void
}

class FilesPreviewBoundary extends Component<{
    children: ReactNode
    resetKey: string
    onClose: () => void
}, {
    failed: boolean
}> {
    state = { failed: false }

    static getDerivedStateFromError() {
        return { failed: true }
    }

    componentDidCatch(error: unknown) {
        console.error('Files preview failed:', error)
    }

    componentDidUpdate(previousProps: Readonly<{ children: ReactNode; resetKey: string; onClose: () => void }>) {
        if (this.state.failed && previousProps.resetKey !== this.props.resetKey) {
            this.setState({ failed: false })
        }
    }

    render() {
        if (!this.state.failed) return this.props.children
        return (
            <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 px-8 text-center backdrop-blur-md">
                <div className="w-full max-w-72 rounded-xl border border-white/10 bg-sparkle-card p-6 shadow-2xl">
                    <TriangleAlert size={20} className="mx-auto text-amber-300/75" />
                    <p className="mt-3 text-[12px] font-medium text-sparkle-text-secondary">Could not open this preview</p>
                    <button
                        type="button"
                        onClick={this.props.onClose}
                        className="mt-3 h-7 rounded-md border border-[var(--surface-divider)] px-3 text-[10px] font-medium text-sparkle-text-secondary hover:bg-[var(--surface-hover)] hover:text-sparkle-text"
                    >
                        Back to files
                    </button>
                </div>
            </div>
        )
    }
}
