import type { AssistantChatScopeRoot } from '@shared/assistant/contracts'
import type { AssistantDiffTarget, AssistantDiffTurn } from './assistant-diff-types'
import { getPathName, normalizePathKey } from '../../components/ui/file-preview/previewNavigationSidebar.tree'

export type Shortcut = { path: string; type: 'file' | 'directory' }
export type WorkingFile = Shortcut & { target?: AssistantDiffTarget }

export function owningRoot(roots: readonly AssistantChatScopeRoot[], path: string) {
    if (!path || /(^|[\\/])\.\.([\\/]|$)|\0/.test(path)) return
    const key = normalizePathKey(path).replace(/\/+$/, '')
    let match: AssistantChatScopeRoot | undefined
    for (const root of roots) {
        const base = normalizePathKey(root.path).replace(/\/+$/, '')
        if ((base === key || key.startsWith(base + '/')) && (!match || root.path.length > match.path.length)) match = root
    }
    return match
}

export function recentChanges(turns: readonly AssistantDiffTurn[], roots: readonly AssistantChatScopeRoot[], working: string | null) {
    const changes = new Map<string, WorkingFile>()
    const seen = new Set<string>()
    const absolute = (value: string) => /^(?:[a-z]:[\\/]|[\\/])/i.test(value) ? value : `${working || ''}/${value.replace(/^\.\//, '')}`
    // Use the same change targets as Review. No filesystem walk, model request or inferred Git status.
    const recent = [...turns].sort((a,b) => b.number - a.number).slice(0, 12)
    for (const turn of recent) {
        for (const {target} of turn.files) {
            if (!target.filePath) continue
            const path = absolute(target.filePath)
            const key = normalizePathKey(path)
            if (seen.has(key) || !owningRoot(roots, path)) continue
            seen.add(key)
            if (target.previousPath) seen.add(normalizePathKey(absolute(target.previousPath)))
            if (target.changeKind !== 'delete') changes.set(key, { path, type:'file', target })
            if (changes.size >= 100) return changes
        }
    }
    return changes
}

export function loadShortcuts(key: string): Shortcut[] {
    try {
        const stored = JSON.parse(localStorage.getItem(key) || '[]')
        return Array.isArray(stored) ? stored.filter(s => typeof s?.path === 'string' && getPathName(s.path) && (s.type === 'file' || s.type === 'directory')).slice(0, 32) : []
    } catch { return [] }
}

export function storeShortcuts(key: string, list: Shortcut[]) {
    try { localStorage.setItem(key, JSON.stringify(list.map(({ path, type }) => ({ path, type })))) } catch { /* Session-only if storage is unavailable. */ }
}
