import { memo, useState } from 'react'
import { AudioLines, MessageSquareText, Check, ChevronDown, Folder, PanelRightClose, PanelRightOpen, Radio, Square } from 'lucide-react'
import { FileActionsMenu } from '@/components/ui/FileActionsMenu'
import type { AssistantChatDisplayMode } from '@/lib/settings'
import { cn } from '@/lib/utils'
import { copyChatThreadId } from './assistant-chat-menu-state'
import { availableChatActionMenuItems, createChatActionMenuItems } from './assistant-chat-actions-menu'
import { AssistantProjectIcon } from './AssistantProjectIcon'
import { AssistantSessionTitleText } from './AssistantSessionTitleText'
import { AssistantAgentPresenceIndicator } from './AssistantAgentPresenceIndicator'
import { AssistantTuiPresenceIndicator } from './AssistantTuiPresenceIndicator'
import { assistantMobileDevices, assistantMobileVoiceDevice, hasAssistantTuiPresence } from './assistant-tui-presence'
import { DeveloperWorkspaceMenu } from './DeveloperWorkspaceMenu'

export const AssistantConversationHeader = memo(function AssistantConversationHeader(props: {
    voiceFocused?: boolean
    onToggleTranscript?: () => void
    displayMode?: AssistantChatDisplayMode
    rightPanelOpen: boolean
    rightPanelMode: 'none' | 'details' | 'plan' | 'review'
    showRightSidebarToggle?: boolean
    selectedSessionTitle: string
    titleGenerating?: boolean
    settled?: boolean
    pinned?: boolean
    settlementDisabled?: boolean
    onToggleSettlement?: () => void
    onTogglePinned?: () => void
    onRegenerateTitle?: () => void | Promise<void>
    canonicalThreadId: string | null
    canonicalPresence?: {
        state: 'detached' | 'ready' | 'running' | 'background'
        clients: Array<{ clientId: string; surface: string; displayName?: string }>
        latestSequence?: number
    } | null
    mobileVoice?: { deviceName: string } | null
    showPresenceBadge?: boolean
    showDiagnostics?: boolean
    activeThreadIsSubagent: boolean
    activeThreadLabel: string | null
    selectedProjectTooltip: string
    selectedProjectPath: string | null
    latestProjectLabel: string
    projectDirectoryLocked: boolean
    actionsDisabled?: boolean
    onCreateThread: () => void
    onRenameChat: () => void
    onCreateProjectChat: () => void
    onChooseProject: () => void
    onArchiveChat: () => void
    onDeleteChat: () => void
    onStopActiveTurn?: () => Promise<void>
    onToggleRightSidebar: () => void
    onShowToast?: (message: string, tone?: 'success' | 'error' | 'info') => void
}) {
    const {
        displayMode = 'detailed',
        selectedSessionTitle,
        titleGenerating = false,
        canonicalThreadId,
        canonicalPresence,
        mobileVoice,
        showPresenceBadge = true,
        showDiagnostics = false,
        latestProjectLabel,
        selectedProjectPath,
        selectedProjectTooltip,
        projectDirectoryLocked,
        activeThreadIsSubagent,
        activeThreadLabel,
        rightPanelOpen,
        rightPanelMode,
        showRightSidebarToggle = false,
        actionsDisabled = false,
        onCreateThread,
        onRenameChat,
        onCreateProjectChat,
        onChooseProject,
        onArchiveChat,
        onDeleteChat,
        onToggleRightSidebar,
        onShowToast
    } = props
    const [threadIdCopied, setThreadIdCopied] = useState(false)
    const [stopPending, setStopPending] = useState(false)
    const minimal = displayMode === 'minimal'
    const RightSidebarIcon = rightPanelOpen && rightPanelMode === 'review' ? PanelRightClose : PanelRightOpen
    const tuiOpen = showPresenceBadge && hasAssistantTuiPresence(canonicalPresence)
    const mobileDevices = showPresenceBadge ? assistantMobileDevices(canonicalPresence) : []
    const mobileVoiceDevice = showPresenceBadge ? assistantMobileVoiceDevice(mobileVoice) : null
    const remoteSurfaces = [...new Set((canonicalPresence?.clients || [])
        .map((client) => client.surface.trim().toLowerCase())
        .filter((surface) => surface && surface !== 'desktop' && surface !== 'tui' && surface !== 'mobile'))]
    const remotePresenceLabel = showPresenceBadge && remoteSurfaces.length > 0
        ? `${canonicalPresence?.state === 'running' ? 'Running' : canonicalPresence?.state === 'background' ? 'Background work' : 'Open'} in ${remoteSurfaces.join(' + ')}`
        : null
    const diagnosticsLabel = showDiagnostics
        ? canonicalPresence
            ? `${canonicalPresence.state}${typeof canonicalPresence.latestSequence === 'number' ? ` · seq ${canonicalPresence.latestSequence}` : ''}`
            : 'presence unavailable'
        : null
    const headerMenuItems = createChatActionMenuItems({
        disabled: actionsDisabled, pinned: props.pinned, settled: props.settled,
        settlementDisabled: props.settlementDisabled, titleGenerating,
        canonicalThreadId, threadIdCopied, projectPath: selectedProjectPath, projectLocked: projectDirectoryLocked,
        onCreateThread, onRename: onRenameChat, onChooseProject,
        onCopyThreadId: async () => {
            if (await copyChatThreadId(canonicalThreadId, input => onShowToast?.(input.message, input.tone))) {
                setThreadIdCopied(true)
                window.setTimeout(() => setThreadIdCopied(false), 1600)
            }
        },
        onTogglePinned: props.onTogglePinned, onToggleSettlement: props.onToggleSettlement,
        onRegenerateTitle: props.onRegenerateTitle,
        onArchive: onArchiveChat, onDelete: onDeleteChat
    }, true)

    if (canonicalThreadId && props.onStopActiveTurn) headerMenuItems.push({
        id: 'stop-active-turn', label: stopPending ? 'Checking active turn…' : 'Stop active turn',
        icon: <Square size={13} />, separatorBefore: true, danger: true, disabled: stopPending,
        onSelect: async () => {
            setStopPending(true)
            try {
                await props.onStopActiveTurn!()
                onShowToast?.('Stop request checked with the agent.', 'info')
            } catch (error) {
                onShowToast?.(error instanceof Error ? error.message : 'Could not stop the active turn. Reconnect and try again.', 'error')
            } finally { setStopPending(false) }
        }
    })

    return (
        <div
            className={cn('drag-region flex h-full min-w-0 items-center', minimal ? 'px-4' : 'px-3')}
            data-zyra-part="chat.header" data-assistant-conversation-header={displayMode}
        >
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                {selectedProjectPath ? (
                    <button
                        type="button"
                        onClick={onCreateProjectChat}
                        disabled={actionsDisabled}
                        className="inline-flex min-w-0 max-w-[184px] shrink items-center gap-1.5 text-[12px] font-medium leading-none text-sparkle-text-muted/65 transition-colors hover:text-sparkle-text-secondary focus:outline-none focus-visible:text-sparkle-text active:text-sparkle-text disabled:cursor-not-allowed disabled:opacity-50"
                        title={`Start a new chat in ${latestProjectLabel}\n${selectedProjectTooltip}`}
                        aria-label={`Start a new chat in ${latestProjectLabel}`}
                    >
                        <AssistantProjectIcon projectPath={selectedProjectPath} size={12} />
                        <span className="truncate">{latestProjectLabel}</span>
                    </button>
                ) : <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium leading-none text-sparkle-text-muted/65" aria-label="Chat"><Folder size={12} /><span>Chat</span></span>}
                <span className="shrink-0 px-0.5 text-[12px] text-sparkle-text-muted/35" aria-hidden="true">/</span>
                <div className="flex min-w-0 items-center gap-0.5 overflow-hidden">
                    <div role="heading" aria-level={2} aria-label={selectedSessionTitle} className="min-w-0">
                        <FileActionsMenu
                            items={availableChatActionMenuItems(headerMenuItems, actionsDisabled || stopPending)}
                            rootClassName="flex min-w-0"
                            title={`${selectedSessionTitle}, Chat actions`}
                            density="chat-compact"
                            showTooltip={false}
                            menuWidth={200}
                            menuAlign="start"
                            triggerIcon={<>
                                <AssistantSessionTitleText title={selectedSessionTitle} generating={titleGenerating} reveal={false} className="max-w-[min(360px,35vw)]" />
                                <ChevronDown size={13} aria-hidden="true" className="shrink-0 opacity-80" />
                            </>}
                            presentation="portal"
                            buttonClassName={cn(
                                '!w-auto min-w-0 gap-1.5 !rounded-full px-2 text-xs leading-none !text-sparkle-text hover:!bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-primary)]',
                                minimal ? 'font-medium' : 'font-semibold'
                            )}
                            openButtonClassName="bg-[var(--surface-hover)]"
                        />
                    </div>
                    <span className="inline-flex shrink-0 items-center" data-assistant-presence-group>
                        <AssistantAgentPresenceIndicator thread={activeThreadIsSubagent ? { source: 'subagent', agentNickname: activeThreadLabel, agentRole: null } : null} />
                        {tuiOpen ? <AssistantTuiPresenceIndicator /> : null}
                        {mobileDevices.length > 0 || mobileVoiceDevice ? <AssistantTuiPresenceIndicator mobileDevices={mobileDevices} mobileVoiceDevice={mobileVoiceDevice} /> : null}
                    </span>
                    {props.settled ? <span className="ml-1 inline-flex shrink-0 items-center gap-1 text-[10px] font-normal text-sparkle-text-muted" title="Send a message to unsettle this thread"><Check size={11} /><span>Settled</span></span> : null}
                </div>
                {remotePresenceLabel ? (
                    <span
                        className={cn(
                            'inline-flex max-w-[160px] shrink-0 items-center gap-1 font-medium leading-none text-emerald-100',
                            minimal ? 'px-1 text-[10px] text-emerald-200/60' : 'rounded-full border border-emerald-400/20 bg-emerald-500/[0.07] px-2 py-0.5 text-[9px]'
                        )}
                        title={`${remotePresenceLabel}. This surface shares the same canonical worker and transcript.`}
                    >
                        <Radio size={9} />
                        <span className="truncate">{remotePresenceLabel}</span>
                    </span>
                ) : null}
                {diagnosticsLabel ? (
                    <span
                        className="inline-flex max-w-[150px] shrink-0 items-center gap-1 rounded-full border border-[var(--surface-divider)] bg-[var(--surface-hover)] px-2 py-0.5 font-mono text-[8px] leading-none text-sparkle-text-muted"
                        title="Canonical worker presence and replay sequence"
                    >
                        <Radio size={8} />
                        <span className="truncate">{diagnosticsLabel}</span>
                    </span>
                ) : null}
            </div>
            {props.onToggleTranscript && <button type="button" className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-sparkle-text-secondary hover:bg-[var(--surface-hover)] hover:text-sparkle-text"
                onClick={props.onToggleTranscript}>
                {props.voiceFocused ? <MessageSquareText size={15}/> : <AudioLines size={15}/>}
                {props.voiceFocused ? 'Show chat' : 'Back to voice'}
            </button>}
            {selectedProjectPath && !activeThreadIsSubagent && <DeveloperWorkspaceMenu root={selectedProjectPath} />}
            {showRightSidebarToggle ? (
                <button
                    type="button"
                    onClick={onToggleRightSidebar}
                    className="ml-2 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-sparkle-text-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-sparkle-text"
                    title={rightPanelOpen ? 'Close inspector' : 'Open inspector'}
                    aria-label={rightPanelOpen ? 'Close inspector' : 'Open inspector'}
                    aria-pressed={rightPanelOpen && rightPanelMode === 'review'}
                >
                    <RightSidebarIcon size={14} strokeWidth={1.7} />
                </button>
            ) : null}
        </div>
    )
})
