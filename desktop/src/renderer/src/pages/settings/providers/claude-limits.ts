import type { ClaudeLimit } from '@shared/onboarding/contracts'
import type { UsageMode } from '../assistant-account-rate-limits'

const windows = new Map([
    ['five_hour', '5-hour'], ['seven_day', 'Weekly'], ['seven_day_sonnet', 'Weekly · Sonnet'],
    ['seven_day_opus', 'Weekly · Opus'], ['seven_day_overage_included', 'Weekly · Extra usage included'],
    ['seven_day_oauth_apps', 'Weekly · OAuth apps'], ['plan', 'Plan'], ['overage', 'Extra usage']
])
const order = [...windows.keys()]
const statuses = { allowed: 'Allowed', allowed_warning: 'Limit warning', rejected: 'Limit reached' }

export function claudeReports(limits: ClaudeLimit[] | undefined, mode: UsageMode, now: number) {
    if (!Array.isArray(limits)) return []
    // Storage is newest-first, so stabilize the window order across refreshes.
    const rank = (key: string) => windows.has(key) ? order.indexOf(key) : order.length
    return limits.filter(limit => limit && typeof limit.window === 'string' && limit.window.trim()
        && Object.hasOwn(statuses, limit.status) && validTime(limit.observedAt))
        .sort((a, b) => rank(a.window) - rank(b.window) || a.window.localeCompare(b.window))
        .map(limit => claudeWindow(limit, mode, now))
}

function validTime(value?: number): value is number {
    return typeof value === 'number' && Number.isFinite(new Date(value).getTime())
}

function claudeWindow(limit: ClaudeLimit, mode: UsageMode, now: number) {
    const name = windows.get(limit.window) ?? limit.window.replace(/^seven_day_/, 'Weekly · ').replaceAll('_', ' ')
        .replace(/(^|· )\w/g, c => c.toUpperCase())
    const reset = validTime(limit.resetsAt) ? limit.resetsAt : null
    const expired = reset !== null && reset <= now
    const used = limit.utilization
    const ratio = !expired && typeof used === 'number' && used >= 0 && used <= 1 ? (mode === 'used' ? used : 1 - used) : null
    const status = expired ? 'Report expired' : statuses[limit.status]
    const amount = ratio === null ? null : `${formatPercent(ratio)} ${mode === 'used' ? 'used' : 'left'}`
    return { limit, name, reset, expired, status, ratio, amount }
}

function formatPercent(ratio: number) {
    // Preserve a real zero/full reading without rounding a small balance away.
    const n = Number((ratio * 100).toFixed(1))
    if (n === 0 && ratio > 0) return '<0.1%'
    if (n === 100 && ratio < 1) return '>99.9%'
    return `${n}%`
}
