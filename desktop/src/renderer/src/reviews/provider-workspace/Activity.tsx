import { useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { ChatGptUsageDonut } from '../../pages/settings/providers/ChatGptUsageDonut'
import { accountLabel, accountPlan, accountStates } from '../../pages/settings/providers/chatgpt-account-presentation'
import { accountState } from '../../pages/settings/providers/provider-directory'
import { SettingsButton, SettingsSection, SettingsSwitch } from '../../pages/settings/settings-layout'
import { useReview } from './context'
import { Empty } from './Models'
import { Help, Mark } from './Row'

export function Limits() {
    const { sample, edit } = useReview()
    const [left, setLeft] = useState(true)
    if (!sample.accounts.length) return <Empty message="No connected accounts report subscription limits." />
    return <SettingsSection title="ChatGPT" titleAction={<Help label="About subscription limits">Each account has its own limits. Pausing an account keeps it connected, but leaves it out of new requests.</Help>}
        headerAction={<SettingsButton variant="ghost" onClick={() => setLeft(!left)}><ArrowLeftRight size={13} />{left ? 'Left' : 'Used'}</SettingsButton>}>
        {sample.accounts.map(a => {
            const name = accountLabel(a)
            const state = accountState(a)
            return <div key={a.id} className="pv-limit">
                <span className="pv-copy">
                    <strong>{name}</strong>
                    <span className="pv-detail">{accountPlan(a)} · {a.primary && state === 'ready' ? 'Primary' : accountStates[state]}</span>
                </span>
                {state === 'needs-sign-in' || !a.usage ? <span className="pv-muted">{state === 'needs-sign-in' ? 'Reconnect to refresh' : 'No usage yet'}</span> :
                    <div className="pv-meters">{[a.usage.primary, a.usage.secondary].map((w, i) => {
                        if (!w) return null
                        const value = left ? 100 - w.usedPercent : w.usedPercent
                        const title = i === 0 ? '5 hours' : 'Weekly'
                        return <button key={title} onClick={() => setLeft(!left)} className="pv-meter" title={w.resetAt ? 'Resets ' + new Date(w.resetAt).toLocaleString() : undefined}>
                            <ChatGptUsageDonut percent={value} label={name + ' ' + title + (left ? ' left' : ' used')} />
                            <span><strong>{value}% {left ? 'left' : 'used'}</strong><span className="pv-detail">{title}</span></span>
                        </button>
                    })}</div>}
                <SettingsSwitch label={'Use ' + name} checked={a.enabled} onCheckedChange={enabled => edit({ type: 'account', id: a.id, patch: { enabled } }, enabled ? 'Account enabled' : 'Account paused')} />
            </div>
        })}
    </SettingsSection>
}

// Historical sample totals remain intact when an account is disconnected.
const history = [
    { id: 'openai-codex', name: 'ChatGPT', requests: [62, 71, 48, 120, 116, 73, 85], tokens: 4321 },
    { id: 'opencode-harness', name: 'OpenCode', requests: [21, 54, 38, 26, 48, 41, 16], tokens: 2143 },
    { id: 'custom-studio', name: 'LM Studio', requests: [14, 8, 12, 4, 8, 18, 12], tokens: 1150 }
]
const count = new Intl.NumberFormat('en-US')
export function Usage({ empty }: { empty: boolean }) {
    const [days, setDays] = useState(7)
    const [source, setSource] = useState('')
    if (empty) return <Empty message="There’s no usage history in this sample." />
    const totals = history.filter(item => !source || item.id === source).map(item => {
        const requests = item.requests.slice(-days).reduce((a, b) => a + b, 0)
        return { ...item, requests, tokens: requests * item.tokens }
    })
    const sum = totals.reduce((total, item) => total + item.tokens, 0)
    const qty = totals.reduce((total, item) => total + item.requests, 0)
    return <SettingsSection title="Usage by provider" headerAction={
        <select className="pv-period" value={days} aria-label="Time range" onChange={event => setDays(Number(event.target.value))}>
            <option value={1}>Today</option><option value={7}>Last 7 days</option>
        </select>}>
        <div className="pv-totals"><div>Tokens<strong>{count.format(sum)}</strong></div><div>Requests<strong>{count.format(qty)}</strong></div></div>
        {totals.map(item => <button type="button" className="pv-usage" key={item.id} onClick={() => setSource(source ? '' : item.id)} aria-pressed={source === item.id}>
            <Mark id={item.id} size={17} />
            <span className="pv-copy"><strong>{item.name}</strong><span className="pv-track"><span style={{ width: (item.tokens / sum * 100) + '%' }} /></span></span>
            <span><strong>{count.format(item.tokens)}</strong><span className="pv-detail">{count.format(item.requests)} requests</span></span>
        </button>)}
        {source && <div className="pv-reset"><button className="pv-inline-link" onClick={() => setSource('')}>Show all providers</button></div>}
    </SettingsSection>
}
