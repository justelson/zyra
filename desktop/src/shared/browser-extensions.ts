export const BROWSER_EXTENSIONS_IPC = {
    review: 'devscope:browserExtensions:review',
    requestReview: 'devscope:browserExtensions:requestReview',
    openPopup: 'devscope:browserExtensions:openPopup',
    list: 'devscope:browserExtensions:list',
    install: 'devscope:browserExtensions:install',
    inspectWebStore: 'devscope:browserExtensions:inspectWebStore',
    approveWebStore: 'devscope:browserExtensions:approveWebStore',
    discardWebStore: 'devscope:browserExtensions:discardWebStore',
    setEnabled: 'devscope:browserExtensions:setEnabled',
    remove: 'devscope:browserExtensions:remove',
    reload: 'devscope:browserExtensions:reload'
} as const

export type BrowserExtensionRecord = {
    id: string
    name: string
    version: string
    description: string
    path: string
    enabled: boolean
    permissions: string[]
    hostPermissions: string[]
    warnings: string[]
    source?: 'local' | 'chrome-web-store'
    storeUrl?: string
    sha256?: string
    iconDataUrl?: string
    hasPopup?: boolean
    loadError?: string
    pending?: boolean
    reviewId?: string
    requiredAccess?: string[]
    optionalAccess?: string[]
    previousVersion?: string
    newAccess?: string[]
    folder?: string
}

export type ExtensionPrompt = {
    request: string
    profileName?: string
    tabId?: string
    extension?: BrowserExtensionRecord
    error?: string
    closed?: boolean
}
