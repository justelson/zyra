// @refresh reset
import { useComposerDrawerMotion } from './useComposerDrawerMotion'
import { usePromptPrediction } from './usePromptPrediction'
import { ComposerTextInput } from './ComposerTextInput'
import { AssistantComposerQueue, useAssistantComposerQueueState, type AssistantComposerQueueState } from './AssistantComposerQueue'
import { NewChatGitDrawer } from './NewChatGitDrawer'
import { ASSISTANT_COMPOSER_FOCUS_CLASS_NAME } from './assistant-composer-focus'
import { useAssistantComposerFocus } from './useAssistantComposerFocus'
import { useNonPassiveWheel } from '@/lib/useNonPassiveWheel'
import { AnchoredNativeOverlay } from '@/components/ui/AnchoredNativeOverlay'
import { AssistantCanonicalVoiceDock, VoiceDockContext } from './AssistantCanonicalVoiceDock'
import { useContext, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSettings } from '@/lib/settings'
import { canDictate } from './assistant-voice-permissions'
import { AssistantModelInactivityPanel, type AssistantModelInactivityPanelProps } from './AssistantModelInactivityPanel'
import { readAssistantSkillSourceRevision } from '@/lib/assistant/assistant-skill-source-revision'
import { cn } from '@/lib/utils'
import { FileTextSpark } from '@/components/ui/FileSparkIcons'
import { AnimatedHeight } from '@/components/ui/AnimatedHeight'
import { FileEntryIcon } from '@/components/ui/FileEntryIcon'
import {
    FileCode2,
    FileImage,
    FileText,
    Plus,
    SendHorizontal,
    X
} from 'lucide-react'
import AssistantAttachmentPreviewModal from './AssistantAttachmentPreviewModal'
import { AssistantVoiceRecorderBar } from './AssistantVoiceRecorderBar'
import { AssistantNewChatProjectChip } from './AssistantNewChatProjectChip'
import { AssistantComposerContextIndicator } from './AssistantComposerContextIndicator'
import { AssistantComposerCommandMenu } from './AssistantComposerCommandMenu'
import { AssistantComposerFileMenu } from './AssistantComposerFileMenu'
import { ComposerAttachmentsShelf, ComposerFooterControls, ComposerMentionMenu, ComposerRealtimeVoiceButton, ComposerSendButton, ComposerVoiceButton } from './AssistantComposerSections'
import { formatAssistantModelLabel } from './assistant-model-labels'
import {
    renderInlineMentionOverlay,
    reconcileInlineMentionTags,
} from './assistant-composer-inline-mentions'
import type { AssistantPromptResourcesPayload, AssistantVoiceExecutionConfiguration } from '@shared/assistant/contracts'
import type { AssistantComposerController } from './useAssistantComposerController'
import { deriveAssistantComposerViewState, shouldShowComposerRealtimeVoicePrimaryAction } from './assistant-composer-view-state'
import { buildAssistantVoiceExecutionConfiguration } from './assistant-voice-execution-configuration'
import {
    createAttachmentId,
    getContentTypeTag,
    getContextFileMeta,
    isPastedTextAttachment,
    toKbLabel
} from './assistant-composer-utils'
import {
    applyAssistantComposerCommandItem,
    buildAssistantComposerCommandItems,
    findAssistantComposerSlashToken,
    getAssistantComposerCommandOptionId,
    isAssistantComposerSlashTokenAtDraftStart,
    resolveAssistantComposerCommandMenuIndex,
    type AssistantComposerCommandItem
} from './assistant-composer-command-menu'
import {
    findAssistantComposerIncludeToken,
    getAssistantComposerFileOptionId,
    removeAssistantComposerIncludeToken,
    type AssistantComposerFileSearchItem
} from './assistant-composer-file-search'
import { useAssistantComposerFileSearch } from './useAssistantComposerFileSearch'
import { ComposerMenuContext } from './AssistantComposerMenuSurface'
import { addOverlayEventListener, isOverlayEventInside } from '@/components/ui/native-overlay-portal'

const PROMPT_RESOURCE_CACHE_TTL_MS = 30_000
const PROMPT_RESOURCE_CACHE_MAX_PROJECTS = 24
const promptResourceCache = new Map<string, { expiresAt: number; revision: string; value: AssistantPromptResourcesPayload }>()
const promptResourceRequests = new Map<string, { revision: string; promise: Promise<AssistantPromptResourcesPayload> }>()

function readCachedPromptResources(projectPath?: string | null): AssistantPromptResourcesPayload | null {
    const key = projectPath?.trim() || '<global>'
    const cached = promptResourceCache.get(key)
    if (!cached || cached.expiresAt <= Date.now() || cached.revision !== readAssistantSkillSourceRevision()) {
        promptResourceCache.delete(key)
        return null
    }
    return cached.value
}

async function loadPromptResources(projectPath?: string | null): Promise<AssistantPromptResourcesPayload> {
    const key = projectPath?.trim() || '<global>'
    const revision = readAssistantSkillSourceRevision()
    const cached = readCachedPromptResources(projectPath)
    if (cached) return cached

    let requestEntry = promptResourceRequests.get(key)
    if (!requestEntry || requestEntry.revision !== revision) {
        const promise = window.devscope.assistant.listPromptResources(projectPath).then((result) => {
            if (!result.success) throw new Error(result.error || 'Could not load commands and skills.')
            const value = {
                commands: result.commands,
                skills: result.skills,
                diagnostics: result.diagnostics
            }
            promptResourceCache.delete(key)
            promptResourceCache.set(key, {
                expiresAt: Date.now() + PROMPT_RESOURCE_CACHE_TTL_MS,
                revision,
                value
            })
            while (promptResourceCache.size > PROMPT_RESOURCE_CACHE_MAX_PROJECTS) {
                const oldest = promptResourceCache.keys().next().value
                if (!oldest) break
                promptResourceCache.delete(oldest)
            }
            return value
        }).finally(() => {
            if (promptResourceRequests.get(key)?.promise === promise) promptResourceRequests.delete(key)
        })
        requestEntry = { revision, promise }
        promptResourceRequests.set(key, requestEntry)
    }
    return requestEntry.promise
}

