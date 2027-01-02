import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Check, ChevronRight, Search, X } from 'lucide-react'
import { SettingsSection, SettingsSwitch } from '../../pages/settings/settings-layout'
import { Help, Mark } from './Row'
import { useReview } from './context'

export function Empty({ message }: { message: string }) {
    return <div className="pv-empty">
        <p>{message}</p><Link className="pv-inline-link" to="/settings/providers">View connections <ChevronRight size={14} /></Link>
    </div>
}

export function DefaultModels() {
    const { sample, directory, edit } = useReview()
    const list = directory.usable.filter(model => !sample.hidden.includes(model.id))
    if (!list.length) return <Empty message="Connect a provider with an available model first." />
    const titleUnavailable = sample.titleModel && !list.some(model => model.id === sample.titleModel)
    return <SettingsSection title="Defaults">
        {(['model', 'title'] as const).map(type => <label className="pv-setting" key={type}>
            <span>{type === 'model' ? 'New chats' : 'Chat titles'}</span>
            <select aria-label={type === 'model' ? 'New chats' : 'Chat titles'}
                value={type === 'model' ? directory.selected?.id ?? '' : titleUnavailable ? 'missing' : sample.titleModel}
                onChange={event => edit({ type, id: event.target.value }, type === 'model' ? 'New chat model updated' : 'Title model updated')}>
                {type === 'title' && <option value="">Same as chat</option>}
                {type === 'model' && !directory.selected && <option value="" disabled>Choose a model</option>}
                {type === 'title' && titleUnavailable && <option value="missing" disabled>Unavailable</option>}
                {directory.entries.filter(entry => entry.state === 'ready').map(entry =>
                    <optgroup key={entry.id} label={entry.name}>
                        {entry.models.filter(m => !sample.hidden.includes(m.id)).map(model =>
                            <option key={model.id} value={model.id}>{model.label} · {entry.name}</option>)}
                    </optgroup>)}
            </select>
        </label>)}
    </SettingsSection>
}

export function Models() {
    const [params, setParams] = useSearchParams()
    const provider = params.get('provider') ?? ''
    const [query, setQuery] = useState('')
    const { directory, sample, edit } = useReview()
    const matches = directory.entries.filter(entry => entry.state === 'ready' && (!provider || entry.id === provider))
        .map(entry => ({ ...entry, models: entry.models.filter(m => (entry.name + ' ' + m.label).toLowerCase().includes(query.trim().toLowerCase())) }))
        .filter(entry => entry.models.length)
    return <div className="pv-sections">
        <DefaultModels />
        {!!directory.usable.length && <SettingsSection title="Show in the model picker" titleAction={<Help label="About model visibility">Hiding a model keeps existing chats intact. Change the default before hiding a model used for new chats or titles.</Help>}>
            <div className="pv-filter">
                <label className="pv-search"><Search size={14} /><input type="search" aria-label="Filter models" placeholder="Filter models" value={query} onChange={e => setQuery(e.target.value)} /></label>
                {provider && <button className="pv-inline-link" onClick={() => setParams({})}>{directory.entries.find(e => e.id === provider)?.name ?? 'All providers'} <X size={12} /></button>}
            </div>
            {matches.length ? matches.flatMap(entry => entry.models.map(model => {
                const current = model.id === sample.defaultModel
                return <div key={model.id} className="pv-setting">
                    <button type="button" className="pv-model-item" onClick={() => edit({ type: 'model', id: model.id }, 'New chats will use ' + model.label)}
                        disabled={sample.hidden.includes(model.id) || current} aria-label={'Use ' + model.label + ' from ' + entry.name + ' for new chats'}>
                        <Mark id={entry.id} size={17} />
                        <span className="pv-copy"><strong>{model.label}</strong><span className="pv-detail">{entry.name}</span></span>
                        {current && <Check className="pv-checked" size={15} />}
                    </button>
                    <SettingsSwitch label={'Show ' + model.label + ' from ' + entry.name} checked={!sample.hidden.includes(model.id)}
                        disabled={current || model.id === sample.titleModel} onCheckedChange={() => edit({ type: 'visibility', id: model.id })} />
                </div>
            })) : <div className="pv-empty">No matching models. <button className="pv-inline-link" onClick={() => { setQuery(''); setParams({}) }}>Clear filters</button></div>}
        </SettingsSection>}
    </div>
}
