export type AccessManifest = {
    permissions?: unknown
    host_permissions?: unknown
    optional_permissions?: unknown
    optional_host_permissions?: unknown
    content_scripts?: Array<{ matches?: unknown; exclude_matches?: unknown; include_globs?: unknown; exclude_globs?: unknown; all_frames?: boolean }>
}
export function asStringArray(value: unknown): string[] {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error('Invalid extension permissions.')
    return value
}
const meanings = new Map(Object.entries({
    storage: 'Save preferences and other extension data', tabs: 'Read tab titles and addresses', cookies: 'Read and change cookies on allowed sites',
    activeTab: 'Temporarily access the current page when invoked', scripting: 'Run scripts on allowed pages', history: 'Read and change browsing history',
    downloads: 'Manage downloads', notifications: 'Show notifications', alarms: 'Schedule background tasks', webRequest: 'Observe network requests on allowed sites',
    declarativeNetRequest: 'Block or redirect requests', clipboardRead: 'Read the clipboard', clipboardWrite: 'Change the clipboard',
    proxy: 'Change how traffic is routed', privacy: 'Change privacy settings', bookmarks: 'Read and change bookmarks', nativeMessaging: 'Communicate with local programs'
}))
function describe(permission: string) {
    if (permission.includes('://') || permission === '<all_urls>') return `Read and change pages on ${permission}`
    return meanings.has(permission) ? `${meanings.get(permission)} (${permission})` : `Use the Chrome ${permission} API`
}
export function extensionAccess(manifest: AccessManifest) {
    const permissions = [...asStringArray(manifest.permissions), ...asStringArray(manifest.host_permissions)]
    const optional = [...asStringArray(manifest.optional_permissions), ...asStringArray(manifest.optional_host_permissions)]
    const requiredAccess = permissions.map(describe)
    for (const script of manifest.content_scripts ?? []) {
        const reach = [`Read and change pages automatically on ${asStringArray(script.matches).join(', ')}`]
        if (script.all_frames) reach.push('including matching frames')
        for (const [label, value] of [['only matching', script.include_globs], ['except', script.exclude_matches], ['excluding', script.exclude_globs]] as const) {
            const patterns = asStringArray(value)
            if (patterns.length) reach.push(`${label} ${patterns.join(', ')}`)
        }
        requiredAccess.push(reach.join('; '))
    }
    const warnings: string[] = []
    const all = [...permissions, ...optional]
    if (optional.length) warnings.push('Optional permission prompts are not supported in Zyra Browser.')
    const unsupported = all.filter(item => ['contextMenus', 'fontSettings', 'privacy', 'webRequestAuthProvider', 'cookies', 'notifications', 'sidePanel', 'nativeMessaging'].includes(item))
    if (unsupported.length) warnings.push(`Unsupported browser APIs: ${unsupported.join(', ')}.`)
    if (all.includes('proxy')) warnings.push('VPN and proxy protection are unavailable. The Chrome proxy API does not work here, even if the popup opens.')
    if (all.includes('storage')) warnings.push('Chrome storage sync is unavailable.')
    if (all.includes('tabs')) warnings.push('Creating and closing tabs through the Chrome tabs API is unavailable.')
    return { requiredAccess, optionalAccess: optional.map(describe), warnings }
}
