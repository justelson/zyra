import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
    DndContext,
    DragOverlay,
    closestCenter,
    pointerWithin,
} from '@dnd-kit/core'
import { addOverlayEventListener, createOverlayPortal as createPortal } from './native-overlay-portal'
import { createPortal as createWorkspacePortal } from 'react-dom'
import { getParentFolderPath } from '@/lib/filesystem/fileSystemPaths'
import { useSettings } from '@/lib/settings'
import { isEditableFileType } from './file-preview/modalShared'
import type { FilePreviewModalProps } from './file-preview/modalTypes'
import type { PreviewMediaItem } from './file-preview/types'
import { PreviewModalLayout } from './file-preview/PreviewModalLayout'
import { PreviewAskZyraProvider } from './file-preview/PreviewAskZyra'
import { preloadMonacoPreviewEditor } from './file-preview/editorStartup'
import { useFilePreviewModalAnalysis } from './file-preview/useFilePreviewModalAnalysis'
import { useFilePreviewModalInteractions } from './file-preview/useFilePreviewModalInteractions'
import { useFilePreviewNavigationHistory } from './file-preview/useFilePreviewNavigationHistory'
import { useFilePreview } from './file-preview/useFilePreview'
import { useFilePreviewChrome } from './file-preview/useFilePreviewChrome'
import { useFilePreviewEditSession } from './file-preview/useFilePreviewEditSession'
import { PreviewEditorHistory, previewShortcut } from './file-preview/previewEditorHistory'
import { usePreviewSiblingMediaItems } from './file-preview/usePreviewSiblingMediaItems'
import { readFilePreviewPanelPreferences, writeFilePreviewPanelPreferences } from './file-preview/filePreviewPanelPreferences'
import { resolveFilePreviewChromePolicy } from './file-preview/filePreviewChromePolicy'
import {
    FILE_PREVIEW_TOGGLE_NAVIGATOR_EVENT,
    publishFilePreviewFocusState
} from './file-preview/filePreviewFocusMode'
import { subscribeAssistantFileSave } from '@/pages/assistant/assistant-file-save-requests'

// Navigation history tracks media-list identity; a fresh fallback would retrigger it after every state update.
const EMPTY_PREVIEW_MEDIA_ITEMS: PreviewMediaItem[] = []

