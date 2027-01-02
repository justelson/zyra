import { Check, ChevronLeft, Copy, ExternalLink, Palette, PanelLeftClose, PanelLeftOpen, PanelRight } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { PreviewAppMenu, PreviewWindowControls } from './PreviewWindowChrome'
import { cn } from '@/lib/utils'
import { useWindowChrome } from '@/lib/useWindowChrome'
import { FileEntryIcon } from '@/components/ui/FileEntryIcon'
import { useSettings } from '@/lib/settings'
import type { PreviewModalLayoutProps } from './previewModalLayout.types'
import { PreviewEditorSettingsMenu } from './PreviewEditorSettingsMenu'
import { PreviewHeaderEditMenu } from './PreviewHeaderEditMenu'
import { PreviewHeaderHtmlControls } from './PreviewHeaderHtmlControls'
import { ViewerActions } from './ViewerActions'
import { PreviewHistoryNavigation } from './PreviewHistoryNavigation'
import { PreviewTabStrip } from './PreviewTabStrip'
import { PreviewFileStatus, PreviewMarkdownModeAction, PreviewSaveAction } from './PreviewHeaderFileActions'
import { usePreviewPathCopy } from './usePreviewPathCopy'

// Dock and focus share the same DOM. The rightmost button is always the focus toggle.
type Props = Pick<PreviewModalLayoutProps,
    'file' | 'previewModeEnabled' | 'mode' | 'canNavigateBack' | 'canNavigateForward' | 'onNavigateBack' | 'onNavigateForward' |
    'isDirty' | 'isSaving' | 'isExpanded' | 'allowExpanded' | 'showHistoryNavigation' | 'showPreviewTabs' | 'showLeftPanelToggle' |
    'windowedNavigatorEnabled' | 'leftPanelOpen' | 'rightPanelOpen' | 'loadingEditableContent' | 'viewport' | 'csvDistinctColorsEnabled' |
    'onOpenInBrowser' | 'previewTabs' | 'activePreviewTabId' | 'onSelectPreviewTab' | 'onClosePreviewTab' | 'setFindRequestToken' |
    'setReplaceRequestToken' | 'isEditorToolsEnabled' | 'editorWordWrap' | 'setEditorWordWrap' | 'editorMinimapEnabled' |
    'setEditorMinimapEnabled' | 'editorFontSize' | 'setEditorFontSize'> & {
    showCloseButton: boolean
    isEditable: boolean
    onModeChange: (mode: 'preview' | 'edit') => void
    onSave: () => void
    onRevert: () => void
    onToggleExpanded: () => void
    onToggleLeftPanel: () => void
    onToggleRightPanel: () => void
    onViewportChange: (viewport: PreviewModalLayoutProps['viewport']) => void
    onCsvDistinctColorsEnabledChange: (enabled: boolean) => void
    onClose: () => void
    backLabel: string
    officeSlotRef?: (node: HTMLDivElement | null) => void
}

