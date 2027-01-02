import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { SettingsButton, SettingsNotice, SettingsRow, SettingsSection } from '../settings-layout'
import { ProviderLogos } from './ProviderLogos'
import { createSettingsRowTargetId } from '../settings-search'
import { useBalance, BalanceContext, Balance, type Mode } from '../insights/Balance'
import { Outlook } from '../insights/Outlook'
import { CapacityChart } from '../insights/CapacityChart'
import { AccountDrawer, AccountName } from '../insights/AccountDrawer'
import { Choice } from '../insights/Panel'
import { windowsFor, capture, recordHistory, forecast, duration, hour, precision, type Report } from '../insights/forecast'
import { accountLabel } from './chatgpt-account-presentation'
import { usageResetDate, usageWindowResetLabel } from './ChatGptUsageHeader'
import { isUsageAccountAllowed } from './chatgpt-usage-groups'
import type { useChatGptAccountPool } from './useChatGptAccountPool'
import '../insights/limits.css'

function risk(windows: Report[]) {
    const list = windows.map((r) => ({ r, f: forecast(r, windows) }))
    const early = list.filter((o) => o.f?.early).sort((a, b) => a.f!.finish - b.f!.finish)[0]
    if (early)
        return (
            <span className="status critical">
                {early.r.label}{' '}
                {early.r.used === 100 ? 'limit reached' : 'runs out ' + duration(early.f!.until - early.f!.finish) + ' early'}
            </span>
        )
    if (!list.length || list.some((o) => !o.f)) return <span className="status idle">No forecast</span>
    const low = list.find((o) => o.f!.used >= 85)
    if (low)
        return (
            <span className="status warning">
                <Balance used={low.f!.used} label={low.r.label} suffix=" at reset" />
            </span>
        )
    return <span className="status good">{list.some((o) => o.f?.rate) ? 'On track' : 'No recent usage'}</span>
}
export function ChatGptAccountPoolSection({
    pool,
    mode = 'remaining',
    onModeChange,
    onRefresh,
    notice,
    onReconnect,
    reconnecting
}: {
    pool: ReturnType<typeof useChatGptAccountPool>
    mode?: Mode
    onModeChange?: (mode: Mode) => void
    onRefresh?: () => void
    notice?: ReactNode
    onReconnect?: (accountId: string) => void
    reconnecting?: boolean
}) {
    const { snapshot, busy, refreshing, error } = pool
    const accounts = snapshot?.accounts || []
    const [selected, select] = useState(''),
        [period, pick] = useState(''),
        [factor, adjust] = useState(1)
    const [drawer, open] = useState<'rules' | 'account' | null>(null)
    const balance = useBalance(mode, onModeChange)
    const rows = useMemo(() => {
        const now = Date.now(),
            history = capture(snapshot?.accounts || [], now)
        return (snapshot?.accounts || []).map((account) => ({ account, windows: windowsFor(account, history, now) }))
    }, [snapshot])
    useEffect(() => {
        if (snapshot) recordHistory(snapshot.accounts)
    }, [snapshot])
    const selectedRow = rows.find((o) => o.account.id === selected)
    useEffect(() => {
        if (drawer === 'account' && !selectedRow) open(null)
    }, [drawer, selectedRow])
    const active = selectedRow || rows.find((o) => o.account.primary) || rows[0]
    const windows = active?.windows || [],
        report = windows.find((r) => r.id === period) || windows.at(-1)
    const choose = (id: string) => {
        select(id)
        adjust(1)
    }
    const refresh = (
        <button
            className="icon"
            id="syncUsage"
            aria-label="Refresh usage and balances"
            title="Refresh usage and balances"
            disabled={busy || refreshing}
            aria-busy={refreshing}
            onClick={() => {
                void pool.refresh(true)
                onRefresh?.()
            }}
        >
            <RefreshCw size={14} className={refreshing ? 'motion-safe:animate-spin' : ''} />
        </button>
    )
    if (snapshot && !accounts.length && !error) return <SettingsSection title="Usage limits" headerAction={
        <SettingsButton variant="ghost" id="syncUsage" disabled={busy || refreshing} aria-label="Refresh usage and balances"
            onClick={() => { void pool.refresh(true); onRefresh?.() }}><RefreshCw size={13} className={refreshing ? 'motion-safe:animate-spin' : ''} />Refresh</SettingsButton>
    }>
        {notice}
        <div className="provider-launcher"><div className="provider-launcher-inner">
            <span>Connect to your provider<small>See limits when available.</small></span>
            <ProviderLogos />
        </div></div>
    </SettingsSection>
    return (
        <BalanceContext.Provider value={balance}>
            {error && <SettingsNotice tone="error">{error}</SettingsNotice>}
            {notice}
            <div className="provider-insights" id="limitsPage">
                <div className="toolbar">
                    <h2 className="pageTitle">Usage limits</h2>
                    {active ? (
                        <div className="actions" id="accountPick">
                            <Choice
                                label="Choose account"
                                value={active.account.id}
                                options={Object.fromEntries(accounts.map((a) => [a.id, 'Codex · ' + accountLabel(a)]))}
                                caption={<AccountName account={active.account} />}
                                change={choose}
                            />
                        </div>
                    ) : (
                        refresh
                    )}
                </div>
                {!snapshot && !error && <SettingsRow title="Checking usage" description="Loading your connected accounts." />}
                {active && snapshot && (
                    <>
                        {report ? (
                            <section
                                className="forecastBox"
                                aria-label="Limit forecast"
                                data-chatgpt-usage-comparison={windows.length > 1 || undefined}
                            >
                                <div
                                    className="history"
                                    data-settings-search-target={createSettingsRowTargetId('Usage limits', 'Usage windows')}
                                >
                                    <div
                                        id="periodPick"
                                        role="group"
                                        aria-label="Limit window"
                                        data-settings-search-target={createSettingsRowTargetId('Usage limits', 'Usage display')}
                                    >
                                        {windows.map((r) => (
                                            <div key={r.id} className={windows.length === 1 ? 'singleWindow' : 'windowChoice'}>
                                                {windows.length === 1 ? (
                                                    <span>{r.label} limit</span>
                                                ) : (
                                                    <button
                                                        className="pickWindow"
                                                        data-period={r.label}
                                                        aria-pressed={report.id === r.id}
                                                        onClick={() => {
                                                            pick(r.id)
                                                            adjust(1)
                                                        }}
                                                    >
                                                        {r.label} limit
                                                    </button>
                                                )}
                                                <Balance used={r.used} label={r.label} />
                                                <small title={r.w.resetAt ? usageResetDate(r.w.resetAt) : ''}>
                                                    {usageWindowResetLabel(r.w)}
                                                </small>
                                            </div>
                                        ))}
                                    </div>
                                    <div className="sub">
                                        <div id="amount">
                                            {report.label} {mode === 'remaining' ? 'balance' : 'usage'}
                                        </div>
                                        {report.valid && (
                                            <div id="forecastKey">
                                                <span>Actual</span>
                                                {report.rate !== null && (
                                                    <span
                                                        className={forecast(report, windows, factor)?.early ? 'warning' : 'good'}
                                                    >
                                                        {factor === 1 ? 'Projected' : 'Scenario'}
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                    <CapacityChart report={report} windows={windows} factor={factor} />
                                </div>
                                <Outlook report={report} windows={windows} factor={factor} change={adjust} />
                            </section>
                        ) : (
                            <p className="quiet">This account has no reported limits.</p>
                        )}
                        <section className="allLimits">
                            <div className="sub" data-chatgpt-usage-header>
                                <div className="accountHeading">
                                    <h2>Accounts</h2>
                                    {refresh}
                                </div>
                                <button id="poolRules" onClick={() => open('rules')}>
                                    Codex routing
                                </button>
                            </div>
                            <div id="balances" data-chatgpt-usage-group>
                                <div className="balance labels">
                                    <span>Account</span>
                                    <span>{mode === 'remaining' ? 'Remaining' : 'Used'}</span>
                                    <span>At current pace</span>
                                </div>
                                {rows.map(({ account: a, windows: items }) => (
                                    <div key={a.id} className="balance" data-chatgpt-usage-account={a.id}>
                                        <button
                                            className="identity"
                                            aria-haspopup="dialog"
                                            aria-pressed={active.account.id === a.id}
                                            onClick={() => {
                                                choose(a.id)
                                                open('account')
                                            }}
                                        >
                                            <AccountName account={a} />
                                        </button>
                                        <span className="quotas">
                                            {!items.length && 'Unavailable'}
                                            {items.map((r) => {
                                                const amount = balance.amount(r.used),
                                                    final = precision(mode === 'used' ? r.used : 100 - r.used)
                                                return (
                                                    <span
                                                        className={'quota ' + (r.period <= 6 * hour ? 'short' : '')}
                                                        key={r.id}
                                                        data-chatgpt-usage-window={r.id}
                                                        title={r.w.resetAt ? usageResetDate(r.w.resetAt) : ''}
                                                    >
                                                        <svg
                                                            viewBox="0 0 36 36"
                                                            role="meter"
                                                            data-chatgpt-usage-donut
                                                            data-value={final}
                                                            aria-valuenow={final}
                                                            aria-valuemin={0}
                                                            aria-valuemax={100}
                                                            aria-label={r.label + ' ' + mode + ' for ' + accountLabel(a)}
                                                            fill="none"
                                                            strokeWidth={4}
                                                        >
                                                            <circle cx={18} cy={18} r={15} stroke="var(--line)" />
                                                            <circle
                                                                className="chatgpt-usage-ring"
                                                                cx={18}
                                                                cy={18}
                                                                r={15}
                                                                pathLength={100}
                                                                stroke="currentColor"
                                                                strokeDasharray={amount + ' 100'}
                                                                transform="rotate(-90 18 18)"
                                                            />
                                                        </svg>
                                                        <span>
                                                            <Balance label={accountLabel(a) + ' ' + r.label} used={r.used} ring />{' '}
                                                            {r.label}
                                                            <small data-chatgpt-reset-time>{usageWindowResetLabel(r.w)}</small>
                                                        </span>
                                                    </span>
                                                )
                                            })}
                                        </span>
                                        {a.state === 'needs-sign-in' ? (
                                            <span className="status warning">
                                                <button
                                                    aria-label={'Sign in again to ' + accountLabel(a)}
                                                    disabled={busy || reconnecting || !onReconnect}
                                                    onClick={() => onReconnect?.(a.id)}
                                                >
                                                    Sign in again
                                                </button>
                                            </span>
                                        ) : !isUsageAccountAllowed(a, snapshot.policy) ? (
                                            <span className="status idle">{a.enabled ? 'Excluded' : 'Paused'}</span>
                                        ) : (
                                            risk(items)
                                        )}
                                        <ChevronRight size={14} />
                                    </div>
                                ))}
                            </div>
                        </section>
                        <footer>
                            <span>
                                {active.account.usage?.updatedAt
                                    ? 'Reported ' + usageResetDate(active.account.usage.updatedAt)
                                    : 'Waiting for usage data'}
                            </span>
                            <span>Forecasts change with usage.</span>
                        </footer>
                        {drawer && (drawer === 'rules' || selectedRow) && (
                            <AccountDrawer
                                key={active.account.id}
                                rules={drawer === 'rules'}
                                account={active.account}
                                windows={windows}
                                close={() => open(null)}
                                pool={pool}
                                reconnect={onReconnect}
                                reconnecting={reconnecting}
                            />
                        )}
                    </>
                )}
            </div>
        </BalanceContext.Provider>
    )
}
