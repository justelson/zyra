export const BROWSER_SITE_IPC = {
    current: 'devscope:browserSite:current',
    respond: 'devscope:browserSite:respond',
    reset: 'devscope:browserSite:reset',
    settings: 'devscope:browserSite:settings',
    handoff: 'devscope:browserSite:handoff',
    changed: 'devscope:browserSite:changed'
} as const

export const permissionCapabilities = [
    'microphone', 'camera', 'geolocation', 'notifications', 'clipboard-read', 'midi', 'midiSysex',
    'idle-detection', 'pointerLock', 'keyboardLock', 'window-management', 'persistent-storage', 'speaker-selection'
] as const
export const deviceKinds = ['usb', 'hid', 'serial', 'bluetooth'] as const
export type DeviceKind = typeof deviceKinds[number]
export type SiteChoiceKind = DeviceKind | 'display-capture' | 'file-read' | 'file-write'
export const siteCapabilities = [...permissionCapabilities, ...deviceKinds, 'display-capture', 'file-read', 'file-write'] as const
export type SiteCapability = typeof siteCapabilities[number]
export type SitePair = { origin: string; embedding: string }
export type SiteRule = SitePair & { id: string; capability: SiteCapability; decision: 'allow' | 'block' | 'once' }
export type SitePrompt = SitePair & { id: string } & (
    | { kind: 'permission'; capabilities: SiteCapability[]; remember: boolean }
    | { kind: 'passkey'; relyingParty: string; accounts: { choice: string; label: string }[] }
    | { kind: 'chooser'; capability: SiteChoiceKind; options: { choice: string; label: string }[] }
    | { kind: 'notice'; message: string }
)
export type SiteReply = { id: string } & (
    | { action: 'once' | 'always' | 'block' | 'dismiss' }
    | { action: 'select'; choice: string }
)
export type BrowserSiteState = {
    origin: string
    private: boolean
    rules: SiteRule[]
    prompt?: SitePrompt
    handoff: { epoch: number; paused: boolean }
}
export interface BrowserSiteApi {
    current(tabId: string): Promise<BrowserSiteState | null>
    respond(reply: SiteReply): Promise<boolean>
    reset(tabId: string, rule: string): Promise<boolean>
    settings(reset?: string): Promise<SiteRule[]>
    handoff(tabId: string, epoch: number, pause: boolean): Promise<boolean>
    onChanged(callback: () => void): () => void
}
