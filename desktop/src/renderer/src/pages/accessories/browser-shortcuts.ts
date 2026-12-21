import type { DevScopeBrowserHistoryEntry } from '@shared/contracts/devscope-api'

export type Shortcuts = { pins: string[]; dismissed: string[]; expanded: boolean }
export const shortcutKey = 'zyra:browser:site-shortcuts:v1'
export const visibleCount = 4

// A site shortcut never stores a page title, a path, a query, or a login token.
export function siteOrigin(value: string | null | undefined) {
    if (!value) return null
    try {
        const url = new URL(value)
        return /^(https?):$/.test(url.protocol) && !url.username && !url.password ? url.origin : null
    } catch { return null }
}

function origins(values: unknown): string[] {
    if (!Array.isArray(values)) return []
    return [...new Set(values.filter(value => typeof value === 'string' && siteOrigin(value) === value))]
}

export function parseShortcuts(raw: string | null): Shortcuts {
    try {
        const value = JSON.parse(raw || '{}')
        return { pins: origins(value.pins), dismissed: origins(value.dismissed), expanded: value.expanded === true }
    } catch { return { pins: [], dismissed: [], expanded: false } }
}

type Visit = Pick<DevScopeBrowserHistoryEntry, 'url' | 'lastVisitedAt' | 'visitCount'>
export function rankSites(entries: Visit[], now = Date.now()) {
    const scores = new Map<string, number>()
    for (const entry of entries) {
        const site = siteOrigin(entry.url)
        const age = now - Date.parse(entry.lastVisitedAt)
        if (!site || !Number.isFinite(age) || !(entry.visitCount > 0)) continue
        const weight = 2 ** (-Math.max(0, age) / (14 * 86400000))
        scores.set(site, (scores.get(site) || 0) + entry.visitCount * weight)
    }
    return [...scores.keys()].sort((a,b) => scores.get(b)! - scores.get(a)! || a.localeCompare(b))
}

export function shortcutList(state: Shortcuts, ranked: string[]) {
    const { pins, dismissed, expanded } = state
    if (pins.length >= visibleCount) return expanded ? pins : pins.slice(0, visibleCount)
    return [...pins, ...ranked.filter(site => !pins.includes(site) && !dismissed.includes(site)).slice(0, visibleCount - pins.length)]
}

export function movePin(pins: string[], from: number, to: number) {
    if (from === to || !pins[from] || !pins[to]) return pins
    const next = pins.slice()
    next.splice(to, 0, ...next.splice(from, 1))
    return next
}

export function pinSite(state: Shortcuts, site: string): Shortcuts {
    if (siteOrigin(site) !== site || state.pins.includes(site)) return state
    return { ...state, pins: [...state.pins, site], dismissed: state.dismissed.filter(value => value !== site) }
}

export function removeSite(state: Shortcuts, site: string): Shortcuts {
    // Don't immediately bring a removed pin back in the same slot as a suggestion.
    return { ...state, pins: state.pins.filter(value => value !== site), dismissed: [...new Set([...state.dismissed, site])] }
}
