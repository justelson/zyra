import { useEffect, useReducer } from 'react'
import { RefreshCw } from 'lucide-react'
import { CLAUDE_CODE_PROVIDER_ID } from '@shared/onboarding/contracts'
import type { UsageMode } from '../assistant-account-rate-limits'
import { SettingsProviderIcon } from '../SettingsProviderIcon'
import { SettingsInfoTooltip } from '../SettingsInfoTooltip'
import { usageResetDate } from './ChatGptUsageHeader'
import { claudeReports } from './claude-limits'
import type { useClaudeLimits } from './useClaudeLimits'
import './ClaudeLimitsSection.css'

function ReportTime({ value }: { value: number }) {
    const date = new Date(value)
    const label = date.getFullYear() === new Date().getFullYear() ? usageResetDate(value)
        : date.toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    return <time dateTime={date.toISOString()} title={date.toLocaleString()}>{label}</time>
}

// Expire the display locally at the next known reset. This never requests new usage.
function useReportExpiry(nextReset: number) {
    const [, expire] = useReducer(n => n + 1, 0)
    useEffect(() => {
        if (!Number.isFinite(nextReset)) return
        let timer: number
        const schedule = () => {
            const delay = nextReset - Date.now()
            if (delay <= 0) expire()
            else timer = window.setTimeout(schedule, Math.min(delay, 2_147_483_647))
        }
        schedule()
        return () => window.clearTimeout(timer)
    }, [nextReset])
}

export function ClaudeLimitsSection({ source, mode, onModeChange }: {
    source: ReturnType<typeof useClaudeLimits>
    mode: UsageMode
    onModeChange: (mode: UsageMode) => void
}) {
    const { connection, refreshing, failed, refresh } = source
    const rows = claudeReports(connection?.claudeLimits, mode, Date.now())
    useReportExpiry(Math.min(...rows.map(row => row.expired ? Infinity : row.reset ?? Infinity)))
    if (!connection) {
        if (!failed) return null
        return <div role="status" className="flex items-center gap-3 text-xs text-[var(--settings-text-secondary)]">
            Couldn’t check connected providers.
            <button type="button" disabled={refreshing} onClick={() => void refresh()} className="underline underline-offset-2">Retry</button>
        </div>
    }
    const reportedOverage = rows.some(({ limit }) => limit.overage)
    const extraUsageRow = rows.find(({ limit }) => limit.window === 'overage') ?? rows.find(({ limit }) => limit.overage)
    const nextMode = mode === 'used' ? 'remaining' : 'used'
    return <section className="provider-insights claude-limits" aria-label="Claude subscription" aria-busy={refreshing}>
        <header className="sub">
            <div className="accountHeading">
                <SettingsProviderIcon provider={CLAUDE_CODE_PROVIDER_ID} size={18} />
                <h2>Claude subscription</h2>
                <button type="button" className="icon" aria-label="Refresh Claude limits" title="Reload saved Claude reports"
                    disabled={refreshing} onClick={() => void refresh()}>
                    <RefreshCw size={14} aria-hidden="true" className={refreshing ? 'motion-safe:animate-spin' : ''} />
                </button>
            </div>
            <span>From Claude Code chats · not live</span>
        </header>
        {failed ? <p role="status" className="caution">Couldn’t refresh Claude limits.{rows.length > 0 && ' Showing saved reports.'}</p>
            : !connection.verified && <p className="caution">Claude sign-in couldn’t be verified. Check Connections.</p>}
        {!rows.length ? <p role="status">No limits reported yet.</p> :
            <ul aria-live="polite">
                {rows.map(({ limit, name, reset, expired, status, ratio, amount }) => (
                    <li key={limit.window} data-claude-window={limit.window}>
                        <div>
                            <h3>{name}{limit === extraUsageRow?.limit && <SettingsInfoTooltip tone="warning" label="About extra usage charges">
                                <span className="text-[var(--settings-text)]">{reportedOverage ? 'Extra usage reported. Additional charges may apply.' : 'Extra usage may incur additional charges.'}</span>
                            </SettingsInfoTooltip>}</h3>
                            <small>{reset === null ? 'Reset time unavailable' : <>{expired ? 'Reset passed · ' : 'Resets '}<ReportTime value={reset} /></>}</small>
                        </div>
                        <div className="amount">
                            {ratio === null ? 'Usage unavailable' : <>
                                <span className="track" aria-hidden="true"><span style={{ width: `${ratio * 100}%` }} /></span>
                                <button type="button" className="flipBalance" title={`Show ${nextMode} percentages`}
                                    aria-label={`${name} · ${amount}. Show ${nextMode} percentages`} onClick={() => onModeChange(nextMode)}>{amount}</button>
                            </>}
                        </div>
                        <div className="report">
                            <span className={expired ? '' : limit.status}>{status}</span>
                            <small>Last reported <ReportTime value={limit.observedAt} /></small>
                        </div>
                    </li>
                ))}
            </ul>}
    </section>
}
