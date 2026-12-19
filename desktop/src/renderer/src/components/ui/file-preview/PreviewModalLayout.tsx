import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { editor as MonacoEditor } from 'monaco-editor'
import { cn } from '@/lib/utils'
import PreviewBody from './PreviewBody'
import PreviewErrorBoundary from './PreviewErrorBoundary'
import PreviewModalHeader from './PreviewModalHeader'
import { OfficeToolbarSlot } from './officeToolbarSlot'
import { PreviewModalDialogs } from './PreviewModalDialogs'
import { PreviewExpandedWorkspace } from './PreviewExpandedWorkspace'
import { PreviewExpandedPreviewArea } from './PreviewExpandedPreviewArea'
import type { PreviewModalLayoutProps } from './previewModalLayout.types'
import { PreviewTreeSkeleton } from './PreviewLoadingSkeleton'
import { resolveMarkdownSourceLineAtViewport } from './markdownPreviewModeLocation'
import { PreviewCodeSelection } from './PreviewCodeSelection'
import { useViewerDock } from './useViewerDock'
import { MarkdownEditingProvider } from './MarkdownEditing'
import { AttachedSelection } from './AttachedSelection'
import './viewer-workspace.css'

const ViewerNavigator = lazy(async () => ({ default: (await import('./ViewerNavigator')).ViewerNavigator }))

const PreviewNavigationSidebar = lazy(async () => ({
    default: (await import('./PreviewNavigationSidebar')).PreviewNavigationSidebar
}))
const PreviewContextSidebar = lazy(async () => ({
    default: (await import('./PreviewContextSidebar')).PreviewContextSidebar
}))

function PreviewSidebarFallback({ label }: { label: string }) {
    return (
        <div className="flex h-full min-h-0 flex-col bg-sparkle-bg" aria-label={label}>
            <PreviewTreeSkeleton compact />
        </div>
    )
}