export function FilePreviewModal({
    file,
    previewTabs,
    activePreviewTabId,
    content,
    loading,
    truncated,
    size,
    previewBytes,
    modifiedAt,
    projectPath,
    readOnly = false,
    shellMode = 'modal',
    askSessionId,
    registerNavigationGuard,
    workspaceAnchor,
    active = true,
    chromeContext,
    publishNavigatorToAppTitleBar = false,
    initialPresentation,
    onViewStateChange,
    onOpenLinkedPreview,
    onOpenLinkedPreviewInNewTab,
    onSelectPreviewTab,
    onClosePreviewTab,
    onReorderPreviewTabs,
    previewBody,
    mediaItems = EMPTY_PREVIEW_MEDIA_ITEMS,
    navigationSidebar,
    navigationSidebarInitiallyOpen,
    onSaved,
    onShowToast,
    onClose
}: FilePreviewModalProps) {
    const { settings } = useSettings()
    const sidebarInitialPreference = useRef(navigationSidebarInitiallyOpen)
    const chromePolicy = resolveFilePreviewChromePolicy(chromeContext)
    const isDirectory = file.type === 'directory'
    const isCsv = file.type === 'csv'
    const isHtml = file.type === 'html'
    const previewModeEnabled = file.type === 'md' || file.type === 'csv' || file.type === 'html'
    const canEdit = !readOnly && !file.readError && !loading && isEditableFileType(file.type)
    const defaultMode: 'preview' | 'edit' = !previewModeEnabled && canEdit
        ? 'edit'
        : canEdit ? settings.filePreviewDefaultMode : 'preview'
    const requestedInitialMode = file.focusSelection ? (file.focusSelection.renderedMarkdown ? 'preview' : 'edit') : initialPresentation?.mode
    const initialMode: 'preview' | 'edit' = requestedInitialMode === 'edit' && canEdit
        ? 'edit'
        : requestedInitialMode === 'preview' && previewModeEnabled
            ? 'preview'
            : (file.startInEditMode && canEdit) || (!previewModeEnabled && canEdit) ? 'edit' : defaultMode
    const defaultStartExpanded = chromePolicy.allowFullscreen
        ? initialPresentation?.expanded ?? (workspaceAnchor ? false : chromeContext === 'workspace' || settings.filePreviewOpenInFullscreen)
        : false
    const navigatorRequested = isDirectory || (!workspaceAnchor && file.openNavigator === true)
    const hasNavigationSidebarOverride = navigationSidebar != null
    const navigatorInitiallyAvailable = hasNavigationSidebarOverride
        || chromePolicy.navigator === 'always'
        || (chromePolicy.navigator === 'requested' && navigatorRequested)
    const [windowedNavigatorEnabled, setWindowedNavigatorEnabled] = useState(navigatorInitiallyAvailable)
    const [handledNavigatorRevealRequests, setHandledNavigatorRevealRequests] = useState<ReadonlySet<string>>(() => new Set())
    const navigatorRevealRequestId = file.navigatorRevealRequestId
        && !handledNavigatorRevealRequests.has(file.navigatorRevealRequestId)
        ? file.navigatorRevealRequestId
        : null
    const handleNavigatorRevealHandled = useCallback((requestId: string) => {
        setHandledNavigatorRevealRequests((currentRequests) => {
            if (currentRequests.has(requestId)) return currentRequests
            const nextRequests = new Set(currentRequests)
            nextRequests.add(requestId)
            if (nextRequests.size > 64) {
                const oldestRequest = nextRequests.values().next().value
                if (typeof oldestRequest === 'string') nextRequests.delete(oldestRequest)
            }
            return nextRequests
        })
    }, [])
    const defaultLeftPanelOpen = navigatorInitiallyAvailable
        && (navigationSidebarInitiallyOpen ?? (hasNavigationSidebarOverride || navigatorRequested || (defaultStartExpanded && settings.filePreviewFullscreenShowLeftPanel)))
    const defaultRightPanelOpen = initialMode === 'edit' && settings.filePreviewFullscreenShowRightPanel
    const resolvedPreviewTabs = useMemo(
        () => (previewTabs && previewTabs.length > 0 ? previewTabs : [{ id: file.path || file.name, file }]),
        [file, previewTabs]
    )
    const resolvedActivePreviewTabId = activePreviewTabId ?? resolvedPreviewTabs[0]?.id ?? null
    const createDestinationDirectory = useMemo(
        () => (isDirectory ? file.path : getParentFolderPath(file.path)) || projectPath || '',
        [file.path, isDirectory, projectPath]
    )
    const canCreateSiblingFile = Boolean(createDestinationDirectory && onOpenLinkedPreview)
    const effectiveMediaItems = usePreviewSiblingMediaItems({
        file,
        projectPath,
        mediaItems
    })
    const panelPreferences = useMemo(readFilePreviewPanelPreferences, [])
    const handlePanelWidthCommit = useCallback((side: 'left' | 'right', width: number) => {
        writeFilePreviewPanelPreferences(side === 'left' ? { leftWidth: width } : { rightWidth: width })
    }, [])

    const {
        mode,
        setMode,
        gitDiffText,
        gitDiffSummary,
        sourceContent,
        draftContent,
        setDraftContent,
        loadingEditableContent,
        isSaving,
        saveError,
        setSaveError,
        showUnsavedModal,
        conflictModifiedAt,
        setConflictModifiedAt,
        isDirty,
        dismissUnsavedChanges,
        discardUnsavedChanges,
        confirmUnsavedChanges,
        handleSave,
        ensureEditableContentLoaded,
        reloadFromDisk,
        overwriteOnConflict,
        requestIntent,
        requestExternalIntent,
        handleCloseRequest
    } = useFilePreviewEditSession({
        file,
        content,
        loading,
        truncated,
        modifiedAt: modifiedAt ?? undefined,
        projectPath,
        canEdit,
        initialMode,
        onSaved,
        onClose
    })

    const {
        viewport,
        setViewport,
        isExpanded,
        setIsExpanded,
        leftPanelOpen,
        setLeftPanelOpen,
        rightPanelOpen,
        setRightPanelOpen,
        leftPanelWidth,
        rightPanelWidth,
        isResizingPanels,
        csvDistinctColorsEnabled,
        setCsvDistinctColorsEnabled,
        editorWordWrap,
        setEditorWordWrap,
        editorMinimapEnabled,
        setEditorMinimapEnabled,
        editorFontSize,
        setEditorFontSize,
        findRequestToken,
        setFindRequestToken,
        replaceRequestToken,
        setReplaceRequestToken,
        focusLine,
        setFocusLine,
        previewSurfaceRef,
        modalStyle,
        presetConfig
    } = useFilePreviewChrome({
        defaultStartExpanded,
        defaultLeftPanelOpen,
        defaultRightPanelOpen,
        defaultCsvDistinctColorsEnabled: settings.fileCsvDistinctColorsEnabled,
        defaultEditorWordWrap: settings.fileEditorWordWrap,
        defaultEditorMinimapEnabled: settings.fileEditorMinimapEnabled,
        defaultEditorFontSize: settings.fileEditorFontSize,
        initialLeftPanelWidth: panelPreferences.leftWidth,
        initialRightPanelWidth: panelPreferences.rightWidth,
        onPanelWidthCommit: handlePanelWidthCommit,
        initialFocusLine: file.focusLine ?? null,
        initialFocusLineRequestId: file.focusLineRequestId ?? null,
        active
    })
    const effectiveIsExpanded = chromePolicy.allowFullscreen ? isExpanded : false
    useLayoutEffect(() => registerNavigationGuard?.(requestExternalIntent), [registerNavigationGuard, requestExternalIntent])
    const ownsAppTitleBarNavigator = !workspaceAnchor && publishNavigatorToAppTitleBar && active && effectiveIsExpanded
    const docked = !!workspaceAnchor && !effectiveIsExpanded
    const [viewerNotice, setViewerNotice] = useState('')
    useEffect(() => {
        if (!viewerNotice) return
        const timer = window.setTimeout(() => setViewerNotice(''), 3500)
        return () => window.clearTimeout(timer)
    }, [viewerNotice])

    useEffect(() => {
        if (!ownsAppTitleBarNavigator) return
        const handleToggleNavigator = () => setLeftPanelOpen((current) => !current)
        window.addEventListener(FILE_PREVIEW_TOGGLE_NAVIGATOR_EVENT, handleToggleNavigator)
        return () => {
            window.removeEventListener(FILE_PREVIEW_TOGGLE_NAVIGATOR_EVENT, handleToggleNavigator)
            publishFilePreviewFocusState({ active: false, leftPanelOpen: false })
        }
    }, [ownsAppTitleBarNavigator, setLeftPanelOpen])

    useEffect(() => {
        if (!ownsAppTitleBarNavigator) return
        publishFilePreviewFocusState({ active: true, leftPanelOpen })
    }, [leftPanelOpen, ownsAppTitleBarNavigator])

    useEffect(() => {
        if (hasNavigationSidebarOverride) {
            setWindowedNavigatorEnabled(true)
            if (sidebarInitialPreference.current !== false) setLeftPanelOpen(true)
            return
        }
        if (chromePolicy.navigator === 'none') {
            setWindowedNavigatorEnabled(false)
            return
        }
        if (chromePolicy.navigator !== 'always' && !navigatorRequested) return
        setWindowedNavigatorEnabled(true)
        if (navigatorRequested) setLeftPanelOpen(true)
    }, [chromePolicy.navigator, hasNavigationSidebarOverride, navigatorRequested, setLeftPanelOpen])

    useEffect(() => {
        if (chromePolicy.allowFullscreen || !isExpanded) return
        setIsExpanded(false)
    }, [chromePolicy.allowFullscreen, isExpanded, setIsExpanded])

    const {
        folderTreeRefreshToken,
        dndSensors,
        openMediaItem,
        handleInternalPreviewLink,
        handleSelectPreviewTab,
        handleClosePreviewTab,
        handleOpenLinkedPreview,
        handleOpenLinkedPreviewInNewTab,
        handleOpenInBrowser,
        handleOpenCreateSiblingFileModal,
        handlePreviewDragStart,
        handlePreviewDragCancel,
        handlePreviewDragEnd,
        dragOverlay,
        createFileModal
    } = useFilePreviewModalInteractions({
        file,
        mediaItems: effectiveMediaItems,
        settingsTheme: settings.appearanceResolvedMode,
        resolvedActivePreviewTabId,
        createDestinationDirectory,
        canCreateSiblingFile,
        onOpenLinkedPreview,
        onOpenLinkedPreviewInNewTab,
        onSelectPreviewTab,
        onClosePreviewTab,
        onReorderPreviewTabs,
        requestExternalIntent
    })

    const {
        canNavigateBack,
        canNavigateForward,
        navigateBack,
        navigateForward
    } = useFilePreviewNavigationHistory({
        file,
        mediaItems: effectiveMediaItems,
        onNavigate: onOpenLinkedPreview,
        requestExternalIntent
    })

    useEffect(() => {
        if (!active || shellMode !== 'modal') return
        if (docked) return
        const originalOverflow = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        return () => {
            document.body.style.overflow = originalOverflow
        }
    }, [active, docked, shellMode])

    useEffect(() => {
        const fileName = String(file.name || '')
        const dotIndex = fileName.lastIndexOf('.')
        onViewStateChange?.({
            name: fileName,
            path: file.path,
            extension: dotIndex > 0 && dotIndex < fileName.length - 1 ? fileName.slice(dotIndex + 1).toLowerCase() : '',
            mode,
            expanded: effectiveIsExpanded
        })
    }, [effectiveIsExpanded, file.name, file.path, mode, onViewStateChange])

    const handleModeChange = useCallback(async (nextMode: 'preview' | 'edit') => {
        if (nextMode === mode) return
        if (!previewModeEnabled && nextMode === 'preview') return
        if (nextMode === 'preview') {
            // Both Markdown surfaces edit the same buffer; switching never discards it.
            if (file.type === 'md' && !truncated) setMode('preview')
            else requestIntent('preview')
            return
        }
        if (!canEdit) return
        preloadMonacoPreviewEditor()
        const loaded = await ensureEditableContentLoaded()
        if (!loaded) return
        setMode('edit')
    }, [canEdit, ensureEditableContentLoaded, file.type, mode, previewModeEnabled, requestIntent, setMode, truncated])

    const canSave = canEdit && (mode === 'edit' || file.type === 'md')
    const history = useMemo(() => file.type === 'md' && !truncated ? new PreviewEditorHistory() : null, [file.path, file.type, truncated])
    const previousMode = useRef(mode)
    useLayoutEffect(() => {
        history?.sync(draftContent, mode !== previousMode.current)
        previousMode.current = mode
    }, [draftContent, history, mode])

    useEffect(() => {
        if (!active || !canEdit || showUnsavedModal || conflictModifiedAt != null || loadingEditableContent) return
        // Both editors consume Mod+E. Only claim that exact chord and history
        // requests that the focused editor can't satisfy from its own stack.
        return addOverlayEventListener('keydown', event => {
            const action = previewShortcut(event)
            if (!action) return
            const path = event.composedPath()
            if (docked && !path.some(target => (target as Element).hasAttribute?.('data-viewer-docked'))) return
            if (action === 'mode') {
                if (!previewModeEnabled) return
                event.preventDefault()
                event.stopPropagation()
                void handleModeChange(mode === 'edit' ? 'preview' : 'edit')
                return
            }
            if (!history || !previewSurfaceRef.current || !path.includes(previewSurfaceRef.current)) return
            const value = history.fallback(event, action)
            if (value === null) return
            event.preventDefault()
            event.stopPropagation()
            setDraftContent(value)
            setSaveError(null)
        }, true)
    }, [active, canEdit, conflictModifiedAt, docked, handleModeChange, history, loadingEditableContent, mode, previewModeEnabled, previewSurfaceRef, setDraftContent, setSaveError, showUnsavedModal])

    useEffect(() => subscribeAssistantFileSave(() => {
        if (!active) return false
        if (canSave) void handleSave()
        return true
    }), [active, canSave, handleSave])

    useEffect(() => {
        if (!active) return
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing || showUnsavedModal || conflictModifiedAt != null) return
            if (docked && event.target instanceof Element && !event.target.closest('[data-viewer-docked]')) return
            if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's' && canSave) {
                event.preventDefault()
                void handleSave()
                return
            }
            if (event.key === 'Escape') {
                event.preventDefault()
                if (effectiveIsExpanded) setIsExpanded(false)
                else handleCloseRequest()
            }
        }

        return addOverlayEventListener('keydown', handleKeyDown)
    }, [active, canSave, conflictModifiedAt, docked, effectiveIsExpanded, handleCloseRequest, handleSave, setIsExpanded, showUnsavedModal])


    const {
        totalFileLines,
        isCompactHtmlViewport,
        isHtmlRenderedPreview,
        previewResetKey,
        localDiffPreview,
        longLineCount,
        trailingWhitespaceCount,
        jsonDiagnostic,
        isEditorToolsEnabled
    } = useFilePreviewModalAnalysis({
        file,
        mode,
        isExpanded: effectiveIsExpanded,
        rightPanelOpen,
        viewport,
        presetWidth: presetConfig.width,
        sourceContent,
        draftContent,
        isDirty
    })
    const centerHtmlRenderedPreview = isHtmlRenderedPreview
    const flushResponsiveHtmlPreview = isHtmlRenderedPreview && viewport === 'responsive' && !effectiveIsExpanded

    const modalContent = (
        <PreviewModalLayout
            file={file}
            shellMode={shellMode}
            workspaceAnchor={workspaceAnchor}
            loading={loading}
            truncated={truncated}
            size={size ?? undefined}
            previewBytes={previewBytes ?? undefined}
            projectPath={projectPath}
            mediaItems={effectiveMediaItems}
            navigationSidebar={navigationSidebar}
            openMediaItem={openMediaItem}
            onInternalLinkClick={handleInternalPreviewLink}
            onLinkNotice={onShowToast}
            mode={mode}
            canNavigateBack={canNavigateBack}
            canNavigateForward={canNavigateForward}
            onNavigateBack={navigateBack}
            onNavigateForward={navigateForward}
            isExpanded={effectiveIsExpanded}
            allowExpanded={chromePolicy.allowFullscreen}
            showHistoryNavigation={chromePolicy.history === 'always' || (chromePolicy.history === 'available' && (canNavigateBack || canNavigateForward))}
            showPreviewTabs={chromePolicy.showTabs}
            showLeftPanelToggle={!ownsAppTitleBarNavigator}
            windowedNavigatorEnabled={windowedNavigatorEnabled}
            canEdit={canEdit}
            isDirty={isDirty}
            isSaving={isSaving}
            leftPanelOpen={leftPanelOpen}
            rightPanelOpen={rightPanelOpen}
            leftPanelWidth={leftPanelWidth}
            rightPanelWidth={rightPanelWidth}
            isResizingPanels={isResizingPanels}
            setFindRequestToken={setFindRequestToken}
            setReplaceRequestToken={setReplaceRequestToken}
            findRequestToken={findRequestToken}
            replaceRequestToken={replaceRequestToken}
            editorWordWrap={editorWordWrap}
            setEditorWordWrap={setEditorWordWrap}
            editorMinimapEnabled={editorMinimapEnabled}
            setEditorMinimapEnabled={setEditorMinimapEnabled}
            editorFontSize={editorFontSize}
            setEditorFontSize={setEditorFontSize}
            focusLine={focusLine}
            saveError={saveError}
            sourceContent={sourceContent}
            draftContent={draftContent}
            onDraftContentChange={(nextValue) => {
                history?.edit(nextValue)
                setDraftContent(nextValue)
                if (saveError) setSaveError(null)
            }}
            loadingEditableContent={loadingEditableContent}
            viewport={viewport}
            setViewport={setViewport}
            csvDistinctColorsEnabled={csvDistinctColorsEnabled}
            setCsvDistinctColorsEnabled={setCsvDistinctColorsEnabled}
            onOpenInBrowser={handleOpenInBrowser}
            gitDiffText={gitDiffText}
            gitDiffSummary={gitDiffSummary}
            liveDiffPreview={localDiffPreview}
            totalFileLines={totalFileLines}
            handleModeChange={handleModeChange}
            handleSave={handleSave}
            handleRevert={() => { setDraftContent(sourceContent); setSaveError(null) }}
            handleCloseRequest={handleCloseRequest}
            setIsExpanded={setIsExpanded}
            setLeftPanelOpen={setLeftPanelOpen}
            setRightPanelOpen={setRightPanelOpen}
            modalStyle={modalStyle}
            previewSurfaceRef={previewSurfaceRef}
            previewResetKey={previewResetKey}
            lineMarkersOverride={localDiffPreview?.markers}
            presetConfig={presetConfig}
            isCsv={isCsv}
            isHtml={isHtml}
            isCompactHtmlViewport={isCompactHtmlViewport}
            centerHtmlRenderedPreview={centerHtmlRenderedPreview}
            flushResponsiveHtmlPreview={flushResponsiveHtmlPreview}
            onOpenLinkedPreview={handleOpenLinkedPreview}
            onOpenLinkedPreviewInNewTab={handleOpenLinkedPreviewInNewTab}
            folderTreeRefreshToken={folderTreeRefreshToken}
            navigatorRevealRequestId={navigatorRevealRequestId}
            onNavigatorRevealHandled={handleNavigatorRevealHandled}
            previewTabs={resolvedPreviewTabs}
            activePreviewTabId={resolvedActivePreviewTabId}
            onSelectPreviewTab={handleSelectPreviewTab}
            onClosePreviewTab={handleClosePreviewTab}
            canCreateSiblingFile={canCreateSiblingFile}
            onCreateSiblingFile={handleOpenCreateSiblingFileModal}
            longLineCount={longLineCount}
            trailingWhitespaceCount={trailingWhitespaceCount}
            jsonDiagnostic={jsonDiagnostic}
            isEditorToolsEnabled={isEditorToolsEnabled}
            previewBody={previewBody}
            showUnsavedModal={showUnsavedModal}
            conflictModifiedAt={conflictModifiedAt}
            previewModeEnabled={previewModeEnabled}
            dismissUnsaved={dismissUnsavedChanges}
            discardUnsaved={discardUnsavedChanges}
            confirmUnsaved={confirmUnsavedChanges}
            dismissConflict={() => setConflictModifiedAt(null)}
            reloadConflict={async () => { if (await reloadFromDisk()) setConflictModifiedAt(null) }}
            overwriteConflict={async () => { if (await overwriteOnConflict()) setConflictModifiedAt(null) }}
        />
    )

    const modalWithDnd = (
        <DndContext
            sensors={dndSensors}
            collisionDetection={(args) => {
                const pointerCollisions = pointerWithin(args)
                if (pointerCollisions.length > 0) return pointerCollisions
                return closestCenter(args)
            }}
            onDragStart={handlePreviewDragStart}
            onDragCancel={handlePreviewDragCancel}
            onDragEnd={handlePreviewDragEnd}
        >
            <PreviewAskZyraProvider
                file={file} content={sourceContent} projectPath={projectPath} sessionId={askSessionId}
                active={active && !loading && !previewBody && shellMode !== 'window' && chromeContext !== 'quick-view'}
                canEdit={canEdit} isDirty={isDirty} onShowToast={onShowToast ?? setViewerNotice}
                onAttached={() => {
                    if (!workspaceAnchor) handleCloseRequest()
                    else if (effectiveIsExpanded) setIsExpanded(false)
                }}
            >
                {modalContent}
            </PreviewAskZyraProvider>
            {viewerNotice && <div role="status" className="fixed bottom-6 left-1/2 z-[250] -translate-x-1/2 rounded-md bg-[var(--surface-floating)] px-3 py-2 text-xs text-sparkle-text shadow-lg">{viewerNotice}</div>}
            <DragOverlay zIndex={240}>
                {dragOverlay}
            </DragOverlay>
        </DndContext>
    )

    if (!active) return null

    if (shellMode === 'window' || typeof document === 'undefined') {
        return (
            <>
                {modalWithDnd}
                {createFileModal}
            </>
        )
    }

    // A native full-window overlay intercepts clicks meant for the adjacent chat.
    // Keep both workspace sizes in one DOM portal so expanding doesn't remount Monaco.
    const portal = workspaceAnchor ? createWorkspacePortal : createPortal
    return portal(
        <>
            {modalWithDnd}
            {createFileModal}
        </>,
        document.body
    )
}

export { useFilePreview }

export default FilePreviewModal
