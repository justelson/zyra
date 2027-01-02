import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUpRight, Plus, Search, Star, Unplug } from 'lucide-react'
import { SettingsButton, SettingsSwitch } from '../../pages/settings/settings-layout'
import { ChatGptAccountIdentity } from '../../pages/settings/providers/ChatGptAccountIdentity'
import { accountLabel, accountPlan, accountStates } from '../../pages/settings/providers/chatgpt-account-presentation'
import { accountState } from '../../pages/settings/providers/provider-directory'
import { useReview } from './context'
import { ConfirmRemoval, Help } from './Row'

const compactCount = 5

export function AccountList() {
    const { sample, directory, edit } = useReview()
    const [remove, setRemove] = useState('')
    const [search, setSearch] = useState('')
    const [stateFilter, setStateFilter] = useState('')
    const [expanded, setExpanded] = useState(false)
    const list = useRef<HTMLDivElement>(null)
    const query = search.trim().toLowerCase()
    const filtered = sample.accounts.filter(a => (!stateFilter || accountState(a) === stateFilter) &&
        (!query || accountLabel(a).toLowerCase().includes(query)))
    const compact = !expanded && filtered.length > compactCount
    const reset = () => { setStateFilter(''); setSearch(''); setRemove('') }
    const add = () => {
        reset()
        setExpanded(true)
        edit({ type: 'add', kind: 'openai-codex' }, 'Sample account added')
        requestAnimationFrame(() => {
            list.current?.lastElementChild?.scrollIntoView({ block: 'nearest' })
        })
    }
    return <>
        <div className="pv-panel-heading">
            <span>Accounts <Help label="About primary accounts">The primary account supplies voice and reset credits. The default model for new chats is set separately.</Help></span>
            <Link className="pv-inline-link" to="/settings/providers/limits">View limits <ArrowUpRight size={13} /></Link>
        </div>
        {(sample.accounts.length > compactCount || search || stateFilter) && <div className="pv-filter pv-account-filter">
            <label className="pv-search"><Search size={14} />
                <input type="search" aria-label="Find an account" placeholder="Find an account" value={search}
                    onChange={event => { setSearch(event.target.value); setRemove('') }} />
            </label>
            <select aria-label="Account status" value={stateFilter} onChange={event => { setStateFilter(event.target.value); setRemove('') }}>
                <option value="">All accounts</option>
                {Object.entries(accountStates).map(([state, label]) => <option key={state} value={state}>
                    {state === 'needs-sign-in' ? 'Needs sign-in' : label} ({sample.accounts.filter(a => accountState(a) === state).length})
                </option>)}
            </select>
        </div>}
        <div ref={list} className="pv-accounts">
            {!filtered.length && <div className="pv-empty" role="status">No accounts match. <button className="pv-inline-link" onClick={reset}>Clear filters</button></div>}
            {(compact ? filtered.slice(0, compactCount) : filtered).map(account => {
                const name = accountLabel(account)
                const state = accountState(account)
                const isReady = state === 'ready'
                const lastDefault = sample.accounts.length === 1 && directory.current?.id === 'openai-codex'
                if (remove === account.id) return <ConfirmRemoval key={account.id} label={name}
                    detail={lastDefault ? 'New chats will need another model. Existing chats stay here.' : 'Existing chats stay here. Other accounts are unchanged.'}
                    onCancel={() => setRemove('')} onRemove={() => {
                        edit({ type: 'forget', id: account.id }, 'Sample account disconnected')
                        setRemove('')
                    }} />
                return <div key={account.id} className="pv-account">
                    <button className={'pv-icon pv-primary' + (account.primary ? ' is-primary' : '')}
                        title={account.primary ? 'Primary account' : 'Make primary'}
                        aria-label={account.primary ? name + ' is primary' : 'Make ' + name + ' primary'}
                        disabled={!isReady || account.primary}
                        onClick={() => edit({ type: 'primary', id: account.id }, 'Primary account changed')}>
                        <Star size={14} fill={account.primary ? 'currentColor' : 'none'} />
                    </button>
                    <div className="pv-copy">
                        <ChatGptAccountIdentity account={account} onRename={async alias => {
                            if (sample.accounts.some(other => other.id !== account.id && accountLabel(other).toLowerCase() === alias.toLowerCase())) return false
                            edit({ type: 'account', id: account.id, patch: { alias } }, 'Account renamed')
                            return true
                        }} />
                        <span className="pv-detail">{accountPlan(account)}{account.primary ? ' · Primary' : ''}{!isReady && state !== 'needs-sign-in' ? ' · ' + accountStates[state] : ''}</span>
                    </div>
                    <div className="pv-flex">
                        {state === 'needs-sign-in'
                            ? <SettingsButton variant="accent" onClick={() => edit({ type: 'account', id: account.id, patch: { state: 'ready' } }, 'Sample account reconnected')}>Reconnect</SettingsButton>
                            : <SettingsSwitch label={'Use ' + name} checked={account.enabled} onCheckedChange={enabled => edit({ type: 'account', id: account.id, patch: { enabled } }, enabled ? 'Account enabled' : 'Account paused')} />}
                        <button type="button" className="pv-icon pv-unplug" title="Disconnect account" aria-label={'Disconnect ' + name} onClick={() => setRemove(account.id)}>
                            <Unplug size={14} />
                        </button>
                    </div>
                </div>
            })}
        </div>
        <div className="pv-account-footer">
            <SettingsButton variant="ghost" onClick={add}><Plus size={14} />Add sample account</SettingsButton>
            {filtered.length > compactCount && <SettingsButton variant="ghost" onClick={() => {
                setExpanded(compact)
                setRemove('')
                if (compact) {
                    requestAnimationFrame(() => {
                        const firstNewAccount = list.current?.children[compactCount]
                        firstNewAccount?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
                        firstNewAccount?.scrollIntoView({ block: 'nearest' })
                    })
                } else {
                    list.current?.scrollIntoView({ block: 'start' })
                }
            }}>{compact ? 'Show all ' + filtered.length : 'Show fewer'}</SettingsButton>}
        </div>
    </>
}
