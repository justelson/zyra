import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { permissionCapabilities, type SiteCapability, type SitePair, type SiteRule } from '../shared/browser-site-access'

export function secureSite(value: string | undefined): string | null {
    if (!value) return null
    try {
        const url = new URL(value)
        if (url.username || url.password || url.origin.length > 320) return null
        if (url.protocol === 'https:') return url.origin
        if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname.endsWith('.localhost')
            || url.hostname === '[::1]' || /^127\./.test(url.hostname) && /^127(?:\.\d{1,3}){3}$/.test(url.hostname))) return url.origin
    } catch { /* Non-web, malformed and opaque origins have no authority. */ }
    return null
}

export function siteRuleKey(pair: SitePair, capability: SiteCapability) {
    return `${pair.embedding}\n${pair.origin}\n${capability}`
}

export function requestedCapabilities(permission: string, types?: readonly string[]): SiteCapability[] {
    if (permission === 'media') {
        if (!types?.length || !Array.isArray(types) || types.some(t => t !== 'audio' && t !== 'video')) return []
        const result: SiteCapability[] = []
        if (types.includes('audio')) result.push('microphone')
        if (types.includes('video')) result.push('camera')
        return result
    }
    const match = permissionCapabilities.find(id => id === permission && id !== 'camera' && id !== 'microphone')
    return match ? [match] : []
}

// Never turn a one-page decision into blanket hardware, input or clipboard access.
export function canRememberAllow(capability: SiteCapability): boolean {
    return ['microphone', 'camera', 'geolocation', 'notifications', 'persistent-storage'].includes(capability)
}

// Electron request names are not necessarily Permissions Policy feature names.
export function policyFeature(capability: SiteCapability) {
    if (capability === 'midiSysex') return 'midi'
    if (['notifications', 'pointerLock', 'keyboardLock', 'persistent-storage'].includes(capability)) return null
    return capability
}

const MAX_RULES = 512
/** Only an actual persistent Electron Session supplies a directory. No paths, URLs or profile IDs from IPC. */
export class BrowserSiteRules {
    private entries = new Map<string, SiteRule>()
    private readonly path: string | null
    constructor(private readonly directory: string | null) {
        this.path = directory ? join(directory, 'zyra-site-permissions-v1.json') : null
        if (!this.path) return
        try {
            if (statSync(this.path).size > 512 * 1024) return
            const rows = JSON.parse(readFileSync(this.path, 'utf8'))
            if (!Array.isArray(rows) || rows.length > MAX_RULES) return
            for (const row of rows) {
                if (!row || typeof row.origin !== 'string' || typeof row.embedding !== 'string'
                    || secureSite(row.origin) !== row.origin || secureSite(row.embedding) !== row.embedding
                    || !permissionCapabilities.includes(row.capability) || !['allow', 'block'].includes(row.decision)
                    || (row.decision === 'allow' && !canRememberAllow(row.capability))) continue
                const { origin, embedding, capability, decision } = row
                this.entries.set(siteRuleKey(row, capability), { id: randomUUID(), origin, embedding, capability, decision })
            }
        } catch { /* A missing or unreadable file never confers access. */ }
    }
    list() { return [...this.entries.values()] }
    get(pair: SitePair, capability: SiteCapability) { return this.entries.get(siteRuleKey(pair, capability)) }
    set(pair: SitePair, capabilities: SiteCapability[], decision: 'allow' | 'block') {
        if (decision === 'allow' && (!this.path || !capabilities.every(canRememberAllow))) return false
        if (!capabilities.every(cap => permissionCapabilities.some(id => id === cap))) return false
        const next = new Map(this.entries)
        for (const capability of capabilities) {
            next.set(siteRuleKey(pair, capability), { id: randomUUID(), origin: pair.origin, embedding: pair.embedding, capability, decision })
        }
        return this.commit(next)
    }
    reset(rule?: SiteRule) {
        const next = rule ? new Map(this.entries) : new Map<string, SiteRule>()
        if (rule && !next.delete(siteRuleKey(rule, rule.capability))) return false
        return this.commit(next)
    }
    // One bounded replacement on an explicit choice. Never perform disk I/O on the synchronous permission check path.
    private commit(next: Map<string, SiteRule>) {
        if (next.size > MAX_RULES) return false
        if (this.path && this.directory) {
            const temp = `${this.path}.${randomUUID()}.tmp`
            try {
                mkdirSync(this.directory, { recursive: true })
                writeFileSync(temp, JSON.stringify([...next.values()].map(({ id: _, ...row }) => row)), { flag: 'wx', mode: 0o600, flush: true })
                renameSync(temp, this.path)
            } catch {
                try { rmSync(temp, { force: true }) } catch { /* Best effort cleanup. */ }
                return false
            }
        }
        this.entries = next
        return true
    }
}