export function PreviewModalLayout(props: PreviewModalLayoutProps) {
    const markdownScrollContainerRef = useRef<HTMLDivElement | null>(null)
    const pendingMarkdownModeLocationRef = useRef<{ filePath: string; targetMode: 'preview' | 'edit'; sourceLine: number } | null>(null)
    const activeFilePathRef = useRef(props.file.path)
    const [previewEditor, setPreviewEditor] = useState<MonacoEditor.IStandaloneCodeEditor | null>(null)
    const [previewEditorPath, setPreviewEditorPath] = useState('')

    // A navigator should never take space away from the file preview in a compact window.
    // Users can still reopen it from the existing header control when they need it.
    useEffect(() => {
        const compactViewport = window.matchMedia('(max-width: 720px)')
        const closeNavigatorWhenCompact = () => {
            if (compactViewport.matches) props.setLeftPanelOpen(false)
        }
        closeNavigatorWhenCompact()
        compactViewport.addEventListener('change', closeNavigatorWhenCompact)
        return () => compactViewport.removeEventListener('change', closeNavigatorWhenCompact)
    }, [props.setLeftPanelOpen])

    const handlePreviewEditorMount = useCallback((editor: MonacoEditor.IStandaloneCodeEditor | null) => {
        setPreviewEditor(editor)
        setPreviewEditorPath(props.file.path)
        if (!editor) return
        const pendingLocation = pendingMarkdownModeLocationRef.current
        if (pendingLocation?.filePath !== props.file.path || pendingLocation.targetMode !== 'edit') return
        pendingMarkdownModeLocationRef.current = null
        const lineNumber = Math.min(Math.max(1, pendingLocation.sourceLine), editor.getModel()?.getLineCount() || pendingLocation.sourceLine)
        editor.revealLineNearTop(lineNumber)
        editor.setPosition({ lineNumber, column: 1 })
    }, [props.file.path])
    const {
        file,
        shellMode = 'modal',
        loading,
        truncated,
        size,
        previewBytes,
        projectPath,
        mediaItems,
        navigationSidebar: navigationSidebarOverride,
        openMediaItem,
        onInternalLinkClick,
        onLinkNotice,
        mode,
        canNavigateBack,
        canNavigateForward,
        onNavigateBack,
        onNavigateForward,
        isExpanded,
        allowExpanded,
        showHistoryNavigation,
        showPreviewTabs,
        showLeftPanelToggle,
        windowedNavigatorEnabled,
        canEdit,
        isDirty,
        isSaving,
        leftPanelOpen,
        rightPanelOpen,
        leftPanelWidth,
        rightPanelWidth,
        isResizingPanels,
        setFindRequestToken,
        setReplaceRequestToken,
        findRequestToken,
        replaceRequestToken,
        editorWordWrap,
        setEditorWordWrap,
        editorMinimapEnabled,
        setEditorMinimapEnabled,
        editorFontSize,
        setEditorFontSize,
        focusLine,
        saveError,
        sourceContent,
        draftContent,
        onDraftContentChange,
        loadingEditableContent,
        viewport,
        setViewport,
        csvDistinctColorsEnabled,
        setCsvDistinctColorsEnabled,
        onOpenInBrowser,
        gitDiffText,
        gitDiffSummary,
        handleModeChange: commitModeChange,
        handleSave,
        handleRevert,
        handleCloseRequest,
        setIsExpanded,
        setLeftPanelOpen,
        setRightPanelOpen,
        modalStyle,
        previewSurfaceRef,
        previewResetKey,
        lineMarkersOverride,
        presetConfig,
        isCsv,
        isHtml,
        isCompactHtmlViewport,
        centerHtmlRenderedPreview,
        flushResponsiveHtmlPreview,
        onOpenLinkedPreview,
        onOpenLinkedPreviewInNewTab,
        folderTreeRefreshToken = 0,
        navigatorRevealRequestId = null,
        onNavigatorRevealHandled,
        previewTabs,
        activePreviewTabId,
        onSelectPreviewTab,
        onClosePreviewTab,
        longLineCount,
        trailingWhitespaceCount,
        jsonDiagnostic,
        isEditorToolsEnabled,
        previewBody,
        previewModeEnabled,
        showUnsavedModal,
        conflictModifiedAt,
        dismissUnsaved,
        discardUnsaved,
        confirmUnsaved,
        dismissConflict,
        reloadConflict,
        overwriteConflict
    } = props

    useLayoutEffect(() => {
        if (activeFilePathRef.current === file.path) return
        activeFilePathRef.current = file.path
        pendingMarkdownModeLocationRef.current = null
        setPreviewEditor(null)
    }, [file.path])

    const handleModeChange = useCallback(async (nextMode: 'preview' | 'edit') => {
        if (nextMode !== mode && file.type === 'md') {
            if (mode === 'preview' && nextMode === 'edit') {
                const scrollContainer = markdownScrollContainerRef.current
                const markdownRoot = scrollContainer?.querySelector<HTMLElement>('[data-zyra-diagnostic-surface="markdown-preview"]')
                if (scrollContainer && markdownRoot) {
                    const viewportTop = scrollContainer.getBoundingClientRect().top
                    const sourceLine = resolveMarkdownSourceLineAtViewport({
                        content: draftContent,
                        viewportTop,
                        documentTop: markdownRoot.getBoundingClientRect().top,
                        documentBottom: markdownRoot.getBoundingClientRect().bottom,
                        headingPositions: Array.from(markdownRoot.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]')).map((heading) => ({
                            id: heading.id,
                            top: heading.getBoundingClientRect().top
                        }))
                    })
                    pendingMarkdownModeLocationRef.current = { filePath: file.path, targetMode: 'edit', sourceLine }
                }
            } else if (mode === 'edit' && nextMode === 'preview') {
                const sourceLine = previewEditor?.getVisibleRanges()[0]?.startLineNumber
                    || previewEditor?.getPosition()?.lineNumber
                    || 1
                pendingMarkdownModeLocationRef.current = { filePath: file.path, targetMode: 'preview', sourceLine }
            }
        }
        await commitModeChange(nextMode)
    }, [commitModeChange, draftContent, file.path, file.type, mode, previewEditor])

    const markdownInitialSourceLine = pendingMarkdownModeLocationRef.current?.filePath === file.path
        && pendingMarkdownModeLocationRef.current.targetMode === 'preview'
        ? pendingMarkdownModeLocationRef.current.sourceLine
        : file.focusSelection?.renderedMarkdown ? file.focusSelection.startLine : null

    const handleToggleExpanded = useCallback(() => {
        if (!allowExpanded) return
        setIsExpanded((current) => !current)
    }, [allowExpanded, setIsExpanded])

    const isDirectory = file.type === 'directory'
    const [officeSlot, setOfficeSlot] = useState<HTMLDivElement | null>(null)
    const isOfficeFile = file.type === 'docx' || file.type === 'xlsx' || file.type === 'pptx'
    const isMediaFile = file.type === 'image' || file.type === 'video' || file.type === 'audio' || file.type === 'pdf' || isOfficeFile
    const lockPreviewBodyHeight = Boolean(previewBody)
        || mode === 'edit'
        || isCsv
        || isHtml
    const shouldStretchPreviewBody = lockPreviewBodyHeight || isMediaFile || isDirectory

    const isWindowShell = shellMode === 'window'
    const docked = !!props.workspaceAnchor && !isExpanded
    const frame = useViewerDock(props.workspaceAnchor, isExpanded)
    const navigatorEnabled = isExpanded || windowedNavigatorEnabled
    // Focus gets a navigator of its own. Restore the dock's choice even when
    // leaving focus through Escape rather than the header button.
    const dockNavigator = useRef<boolean | null>(null)
    useLayoutEffect(() => {
        if (!props.workspaceAnchor) return
        if (isExpanded && dockNavigator.current === null) {
            dockNavigator.current = leftPanelOpen
            if (window.innerWidth > 720) setLeftPanelOpen(true)
        } else if (!isExpanded && dockNavigator.current !== null) {
            setLeftPanelOpen(dockNavigator.current && (props.workspaceAnchor.current?.clientWidth ?? 0) > 720)
            dockNavigator.current = null
        }
    }, [isExpanded, leftPanelOpen, props.workspaceAnchor, setLeftPanelOpen])
    const [navigatorVisited, setNavigatorVisited] = useState(leftPanelOpen)
    useEffect(() => { if (leftPanelOpen) setNavigatorVisited(true) }, [leftPanelOpen])
    useLayoutEffect(() => {
        const node = frame.current
        if (!node || !navigatorEnabled) return
        let compact = false
        const resize = new ResizeObserver(([entry]) => {
            const narrow = (isExpanded ? window.innerWidth : entry.contentRect.width) <= 720
            if (narrow && !compact) setLeftPanelOpen(false)
            compact = narrow
        })
        resize.observe(node)
        return () => resize.disconnect()
    }, [frame, isExpanded, navigatorEnabled, setLeftPanelOpen])

    const editableMarkdown = file.type === 'md' && mode === 'preview' && canEdit && !truncated && !loading && !loadingEditableContent
    function renderPreviewBody(fillEditorHeight: boolean) {
        if (previewBody) {
            return (
                <div className="h-full min-h-0" data-file-preview-custom-body="true">
                    {previewBody}
                </div>
            )
        }
        return (
            <MarkdownEditingProvider value={editableMarkdown ? { draft: draftContent, onChange: onDraftContentChange } : null}>
            <PreviewErrorBoundary resetKey={previewResetKey}>
                <PreviewCodeSelection editor={previewEditorPath === file.path ? previewEditor : null} filePath={file.path} workspaceRoot={projectPath} />
                <PreviewBody
                    file={file}
                    content={editableMarkdown ? draftContent : sourceContent}
                    loading={loading}
                    meta={{ truncated, size, previewBytes }}
                    projectPath={projectPath}
                    onInternalLinkClick={onInternalLinkClick}
                    onLinkNotice={onLinkNotice}
                    gitDiffText={gitDiffText}
                    viewport={viewport}
                    presetConfig={presetConfig}
                    csvDistinctColorsEnabled={csvDistinctColorsEnabled}
                    mode={mode}
                    editableContent={draftContent}
                    onEditableContentChange={onDraftContentChange}
                    isEditable={canEdit}
                    loadingEditableContent={loadingEditableContent}
                    editorWordWrap={editorWordWrap}
                    editorMinimapEnabled={editorMinimapEnabled}
                    editorFontSize={editorFontSize}
                    findRequestToken={findRequestToken}
                    replaceRequestToken={replaceRequestToken}
                    focusLine={focusLine}
                    onEditorMount={handlePreviewEditorMount}
                    fillEditorHeight={fillEditorHeight}
                    lineMarkersOverride={lineMarkersOverride}
                    previewFocusLine={focusLine}
                    isExpanded={isExpanded}
                    mediaItems={mediaItems}
                    onSelectMedia={openMediaItem}
                    scrollContainerRef={markdownScrollContainerRef}
                    markdownInitialSourceLine={markdownInitialSourceLine}
                />
            </PreviewErrorBoundary>
            </MarkdownEditingProvider>
        )
    }

    const previewHeaderNode = (
        <>
        <PreviewModalHeader
            officeSlotRef={isOfficeFile ? setOfficeSlot : undefined}
            file={file}
            showCloseButton={!isWindowShell}
            backLabel={props.workspaceAnchor ? 'Back to files' : 'Back'}
            previewModeEnabled={previewModeEnabled}
            mode={mode}
            canNavigateBack={canNavigateBack}
            canNavigateForward={canNavigateForward}
            onNavigateBack={onNavigateBack}
            onNavigateForward={onNavigateForward}
            isEditable={canEdit}
            isDirty={isDirty}
            isSaving={isSaving}
            isExpanded={isExpanded}
            allowExpanded={allowExpanded}
            showHistoryNavigation={showHistoryNavigation}
            showPreviewTabs={showPreviewTabs}
            showLeftPanelToggle={showLeftPanelToggle}
            windowedNavigatorEnabled={windowedNavigatorEnabled}
            leftPanelOpen={leftPanelOpen}
            rightPanelOpen={rightPanelOpen}
            loadingEditableContent={loadingEditableContent}
            viewport={viewport}
            csvDistinctColorsEnabled={csvDistinctColorsEnabled}
            onClose={handleCloseRequest}
            onToggleExpanded={handleToggleExpanded}
            onToggleLeftPanel={() => setLeftPanelOpen((current) => !current)}
            onToggleRightPanel={() => setRightPanelOpen((current) => !current)}
            onModeChange={handleModeChange}
            onSave={handleSave}
            onRevert={handleRevert ?? (() => undefined)}
            onViewportChange={setViewport}
            onCsvDistinctColorsEnabledChange={setCsvDistinctColorsEnabled}
            onOpenInBrowser={onOpenInBrowser}
            previewTabs={previewTabs}
            activePreviewTabId={activePreviewTabId}
            onSelectPreviewTab={onSelectPreviewTab}
            onClosePreviewTab={onClosePreviewTab}
            setFindRequestToken={setFindRequestToken}
            setReplaceRequestToken={setReplaceRequestToken}
            isEditorToolsEnabled={isEditorToolsEnabled}
            editorWordWrap={editorWordWrap}
            setEditorWordWrap={setEditorWordWrap}
            editorMinimapEnabled={editorMinimapEnabled}
            setEditorMinimapEnabled={setEditorMinimapEnabled}
            editorFontSize={editorFontSize}
            setEditorFontSize={setEditorFontSize}
        />
        {file.focusSelection && !loading && <AttachedSelection key={`${file.path}:${file.focusLineRequestId}`} selection={file.focusSelection}
            source={sourceContent} instance={previewEditorPath === file.path ? previewEditor : null} markdownRef={markdownScrollContainerRef} dirty={isDirty} />}
        </>
    )

    const expandedPreviewArea = (
        <PreviewExpandedPreviewArea
            previewSurfaceRef={previewSurfaceRef}
            centerHtmlRenderedPreview={centerHtmlRenderedPreview}
            isCompactHtmlViewport={isCompactHtmlViewport}
            overflowLocked={lockPreviewBodyHeight || isMediaFile || isDirectory}
            padded={!isExpanded && !isMediaFile && !isDirectory && mode !== 'edit' && !flushResponsiveHtmlPreview}
            surfaceBackgroundClass="bg-sparkle-bg"
            shouldStretchPreviewBody={shouldStretchPreviewBody}
            previewContent={renderPreviewBody(true)}
            scrollContainerRef={markdownScrollContainerRef}
        />
    )

    const expandedRightInspector = isExpanded && rightPanelOpen ? (
        <Suspense fallback={<PreviewSidebarFallback label="Loading inspector…" />}>
            <PreviewContextSidebar
                filePath={file.path}
                fileType={file.type}
                language={file.language}
                content={mode === 'edit' || editableMarkdown ? draftContent : sourceContent}
                gitDiffSummary={gitDiffSummary}
                mode={mode}
                isDirty={isDirty}
                trailingWhitespaceCount={trailingWhitespaceCount}
                longLineCount={longLineCount}
                jsonDiagnostic={jsonDiagnostic}
                editor={previewEditor}
            />
        </Suspense>
    ) : null

    const fileNavigationSidebar = (
        <Suspense fallback={<PreviewSidebarFallback label="Loading navigator…" />}>
            <ViewerNavigator layout={props} editor={previewEditorPath === file.path ? previewEditor : null}>
            <PreviewNavigationSidebar
                file={file}
                projectPath={projectPath}
                onOpenLinkedPreview={onOpenLinkedPreview}
                onOpenLinkedPreviewInNewTab={onOpenLinkedPreviewInNewTab}
                refreshToken={folderTreeRefreshToken}
                revealTargetRequestId={navigatorRevealRequestId}
                onRevealTargetHandled={onNavigatorRevealHandled}
                variant="sidebar"
            />
            </ViewerNavigator>
        </Suspense>
    )
    const navigationSidebar = (leftPanelOpen || navigatorVisited) && (navigationSidebarOverride ?? fileNavigationSidebar)

    const modalContent = (
        <div
            ref={frame}
            tabIndex={-1}
            aria-label={file.displayName || file.name}
            data-viewer-docked={docked || undefined}
            className={cn(
                'viewer-frame flex outline-none',
                docked ? 'viewer-docked bg-sparkle-bg' : isWindowShell
                    ? 'min-h-0 flex-1 items-stretch justify-stretch bg-sparkle-bg'
                    : isExpanded
                        ? 'fixed left-0 right-0 bottom-0 top-[34px] z-[45] items-stretch justify-stretch bg-sparkle-bg'
                        : 'fixed inset-0 z-[80] items-center justify-center bg-black/70 backdrop-blur-md'
            )}
            data-preview-expanded={isExpanded ? 'true' : 'false'}
            onClick={!docked && !isWindowShell && !isExpanded ? handleCloseRequest : undefined}
            style={!docked && !isWindowShell && !isExpanded ? { animation: 'fadeIn 0.12s ease-out' } : undefined}
            onWheel={(event) => event.stopPropagation()}
        >
            <div
                className={cn(
                    'flex flex-col overflow-hidden',
                    isWindowShell || docked
                        ? 'min-h-0 w-full flex-1 bg-sparkle-bg'
                        : 'will-change-[opacity,width,height,max-width,max-height,border-radius,margin,box-shadow,border-color] transition-[width,max-width,height,max-height,border-radius,margin,box-shadow,border-color,opacity] duration-320 ease-[cubic-bezier(0.16,1,0.3,1)]',
                    !isWindowShell && !docked && (
                        isExpanded
                            ? 'bg-sparkle-card h-full w-full max-h-none max-w-none opacity-100 m-0 rounded-none border-0 shadow-none'
                            : isMediaFile
                                ? 'bg-sparkle-card m-4 h-[min(86vh,860px)] w-[min(90vw,1220px)] rounded-2xl border border-white/10 opacity-100 shadow-2xl'
                                : 'bg-sparkle-card m-4 w-full max-h-[90vh] max-w-[95vw] rounded-2xl border border-white/10 opacity-100 shadow-2xl'
                    )
                )}
                onClick={!isWindowShell && !isExpanded ? (event => event.stopPropagation()) : undefined}
                style={isWindowShell || docked ? undefined : modalStyle}
            >
                <PreviewExpandedWorkspace
                    header={previewHeaderNode}
                    saveError={saveError}
                    navigatorEnabled={navigatorEnabled}
                    closeNavigator={() => setLeftPanelOpen(false)}
                    leftPanelOpen={leftPanelOpen}
                    leftPanelWidth={leftPanelWidth}
                    rightPanelOpen={isExpanded && rightPanelOpen}
                    rightPanelWidth={rightPanelWidth}
                    isResizingPanels={isResizingPanels}
                    leftSidebar={navigationSidebar}
                    previewArea={<OfficeToolbarSlot.Provider value={officeSlot}>{expandedPreviewArea}</OfficeToolbarSlot.Provider>}
                    rightInspector={expandedRightInspector}
                />
            </div>
            <PreviewModalDialogs
                fileName={file.name}
                showUnsavedModal={showUnsavedModal}
                conflictModifiedAt={conflictModifiedAt}
                onCloseUnsaved={dismissUnsaved}
                onDiscardUnsaved={discardUnsaved}
                onSaveUnsaved={confirmUnsaved}
                onCloseConflict={dismissConflict}
                onReloadConflict={reloadConflict}
                onOverwriteConflict={overwriteConflict}
            />
        </div>
    )

    return modalContent
}
