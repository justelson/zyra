import type { ChatGptAccountProfile as Account } from '@shared/onboarding/contracts'
import { groupChatGptUsage } from '../providers/chatgpt-usage-groups'
export const hour = 3600000
export type Sample = { at: number; used: number; reset: number }
type History = Record<string, Sample[]>
const storageKey = 'zyra:quota-observations:v1'
const key = (id: string, period: string) => 'account:' + id + ':' + period
export function readHistory(): History {
    try {
        const history = JSON.parse(localStorage.getItem(storageKey) || '{}')
        if (history && typeof history === 'object' && !Array.isArray(history)) return history
    } catch {
        /* An unavailable store does not block the current reading. */
    }
    return {}
}
export function capture(accounts: Account[], now = Date.now(), prior = readHistory()) {
    const result: History = {}
    for (const account of accounts) {
        const at = Date.parse(account.usage?.updatedAt || '')
        for (const group of groupChatGptUsage([account], now)) {
            const w = group.entries[0].window
            if (!w?.windowSeconds) continue
            const id = key(account.id, group.key),
                reset = Date.parse(w.resetAt || '')
            const points = (result[id] = Array.isArray(prior[id])
                ? prior[id]
                      .filter(
                          (p) =>
                              p &&
                              Number.isFinite(p.at) &&
                              Number.isFinite(p.reset) &&
                              Number.isFinite(p.used) &&
                              p.used >= 0 &&
                              p.used <= 100 &&
                              p.at >= now - 8 * 24 * hour &&
                              p.at <= now
                      )
                      .slice(-899)
                : [])
            const last = points.at(-1)
            if (
                account.state === 'needs-sign-in' ||
                !(at <= now && at >= now - 8 * 24 * hour && reset > at && reset - at <= w.windowSeconds * 1000 + 60000) ||
                (last && last.at >= at)
            )
                continue
            const sample = { at, reset, used: Math.max(0, Math.min(100, w.usedPercent)) }
            if (last && last.reset === reset && Math.floor(at / 300000) === Math.floor(last.at / 300000)) points.pop()
            points.push(sample)
        }
    }
    return result
}
export function recordHistory(accounts: Account[]) {
    const result = capture(accounts)
    try {
        localStorage.setItem(storageKey, JSON.stringify(result))
    } catch {
        /* Keep the latest reading usable when storage is disabled. */
    }
    return result
}
export function duration(ms: number) {
    const m = Math.round(ms / 60000),
        h = Math.floor(m / 60),
        d = Math.floor(h / 24)
    return [d && d + 'd', h % 24 && (h % 24) + 'h', !d && m % 60 && (m % 60) + 'm'].filter(Boolean).join(' ') || '<1m'
}
export const precision = (n: number) => Number(n.toFixed(1))
export function stamp(t: number) {
    return new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}
export function windowsFor(account: Account, history: History, now: number) {
    return groupChatGptUsage([account], now).flatMap((g) => {
        const w = g.entries[0].window
        if (!w) return []
        const period = w.windowSeconds && Number.isFinite(w.windowSeconds) && w.windowSeconds > 0 ? 1000 * w.windowSeconds : 0,
            reset = Date.parse(w.resetAt || ''),
            start = reset - period
        const at = Date.parse(account.usage?.updatedAt || ''),
            used = Math.min(100, Math.max(0, w.usedPercent))
        const all = history[key(account.id, g.key)] || []
        const samples = all.filter((p) => Math.abs(p.reset - reset) < 60000 && p.at >= start && p.at <= at)
        if (Number.isFinite(at) && samples.at(-1)?.at !== at) samples.push({ at, used, reset })
        const valid =
            Number.isFinite(period) &&
            period > 0 &&
            reset > now &&
            start <= at &&
            at <= now + 60000 &&
            now - at < 15 * 60000 &&
            account.state !== 'needs-sign-in'
        const unit = period >= 48 * hour ? 24 * hour : hour
        const recent = samples.find((p) => p.at >= at - unit && p.at <= at - 5 * 60000)
        const elapsed = at - (recent?.at ?? start)
        // With one report only the elapsed-window average is known. Never draw a synthetic history.
        const rate = valid && elapsed >= 300000 && used >= (recent?.used ?? 0) ? (used - (recent?.used ?? 0)) / elapsed : null
        return [
            {
                id: g.key,
                label: g.label,
                w,
                used,
                at,
                start,
                period,
                reset,
                valid,
                unit,
                all,
                samples,
                rate,
                elapsed,
                recent: !!recent
            }
        ]
    })
}
export type Report = ReturnType<typeof windowsFor>[number]
export function forecast(r: Report, others: Report[], factor = 1) {
    if (r.rate === null) return null
    const rate = r.rate * factor,
        until = r.reset - r.at
    const sibling = others.find((o) => o.id !== r.id && o.rate !== null)
    const remaining = 100 - r.used
    const limit = rate ? remaining / rate : remaining ? Infinity : 0
    let finish = limit,
        carry = 0,
        paused = 0,
        first = false
    if (sibling && sibling.rate !== null) {
        const peer = sibling.rate * factor
        const peerEnd = peer ? (100 - sibling.used) / peer : sibling.used >= 100 ? 0 : Infinity
        if (peerEnd < Math.min(limit, until, sibling.reset - r.at)) {
            paused = peerEnd
            carry = Math.min(until, sibling.reset - r.at) - peerEnd
            finish += carry
            first = sibling.reset >= r.reset
        }
    }
    const projected = (at: number) =>
        Math.min(100, r.used + rate * (at - r.at - Math.max(0, Math.min(at - r.at - paused, carry))))
    const end = Math.min(r.at + finish, r.reset)
    const points = [r.at, ...(carry ? [r.at + paused, r.at + paused + carry] : []), end].map((at) => ({
        at,
        used: projected(at)
    }))
    return {
        rate,
        until,
        finish,
        first,
        points,
        end,
        early: finish < until - 1,
        used: projected(r.reset),
        target: Math.floor(((remaining * r.unit) / until) * 10) / 10
    }
}