type AssistantComposerViewProps = {
    controller: AssistantComposerController
    queueState?: AssistantComposerQueueState
    modelInactivity?: AssistantModelInactivityPanelProps
    realtimeVoiceDisabled?: boolean
    onPrepareRealtimeVoice?: () => void
    onStartRealtimeVoice?: (configuration: AssistantVoiceExecutionConfiguration) => void
}

function AgentControls({ controller, locked = false }: { controller: AssistantComposerController; locked?: boolean }) {
    const navigate = useNavigate()
    return (
        <ComposerFooterControls
            placement={controller.placement}
            controlsLocked={controller.capabilities.controlsLocked || locked}
            permissionContext={controller.configurationThreadId}
            chatMemory={controller.chatMemory}
            permissionLocked={controller.capabilities.controlsLocked}
            configurationLoading={controller.configurationLoading}
            modelDropdownRef={controller.modelDropdownRef}
            showModelDropdown={controller.showModelDropdown}
            setShowModelDropdown={controller.setShowModelDropdown}
            modelsError={controller.modelsError}
            modelsLoading={controller.modelsLoading}
            onManageProviders={() => navigate('/settings/providers')}
            modelQuery={controller.modelQuery}
            setModelQuery={controller.setModelQuery}
            setActiveModelIndex={controller.setActiveModelIndex}
            modelListRef={controller.modelListRef}
            filteredModelOptions={controller.filteredModelOptions}
            activeModelIndex={controller.activeModelIndex}
            selectedModel={controller.selectedModel}
            selectedModelLabel={controller.selectedModelLabel}
            latestModelId={controller.latestModelId}
            setSelectedModel={controller.setSelectedModel}
            traitsDropdownRef={controller.traitsDropdownRef}
            showTraitsDropdown={controller.showTraitsDropdown}
            setShowTraitsDropdown={controller.setShowTraitsDropdown}
            EFFORT_OPTIONS={controller.EFFORT_OPTIONS}
            selectedEffort={controller.selectedEffort}
            setSelectedEffort={controller.setSelectedEffort}
            EFFORT_LABELS={controller.EFFORT_LABELS}
            openCodeSpeeds={controller.openCodeSpeeds}
            serviceTiers={controller.selectedModelMetadata?.serviceTiers}
            fastModeEnabled={controller.effectiveSpeed}
            setFastModeEnabled={controller.setFastModeEnabled}
            selectedInteractionMode={controller.selectedInteractionMode}
            setSelectedInteractionMode={controller.setSelectedInteractionMode}
            selectedRuntimeMode={controller.selectedRuntimeMode}
            permissionLimit={controller.permissionLimit}
            setSelectedRuntimeMode={controller.setSelectedRuntimeMode}
            displayedProfile={controller.displayedProfile}
            zyraProfile={controller.zyraProfile}
            onZyraProfileChange={controller.onZyraProfileChange}
            isConnected={controller.isConnected}
            isConnecting={controller.isConnecting}
            reconnectPending={controller.reconnectPending}
            onReconnect={controller.onReconnect}
        />
    )
}

function ComposerFileInput({ controller }: { controller: AssistantComposerController }) {
    return <input
        ref={controller.filePickerRef}
        type="file"
        className="hidden"
        multiple
        accept={`${!controller.selectedModelInputModes || controller.selectedModelInputModes.includes('image') ? 'image/*,' : ''}audio/*,video/*,.pdf,.docx,.xlsx,.pptx,text/*,.md,.markdown,.txt,.json,.yaml,.yml,.xml,.csv,.ts,.tsx,.js,.jsx,.mjs,.cjs,.py,.go,.rs,.java,.kt,.cs,.cpp,.c,.h,.css,.scss,.sass,.html,.sql,.toml,.sh,.ps1`}
        onChange={(event) => {
            const files = event.target.files
            if (files?.length) {
                for (const file of Array.from(files)) void controller.attachFile(file, 'manual')
            }
            event.currentTarget.value = ''
        }}
    />
}

function ComposerAttachmentPreview({ controller }: { controller: AssistantComposerController }) {
    return <AssistantAttachmentPreviewModal
        file={controller.contextFiles.find(item => item.id === controller.previewAttachment?.id) ?? controller.previewAttachment}
        onUpdate={controller.updateAttachment}
        meta={controller.previewAttachment ? getContextFileMeta(controller.previewAttachment) : null}
        contentType={controller.previewAttachment ? getContentTypeTag(controller.previewAttachment) : ''}
        sizeLabel={controller.previewAttachment ? toKbLabel(controller.previewAttachment.sizeBytes) : ''}
        showFormattingWarning={controller.previewAttachment ? isPastedTextAttachment(controller.previewAttachment) : false}
        onUpdatePastedText={controller.updateContextFileText}
        onClose={() => controller.setPreviewAttachment(null)}
    />
}

export function AssistantComposerView(props: AssistantComposerViewProps) {
    const voice = useContext(VoiceDockContext)
    if (voice) return <AssistantCanonicalVoiceDock key={voice.callId || 'retry'} voice={voice} controller={props.controller}
        fileInput={<ComposerFileInput controller={props.controller} />} preview={<ComposerAttachmentPreview controller={props.controller} />}
        controls={<AgentControls controller={props.controller} locked={voice.status !== 'active' || props.controller.isThinking} />} />
    return props.queueState
        ? <ComposerViewWithQueue {...props} queueState={props.queueState} />
        : <LocalQueueComposerView {...props} />
}

function LocalQueueComposerView(props: AssistantComposerViewProps) {
    const queueState = useAssistantComposerQueueState(props.controller.loadedSessionId)
    return <ComposerViewWithQueue {...props} queueState={queueState} />
}

