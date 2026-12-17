import type { AssistantSpeedPreference, OpenCodeSpeeds } from './assistant-model-groups'
import { useComposerDrawerMotion } from './useComposerDrawerMotion'
import { reasoningChoiceLabel } from '@shared/assistant/reasoning-efforts'
import { AssistantQuestionTransition as ComposerControlsTransition } from './AssistantQuestionTransition'
import { AnchoredNativeOverlay } from '@/components/ui/AnchoredNativeOverlay'
import { getOverlayOwnerRect } from '@/components/ui/native-overlay-events'
import { addOverlayEventListener, isOverlayEventInside } from '@/components/ui/native-overlay-portal'
import { memo, useCallback, useEffect, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { AnimatedHeight } from '@/components/ui/AnimatedHeight'
import { FileEntryIcon } from '@/components/ui/FileEntryIcon'
import { cn } from '@/lib/utils'
import { TimerReset, AudioLines, Check, ChevronDown, ChevronUp, FilePenLine, GitBranch, Loader2, Lock, LockOpen, Mic, RotateCw, ShieldCheck, Square, X } from 'lucide-react'
import { RouteMark, SpeedBolt } from './RouteMark'
import type { AssistantRuntimeMode } from '@shared/assistant/contracts'
import type { PreviewOpenOptions } from '@/components/ui/file-preview/types'
import { formatAssistantModelLabel } from './assistant-model-labels'
import { supportsAssistantFastMode } from './assistant-model-groups'
import { AssistantModelPicker } from './AssistantModelPicker'
import { getContextFileMeta } from './assistant-composer-utils'
import { useNonPassiveWheel } from '@/lib/useNonPassiveWheel'
import type { ComposerContextFile } from './assistant-composer-types'
import type { MentionCandidate } from './assistant-composer-mentions'
import { buildEffortSliderTicks } from './assistant-composer-controller-constants'
import { AssistantAttachmentPill } from './AssistantAttachmentCards'
import { AssistantComposerAttachment } from './AssistantComposerAttachment'
import { AssistantComposerMenuSurface, ComposerMenuContext } from './AssistantComposerMenuSurface'
import { AssistantCitationChip } from './AssistantCitationChip'

const ASSISTANT_ACCESS_OPTIONS: Array<{
    mode: AssistantRuntimeMode
    label: string
    shortLabel: string
    pillWidth: string
    description: string
    pillClass: string
    accentClass: string
    selectedMenuClass: string
    icon: typeof Lock
}> = [
    { mode: 'approval-required', label: 'Supervised', shortLabel: 'Supervised', pillWidth: '104px', description: 'Ask before commands, edits, and control.', pillClass: 'border-emerald-400/35 bg-emerald-500/[0.13] text-emerald-100 hover:bg-emerald-500/[0.18]', accentClass: 'text-emerald-300', selectedMenuClass: 'bg-emerald-500/[0.09]', icon: Lock },
    { mode: 'auto-review', label: 'Auto review', shortLabel: 'Auto', pillWidth: '68px', description: 'Review automatically; ask when risk is unclear.', pillClass: 'border-sky-400/35 bg-sky-500/[0.13] text-sky-100 hover:bg-sky-500/[0.18]', accentClass: 'text-sky-300', selectedMenuClass: 'bg-sky-500/[0.09]', icon: ShieldCheck },
    { mode: 'edits-only', label: 'Edits only', shortLabel: 'Edits', pillWidth: '72px', description: 'Allow project edits; ask for commands and control.', pillClass: 'border-amber-400/35 bg-amber-500/[0.13] text-amber-100 hover:bg-amber-500/[0.18]', accentClass: 'text-amber-300', selectedMenuClass: 'bg-amber-500/[0.09]', icon: FilePenLine },
    { mode: 'full-access', label: 'Full access', shortLabel: 'Full', pillWidth: '64px', description: 'Run routine tools directly. Protected changes ask a question before they run.', pillClass: 'border-rose-400/35 bg-rose-500/[0.13] text-rose-100 hover:bg-rose-500/[0.18]', accentClass: 'text-rose-300', selectedMenuClass: 'bg-rose-500/[0.09]', icon: LockOpen }
]

export const ComposerAttachmentsShelf = memo(function ComposerAttachmentsShelf({
    contextFiles,
    removingAttachmentIds,
    presentation = 'cards',
    onPreview,
    onRemove,
    onUpdate
}: {
    contextFiles: ComposerContextFile[]
    compact: boolean
    removingAttachmentIds: string[]
    presentation?: 'compact' | 'cards' | 'pills' | 'compact-pills'
    onOpenAttachmentPreview?: (
        file: { name: string; path: string },
        ext: string,
        options?: PreviewOpenOptions
    ) => Promise<void> | void
    onPreview: (file: ComposerContextFile) => void
    onRemove: (id: string) => void
    onUpdate?: (file: ComposerContextFile) => void
}) {
    const shelfRef = useRef<HTMLDivElement | null>(null)
    const previousRectsRef = useRef(new Map<string, DOMRect>())
    const runningAnimationsRef = useRef(new Map<string, Animation>())
    const attachmentLayoutKey = contextFiles.map((file) => file.id).join('\u0000')
    const pills = presentation === 'compact-pills'
    const wheelRef = useNonPassiveWheel<HTMLDivElement>(event => {
        const element = shelfRef.current
        if (!element || event.ctrlKey) return
        if (pills) {
            if (element.scrollHeight > element.clientHeight) event.stopPropagation()
            return
        }
        if (element.scrollWidth <= element.clientWidth) return
        if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) { event.stopPropagation(); return }
        const before = element.scrollLeft
        element.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1)
        if (element.scrollLeft !== before) { event.preventDefault(); event.stopPropagation() }
    }, shelfRef)

    useLayoutEffect(() => {
        const shelf = shelfRef.current
        if (!shelf) {
            previousRectsRef.current.clear()
            return
        }

        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
        const nextRects = new Map<string, DOMRect>()
        const elements = shelf.querySelectorAll<HTMLElement>('[data-composer-attachment-layout-id]')

        for (const element of elements) {
            const id = element.dataset.composerAttachmentLayoutId
            if (!id) continue

            const previousRect = previousRectsRef.current.get(id)
            const runningAnimation = runningAnimationsRef.current.get(id)
            const transformedRect = runningAnimation ? element.getBoundingClientRect() : null
            runningAnimation?.cancel()
            runningAnimationsRef.current.delete(id)

            const nextRect = element.getBoundingClientRect()
            nextRects.set(id, nextRect)
            if (!previousRect || reduceMotion) continue

            const carriedX = transformedRect ? transformedRect.left - nextRect.left : 0
            const carriedY = transformedRect ? transformedRect.top - nextRect.top : 0
            const deltaX = previousRect.left + carriedX - nextRect.left
            const deltaY = previousRect.top + carriedY - nextRect.top
            if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5) continue

            const animation = element.animate([
                { transform: `translate3d(${deltaX}px, ${deltaY}px, 0)` },
                { transform: 'translate3d(0, 0, 0)' }
            ], {
                duration: 240,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
            })
            runningAnimationsRef.current.set(id, animation)
            animation.addEventListener('finish', () => {
                if (runningAnimationsRef.current.get(id) === animation) runningAnimationsRef.current.delete(id)
            }, { once: true })
        }

        previousRectsRef.current = nextRects
    }, [attachmentLayoutKey])

    useEffect(() => () => {
        for (const animation of runningAnimationsRef.current.values()) animation.cancel()
        runningAnimationsRef.current.clear()
        previousRectsRef.current.clear()
    }, [])

    return (
    <AnimatedHeight isOpen={contextFiles.length > 0} duration={220}>
        <div
            ref={wheelRef}
            data-attachment-shelf={pills ? 'compact' : 'row'}
            className={cn('custom-scrollbar pointer-events-auto flex min-w-0 max-w-full gap-1.5 pb-2',
                pills ? 'max-h-[206px] flex-wrap overflow-y-auto' : 'flex-nowrap overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden')}
        >
            {contextFiles.map((file) => {
                const meta = getContextFileMeta(file)
                const removing = removingAttachmentIds.includes(file.id) || Boolean(file.animateIn)

                return (
                    <div
                        key={file.id}
                        data-composer-attachment-layout-id={file.id}
                        className="shrink-0 will-change-transform"
                    >
                        {!pills ? (
                            <AssistantComposerAttachment file={file} removing={removing} onOpen={() => onPreview(file)} onRemove={() => onRemove(file.id)} />
                        ) : file.citation ? (
                            <AssistantCitationChip file={file} removing={removing} onUpdate={onUpdate} onRemove={() => onRemove(file.id)} />
                        ) : (
                            <AssistantAttachmentPill name={meta.name} category={meta.category} previewDataUrl={file.previewDataUrl}
                                removing={removing} onOpen={() => onPreview(file)} onRemove={() => onRemove(file.id)} />
                        )}
                    </div>
                )
            })}
        </div>
    </AnimatedHeight>
    )
})

