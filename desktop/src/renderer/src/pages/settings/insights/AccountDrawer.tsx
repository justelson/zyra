import { useState } from 'react'
import { ArrowLeft, ChevronRight, Layers, Settings2 } from 'lucide-react'
import type { ChatGptAccountProfile as Account, ChatGptRoutingPolicy } from '@shared/onboarding/contracts'
import { AccountResetCreditsSection } from '../AccountResetCreditsSection'
import { Sheet } from './Panel'
import { Balance } from './Balance'
import { CapacityChart } from './CapacityChart'
import { stamp, type Report } from './forecast'
import { ChatGptAccountIdentity } from '../providers/ChatGptAccountIdentity'
import { accountLabel, accountPlan, saveRoutingPolicy } from '../providers/chatgpt-account-presentation'
import { usageWindowResetLabel } from '../providers/ChatGptUsageHeader'
import { isUsageAccountAllowed } from '../providers/chatgpt-usage-groups'
import { OpenAiLogo } from '@/components/ui/OpenAiLogo'
import type { useChatGptAccountPool } from '../providers/useChatGptAccountPool'
type Pool = ReturnType<typeof useChatGptAccountPool>
export function AccountName({ account }: { account: Account }) {
    return (
        <span className="name">
            <OpenAiLogo width={15} height={15} />
            Codex<span>{accountLabel(account)}</span>
        </span>
    )
}
const strategies = [
    ['balanced', 'Automatic balance', 'Favor accounts with more capacity left.'],
    ['round-robin', 'Rotate evenly', 'Take turns on each new request.'],
    ['fill-first', 'Use one first', 'Switch when it runs out. Return after it resets.']
] as const
function Routing({ pool }: { pool: Pool }) {
    const { policy, accounts } = pool.snapshot!
    const eligible = accounts.filter((a) => isUsageAccountAllowed(a, policy))
    const all = policy.accountMode === 'all'
    const save = (patch: Partial<ChatGptRoutingPolicy>) => saveRoutingPolicy(pool, patch)
    function include(id: string, checked: boolean) {
        const ids = accounts.filter((a) => (a.id === id ? checked : all || policy.accountIds.includes(a.id))).map((a) => a.id)
        save({
            accountMode: 'selected',
            accountIds: ids,
            preferredAccountId: ids.includes(policy.preferredAccountId || '') ? policy.preferredAccountId : null
        })
    }
    return (
        <section className="profile prefs">
            <h3>How should Codex share requests?</h3>
            <div id="strategy" role="radiogroup" aria-label="ChatGPT usage strategy">
                {strategies.map(([value, title, description]) => (
                    <label key={value} className="strategyRow">
                        <input
                            type="radio"
                            name="strategy"
                            value={value}
                            checked={policy.strategy === value}
                            disabled={pool.busy}
                            onChange={() => save({ strategy: value })}
                        />
                        <span>
                            {title}
                            <small>{description}</small>
                        </span>
                    </label>
                ))}
            </div>
            {policy.strategy === 'fill-first' && !!eligible.length && (
                <label className="settingRow">
                    Start with
                    <select
                        aria-label="ChatGPT preferred account"
                        value={eligible.find((a) => a.id === policy.preferredAccountId)?.id || ''}
                        disabled={pool.busy}
                        onChange={(e) => save({ preferredAccountId: e.target.value || null })}
                    >
                        <option value="">First available</option>
                        {eligible.map((a) => (
                            <option value={a.id} key={a.id}>
                                {accountLabel(a)}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            <div className="selectionHeading">
                <h3>Accounts to use</h3>
                {!all && (
                    <button disabled={pool.busy} onClick={() => save({ accountMode: 'all', accountIds: [] })}>
                        Use all enabled
                    </button>
                )}
            </div>
            {accounts.map((a) => (
                <label key={a.id} className="memberRow">
                    <input
                        type="checkbox"
                        aria-label={'Include ' + accountLabel(a)}
                        disabled={pool.busy || !a.enabled || a.state === 'needs-sign-in'}
                        checked={isUsageAccountAllowed(a, policy)}
                        onChange={(e) => include(a.id, e.target.checked)}
                    />
                    <span>{accountLabel(a)}</span>
                    <small>{!a.enabled ? 'Paused' : a.state === 'needs-sign-in' ? 'Reconnect' : accountPlan(a)}</small>
                </label>
            ))}
            {!eligible.length && <p className="caution">No account can receive requests. Enable or select one to continue.</p>}
        </section>
    )
}
function Preferences({ pool, account: a, routing }: { pool: Pool; account: Account; routing: () => void }) {
    const { policy, accounts } = pool.snapshot!,
        primary = accounts.find((o) => o.primary)
    const active = accounts.filter((o) => isUsageAccountAllowed(o, policy)).length
    return (
        <section className="profile prefs">
            <div className="accountMeta">
                <div>
                    <ChatGptAccountIdentity
                        account={a}
                        disabled={pool.busy}
                        onRename={(alias) => pool.update({ action: 'alias', accountId: a.id, alias })}
                    />
                    <small>
                        {accountPlan(a)}
                        {a.primary ? ' · Primary' : ''}
                    </small>
                </div>
            </div>
            <h3>This account</h3>
            <label className="settingRow">
                <span>
                    Allow requests
                    <small>
                        {a.enabled
                            ? 'Turn off to pause this account without signing out.'
                            : 'Paused. No new requests will use this account.'}
                    </small>
                </span>
                <input
                    type="checkbox"
                    role="switch"
                    aria-label={'Enable ' + accountLabel(a)}
                    checked={a.enabled}
                    disabled={pool.busy}
                    onChange={(e) => void pool.update({ action: 'enabled', accountId: a.id, enabled: e.target.checked })}
                />
            </label>
            {!a.primary && (
                <div className="settingRow">
                    <span>
                        Default Codex account<small>{primary ? 'Currently ' + accountLabel(primary) : 'No default set'}</small>
                    </span>
                    <button
                        disabled={pool.busy || a.state === 'needs-sign-in'}
                        onClick={() => void pool.update({ action: 'primary', accountId: a.id })}
                    >
                        Make primary
                    </button>
                </div>
            )}
            <h3>All Codex accounts</h3>
            <button className="settingRow" id="managePool" onClick={routing}>
                <span>
                    How requests are shared
                    <small>
                        {strategies.find((s) => s[0] === policy.strategy)?.[1]} · {active} active
                    </small>
                </span>
                <ChevronRight size={15} />
            </button>
            {a.enabled && a.state !== 'needs-sign-in' && (
                <button
                    className="settingRow"
                    disabled={pool.busy}
                    onClick={() =>
                        saveRoutingPolicy(pool, { accountMode: 'selected', accountIds: [a.id], preferredAccountId: a.id })
                    }
                >
                    Use only this account
                </button>
            )}
        </section>
    )
}
export function AccountDrawer({
    account: a,
    windows,
    pool,
    close,
    rules,
    reconnect,
    reconnecting
}: {
    account: Account
    windows: Report[]
    pool: Pool
    close: () => void
    rules: boolean
    reconnect?: (id: string) => void
    reconnecting?: boolean
}) {
    const [page, go] = useState<'account' | 'settings' | 'rules'>(rules ? 'rules' : 'account')
    const label = accountLabel(a),
        balance = a.usage?.creditBalance
    const title =
        page === 'account' ? (
            <>
                <AccountName account={a} />
                <button id="accountSettings" aria-label="Account settings" onClick={() => go('settings')}>
                    <Settings2 size={15} />
                    <span>Settings</span>
                </button>
            </>
        ) : (
            <>
                {!rules && (
                    <button
                        className="icon"
                        aria-label="Back"
                        id="returnAccount"
                        onClick={() => go(page === 'rules' ? 'settings' : 'account')}
                    >
                        <ArrowLeft size={16} />
                    </button>
                )}
                {page === 'rules' ? 'Codex routing' : 'Account settings'}
            </>
        )
    return (
        <Sheet key={page} close={close} title={title}>
            {pool.error && <p role="alert">{pool.error}</p>}
            {page === 'rules' ? (
                <Routing pool={pool} />
            ) : page === 'settings' ? (
                <Preferences pool={pool} account={a} routing={() => go('rules')} />
            ) : (
                <section className="profile">
                    {a.state === 'needs-sign-in' && (
                        <>
                            <p className="caution">Last known balances. Sign in again to refresh usage.</p>
                            <button
                                className="control"
                                disabled={pool.busy || reconnecting || !reconnect}
                                onClick={() => {
                                    close()
                                    reconnect?.(a.id)
                                }}
                            >
                                Sign in again
                            </button>
                        </>
                    )}
                    <div className="windowList">
                        {windows.map((r) => (
                            <section className="windowLine" key={r.id}>
                                <div className="windowHead">
                                    <div>
                                        <h3>{r.label} limit</h3>
                                        <Balance used={r.used} label={r.label} />
                                    </div>
                                    <div>
                                        {usageWindowResetLabel(r.w)}
                                        <small>{Number.isFinite(r.reset) ? stamp(r.reset) : ''}</small>
                                    </div>
                                </div>
                                <CapacityChart report={r} windows={windows} small />
                            </section>
                        ))}
                    </div>
                    {windows.length ? (
                        <div className="plotLegend">
                            <span>Actual</span>
                            <span>Projected</span>
                        </div>
                    ) : (
                        <p>No usage windows reported.</p>
                    )}
                    <div id="accountFunds">
                        <span className="creditTotal">
                            <Layers size={15} />
                            {typeof balance === 'number' ? (
                                <>
                                    <b>{balance.toLocaleString()}</b> usage credits
                                </>
                            ) : (
                                'Credits not reported'
                            )}
                        </span>
                        <span data-chatgpt-reset-owner={a.id}>
                            <AccountResetCreditsSection
                                compact
                                accountId={a.id}
                                accountLabel={label}
                                remainingCount={a.usage?.availableResetCount ?? null}
                                overview={null}
                                loading={false}
                                onOverviewChange={() => void pool.refresh(true)}
                            />
                        </span>
                    </div>
                </section>
            )}
        </Sheet>
    )
}