function ComposerViewWithQueue({
    controller,
    queueState,
    modelInactivity,
    realtimeVoiceDisabled = true,
    onPrepareRealtimeVoice,
    onStartRealtimeVoice
}: Omit<AssistantComposerViewProps, 'queueState'> & { queueState: AssistantComposerQueueState }) {
    const navigate = useNavigate()
    const { settings, updateSettings } = useSettings()
    const commandMenuId = useId()
    const transcriptionEnabled = canDictate(settings)
    const capabilities = controller.capabilities
    const canSend = capabilities.canSend
    const showBusySendActions = capabilities.showBusySendActions
    const [textareaScrollTop, setTextareaScrollTop] = useState(0)
    const [promptResources, setPromptResources] = useState<AssistantPromptResourcesPayload | null>(() =>
        readCachedPromptResources(controller.projectPath)
    )
    const [promptResourcesLoading, setPromptResourcesLoading] = useState(!promptResources)
    const [promptResourcesError, setPromptResourcesError] = useState<string | null>(null)
    const [activeCommandIndex, setActiveCommandIndex] = useState(0)
    const [menuScrollBehavior, setMenuScrollBehavior] = useState<ScrollBehavior>('smooth')
    const [slashMenuDismissed, setSlashMenuDismissed] = useState(false)
    const slashMenuPortalReadyRef = useRef(true)
    const drawerRef = useRef<HTMLDivElement | null>(null)
    const attachmentShelfRef = useRef<HTMLDivElement | null>(null)
    const commandActivationPendingRef = useRef(false)
    const hasAttachmentShelf = controller.placement !== 'center' && controller.contextFiles.length > 0
    const hasFloatingShelf = controller.queuedMessages.length > 0 || hasAttachmentShelf
    const hasInlineMentionOverlay = controller.text.length > 0 && controller.inlineMentionTags.length > 0
    const {
        iconTheme,
        voiceBusy
    } = deriveAssistantComposerViewState({
        capabilities,
        controller,
        settings
    })
    const composerPlaceholder = capabilities.placeholder
    const primaryActionStops = controller.isStopping || (capabilities.canStop && !canSend)
    const canContinue = !controller.configurationLoading && controller.canContinue && !controller.isThinking && !controller.isSending && !controller.isStopping
        && !voiceBusy && !controller.text.trim() && controller.contextFiles.length === 0 && !controller.isDirty
    const sendActionDisabled = capabilities.sendDisabled || Boolean(controller.selectionUnavailableReason) || ((voiceBusy || controller.configurationLoading) && !primaryActionStops)
    const currentSubmitLabel = controller.isDirty && controller.dirtySubmitLabel
        ? controller.dirtySubmitLabel
        : controller.submitLabel
    const showRealtimeVoicePrimaryAction = !controller.configurationLoading && !canContinue && shouldShowComposerRealtimeVoicePrimaryAction({
        currentSubmitLabel,
        text: controller.text,
        contextFilesLength: controller.contextFiles.length,
        realtimeVoiceAvailable: settings.assistantChatGptVoiceEnabled === true && Boolean(onStartRealtimeVoice) && !realtimeVoiceDisabled,
        composerAvailable: !capabilities.inputDisabled && !capabilities.controlsLocked,
        isConnected: controller.isConnected,
        canStop: capabilities.canStop,
        showBusySendActions,
        dictationBusy: voiceBusy
    })
    const showCodexRecorder = transcriptionEnabled
        && settings.assistantTranscriptionEngine === 'codex'
        && (controller.voiceInput.isRecording || controller.voiceInput.isTranscribing)
    const [transcriptVisible, setTranscriptVisible] = useState(true)
    useEffect(() => { if (!showCodexRecorder) setTranscriptVisible(true) }, [showCodexRecorder])
    const hideDraft = showCodexRecorder && (!transcriptVisible || !controller.text.trim())
    const prediction = usePromptPrediction({
        enabled: settings.assistantPromptPredictionEnabled === true,
        sessionId: controller.loadedSessionId,
        threadId: controller.configurationThreadId,
        turn: controller.predictionTurn,
        empty: !controller.text && !controller.contextFiles.length && !controller.queuedMessages.length,
        available: controller.isConnected && !controller.configurationLoading && !controller.isSending
            && !controller.isThinking && !controller.isStopping && !capabilities.inputDisabled && !voiceBusy && !hideDraft
    })
    const showProjectChip = controller.placement === 'center' && controller.onSelectProject && controller.onCreateProject
    const draftBox = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const box = draftBox.current
        if (!box || !showCodexRecorder || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
        let height = box.offsetHeight
        let motion: Animation | undefined
        const observer = new ResizeObserver(() => {
            const next = box.offsetHeight
            if (next === height) return
            const from = motion?.playState === 'running' ? box.parentElement!.getBoundingClientRect().height : height
            motion?.cancel()
            motion = box.parentElement!.animate([{ height: `${from}px` }, { height: `${next}px` }], {
                duration: 320, easing: 'cubic-bezier(.22,1,.36,1)'
            })
            height = next
        })
        observer.observe(box)
        return () => { observer.disconnect(); motion?.cancel() }
    }, [showCodexRecorder])
    useLayoutEffect(() => {
        const editor = controller.textareaRef.current
        if (showCodexRecorder && editor) editor.scrollTop = editor.scrollHeight
    }, [controller.text, controller.textareaRef, showCodexRecorder])
    const recorderInputRef = useRef<HTMLDivElement | null>(null)
    const footerRef = useRef<HTMLDivElement | null>(null)
    const wasRecording = useRef(showCodexRecorder)
    useLayoutEffect(() => {
        if (wasRecording.current === showCodexRecorder) return
        wasRecording.current = showCodexRecorder
        const row = footerRef.current
        if (!row || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
        // Leave the persistent attachment/cancel button free to rotate in place.
        const motions = Array.from(row.children).slice(1).map(child => child.animate([
            { opacity: 0, translate: '0 4px' }, { opacity: 1, translate: '0 0' }
        ], { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)' }))
        return () => motions.forEach(motion => motion.cancel())
    }, [showCodexRecorder])
    useAssistantComposerFocus({
        sessionId: controller.loadedSessionId,
        inputRef: controller.textareaRef,
        inputDisabled: Boolean(capabilities.inputDisabled || (voiceBusy && settings.assistantTranscriptionEngine !== 'browser') || showCodexRecorder),
        recorderRef: recorderInputRef,
        recorderActive: showCodexRecorder && !controller.voiceInput.isTranscribing && !capabilities.voiceDisabled
    })
    const speechError = controller.voiceInput.speechError?.trim() || ''
    const speechErrorNeedsReconnect = settings.assistantTranscriptionEngine === 'codex'
        && /ChatGPT.*(?:login|account)|Reconnect ChatGPT/i.test(speechError)
    const composerMotionDuration = showCodexRecorder ? 320 : 240
    const slashToken = useMemo(
        () => findAssistantComposerSlashToken(controller.text, controller.composerCursor),
        [controller.composerCursor, controller.text]
    )
    const includeToken = useMemo(
        () => findAssistantComposerIncludeToken(controller.text, controller.composerCursor),
        [controller.composerCursor, controller.text]
    )
    const commandItems = useMemo(
        () => buildAssistantComposerCommandItems(promptResources, slashToken?.query || '', {
            allowStartOnlyCommands: slashToken
                ? isAssistantComposerSlashTokenAtDraftStart(controller.text, slashToken)
                : true
        }),
        [controller.text, promptResources, slashToken]
    )
    const fileSearchRoots = useMemo(() => controller.projectRoots.length > 0
        ? controller.projectRoots
        : controller.projectPath ? [{
            id: `working-root:${controller.projectPath}`,
            kind: 'project-home' as const,
            path: controller.projectPath,
            label: controller.projectName || controller.projectPath.split(/[\\/]/).filter(Boolean).at(-1) || 'Project',
            access: 'read-write' as const
        }] : [], [controller.projectName, controller.projectPath, controller.projectRoots])
    const fileSearch = useAssistantComposerFileSearch({
        active: Boolean(includeToken),
        query: includeToken?.query || '',
        roots: fileSearchRoots
    })
    const fileMenuActive = Boolean(includeToken)
    const activeMenuItemCount = fileMenuActive ? fileSearch.items.length : commandItems.length
    const showSlashMenu = Boolean(
        (includeToken || slashToken)
        && !slashMenuDismissed
        && !showCodexRecorder
        && !capabilities.inputDisabled
    )
    const { present: slashMenuPresent, open: slashMenuAnimatedOpen } = useComposerDrawerMotion(showSlashMenu)
    const showTopShelf = slashMenuPresent || hasFloatingShelf

    useEffect(() => {
        let cancelled = false
        const cached = readCachedPromptResources(controller.projectPath)
        setPromptResources(cached)
        setPromptResourcesLoading(!cached)
        setPromptResourcesError(null)
        void loadPromptResources(controller.projectPath).then((resources) => {
            if (cancelled) return
            setPromptResources(resources)
            setPromptResourcesLoading(false)
        }).catch((error) => {
            if (cancelled) return
            setPromptResourcesLoading(false)
            setPromptResourcesError(error instanceof Error ? error.message : 'Could not load commands and skills.')
        })
        return () => {
            cancelled = true
        }
    }, [controller.projectPath])

    useEffect(() => {
        setSlashMenuDismissed(false)
    }, [controller.text])

    useEffect(() => {
        if (!showSlashMenu) return
        const dismiss = () => setSlashMenuDismissed(true)
        const pointer = addOverlayEventListener('pointerdown', (event: PointerEvent) => {
            if (!isOverlayEventInside(event, drawerRef.current) && !isOverlayEventInside(event, controller.composerRootRef.current)) dismiss()
        })
        const keyboard = addOverlayEventListener('keydown', (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() })
        return () => { pointer(); keyboard() }
    }, [showSlashMenu, controller.composerRootRef])

    useEffect(() => {
        commandActivationPendingRef.current = false
        setActiveCommandIndex(0)
    }, [fileMenuActive, includeToken?.query, slashToken?.query])

    useEffect(() => {
        if (activeMenuItemCount === 0) {
            setActiveCommandIndex(0)
            return
        }
        setActiveCommandIndex((current) => Math.min(current, activeMenuItemCount - 1))
    }, [activeMenuItemCount])

    useLayoutEffect(() => {
        const host = slashMenuPresent ? drawerRef.current : attachmentShelfRef.current
        if (!host) {
            controller.onAttachmentShelfBoundsChange?.(null)
            return
        }

        const measure = () => {
            if (slashMenuPresent) {
                const rect = host.getBoundingClientRect()
                controller.onAttachmentShelfBoundsChange?.(rect.width > 0 && rect.height > 0 ? { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width, height: rect.height } : null)
                return
            }
            const itemRects = Array.from(host.querySelectorAll<HTMLElement>('[data-composer-attachment-item="true"]'))
                .map((element) => element.getBoundingClientRect())
                .filter((rect) => rect.width > 0 && rect.height > 0)

            if (itemRects.length === 0) {
                controller.onAttachmentShelfBoundsChange?.(null)
                return
            }

            const bounds = itemRects.reduce((acc, rect) => ({
                top: Math.min(acc.top, rect.top),
                right: Math.max(acc.right, rect.right),
                bottom: Math.max(acc.bottom, rect.bottom),
                left: Math.min(acc.left, rect.left),
                width: 0,
                height: 0
            }), {
                top: itemRects[0].top,
                right: itemRects[0].right,
                bottom: itemRects[0].bottom,
                left: itemRects[0].left,
                width: 0,
                height: 0
            })

            const visible = host.getBoundingClientRect()
            bounds.left = Math.max(visible.left, bounds.left)
            bounds.right = Math.min(visible.right, bounds.right)
            controller.onAttachmentShelfBoundsChange?.({
                ...bounds,
                width: Math.max(0, bounds.right - bounds.left),
                height: Math.max(0, bounds.bottom - bounds.top)
            })
        }

        const frameId = window.requestAnimationFrame(measure)
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null
        observer?.observe(host)
        window.addEventListener('resize', measure)

        return () => {
            window.cancelAnimationFrame(frameId)
            observer?.disconnect()
            window.removeEventListener('resize', measure)
        }
    }, [
        controller.contextFiles.length,
        controller.onAttachmentShelfBoundsChange,
        controller.placement,
        controller.queuedMessages.length,
        slashMenuPresent
    ])

    const syncTextareaScroll = useCallback((element: HTMLTextAreaElement | null) => {
        setTextareaScrollTop(element?.scrollTop ?? 0)
    }, [])

    const getNormalizedWheelDelta = useCallback((element: HTMLElement, deltaY: number, deltaMode: number) => {
        const lineHeight = Number.parseFloat(window.getComputedStyle(element).lineHeight || '0') || 20
        const pageHeight = element.clientHeight || lineHeight * 3
        const deltaFactor = deltaMode === 1 ? lineHeight : deltaMode === 2 ? pageHeight : 1
        return deltaY * deltaFactor
    }, [])

    const handleShelfWheel = useCallback((event: WheelEvent) => {
        if (!controller.onOverflowWheel || event.defaultPrevented || event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
        event.preventDefault()
        controller.onOverflowWheel(getNormalizedWheelDelta(event.currentTarget as HTMLDivElement, event.deltaY, event.deltaMode))
    }, [controller.onOverflowWheel, getNormalizedWheelDelta])

    const handleTextareaWheel = useCallback((event: WheelEvent) => {
        if (!controller.onOverflowWheel || event.defaultPrevented || event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return

        const element = event.currentTarget as HTMLTextAreaElement
        const normalizedDeltaY = getNormalizedWheelDelta(element, event.deltaY, event.deltaMode)
        const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight)
        event.preventDefault()
        event.stopPropagation()

        if (maxScrollTop <= 0) {
            syncTextareaScroll(element)
            controller.onOverflowWheel(normalizedDeltaY)
            return
        }

        if (normalizedDeltaY < 0) {
            if (element.scrollTop > 1) {
                element.scrollTop = Math.max(0, element.scrollTop + normalizedDeltaY)
                syncTextareaScroll(element)
                return
            }
            element.scrollTop = 0
            syncTextareaScroll(element)
            controller.onOverflowWheel(normalizedDeltaY)
            return
        }

        if (normalizedDeltaY > 0) {
            if (maxScrollTop - element.scrollTop > 1) {
                element.scrollTop = Math.min(maxScrollTop, element.scrollTop + normalizedDeltaY)
                syncTextareaScroll(element)
                return
            }
            element.scrollTop = maxScrollTop
            syncTextareaScroll(element)
            controller.onOverflowWheel(normalizedDeltaY)
        }
    }, [controller.onOverflowWheel, getNormalizedWheelDelta, syncTextareaScroll])
    const shelfWheelRef = useNonPassiveWheel<HTMLDivElement>(slashMenuPresent ? undefined : handleShelfWheel)
    const textareaWheelRef = useNonPassiveWheel<HTMLTextAreaElement>(handleTextareaWheel, controller.textareaRef)

    const selectCommandItem = useCallback((item: AssistantComposerCommandItem) => {
        if (!slashToken || commandActivationPendingRef.current) return
        commandActivationPendingRef.current = true
        try {
            const next = applyAssistantComposerCommandItem(controller.text, slashToken, item)
            controller.setInlineMentionTags((current) => [...reconcileInlineMentionTags(controller.text, next.text, current), { id: `${item.id}:${slashToken.start}`, path: item.value, relativePath: item.value, label: item.label.replace(/^\/skill:/, '').replace(/^\//, ''), kind: item.kind, start: slashToken.start, end: slashToken.start + item.value.length }])
            controller.setText(next.text)
            controller.setComposerCursor(next.cursor)
            controller.promptRecall?.cancel()
            window.requestAnimationFrame(() => {
                const textarea = controller.textareaRef.current
                textarea?.focus()
                textarea?.setSelectionRange(next.cursor, next.cursor)
            })
        } catch (error) {
            commandActivationPendingRef.current = false
            throw error
        }
    }, [controller, slashToken])

    const selectFileItem = useCallback((item: AssistantComposerFileSearchItem) => {
        if (!includeToken || fileSearch.loading || fileSearch.error || commandActivationPendingRef.current) return
        commandActivationPendingRef.current = true
        const meta = getContextFileMeta({ path: item.path, name: item.name })
        controller.upsertAttachment({
            id: createAttachmentId(),
            path: item.path,
            name: item.name,
            kind: meta.category === 'image' ? 'image' : meta.category === 'code' ? 'code' : 'file',
            source: 'manual',
            animateIn: true
        })
        const next = removeAssistantComposerIncludeToken(controller.text, includeToken)
        controller.setInlineMentionTags((current) => reconcileInlineMentionTags(controller.text, next.text, current))
        controller.setText(next.text)
        controller.setComposerCursor(next.cursor)
        controller.promptRecall?.cancel()
        window.requestAnimationFrame(() => {
            const textarea = controller.textareaRef.current
            textarea?.focus()
            textarea?.setSelectionRange(next.cursor, next.cursor)
        })
    }, [controller, includeToken, fileSearch.loading, fileSearch.error])

    const handleMenuPointerActiveIndex = useCallback((index: number) => {
        setMenuScrollBehavior('smooth')
        setActiveCommandIndex(index)
    }, [])

    const handleComposerKeyDown = useCallback((event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
        if (showCodexRecorder) {
            if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
                event.preventDefault()
                event.stopPropagation()
                if (!event.repeat && event.key === 'Escape') controller.voiceInput.cancelRecording()
                else if (!event.repeat && !capabilities.voiceDisabled) controller.voiceInput.submitAndSendRecording()
            }
            return
        }
        const historyArrow = (event.key === 'ArrowUp' || event.key === 'ArrowDown')
            && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
        if (!showSlashMenu || (historyArrow && controller.promptRecall?.active)) {
            controller.handleKeyDown(event)
            return
        }

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setMenuScrollBehavior(event.repeat ? 'auto' : 'smooth')
            if (activeMenuItemCount > 0) {
                const direction = event.key === 'ArrowDown' ? 'ArrowDown' : 'ArrowUp'
                setActiveCommandIndex((current) => resolveAssistantComposerCommandMenuIndex(
                    current,
                    direction,
                    activeMenuItemCount
                ))
            }
            return
        }

        if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault()
            if (fileMenuActive) {
                const selectedFile = fileSearch.items[activeCommandIndex]
                if (selectedFile) selectFileItem(selectedFile)
            } else {
                const selectedCommand = commandItems[activeCommandIndex]
                if (selectedCommand) selectCommandItem(selectedCommand)
            }
            return
        }

        if (event.key === 'Escape') {
            event.preventDefault()
            setSlashMenuDismissed(true)
            return
        }

        controller.handleKeyDown(event)
    }, [activeCommandIndex, activeMenuItemCount, commandItems, controller, fileMenuActive, fileSearch.items, selectCommandItem, selectFileItem, showSlashMenu, showCodexRecorder, capabilities.voiceDisabled])

    return (
        <>
            {controller.placement === 'center' ? (
                <div ref={attachmentShelfRef} data-new-chat-attachments="true" className="px-1">
                    <ComposerAttachmentsShelf
                        contextFiles={controller.contextFiles}
                        compact={controller.compact}
                        presentation="cards"
                        removingAttachmentIds={controller.removingAttachmentIds}
                        onPreview={controller.setPreviewAttachment}
                        onRemove={controller.removeAttachment}
                        onUpdate={controller.updateAttachment}
                    />
                </div>
            ) : null}
            <ComposerMenuContext.Provider value={{ below: controller.placement === 'center', close: () => { setSlashMenuDismissed(true); controller.setShowMentionMenu(false) } }}><div ref={controller.mentionMenuRef} className="relative isolate flex pointer-events-none flex-col gap-0">
                {showTopShelf ? (
                    <div
                        ref={slashMenuPresent ? drawerRef : controller.placement === 'center' ? undefined : attachmentShelfRef}
                        className={cn(
                            'pointer-events-none absolute inset-x-0',
                            slashMenuPresent && controller.placement === 'center' ? 'top-full z-30 -mt-[17px]' : 'bottom-full',
                            slashMenuPresent || (controller.queuedMessages.length > 0 && !hasAttachmentShelf) ? 'z-30 -mb-[17px]' : 'z-50 mb-[-2px]'
                        )}
                    >
                        <div className={cn('flex flex-col', hasAttachmentShelf ? 'gap-1' : 'gap-0')} ref={shelfWheelRef}>
                            {slashMenuPresent ? (
                                <AnimatedHeight
                                    isOpen={slashMenuAnimatedOpen}
                                    duration={220}
                                    contentClassName={cn(
                                        'transition-[transform,opacity] duration-[220ms] ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none',
                                        slashMenuAnimatedOpen
                                            ? 'translate-y-0 opacity-100 blur-0'
                                            : controller.placement === 'center' ? '-translate-y-3 opacity-0' : 'translate-y-3 opacity-0'
                                    )}
                                >
                                    {fileMenuActive ? (
                                        <AssistantComposerFileMenu
                                            menuId={commandMenuId}
                                            items={fileSearch.items}
                                            activeIndex={activeCommandIndex}
                                            query={includeToken?.query || ''}
                                            loading={fileSearch.loading}
                                            error={fileSearch.error}
                                            iconTheme={iconTheme}
                                            scrollBehavior={menuScrollBehavior}
                                            onActiveIndexChange={handleMenuPointerActiveIndex}
                                            onSelect={selectFileItem}
                                        />
                                    ) : (
                                        <AssistantComposerCommandMenu
                                            menuId={commandMenuId}
                                            items={commandItems}
                                            activeIndex={activeCommandIndex}
                                            loading={promptResourcesLoading}
                                            error={promptResourcesError}
                                            scrollBehavior={menuScrollBehavior}
                                            onActiveIndexChange={handleMenuPointerActiveIndex}
                                            onSelect={selectCommandItem}
                                        />
                                    )}
                                </AnimatedHeight>
                            ) : (
                                <>
                            <AnimatedHeight isOpen={controller.queuedMessages.length > 0} duration={220} className={controller.queuedMessages.length > 0 && hasAttachmentShelf ? '-mb-[17px]' : undefined}>
                                <AssistantComposerQueue controller={controller} state={queueState} />
                            </AnimatedHeight>
                            {controller.placement !== 'center' ? <ComposerAttachmentsShelf
                                contextFiles={controller.contextFiles}
                                compact={controller.compact}
                                removingAttachmentIds={controller.removingAttachmentIds}
                                onPreview={controller.setPreviewAttachment}
                                onRemove={controller.removeAttachment}
                                onUpdate={controller.updateAttachment}
                            /> : null}
                                </>
                            )}
                        </div>
                    </div>
                ) : null}
                {controller.placement === 'bottom' && modelInactivity ? (
                    <AssistantModelInactivityPanel
                        key={`${controller.loadedSessionId}:${modelInactivity.turnId}`}
                        {...modelInactivity}
                        suppressed={slashMenuPresent || controller.showMentionMenu || hasFloatingShelf}
                    />
                ) : null}
                                            <ComposerMentionMenu
                                isOpen={controller.showMentionMenu}
                                mentionCanScrollUp={controller.mentionCanScrollUp}
                                mentionCanScrollDown={controller.mentionCanScrollDown}
                                mentionLoading={controller.mentionLoading}
                                mentionCandidates={controller.mentionCandidates}
                                activeMentionIndex={controller.activeMentionIndex}
                                mentionListRef={controller.mentionListRef}
                                iconTheme={iconTheme}
                                onScroll={(element) => controller.syncScrollAffordance(element, controller.setMentionCanScrollUp, controller.setMentionCanScrollDown)}
                                onApplyMention={controller.applyMentionCandidate}
                            />
                {controller.placement === 'center' && controller.isGitRepo && !slashMenuPresent && !controller.showMentionMenu && <NewChatGitDrawer branch={controller.branches.find(branch => branch.current)?.name || ''} selected={controller.startInNewWorktree} onChange={controller.setStartInNewWorktree} />}
                <div ref={controller.composerRootRef} className="assistant-composer-size pointer-events-auto relative z-40">
                    {showProjectChip && controller.onSelectProject && controller.onCreateProject ? (
                        <AssistantNewChatProjectChip
                            projectId={controller.projectId || null}
                            projectPath={controller.projectPath || null}
                            projectName={controller.projectName || null}
                            projectIconSourcePath={controller.projectIconSourcePath}
                            projectChoices={controller.projectChoices}
                            disabled={controller.projectContextDisabled}
                            unavailableReason={controller.projectContextUnavailableReason}
                            onUnavailable={controller.onProjectContextUnavailable}
                            onSelectProject={controller.onSelectProject}
                            onCreateProject={controller.onCreateProject}
                        />
                    ) : null}
                    <div
                        className={cn(
                            'group relative overflow-visible border transition-[background-color,border-radius,box-shadow,min-height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                            showCodexRecorder && !hideDraft ? 'rounded-[23px]' : showCodexRecorder ? 'rounded-full' : 'rounded-[18px]',
                            ASSISTANT_COMPOSER_FOCUS_CLASS_NAME,
                            controller.placement === 'bottom'
                                ? 'border-white/[0.09] bg-[color-mix(in_srgb,var(--color-card)_97%,transparent)] shadow-[0_18px_54px_rgba(0,0,0,0.30),0_1px_0_rgba(255,255,255,0.045),inset_0_1px_0_rgba(255,255,255,0.045),inset_0_-1px_0_rgba(0,0,0,0.18)] backdrop-blur-md'
                                : 'border-[var(--surface-divider)] bg-[color-mix(in_srgb,var(--surface-floating)_94%,transparent)] shadow-[0_22px_68px_color-mix(in_srgb,var(--color-bg)_54%,transparent),0_1px_0_rgba(255,255,255,0.045),inset_0_1px_0_color-mix(in_srgb,var(--color-text)_4%,transparent)] backdrop-blur-[18px]'
                        )}
                        data-zyra-part="chat.composer" data-assistant-composer-frame="true"
                    >
                        {controller.placement === 'bottom' ? (
                            <>
                                <div
                                    className="pointer-events-none absolute inset-0 rounded-[inherit] bg-[linear-gradient(116deg,rgba(255,255,255,0.04),rgba(255,255,255,0.014)_26%,transparent_58%)] opacity-55"
                                    data-assistant-composer-decoration="true"
                                    aria-hidden="true"
                                />
                                <div
                                    className="pointer-events-none absolute inset-x-4 top-0 h-px rounded-full bg-white/[0.08]"
                                    data-assistant-composer-decoration="true"
                                    aria-hidden="true"
                                />
                            </>
                        ) : null}
                        <ComposerFileInput controller={controller} />
                        <AnimatedHeight
                            isOpen={!hideDraft}
                            duration={composerMotionDuration}
                            contentClassName={cn(
                                'transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                                hideDraft ? 'translate-y-1 opacity-0' : 'translate-y-0 opacity-100'
                            )}
                        >
                            <div ref={draftBox} className={showCodexRecorder ? cn('relative px-3.5', showProjectChip ? 'pt-4' : 'pt-2.5') : 'relative px-3 pb-1.5 pt-2.5 sm:px-3.5 sm:pt-3'}>
                            <div className={cn('flex items-start gap-2', !showCodexRecorder && 'min-h-[50px]')}>
                                <div className={cn('relative min-w-0 flex-1', prediction && !prediction.dismissed && 'grid')}>
                                    <ComposerTextInput
                                        prediction={prediction}
                                        reducePredictionMotion={settings.accessibilityReduceMotion}
                                        tags={controller.inlineMentionTags}
                                        theme={iconTheme}
                                        onTagsChange={controller.setInlineMentionTags}
                                        onRemoveTag={tag => {
                                            const nextText = controller.text.slice(0, tag.start) + controller.text.slice(tag.end)
                                            controller.setInlineMentionTags(current => reconcileInlineMentionTags(controller.text, nextText, current.filter(item => item.id !== tag.id)))
                                            controller.setText(nextText)
                                            controller.setComposerCursor(tag.start)
                                            requestAnimationFrame(() => { controller.textareaRef.current?.focus(); controller.textareaRef.current?.setSelectionRange(tag.start, tag.start) })
                                        }}
                                        ref={textareaWheelRef}
                                        rows={showCodexRecorder ? 1 : 3}
                                        liveDictation={showCodexRecorder}
                                        aria-live={showCodexRecorder ? 'polite' : undefined}
                                        value={controller.text}
                                        onChange={(event) => {
                                            controller.voiceInput.stopBrowserOnInput()
                                            const nextText = event.target.value
                                            if (event.isTrusted) controller.onTypedDraft(nextText, event.nativeEvent)
                                            controller.setInlineMentionTags((current) => reconcileInlineMentionTags(controller.text, nextText, current))
                                            controller.setText(nextText)
                                            controller.setComposerCursor(event.target.selectionStart ?? nextText.length)
                                            controller.promptRecall?.cancel()
                                        }}
                                        onPointerDown={() => {
                                            controller.promptRecall?.cancel()
                                            controller.voiceInput.stopBrowserOnInput()
                                        }}
                                        onFocus={() => controller.voiceInput.stopBrowserOnInput()}
                                        onClick={(event) => {
                                            controller.voiceInput.stopBrowserOnInput()
                                            controller.syncComposerCursor(event.currentTarget)
                                        }}
                                        onScroll={(event) => syncTextareaScroll(event.currentTarget)}
                                        onKeyUp={(event) => {
                                            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setMenuScrollBehavior('smooth')
                                            controller.syncComposerCursor(event.currentTarget)
                                        }}
                                        onSelect={(event) => controller.syncComposerCursor(event.currentTarget)}
                                        onKeyDown={handleComposerKeyDown}
                                        onPaste={controller.handlePaste}
                                        role="combobox"
                                        aria-autocomplete="list"
                                        aria-haspopup="listbox"
                                        aria-expanded={showSlashMenu}
                                        aria-controls={showSlashMenu ? commandMenuId : undefined}
                                        aria-activedescendant={showSlashMenu
                                            ? fileMenuActive && fileSearch.items[activeCommandIndex]
                                                ? getAssistantComposerFileOptionId(commandMenuId, fileSearch.items[activeCommandIndex].id)
                                                : commandItems[activeCommandIndex]
                                                    ? getAssistantComposerCommandOptionId(commandMenuId, commandItems[activeCommandIndex].id)
                                                    : undefined
                                            : undefined}
                                        spellCheck={!hasInlineMentionOverlay}
                                        className={cn(
                                            'relative max-h-[120px] w-full resize-none overflow-y-auto bg-transparent pl-[3px] pr-2 font-normal tracking-normal [letter-spacing:0] caret-sparkle-text outline-none placeholder:font-normal placeholder:tracking-normal placeholder:[letter-spacing:0] placeholder:text-sparkle-text-muted placeholder:opacity-80 selection:bg-sparkle-card-hover',
                                            controller.compact ? 'min-h-[44px] text-[13.5px] leading-[1.35rem]' : 'min-h-[50px] text-[14.5px] leading-[1.4rem]',
                                            'text-sparkle-text'
                                        )}
                                        placeholder={showCodexRecorder ? '' : composerPlaceholder}
                                        disabled={capabilities.inputDisabled || hideDraft || (controller.voiceInput.isTranscribing && settings.assistantTranscriptionEngine !== 'browser')}
                                    />
                                </div>
                            </div>
                            </div>
                        </AnimatedHeight>
                        {showCodexRecorder && controller.voiceInput.liveUnavailable && controller.voiceInput.isRecording && (
                            <div role="status" className="px-4 pt-2 text-xs text-sparkle-text-muted">Live transcription unavailable. Press Stop to save the audio locally.</div>
                        )}
                        <div ref={footerRef} onPaste={showCodexRecorder && controller.voiceInput.isRecording ? controller.handlePaste : undefined} className={cn(
                            'flex items-center justify-between [container-type:inline-size] transition-[padding] duration-200 motion-reduce:transition-none',
                            showCodexRecorder
                                ? 'gap-2 px-3 py-2.5'
                                : cn('gap-2 px-1.5 pb-1.5 sm:px-2 sm:pb-2', !controller.compact && 'assistant-composer-wide-footer')
                        )}>
                            <button
                                type="button"
                                onClick={showCodexRecorder ? controller.voiceInput.cancelRecording : () => controller.filePickerRef.current?.click()}
                                disabled={!showCodexRecorder && capabilities.attachDisabled}
                                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-sparkle-text-muted transition-colors hover:bg-sparkle-card-hover hover:text-sparkle-text disabled:opacity-50"
                                aria-label={showCodexRecorder ? (controller.voiceInput.isTranscribing ? 'Cancel transcription' : 'Cancel voice note') : 'Attach files'}
                                title={showCodexRecorder ? 'Cancel dictation (Esc)' : capabilities.attachDisabled
                                    ? capabilities.detailLabel || 'Attachments are unavailable right now' : 'Attach files'}
                            >
                                {showCodexRecorder ? <Plus size={16} className="rotate-45 scale-125" /> : <FileTextSpark size={17} />}
                            </button>
                            {showCodexRecorder ? (
                                    <AssistantVoiceRecorderBar
                                        externalCancel
                                        disabled={capabilities.voiceDisabled}
                                        durationLabel={controller.voiceInput.durationLabel}
                                        isTranscribing={controller.voiceInput.isTranscribing}
                                        waveformLevels={controller.voiceInput.waveformLevels}
                                        transcriptVisible={transcriptVisible}
                                        onToggleTranscript={() => setTranscriptVisible(visible => !visible)}
                                        onCancel={controller.voiceInput.cancelRecording}
                                        onSubmit={controller.voiceInput.submitRecording}
                                        onSend={controller.voiceInput.submitAndSendRecording}
                                        inputRef={recorderInputRef}
                                    />
                            ) : (
                                <>
                                    <AgentControls controller={controller} />

                            <div className="assistant-composer-footer-actions flex shrink-0 items-center gap-2 [--assistant-footer-action-gap:0.5rem]">
                                <AssistantComposerContextIndicator
                                    usage={controller.latestTurnUsage}
                                    modelContextWindow={controller.selectedModelContextWindow}
                                    model={controller.selectedModelMetadata}
                                />
                                {controller.showCancelWhenDirty && controller.isDirty ? (
                                    <button
                                        type="button"
                                        onClick={controller.handleCancelDirty}
                                        className="inline-flex h-[36px] items-center justify-center rounded-full border border-transparent bg-white/[0.03] px-3.5 text-[12px] font-semibold text-sparkle-text-secondary transition-colors hover:bg-white/[0.05] hover:text-sparkle-text"
                                    >
                                        {controller.cancelLabel}
                                    </button>
                                ) : null}
                                <ComposerVoiceButton
                                    supported={transcriptionEnabled && controller.voiceInput.isSupported}
                                    isStarting={controller.voiceInput.isStarting}
                                    isRecording={controller.voiceInput.isRecording}
                                    disabled={capabilities.voiceDisabled || controller.voiceInput.isStarting || controller.voiceInput.isTranscribing}
                                    onToggle={controller.voiceInput.toggleRecording}
                                />
                                {showRealtimeVoicePrimaryAction ? (
                                    <ComposerRealtimeVoiceButton onPrepare={onPrepareRealtimeVoice} onStart={() => onStartRealtimeVoice?.(
                                        buildAssistantVoiceExecutionConfiguration({
                                            model: controller.selectedModel,
                                            runtimeMode: controller.selectedRuntimeMode,
                                            effort: controller.selectedEffort,
                                            interactionMode: controller.selectedInteractionMode,
                                            profile: controller.zyraProfile,
                                            fastModeEnabled: controller.effectiveSpeed
                                        })
                                    )} />
                                ) : (
                                    <ComposerSendButton
                                        disabled={canContinue ? capabilities.inputDisabled || Boolean(controller.selectionUnavailableReason) : sendActionDisabled}
                                        isConnected={controller.isConnected}
                                        isThinking={controller.isThinking}
                                        isStopping={controller.isStopping}
                                        canSend={canSend}
                                        canContinue={canContinue}
                                        onContinue={() => void controller.handleContinue()}
                                        label={currentSubmitLabel}
                                        reconnectPending={controller.reconnectPending}
                                        onStop={controller.onStop}
                                        onReconnect={controller.onReconnect}
                                        onSend={() => void controller.handleSend()}
                                    />
                                )}
                            </div>
                                </>
                            )}
                        </div>
                    </div>
                    {controller.selectionUnavailableReason ? <p role="status" className="mt-1 px-2 text-xs text-amber-200">{controller.selectionUnavailableReason}</p> : null}
                    {speechError ? (
                        <div role="alert" className="mt-1.5 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 px-2 text-[10px] leading-4 text-amber-200/80">
                            <span className="min-w-0 flex-1">{speechError}</span>
                            {settings.assistantTranscriptionEngine === 'codex' ? (
                                <div className="flex shrink-0 items-center gap-2">
                                    {speechErrorNeedsReconnect ? (
                                        <button type="button" onClick={() => navigate('/settings/account')} className="font-medium text-amber-100 underline decoration-amber-200/35 underline-offset-2 hover:decoration-amber-100">
                                            Reconnect ChatGPT
                                        </button>
                                    ) : null}
                                    <button type="button" onClick={() => updateSettings({ assistantTranscriptionEngine: 'browser' })} className="font-medium text-amber-100 underline decoration-amber-200/35 underline-offset-2 hover:decoration-amber-100">
                                        Use Browser dictation
                                    </button>
                                </div>
                            ) : null}
                        </div>
                    ) : null}
                </div>

                <ComposerAttachmentPreview controller={controller} />
            </div></ComposerMenuContext.Provider>

        </>
    )
}