export default function PreviewModalHeader(props: Props) {
    const {
        file, showCloseButton, previewModeEnabled, mode, canNavigateBack, canNavigateForward, onNavigateBack, onNavigateForward,
        isEditable, isDirty, isSaving, isExpanded, allowExpanded, showHistoryNavigation, showPreviewTabs, showLeftPanelToggle,
        windowedNavigatorEnabled, leftPanelOpen, rightPanelOpen, onToggleLeftPanel, onToggleRightPanel, loadingEditableContent,
        onModeChange, onSave, onRevert, onToggleExpanded, viewport, onViewportChange, csvDistinctColorsEnabled,
        onCsvDistinctColorsEnabledChange, onOpenInBrowser, onClose, previewTabs, activePreviewTabId, onSelectPreviewTab, onClosePreviewTab
    } = props
    const { settings } = useSettings()
    const { runtime } = useWindowChrome()
    const isQuickPreviewWindow = !showCloseButton
    const iconTheme = settings.appearanceResolvedMode
    const isHtml = file.type === 'html'
    const isEditMode = mode === 'edit'
    const containerRef = useRef<HTMLDivElement | null>(null)
    const [headerWidth, setHeaderWidth] = useState(1280)
    const { copied, copyFailed, copyPath } = usePreviewPathCopy(file.path)
    useEffect(() => {
        const node = containerRef.current
        if (!node || !isHtml) return
        const observer = new ResizeObserver(([entry]) => setHeaderWidth(entry.contentRect.width))
        observer.observe(node)
        return () => observer.disconnect()
    }, [isHtml])

    const showWindowedEditMenu = previewModeEnabled && isEditable
    const showFileTabs = showPreviewTabs && previewTabs.length > 1
    const markdownAction = previewModeEnabled && isEditable && file.type === 'md' && (
        <PreviewMarkdownModeAction mode={mode} loading={loadingEditableContent} onModeChange={onModeChange}/>
    )
    const showNavigator = showLeftPanelToggle && (windowedNavigatorEnabled || isExpanded)
    const showHistory = showHistoryNavigation && (canNavigateBack || canNavigateForward)
    const navigatorLabel = leftPanelOpen ? 'Hide file navigator' : 'Show file navigator'
    const fileName = file.displayName || file.name
    const csvLabel = csvDistinctColorsEnabled ? 'Disable distinct column colors' : 'Enable distinct column colors'

    return (
        <div ref={containerRef}
            className={cn('viewer-header flex h-10 shrink-0 items-center gap-1 border-y border-[var(--surface-panel-divider)] bg-[var(--surface-topbar)] px-1.5 text-sparkle-text',
                isQuickPreviewWindow && '[&_button]:[-webkit-app-region:no-drag] [&_input]:[-webkit-app-region:no-drag] [&_select]:[-webkit-app-region:no-drag]')}
            style={{ WebkitAppRegion: isQuickPreviewWindow ? 'drag' : 'no-drag', ...(isQuickPreviewWindow && runtime.platform === 'darwin' ? { paddingLeft: '76px' } : {}) } as CSSProperties}
            data-file-preview-focus-toolbar={isExpanded || undefined}
            data-standalone-preview-header={isQuickPreviewWindow || undefined}>
            {isQuickPreviewWindow ? <PreviewAppMenu filePath={file.path} isDirty={isDirty} onClose={onClose}/> : (
                <button type="button" className="viewer-icon" title={props.backLabel} aria-label={props.backLabel} onClick={onClose}>
                    <ChevronLeft size={18}/>
                </button>
            )}
            {showNavigator && <button type="button" className="viewer-icon" title={navigatorLabel} aria-label={navigatorLabel}
                aria-pressed={leftPanelOpen} onClick={onToggleLeftPanel} data-file-preview-local-navigator-toggle="true">
                {leftPanelOpen ? <PanelLeftClose size={15}/> : <PanelLeftOpen size={15}/>}
            </button>}
            {showHistory && <div className="viewer-history flex shrink-0">
                <PreviewHistoryNavigation canGoBack={canNavigateBack} canGoForward={canNavigateForward} onBack={onNavigateBack} onForward={onNavigateForward}/>
            </div>}
            <span className="mx-1 h-4 w-px shrink-0 bg-[var(--surface-divider)]" aria-hidden="true" />
            {showFileTabs ? (
                <div className="flex min-w-0 flex-1 self-stretch overflow-hidden">
                    <PreviewTabStrip tabs={previewTabs} activeTabId={activePreviewTabId} activeTabDirty={isDirty} iconTheme={iconTheme}
                        activeTabAction={markdownAction}
                        canCreateSiblingFile={false} onSelectTab={onSelectPreviewTab} onCloseTab={onClosePreviewTab}/>
                </div>
            ) : (
                <div data-zyra-part="workspace.fileHeader" className="group/file flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden" title={file.path}>
                    <FileEntryIcon pathValue={file.path || file.name} kind={file.type === 'directory' ? 'directory' : 'file'} theme={iconTheme} className="size-4 shrink-0"/>
                    <h3 className="truncate text-xs font-semibold" title={fileName}>{fileName}</h3>
                    <PreviewFileStatus file={file} dirty={isDirty}/>
                    {markdownAction}
                    <button data-hover-actions="workspace.fileHeader" type="button" onClick={() => void copyPath()} className={cn('viewer-icon viewer-path-copy opacity-0 group-hover/file:opacity-100 focus-visible:opacity-100', copied && 'opacity-100')}
                        title={copyFailed ? 'Could not copy path' : copied ? 'Copied!' : `Copy path: ${file.path}`}
                        aria-label={copyFailed ? 'Could not copy path' : copied ? 'Path copied' : 'Copy path'}>
                        {copied ? <Check size={13}/> : <Copy size={13}/>}
                    </button>
                </div>
            )}
            {props.officeSlotRef && <div ref={props.officeSlotRef} className="office-controls-slot shrink-0" />}
            <div className="viewer-controls flex shrink-0 items-center gap-1.5">
                {isExpanded && <button type="button" className="viewer-icon" aria-pressed={rightPanelOpen}
                    title={rightPanelOpen ? 'Hide file side panel' : 'Show file side panel'} onClick={onToggleRightPanel}>
                    <PanelRight size={14}/>
                </button>}
                {isEditMode && <PreviewEditorSettingsMenu enabled={props.isEditorToolsEnabled} setFindRequestToken={props.setFindRequestToken}
                    setReplaceRequestToken={props.setReplaceRequestToken} editorWordWrap={props.editorWordWrap} setEditorWordWrap={props.setEditorWordWrap}
                    editorMinimapEnabled={props.editorMinimapEnabled} setEditorMinimapEnabled={props.setEditorMinimapEnabled}
                    editorFontSize={props.editorFontSize} setEditorFontSize={props.setEditorFontSize}/>}
                {isEditable && isDirty && <PreviewSaveAction isSaving={isSaving} onSave={onSave}/>}
                {file.type === 'csv' && !isEditMode && <button type="button" className="viewer-icon" title={csvLabel} aria-label={csvLabel}
                    aria-pressed={csvDistinctColorsEnabled} onClick={() => onCsvDistinctColorsEnabledChange(!csvDistinctColorsEnabled)}><Palette size={15}/></button>}
                {isHtml && !isEditMode && <PreviewHeaderHtmlControls isCompactHtmlHeader={headerWidth < 1024} isVeryCompactHtmlHeader={headerWidth < 820}
                    isUltraCompactHtmlHeader={headerWidth < 680} viewport={viewport} onViewportChange={onViewportChange}/>}
                {showWindowedEditMenu && file.type !== 'md' && <PreviewHeaderEditMenu previewModeEnabled={previewModeEnabled} isEditable={isEditable}
                    isEditMode={isEditMode} isDirty={isDirty} isSaving={isSaving} loadingEditableContent={loadingEditableContent}
                    onModeChange={onModeChange} onSave={onSave} onRevert={onRevert}/>}
                {isQuickPreviewWindow ? <>
                    {isHtml && !isEditMode && <button type="button" className="viewer-icon" title="Open in browser" onClick={onOpenInBrowser}><ExternalLink size={14}/></button>}
                    <PreviewWindowControls onClose={onClose}/>
                </> : <ViewerActions key={file.path} file={file} dirty={isDirty} expanded={isExpanded} onToggleExpanded={allowExpanded ? onToggleExpanded : undefined}
                    onOpenInBrowser={isHtml && !isEditMode ? onOpenInBrowser : undefined}/>}
            </div>
        </div>
    )
}
