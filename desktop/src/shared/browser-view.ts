export const BROWSER_VIEW_IPC = {
    ensure: 'devscope:browserView:ensure',
    command: 'devscope:browserView:command',
    close: 'devscope:browserView:close',
    release: 'devscope:browserView:release',
    reportSlot: 'devscope:browserView:reportSlot',
    refreshTheme: 'devscope:browserView:refreshTheme',
    readDraft: 'devscope:browserView:readDraft',
    replyDraft: 'devscope:browserView:replyDraft',
    moveDraft: 'devscope:browserView:moveDraft',
    event: 'devscope:browserView:event'
} as const

export const BROWSER_LOCAL_FILE_SCHEME = 'zyra-local'

export type BrowserViewStatus = 'idle' | 'loading' | 'ready' | 'error'
export type BrowserSessionMode = 'normal' | 'incognito'

export type BrowserViewBounds = {
    x: number
    y: number
    width: number
    height: number
}

export type BrowserViewState = {
    version: 1
    revision: number
    tabId: string
    sessionMode: BrowserSessionMode
    guestWebContentsId: number
    url: string
    displayAddress: string | null
    title: string
    status: BrowserViewStatus
    error: string | null
    canGoBack: boolean
    canGoForward: boolean
    faviconUrl: string | null
    audible: boolean
    muted?: boolean
    fullscreen: boolean
}

export type BrowserViewStateCause =
    | 'snapshot'
    | 'navigation'
    | 'metadata'
    | 'audio'
    | 'fullscreen'
    | 'ownership'
    | 'error'

export type BrowserViewEvent =
    | { type: 'find-result'; tabId: string; token: string; current: number; total: number }
    | { type: 'link-hover'; tabId: string; url: string }
    | {
        type: 'state'
        cause: BrowserViewStateCause
        state: BrowserViewState
    }
    | {
        type: 'focus'
        tabId: string
        guestWebContentsId: number
    }

export type BrowserViewEnsureInput = {
    tabId: string
    threadId: string
    sessionMode?: BrowserSessionMode
    initialUrl?: string
}

export type BrowserViewSlotInput = {
    tabId: string
    revision: number
    fullscreen?: boolean
    bounds: BrowserViewBounds | null
    contentSize: { width: number; height: number } | null
    active: boolean
    visible: boolean
}

export type BrowserViewControlOverlay = {
    controlled: boolean
    cursor: {
        x: number
        y: number
        visible: boolean
        phase: 'idle' | 'moving' | 'pressing' | 'dragging' | 'typing' | 'scrolling'
        label: 'Zyra' | 'Agent'
    } | null
}

export type BrowserViewCommand =
    | { tabId: string; type: 'navigate'; url: string }
    | { tabId: string; type: 'open-local-file' }
    | { tabId: string; type: 'open-local-address'; address: string }
    | { tabId: string; type: 'back' }
    | { tabId: string; type: 'forward' }
    | { tabId: string; type: 'reload' }
    | { tabId: string; type: 'set-muted'; muted: boolean }
    | { tabId: string; type: 'find-page'; token: string; query: string; direction?: 'next' | 'previous' }
    | { tabId: string; type: 'stop-find' }
    | { tabId: string; type: 'exit-player-fullscreen' }
    | { tabId: string; type: 'new-tab' }
    | { tabId: string; type: 'stop' }
    | { tabId: string; type: 'focus' }
    | { tabId: string; type: 'blur' }
    | { tabId: string; type: 'capture' }
    | ({ tabId: string; type: 'control-overlay' } & BrowserViewControlOverlay)

export type BrowserViewResult<T extends object = Record<string, never>> =
    | ({ success: true } & T)
    | { success: false; error: string }

/** Exclusively for the live shell-to-shell move. Never part of a view state, navigation or agent event. */
export type BrowserTabDraft = { address?: string; search?: string }
export type BrowserDraftTarget = { tabId: string; threadId: string; sessionMode: BrowserSessionMode }

export type BrowserViewApi = {
    onDraftMove(read: (target: BrowserDraftTarget) => BrowserTabDraft | null | undefined,
        receive: (target: BrowserDraftTarget, draft: BrowserTabDraft) => void): () => void
    ensure(input: BrowserViewEnsureInput): Promise<BrowserViewResult<{ created: boolean; state: BrowserViewState }>>
    command(command: BrowserViewCommand): Promise<BrowserViewResult<{ accepted: boolean; state: BrowserViewState; snapshotDataUrl?: string }>>
    close(tabId: string): Promise<BrowserViewResult<{ closed: boolean }>>
    release(tabId: string): void
    reportSlot(input: BrowserViewSlotInput): void
    refreshTheme(): void
    onEvent(callback: (event: BrowserViewEvent) => void): () => void
}
