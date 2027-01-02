import { useCallback, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, ArrowRight, Check, ChevronRight, RefreshCw, Unplug } from 'lucide-react'
import { SettingsButton, SettingsSection } from '../../pages/settings/settings-layout'
import { accountLabel, accountPlan, accountStates } from '../../pages/settings/providers/chatgpt-account-presentation'
import { accountState, type DirectoryEntry } from '../../pages/settings/providers/provider-directory'
import { useReview } from './context'
import { AccountList } from './AccountList'
import { SetupPanel } from './SetupPanel'
import { ConfirmRemoval, Eligibility, Help, ProviderRow } from './Row'
import { methods, sampleId } from './samples'

function describe(entry: DirectoryEntry) {
    const primary = entry.accounts.find(account => account.primary)
    if (primary) {
        const state = accountState(primary)
        return accountLabel(primary) + ' · ' + (state === 'ready' ? accountPlan(primary) : accountStates[state])
    }
    if (entry.id.startsWith('custom-')) return 'Local endpoint'
    if (entry.id === 'openai') return 'API billing'
    return methods[sampleId(entry.id)].detail
}

function Summary({ entry }: { entry: DirectoryEntry }) {
    if (entry.state === 'unverified' || entry.state === 'needs-sign-in') return <span className="pv-attention">Reconnect</span>
    if (entry.state !== 'ready') return <span className="pv-attention">{accountStates[entry.state]}</span>
    if (entry.accounts.length > 1) {
        const expired = entry.accounts.filter(account => accountState(account) === 'needs-sign-in').length
        return <span className="pv-flex">{entry.accounts.length} accounts
            {!!expired && <AlertCircle aria-label={expired + (expired === 1 ? ' account needs sign-in' : ' accounts need sign-in')} className="pv-attention" size={13} />}
        </span>
    }
    return <>{entry.models.length} {entry.models.length === 1 ? 'model' : 'models'}</>
}

function ManagePanel({ entry, collapse }: { entry: DirectoryEntry; collapse: () => void }) {
    const { sample, edit, directory } = useReview()
    const [removing, setRemoving] = useState(false)
    const [selected, setSelected] = useState('')
    const items = entry.models.filter(model => !sample.hidden.includes(model.id))
    const chosen = items.find(m => m.id === selected) ?? items.find(m => m.id === sample.defaultModel) ?? items[0]
    const isCurrent = chosen && sample.defaultModel === chosen.id
    return <div className="pv-detail-wrap">
        {entry.accounts.length > 0 && <AccountList />}
        {entry.state === 'ready' && <div className="pv-default-picker">
            {chosen ? <>
                <label className="pv-field">Model
                    <select aria-label={'Model for ' + entry.name} value={chosen.id} onChange={event => setSelected(event.target.value)}>
                        {items.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
                    </select>
                </label>
                {isCurrent
                    ? <span className="pv-current"><Check size={14} />Used for new chats</span>
                    : <SettingsButton variant="accent" onClick={() => edit({ type: 'model', id: chosen.id }, 'New chats will use ' + chosen.label)}>Use for new chats</SettingsButton>}
            </> : <Link className="pv-inline-link" to="/settings/providers/models">Choose visible models <ChevronRight size={14} /></Link>}
        </div>}
        {entry.accounts.length === 0 && (removing
            ? <ConfirmRemoval label={entry.name} detail={directory.current?.id === entry.id ? 'Choose a new default next. Your chats will stay here.' : 'Your existing chats will stay here.'}
                onCancel={() => setRemoving(false)} onRemove={() => {
                    edit({ type: 'remove', id: entry.id }, 'Sample connection removed')
                    collapse()
                }} />
            : <div className="pv-footer">
                {entry.state !== 'ready'
                    ? <SettingsButton variant="accent" onClick={() => edit({ type: 'repair', id: entry.id }, 'Sample connection restored')}>Reconnect sample</SettingsButton>
                    : <Link className="pv-inline-link" to={'/settings/providers/models?provider=' + encodeURIComponent(entry.id)}>Manage models <ArrowRight size={13} /></Link>}
                <SettingsButton variant="ghost" className="pv-unplug" onClick={() => setRemoving(true)}><Unplug size={13} />Disconnect</SettingsButton>
            </div>)}
    </div>
}

export function Connections() {
    const { directory, sample, phase, refresh } = useReview()
    const [expanded, setExpanded] = useState('')
    const active = useRef<HTMLDivElement>(null)
    const toggle = (key: string) => {
        setExpanded(previous => previous === key ? '' : key)
    }
    const finish = useCallback((created?: string) => {
        setExpanded(created ?? '')
        if (created) requestAnimationFrame(() => {
            const button = active.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')
            button?.focus({ preventScroll: true })
            button?.scrollIntoView({ block: 'nearest' })
        })
    }, [])
    const hasDefault = Boolean(sample.defaultModel)
    const missing = hasDefault && !directory.selected
    const refreshing = phase === 'refresh'
    return <div ref={active} className="pv-sections">
        {!!directory.entries.length && <SettingsSection title="Connected" headerAction={
            <SettingsButton variant="ghost" aria-label="Refresh connections" disabled={refreshing} onClick={refresh}>
                <RefreshCw size={13} className={refreshing ? 'animate-spin motion-reduce:animate-none' : ''} />{refreshing ? 'Refreshing' : 'Refresh'}
            </SettingsButton>}>
            {missing && <div role="status" className="pv-warning">
                <AlertCircle size={15} /><span>The default model is unavailable. Choose another for new chats.</span>
                {!!directory.usable.length && <Link to="/settings/providers/models">Choose model</Link>}
            </div>}
            {directory.entries.map(entry => <ProviderRow key={entry.id} provider={entry.id} label={entry.name}
                detail={entry.current && directory.selected ? directory.selected.label + ' · ' + describe(entry) : describe(entry)}
                recommended={entry.current && !missing} action={<Summary entry={entry} />}
                open={expanded === entry.id} onToggle={() => toggle(entry.id)}>
                <ManagePanel entry={entry} collapse={finish} />
            </ProviderRow>)}
        </SettingsSection>}
        <SettingsSection title={directory.entries.length ? 'Add a connection' : 'Connect your first provider'}
            titleAction={<Help label="About connection types">Subscriptions, API keys and local apps have separate usage rules. Changing the default only affects new chats.</Help>}>
            {directory.available.map(option => {
                if (option.id === 'anthropic') return <Eligibility key={option.id} />
                const kind = option.id
                const method = methods[kind]
                const key = 'add:' + kind
                return <ProviderRow key={key} provider={kind} label={method.name} add
                    action={kind === 'openai' ? 'API key' : method.detail}
                    open={expanded === key} onToggle={() => toggle(key)}>
                    <SetupPanel kind={kind} close={finish} active={expanded === key} />
                </ProviderRow>
            })}
        </SettingsSection>
    </div>
}