export const ComposerMentionMenu = memo(({
    isOpen,
    mentionCanScrollUp,
    mentionCanScrollDown,
    mentionLoading,
    mentionCandidates,
    activeMentionIndex,
    mentionListRef,
    iconTheme,
    onScroll,
    onApplyMention
}: {
    isOpen: boolean
    mentionCanScrollUp: boolean
    mentionCanScrollDown: boolean
    mentionLoading: boolean
    mentionCandidates: MentionCandidate[]
    activeMentionIndex: number
    mentionListRef: RefObject<HTMLDivElement | null>
    iconTheme: 'light' | 'dark'
    onScroll: (element: HTMLDivElement) => void
    onApplyMention: (candidate: MentionCandidate) => void
}) => {
    const { below } = useContext(ComposerMenuContext)
    const { present, open: animatedOpen } = useComposerDrawerMotion(isOpen)
    if (!present) return null
    return <div className={cn('pointer-events-none absolute inset-x-0 z-30 overflow-hidden', below ? 'top-full -mt-[17px]' : 'bottom-full -mb-[17px]')}>
        <AnimatedHeight isOpen={animatedOpen} duration={220} contentClassName={`transition-[opacity,transform] duration-[220ms] ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none ${animatedOpen ? 'opacity-100 translate-y-0' : below ? 'opacity-0 -translate-y-3' : 'opacity-0 translate-y-3'}`}>
            <AssistantComposerMenuSurface title="Files & folders" detail={mentionLoading ? 'Searching…' : undefined}>
                <div className="relative">
                    {mentionCanScrollUp ? <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex h-6 items-start justify-center before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-[150%] before:rounded-t-[10px] before:bg-gradient-to-b before:from-sparkle-card before:from-40% before:to-transparent"><ChevronUp size={11} className="relative mt-0.5 text-sparkle-text-muted/70" /></div> : null}
                    <div ref={mentionListRef} role="listbox" aria-label="Files and folders" onScroll={(event) => onScroll(event.currentTarget)} className="custom-scrollbar max-h-[min(18rem,36vh)] scroll-py-2 overflow-y-auto p-2 [scrollbar-gutter:stable]">
                        {mentionLoading ? (
                            <div className="flex items-center gap-2 px-2 py-3 text-[11px] text-sparkle-text-secondary"><Loader2 size={12} className="animate-spin" /><span>Indexing project files...</span></div>
                        ) : mentionCandidates.length === 0 ? (
                            <div className="px-2 py-3 text-[11px] text-sparkle-text-secondary">No matching files or folders.</div>
                        ) : mentionCandidates.map((candidate, index) => (
                            <button key={candidate.path} type="button" role="option" aria-selected={index === activeMentionIndex} disabled={!isOpen} data-mention-index={index} onMouseDown={event => event.preventDefault()} onClick={() => onApplyMention(candidate)} className={cn('flex h-8 w-full items-center gap-3 rounded-lg px-3 text-left transition-colors', index === activeMentionIndex ? 'bg-[color-mix(in_srgb,var(--accent-primary)_18%,transparent)]' : 'hover:bg-white/[0.045]')}>
                                <FileEntryIcon pathValue={candidate.relativePath || candidate.name} kind={candidate.type} theme={iconTheme} size={16} className="shrink-0" />
                                <span className="min-w-0 max-w-[45%] shrink-0 truncate text-xs font-medium text-sparkle-text" title={candidate.name}>{candidate.name}</span>
                                <span className="min-w-0 flex-1 truncate text-xs text-sparkle-text-muted/70" title={candidate.relativePath}>{candidate.relativePath.replace(/[\\/]?[^\\/]+$/, '') || 'Project root'}</span>
                            </button>
                        ))}
                    </div>
                    {mentionCanScrollDown ? <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex h-6 items-end justify-center before:pointer-events-none before:absolute before:inset-x-0 before:bottom-0 before:h-[150%] before:rounded-b-[10px] before:bg-gradient-to-t before:from-sparkle-card before:from-40% before:to-transparent"><ChevronDown size={11} className="relative mb-0.5 text-sparkle-text-muted/70" /></div> : null}
                </div>
            </AssistantComposerMenuSurface>
        </AnimatedHeight>
    </div>
})

export { ComposerSendButton } from './ComposerSendButton'

export const ComposerRealtimeVoiceButton = memo(({ onStart, onPrepare }: { onStart: () => void; onPrepare?: () => void }) => (
    <button
        type="button"
        onClick={onStart}
        onPointerEnter={onPrepare}
        onFocus={onPrepare}
        className="relative inline-flex h-[36px] w-[36px] items-center justify-center overflow-hidden rounded-full border border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-contrast)] transition-all duration-150 hover:scale-[1.03] hover:bg-[color-mix(in_srgb,var(--accent-primary)_88%,var(--color-text))]"
        title="Start Voice in this chat"
        aria-label="Start Voice in this chat"
    >
        <AudioLines size={18} />
    </button>
))

export const ComposerVoiceButton = memo(({
    supported,
    isStarting,
    isRecording,
    disabled,
    onToggle
}: {
    supported: boolean
    isStarting: boolean
    isRecording: boolean
    disabled: boolean
    onToggle: () => void
}) => {
    if (!supported) return null

    return (
        <button
            type="button"
            disabled={disabled}
            onClick={onToggle}
            className={cn(
                'relative inline-flex h-[36px] w-[36px] items-center justify-center overflow-visible rounded-full border transition-all duration-150',
                isRecording
                    ? 'border-transparent bg-rose-500 text-white hover:scale-[1.03] hover:bg-rose-400'
                    : disabled
                        ? 'border-transparent bg-white/[0.02] text-sparkle-text-muted/45'
                        : 'border-transparent bg-white/[0.03] text-sparkle-text-secondary hover:bg-white/[0.06] hover:text-sparkle-text'
            )}
            title={isStarting ? 'Opening microphone' : isRecording ? 'Stop recording' : 'Start voice input'}
        >
            {isStarting ? (
                <Loader2 size={16} className="animate-spin motion-reduce:animate-none" />
            ) : isRecording ? (
                <>
                    <span className="pointer-events-none absolute inset-0 rounded-full border border-rose-300/28 animate-subtle-recording-ripple" aria-hidden="true" />
                    <span className="pointer-events-none absolute inset-0 rounded-full border border-rose-300/16 animate-subtle-recording-ripple-delayed" aria-hidden="true" />
                    <Square size={14} fill="currentColor" className="relative z-10" />
                </>
            ) : (
                <Mic size={17} className="relative z-10" />
            )}
        </button>
    )
})

function speedLabel(speed: AssistantSpeedPreference) {
    return speed === 'ultrafast' ? 'Ultra Fast' : speed ? 'Fast' : 'Standard'
}

export const ComposerFooterControls = memo(function ComposerFooterControls({
    isCompactFooter,
    forceSingleRow = false,
    placement = 'bottom',
    controlsLocked = false,
    configurationLoading = false,
    lockedModelSummary,
    modelDropdownRef,
    setShowModelDropdown,
    modelsLoading,
    modelsError,
    modelListRef,
    filteredModelOptions,
    selectedModel,
    selectedModelLabel,
    latestModelId,
    setSelectedModel,
    onRefreshModels,
    traitsDropdownRef,
    showTraitsDropdown,
    setShowTraitsDropdown,
    EFFORT_OPTIONS,
    selectedEffort,
    setSelectedEffort,
    EFFORT_LABELS,
    fastModeEnabled: tierSpeed,
    openCodeSpeeds,
    serviceTiers,
    setFastModeEnabled,
    selectedRuntimeMode,
    setSelectedRuntimeMode,
    isConnected = true,
    isConnecting = false,
    reconnectPending = false,
    onReconnect,
}: {
    isCompactFooter: boolean
    forceSingleRow?: boolean
    placement?: 'bottom' | 'center'
    controlsLocked?: boolean
    configurationLoading?: boolean
    lockedModelSummary?: string
    modelDropdownRef: RefObject<HTMLDivElement | null>
    showModelDropdown: boolean
    setShowModelDropdown: Dispatch<SetStateAction<boolean>>
    modelsLoading: boolean
    modelsError: string | null
    modelQuery: string
    setModelQuery: Dispatch<SetStateAction<string>>
    setActiveModelIndex: Dispatch<SetStateAction<number>>
    modelListRef: RefObject<HTMLDivElement | null>
    filteredModelOptions: Array<{ id: string; label: string; description?: string }>
    activeModelIndex: number
    selectedModel: string
    selectedModelLabel: string
    latestModelId: string | null
    setSelectedModel: (value: SetStateAction<string>, preserveEffort?: boolean) => void
    onRefreshModels?: () => void
    traitsDropdownRef: RefObject<HTMLDivElement | null>
    showTraitsDropdown: boolean
    setShowTraitsDropdown: Dispatch<SetStateAction<boolean>>
    EFFORT_OPTIONS: string[]
    selectedEffort: string
    setSelectedEffort: Dispatch<SetStateAction<any>>
    EFFORT_LABELS: Record<string, string>
    fastModeEnabled: AssistantSpeedPreference
    openCodeSpeeds?: OpenCodeSpeeds
    serviceTiers?: ('fast' | 'ultrafast')[]
    setFastModeEnabled: Dispatch<SetStateAction<AssistantSpeedPreference>>
    selectedInteractionMode: string
    setSelectedInteractionMode: Dispatch<SetStateAction<any>>
    selectedRuntimeMode: AssistantRuntimeMode
    setSelectedRuntimeMode: Dispatch<SetStateAction<AssistantRuntimeMode>>
    displayedProfile: string
    zyraProfile?: 'concise' | 'friendly' | 'direct' | 'thoughtful' | 'playful'
    onZyraProfileChange?: (profile: 'concise' | 'friendly' | 'direct' | 'thoughtful' | 'playful') => void
    isConnected?: boolean
    isConnecting?: boolean
    reconnectPending?: boolean
    onReconnect?: () => Promise<void> | void
}) {
    const [activeSubmenu, setActiveSubmenu] = useState<'model' | null>(null)
    const controlsMotion = useComposerDrawerMotion(showTraitsDropdown, 180)
    const [controlsReady, setControlsReady] = useState(false)
    const handleControlsReady = useCallback(() => setControlsReady(true), [])
    const controlsVisible = showTraitsDropdown && controlsMotion.open && controlsReady
    const [showAccessMenu, setShowAccessMenu] = useState(false)
    const [startWithSearch, setStartWithSearch] = useState(false)
    const modelScrollPositions = useRef(new Map<string, number>())
    const modelPanelRef = useRef<HTMLDivElement>(null)
    const modelRouteRef = useRef<HTMLButtonElement | null>(null)
    const accessMenuRef = useRef<HTMLDivElement | null>(null)
    const selectedModelText = formatAssistantModelLabel(selectedModelLabel)
    const pickerId = openCodeSpeeds?.standard ?? selectedModel
    const fastModeEnabled = openCodeSpeeds
        ? selectedModel === openCodeSpeeds.ultrafast ? 'ultrafast' : selectedModel === openCodeSpeeds.fast
        : tierSpeed
    const speeds: AssistantSpeedPreference[] = [false]
    const tiers = supportsAssistantFastMode(selectedModel) ? serviceTiers : undefined
    if (openCodeSpeeds?.fast || tiers?.includes('fast')) speeds.push(true)
    if (openCodeSpeeds?.ultrafast || tiers?.includes('ultrafast')) speeds.push('ultrafast')
    const canChooseSpeed = speeds.length > 1
    const nextSpeed = speeds[(speeds.indexOf(fastModeEnabled) + 1) % speeds.length]
    const speedAction = `Response speed: ${speedLabel(fastModeEnabled)}. Switch to ${speedLabel(nextSpeed)}.`
    const persistent = 'variant:persistent'
    const supportsPersistent = selectedModel.startsWith('openai-codex/') && EFFORT_OPTIONS.includes(persistent)
    const persistentOn = supportsPersistent && selectedEffort === persistent
    const sliderOptions = supportsPersistent ? EFFORT_OPTIONS.filter(value => value !== persistent) : EFFORT_OPTIONS
    const previousEfforts = useRef(new Map<string, string>())
    useEffect(() => {
        if (supportsPersistent && !persistentOn && EFFORT_OPTIONS.includes(selectedEffort)) previousEfforts.current.set(selectedModel, selectedEffort)
    }, [supportsPersistent, persistentOn, selectedModel, selectedEffort, EFFORT_OPTIONS])
    const previousEffort = previousEfforts.current.get(selectedModel) || 'default'
    const restoreEffort = sliderOptions.includes(previousEffort) ? previousEffort : 'default'
    const effortUnavailable = !EFFORT_OPTIONS.includes(selectedEffort)
    const canChooseEffort = EFFORT_OPTIONS.length > 1 || effortUnavailable
    const selectedEffortText = EFFORT_LABELS[selectedEffort] || reasoningChoiceLabel(selectedEffort)
    const selectedEffortIndex = Math.max(0, sliderOptions.indexOf(persistentOn ? restoreEffort : selectedEffort))
    const effortSliderMax = Math.max(0, sliderOptions.length - 1)
    const effortSliderPercent = persistentOn ? 100 : effortSliderMax > 0 ? (selectedEffortIndex / effortSliderMax) * 100 : 0
    const effortSliderTicks = buildEffortSliderTicks(sliderOptions.length)
    const effortSliderColor = persistentOn ? '#a78bfa' : selectedEffort === 'off' || selectedEffort === 'none'
        ? 'var(--color-text-dark)'
        : 'var(--accent-primary)'
    const traitsMenuOpensDown = placement === 'center'
    const selectedAccess = ASSISTANT_ACCESS_OPTIONS.find((option) => option.mode === selectedRuntimeMode) || ASSISTANT_ACCESS_OPTIONS[0]
    const SelectedAccessIcon = selectedAccess.icon

    const menuPanelClass = 'overflow-hidden rounded-xl border border-[color-mix(in_srgb,var(--color-text)_16%,transparent)] bg-[var(--surface-floating)] p-1.5 text-[13px] text-sparkle-text shadow-[0_18px_48px_rgba(0,0,0,0.22),inset_0_1px_0_color-mix(in_srgb,var(--color-text)_5%,transparent)] backdrop-blur-xl'
    const connectionPillState = isConnected || reconnectPending || isConnecting
        ? null
        : {
            label: 'Disconnected',
            title: 'Reconnect chat',
            className: 'border-amber-400/25 bg-amber-500/[0.10] text-amber-100 hover:bg-amber-500/[0.14]',
            spinning: false
        }

    const openSubmenu = (search = false) => {
        setStartWithSearch(search)
        setActiveSubmenu('model')
        if (!search) requestAnimationFrame(() => modelDropdownRef.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"], [role="listbox"]')?.focus({ preventScroll: true }))
    }
    const returnToEffort = () => {
        setActiveSubmenu(null)
        requestAnimationFrame(() => modelRouteRef.current?.focus({ preventScroll: true }))
    }
    const chooseModel = (id: string) => {
        if (id !== pickerId) setSelectedModel(id)
        setShowModelDropdown(false)
        returnToEffort()
    }
    const showModelRefreshState = modelsLoading

    const toggleTraitsDropdown = () => {
        if (controlsLocked) return
        const next = !showTraitsDropdown
        setShowTraitsDropdown(next)
        setShowModelDropdown(false)
        if (!next) return
        if (!controlsMotion.present) setActiveSubmenu(null)
        onRefreshModels?.()
    }

    useEffect(() => {
        if (controlsMotion.present) return
        setActiveSubmenu(null)
        setControlsReady(false)
    }, [controlsMotion.present])

    const fitModelPanel = useCallback(() => {
        const panel = modelPanelRef.current
        const anchor = traitsDropdownRef.current
        const viewport = anchor?.ownerDocument.defaultView
        if (!panel || !anchor || !viewport) return
        const rect = getOverlayOwnerRect(anchor)
        const right = Math.min(viewport.innerWidth - 16, Math.max(panel.offsetWidth + 16, rect.right))
        panel.style.left = `${right - rect.right}px`
        const room = traitsMenuOpensDown ? viewport.innerHeight - rect.top - 36 : rect.bottom - 36
        // Header, tab strip, padding and border take 95px; leave an 8px viewport gutter.
        panel.style.setProperty('--picker-list-room', `${Math.max(84, Math.floor(room) - 103)}px`)
    }, [traitsDropdownRef, traitsMenuOpensDown])
    useLayoutEffect(() => {
        if (!controlsReady) return
        fitModelPanel()
        window.addEventListener('resize', fitModelPanel)
        return () => window.removeEventListener('resize', fitModelPanel)
    }, [activeSubmenu, controlsReady, fitModelPanel])

    useEffect(() => {
        if (!showAccessMenu) return
        const closeOnPointerDown = (event: PointerEvent) => {
            if (!isOverlayEventInside(event, accessMenuRef.current)) setShowAccessMenu(false)
        }
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setShowAccessMenu(false)
        }
        const removePointer = addOverlayEventListener('pointerdown', closeOnPointerDown)
        const removeKey = addOverlayEventListener('keydown', closeOnEscape)
        return () => {
            removePointer()
            removeKey()
        }
    }, [showAccessMenu])

    if (configurationLoading) return (
        <div role="status" aria-label="Loading chat settings" className="flex h-7 min-w-0 flex-1 items-center justify-between gap-3 motion-safe:animate-pulse">
            <span className="h-5 w-20 rounded-full bg-[var(--surface-hover)]" />
            <span className="h-3 w-36 rounded bg-[var(--surface-hover)]" />
        </div>
    )
    return (
        <div className={cn('flex min-w-0 flex-1 flex-nowrap items-center justify-start text-[14px]', forceSingleRow ? 'gap-1' : 'gap-1.5 max-[520px]:gap-1', isCompactFooter ? 'overflow-visible' : 'overflow-visible')}>
            <div ref={accessMenuRef} className="relative shrink-0">
                {showAccessMenu ? (
                    <AnchoredNativeOverlay enabled={true} browserZIndex={180}><div
                        role="menu"
                        aria-label="Permission mode"
                        className={cn(
                            'absolute left-0 z-[180] w-[226px] overflow-hidden rounded-xl border border-[color-mix(in_srgb,var(--color-text)_16%,transparent)] bg-[var(--surface-floating)] p-1.5 text-[12px] text-sparkle-text shadow-[0_18px_48px_rgba(0,0,0,0.24)] backdrop-blur-xl animate-in fade-in duration-150',
                            traitsMenuOpensDown ? 'top-[36px] slide-in-from-top-1' : 'bottom-[36px] slide-in-from-bottom-1'
                        )}
                    >
                        {ASSISTANT_ACCESS_OPTIONS.map((option) => {
                            const Icon = option.icon
                            const selected = option.mode === selectedRuntimeMode
                            return (
                                <button
                                    key={option.mode}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={selected}
                                    onClick={() => {
                                        setShowAccessMenu(false)
                                        setSelectedRuntimeMode(option.mode)
                                    }}
                                    className={cn(
                                        'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)]',
                                        selected && option.selectedMenuClass
                                    )}
                                >
                                    <Icon size={14} className={cn('shrink-0', option.accentClass)} />
                                    <span className="min-w-0 flex-1">
                                        <span className="block font-medium text-sparkle-text">{option.label}</span>
                                        <span className="block truncate text-[10px] text-sparkle-text-dark">{option.description}</span>
                                    </span>
                                    {selected ? <Check size={14} className={cn('shrink-0', option.accentClass)} /> : null}
                                </button>
                            )
                        })}
                    </div></AnchoredNativeOverlay>
                ) : null}
                <button
                    type="button"
                    disabled={controlsLocked}
                    aria-haspopup="menu"
                    aria-expanded={showAccessMenu}
                    onClick={() => setShowAccessMenu((open) => !open)}
                    aria-label={`${selectedAccess.label} permission mode`}
                    style={{ '--assistant-access-expanded-width': selectedAccess.pillWidth } as CSSProperties}
                    className={cn(
                        'assistant-composer-footer-access-control inline-flex h-7 shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-full border px-2.5 text-[12px] font-medium transition-[width,height,padding,gap,color,background-color,border-color]',
                        selectedAccess.pillClass,
                        controlsLocked && 'cursor-not-allowed opacity-45'
                    )}
                    title={selectedAccess.label}
                >
                    <SelectedAccessIcon className="assistant-composer-footer-access-icon" />
                    <span className="assistant-composer-footer-access-label">{selectedAccess.shortLabel}</span>
                </button>
            </div>
            <div className="relative ml-auto flex min-w-0 max-w-full justify-end" ref={traitsDropdownRef}>
                {controlsMotion.present ? <AnchoredNativeOverlay browserZIndex={170} autoFocus={showTraitsDropdown} onReady={handleControlsReady} onBoundsChange={fitModelPanel}><div
                    data-composer-controls-motion
                    aria-hidden={!showTraitsDropdown}
                    inert={!showTraitsDropdown}
                    className={cn(
                        traitsMenuOpensDown ? 'absolute right-0 top-[36px] z-[170]' : 'absolute bottom-[36px] right-0 z-[170]',
                        'transition-[opacity,transform] duration-[180ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none motion-reduce:transform-none',
                        controlsVisible ? 'pointer-events-auto translate-y-0 opacity-100' : cn('pointer-events-none opacity-0', traitsMenuOpensDown ? '-translate-y-1' : 'translate-y-1')
                    )}
                >
                        <div ref={modelPanelRef} data-model-controls-panel className={cn('relative max-w-[calc(100vw-32px)]', menuPanelClass, activeSubmenu === 'model' ? 'w-[304px] rounded-[14px] p-[7px]' : 'w-[256px]')} role="dialog" aria-label="Model controls" onKeyDown={(event) => {
                            if (!activeSubmenu && event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                                event.preventDefault()
                                event.stopPropagation()
                                openSubmenu(true)
                                return
                            }
                            if (event.key !== 'Escape') return
                            event.preventDefault()
                            event.stopPropagation()
                            if (activeSubmenu === 'model') returnToEffort()
                            else {
                                setShowTraitsDropdown(false)
                                traitsDropdownRef.current?.querySelector('button')?.focus({ preventScroll: true })
                            }
                        }}>
                            <ComposerControlsTransition sectionKey={activeSubmenu || 'effort'}>
                            <div hidden={activeSubmenu === 'model'} data-effort-card className="w-full">
                                <div className="px-1.5 pb-1 pt-1">
                                    <div className="flex items-start gap-1">
                                        {canChooseSpeed ? <button
                                            type="button"
                                            onClick={() => {
                                                if (!openCodeSpeeds) return setFastModeEnabled(nextSpeed)
                                                const route = openCodeSpeeds[nextSpeed === 'ultrafast' ? 'ultrafast' : nextSpeed ? 'fast' : 'standard']
                                                if (route) setSelectedModel(route, true)
                                            }}
                                            aria-label={speedAction}
                                            title={speedAction}
                                            className={cn(
                                                'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-[background-color,color,transform] duration-200 ease-out active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)] motion-reduce:transition-none motion-reduce:transform-none',
                                                fastModeEnabled
                                                    ? 'bg-[color-mix(in_srgb,var(--accent-primary)_12%,transparent)] text-[var(--accent-primary)] hover:bg-[color-mix(in_srgb,var(--accent-primary)_18%,transparent)]'
                                                    : 'text-sparkle-text-muted hover:bg-[var(--surface-hover)]'
                                            )}
                                        >
                                            <SpeedBolt speed={fastModeEnabled} />
                                        </button> : <span className="w-6 shrink-0" />}
                                        <div className="min-w-0 flex-1 text-center">
                                            {canChooseEffort ? <div className="text-[14px] font-semibold leading-6 text-[var(--accent-primary)]" style={persistentOn ? { color: '#a78bfa' } : undefined} aria-live="polite">{selectedEffortText}</div> : null}
                                            <button ref={modelRouteRef} type="button" onClick={() => openSubmenu()} aria-label="Choose model" aria-haspopup="dialog" className="inline-flex h-6 max-w-full items-center justify-center gap-0.5 rounded-md px-1 text-[12px] font-medium text-sparkle-text-secondary transition-colors hover:text-sparkle-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)]"><RouteMark id={selectedModel} /><span className="truncate">{selectedModelText || 'Select model'}</span><ChevronDown size={12} className="shrink-0 -rotate-90 text-sparkle-text-muted" /></button>
                                        </div>
                                        {onRefreshModels ? <button type="button" onClick={onRefreshModels} disabled={modelsLoading} aria-label="Refresh models" title="Refresh models" className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-sparkle-text-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-sparkle-text disabled:opacity-45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)]"><RotateCw size={14} className={modelsLoading ? 'animate-spin' : ''} /></button> : <span className="w-6 shrink-0" />}
                                    </div>
                                    {effortUnavailable ? <button type="button" onClick={() => setSelectedEffort('default')} className="mt-1.5 w-full rounded px-2 py-1 text-xs text-[var(--accent-primary)] hover:bg-[var(--surface-hover)]">Use provider default</button> : canChooseEffort ? <div className="relative mt-1.5 flex items-center gap-2 py-1">
                                        <input
                                            type="range"
                                            min={0}
                                            max={effortSliderMax}
                                            step={1}
                                            value={selectedEffortIndex}
                                            onChange={(event) => setSelectedEffort(sliderOptions[Number(event.currentTarget.value)] || selectedEffort)}
                                            className="zyra-effort-slider relative h-6 min-w-0 flex-1 cursor-pointer"
                                            disabled={persistentOn}
                                            style={{
                                                ['--zyra-effort-color' as string]: effortSliderColor,
                                                ['--zyra-effort-progress' as string]: `${effortSliderPercent}%`,
                                                ['--zyra-effort-ticks' as string]: effortSliderTicks
                                            }}
                                            aria-label="Reasoning effort"
                                            aria-valuetext={`${selectedEffortText} reasoning`}
                                        />
                                        {supportsPersistent && <button type="button" aria-pressed={persistentOn} aria-label="Persistent mode"
                                            style={persistentOn ? { backgroundColor: '#a78bfa', color: '#211442' } : undefined}
                                            title={persistentOn ? 'Turn off Persistent and restore reasoning effort' : 'Persistent mode for extended tasks'}
                                            onClick={() => setSelectedEffort(persistentOn ? restoreEffort : persistent)}
                                            className={cn('inline-flex size-6 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-400',
                                                persistentOn ? 'bg-violet-400 text-violet-950 hover:bg-violet-300' : 'bg-[var(--surface-active)] text-sparkle-text-secondary hover:bg-[var(--surface-hover)] hover:text-sparkle-text')}>
                                            <TimerReset size={15} color={persistentOn ? '#211442' : 'currentColor'} aria-hidden="true" />
                                        </button>}
                                    </div> : null}
                                </div>
                                {modelsError ? <p className="px-3 py-1 text-[12px] font-medium text-rose-300">{modelsError}</p> : null}
                            </div>

                            <div
                                ref={modelDropdownRef}
                                hidden={activeSubmenu !== 'model'}
                                data-model-chooser
                                className="w-full"
                            >
                                {activeSubmenu === 'model' && <AssistantModelPicker
                                    models={filteredModelOptions}
                                    selectedId={pickerId}
                                    latestModelId={latestModelId}
                                    speed={canChooseSpeed && fastModeEnabled}
                                    listRef={modelListRef}
                                    positions={modelScrollPositions}
                                    startWithSearch={startWithSearch}
                                    onBack={returnToEffort}
                                    onChoose={chooseModel}
                                />}
                            </div>
                            </ComposerControlsTransition>
                        </div>
                </div></AnchoredNativeOverlay> : null}
                <button
                    type="button"
                    disabled={controlsLocked}
                    onClick={toggleTraitsDropdown}
                    aria-haspopup="dialog"
                    onKeyDown={event => {
                        if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return
                        event.preventDefault()
                        event.stopPropagation()
                        if (!showTraitsDropdown) toggleTraitsDropdown()
                        openSubmenu(true)
                    }}
                    aria-expanded={showTraitsDropdown}
                    className={cn(
                        'relative inline-flex h-7 w-fit min-w-0 max-w-full items-center overflow-hidden whitespace-nowrap rounded-md px-1 text-[12px] font-medium text-sparkle-text transition-colors duration-150 motion-reduce:transition-none sm:px-1.5',
                        controlsLocked ? 'cursor-not-allowed opacity-45' : 'hover:bg-[var(--surface-hover)] focus-visible:bg-[var(--surface-hover)] aria-expanded:bg-[var(--surface-hover)]'
                    )}
                    aria-label={controlsLocked && lockedModelSummary ? `${lockedModelSummary}: ${[selectedModelText, selectedEffortText, speedLabel(fastModeEnabled)].filter(Boolean).join(', ')}` : undefined}
                    title={controlsLocked && lockedModelSummary || (showModelRefreshState ? 'Refreshing controls...' : `Model${canChooseEffort ? ', reasoning' : ''}${canChooseSpeed ? ', speed' : ''}`)}
                >
                    <span className="assistant-composer-footer-model-summary inline-flex min-w-0 max-w-full items-center gap-1.5">
                        <RouteMark id={selectedModel} summary speed={canChooseSpeed && fastModeEnabled} />
                        <span className="assistant-composer-footer-model-label min-w-0 truncate px-0.5">{selectedModelText}</span>
                        {canChooseEffort ? <span className="shrink-0 font-semibold">{selectedEffortText}</span> : null}
                        <ChevronDown size={12} className="-mr-0.5 ml-0.5 shrink-0 opacity-70" />
                    </span>
                </button>
            </div>
            {connectionPillState ? (
                <button
                    type="button"
                    disabled={connectionPillState.spinning || !onReconnect}
                    onClick={() => {
                        if (!connectionPillState.spinning) void onReconnect?.()
                    }}
                    className={cn(
                        'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition-colors max-[520px]:w-7 max-[520px]:justify-center max-[520px]:px-0',
                        connectionPillState.className,
                        (connectionPillState.spinning || !onReconnect) && 'cursor-default'
                    )}
                    title={connectionPillState.title}
                >
                    {connectionPillState.spinning
                        ? <Loader2 size={12} className="animate-spin" />
                        : <RotateCw size={12} />}
                    <span className="max-[520px]:sr-only">{connectionPillState.label}</span>
                </button>
            ) : null}
        </div>
    )
})

export const ComposerStatusBar = memo(({
    isThinking,
    mentionLoading,
    modelsLoading,
    branchesLoading,
    thinkingLabel,
    fastModeEnabled,
    branchDropdownRef,
    showBranchDropdown,
    setShowBranchDropdown,
    isGitRepo,
    currentBranch,
    branchButtonLabel
}: {
    isThinking: boolean
    mentionLoading: boolean
    modelsLoading: boolean
    branchesLoading: boolean
    thinkingLabel: string
    fastModeEnabled: AssistantSpeedPreference
    branchDropdownRef: RefObject<HTMLDivElement | null>
    showBranchDropdown: boolean
    setShowBranchDropdown: Dispatch<SetStateAction<boolean>>
    isGitRepo: boolean
    currentBranch: string | null
    branchButtonLabel: string
}) => (
    <div className="flex items-center justify-between px-1 pt-2 text-[11px] font-medium text-sparkle-text-secondary">
        <div className="flex items-center gap-2">
            <span>Local</span>
            {(isThinking || mentionLoading || branchesLoading || modelsLoading) ? (
                <span className="inline-flex items-center gap-1 text-[10px] text-sparkle-text-muted">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white/35" />
                    <span>{isThinking ? thinkingLabel : mentionLoading ? 'Indexing...' : modelsLoading ? 'Loading models...' : 'Loading...'}</span>
                </span>
            ) : null}
        </div>

        <div className="relative" ref={branchDropdownRef}>
            <button type="button" onClick={() => setShowBranchDropdown((prev) => !prev)} className="inline-flex max-w-[220px] items-center gap-1.5 px-1 py-0.5 text-sparkle-text-secondary transition-colors hover:text-sparkle-text" title={isGitRepo ? (currentBranch || 'Current branch') : 'No git repository detected'}>
                {isGitRepo ? <GitBranch size={12} /> : null}
                <span className="truncate">{branchButtonLabel}</span>
                <ChevronDown size={11} className={cn('-mr-0.5 ml-0.5 opacity-60 transition-transform', showBranchDropdown && 'rotate-180')} />
            </button>
        </div>
    </div>
))
