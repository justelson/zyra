import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { changeModelVisibility } from '@/lib/model-visibility'
import { groupAssistantModels } from '../../assistant/assistant-model-groups'
import type { ChatDefaultModelOption } from '../ChatDefaultModelPicker'
import { SettingsButton, SettingsRow, SettingsSection, SettingsSwitch } from '../settings-layout'
import { SettingsExpander } from '../SettingsExpander'
import { SettingsProviderIcon } from '../SettingsProviderIcon'

export function PickerVisibility({ models, hidden, lastPickedModel, titleModel, loading, loadError, onRefresh }: {
    models: readonly ChatDefaultModelOption[]
    hidden: ReadonlySet<string>
    lastPickedModel: string
    titleModel: string
    loading: boolean
    loadError: string | null
    onRefresh: () => void
}) {
    const [open, setOpen] = useState(false)
    const [error, setError] = useState('')
    const [query, setQuery] = useState('')
    const groups = groupAssistantModels(models)
    const visible = models.filter(model => !hidden.has(model.id)).length
    const canFilter = models.length > 8
    const needle = canFilter ? query.trim().toLowerCase() : ''
    const matches = groups.map(group => ({ ...group, models: group.models.filter(({ model }) =>
        `${group.label} ${model.label} ${model.id}`.toLowerCase().includes(needle)) })).filter(group => group.models.length)
    const hasModels = models.length > 0
    const description = hasModels ? 'Choose which models appear on this device.'
        : loading ? 'Loading models…' : 'No models available. Connect a provider or refresh the list.'
    return <SettingsSection title="Model picker" headerAction={
        <SettingsButton variant="ghost" onClick={onRefresh} disabled={loading}>
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />Refresh
        </SettingsButton>
    }>
        <SettingsRow title="Visible models" description={loadError || description}
            info={hasModels && 'Choose another model in the composer or for title refreshes before hiding the one in use. Drafts with a hidden model will ask you to pick another.'}
            control={hasModels && <SettingsButton variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Done' : `Manage (${visible} of ${models.length})`}</SettingsButton>} />
        {hasModels && <SettingsExpander open={open} contentClassName="space-y-3 px-4 pb-4">
            {canFilter && <input type="search" value={query} onChange={event => setQuery(event.target.value)} aria-label="Filter visible models" placeholder="Search models or providers" className="w-full rounded-md border border-[var(--settings-border)] bg-[var(--settings-control)] px-3 py-2 text-xs text-[var(--settings-text)]" />}
            {error && <p role="alert" className="text-xs text-[var(--status-danger)]">{error}</p>}
            {!matches.length && <p className="text-xs text-[var(--settings-text-secondary)]">No models match.</p>}
            {matches.map(group => <div key={group.id} className="space-y-1">
                <h3 className="flex items-center gap-2 py-1 text-xs font-medium text-[var(--settings-text)]"><SettingsProviderIcon provider={group.id} size={14} />{group.label}</h3>
                {group.models.map(({ model }) => {
                    const shown = !hidden.has(model.id)
                    const protectedBy = [model.id === lastPickedModel && 'Last picked', model.id === titleModel && 'Titles'].filter(Boolean).join(' · ')
                    return <div key={model.id} className="flex min-h-8 items-center gap-2 pl-5 text-xs text-[var(--settings-text-secondary)]">
                        <span className="min-w-0 flex-1 truncate" title={model.id}>{model.label}</span>
                        <span>{protectedBy}</span>
                        <SettingsSwitch label={`Show ${model.label} · ${group.label}`} checked={shown} disabled={shown && (!!protectedBy || visible === 1)} onCheckedChange={value => {
                            try { changeModelVisibility(model.id, value); setError('') }
                            catch { setError('Could not save model visibility on this device.') }
                        }} />
                    </div>
                })}
            </div>)}
        </SettingsExpander>}
    </SettingsSection>
}
