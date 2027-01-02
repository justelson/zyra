import { useEffect, useMemo, useState } from 'react'
import type { AssistantModelInfo } from '@shared/assistant/contracts'
import { getModelCompactionPresets, resolveModelCompactionPolicy } from '@shared/assistant/runtime-policy'
import { useSettings } from '@/lib/settings'
import { ChatDefaultModelPicker, settingsModelGroups } from './ChatDefaultModelPicker'
import { loadSettingsModels, subscribeSettingsModels } from './settings-model-catalog-cache'
import { SettingsButton, SettingsNotice, SettingsRow, SettingsSection, SettingsSelect } from './settings-layout'

const tokensLabel = (tokens: number) => tokens.toLocaleString() + ' tokens'
const shortTokens = (tokens: number) => tokens >= 1_000 && tokens % 1_000 === 0 ? `${(tokens / 1_000).toLocaleString()}K` : tokens.toLocaleString()
type PricingTier = { inputTokensAbove: number; short: Record<string, number | null>; long: Record<string, number | null> | null }
export function compactionPricingLabel(tokens: number, tier?: PricingTier): string {
    if (!tier?.long || tokens <= tier.inputTokensAbove) return ''
    const labels = [['input', 'Input'], ['cacheRead', 'Cached input'], ['output', 'Output']] as const
    const changes = labels.flatMap(([key, label]) => {
        const short = tier.short[key], long = tier.long?.[key]
        return short != null && short > 0 && long != null && long !== short ? [`${label} ${Number((long / short).toFixed(2))}×`] : []
    })
    return changes.length ? ` · ${changes.join(', ')} API-equivalent` : ''
}

export function ModelCompactionSettings() {
    const { settings, updateSettings } = useSettings()
    const overrides = settings.assistantModelCompactionOverrides
    const [models, setModels] = useState<AssistantModelInfo[]>([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    useEffect(() => {
        let mounted = true
        let received = false
        const unsubscribe = subscribeSettingsModels(next => { received = true; setModels(next); setLoading(false); setError(null) })
        void loadSettingsModels().then(value => { if (mounted && !received) { setModels(value); setLoading(false) } }).catch(() => {
            if (mounted && !received) { setError('Connected models could not be loaded. Saved overrides are preserved.'); setLoading(false) }
        })
        return () => { mounted = false; unsubscribe() }
    }, [])
    const save = async (next: Record<string, number>) => {
        setError(null)
        try { await updateSettings({ assistantModelCompactionOverrides: next }) }
        catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save compaction settings.') }
    }
    const remove = (id: string) => { const next = { ...overrides }; delete next[id]; void save(next) }
    const add = (id: string) => {
        const model = models.find(entry => entry.id === id)
        if (!model) return
        const policy = resolveModelCompactionPolicy(model)
        if (policy.thresholdTokens != null && policy.maxThresholdTokens != null) void save({ ...overrides, [id]: policy.thresholdTokens })
    }
    const available = useMemo(() => models.filter(model => !Object.hasOwn(overrides, model.id) && resolveModelCompactionPolicy(model).maxThresholdTokens != null), [models, overrides])
    const overrideLabels = useMemo(() => {
        const labels = new Map<string, string>()
        if (!Object.keys(overrides).length) return labels
        for (const group of settingsModelGroups(models)) {
            for (const choice of group.choices) {
                if (!Object.hasOwn(overrides, choice.id)) continue
                const ambiguous = models.some(model => model.id !== choice.id && model.label === choice.label)
                labels.set(choice.id, ambiguous ? `${choice.label} · ${group.label}` : choice.label)
            }
        }
        return labels
    }, [models, overrides])
    return <SettingsSection title="Context" searchSection="Reasoning and context">
        <SettingsRow title="Auto-compaction" description={null}
            status={Object.keys(overrides).length ? `${Object.keys(overrides).length} customized` : 'Use provider defaults'} statusTone="info"
            info="This limit sets when Zyra summarizes older messages. It does not enable a larger context window. Models without a provider recommendation keep safe headroom. API-equivalent pricing is an estimate, not subscription quota usage. Legacy global limits remain saved but do not override per-model limits."
            control={<ChatDefaultModelPicker value="" models={available} onValueChange={add} ariaLabel="Customize models"
                placeholder={available.length ? 'Add a model limit' : 'No models to add'} loading={loading} />} />
        {error ? <SettingsNotice tone="error">{error}</SettingsNotice> : null}
        {!loading && !models.length && !error ? <SettingsNotice>No connected models are available. Provider defaults remain active.</SettingsNotice> : null}
        {Object.entries(overrides).map(([id, value]) => {
            const model = models.find(entry => entry.id === id)
            const policy = resolveModelCompactionPolicy(model, overrides)
            const options = model ? getModelCompactionPresets(model) : []
            if (model && policy.maxThresholdTokens != null) options.push(Math.min(value, policy.maxThresholdTokens))
            const selected = model && policy.thresholdTokens != null ? policy.thresholdTokens : value
            const tier = model?.pricing?.tiers.standard as PricingTier | undefined
            const defaultLimit = resolveModelCompactionPolicy(model).thresholdTokens
            const pricing = compactionPricingLabel(selected, tier)
            const details = [
                policy.contextWindow != null ? `Context window: ${tokensLabel(policy.contextWindow)}.` : 'Context window unknown.',
                defaultLimit != null ? `Default limit: ${tokensLabel(defaultLimit)}.` : '',
                pricing ? `Pricing${pricing}.` : '',
                model?.metadataSource ? `Source: ${model.metadataSource}.` : ''
            ].filter(Boolean).join(' ')
            const label = overrideLabels.get(id) || id
            return <SettingsRow key={id} title={label} className="[overflow-wrap:anywhere]" description={!model ? 'Unavailable. Saved override is preserved until this model reconnects.'
                : policy.contextWindow == null ? 'Context window unknown; override is not applied.'
                : `${shortTokens(policy.contextWindow)} context${defaultLimit != null ? ` · ${shortTokens(defaultLimit)} default` : ''}`}
                info={details}
                control={<div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
                    <SettingsSelect className="min-w-0" value={String(selected)} title={`${tokensLabel(selected)}${pricing}`} disabled={!model || !options.length} aria-label={`${label} compaction limit`} onChange={event => event.target.value ? void save({ ...overrides, [id]: Number(event.target.value) }) : remove(id)}>
                        <option value="">Use provider defaults</option>
                        {[...new Set(options.length ? options : [value])].sort((a, b) => a - b).map(tokens => <option key={tokens} value={tokens}>{shortTokens(tokens)} tokens</option>)}
                    </SettingsSelect>
                    <SettingsButton variant="ghost" onClick={() => remove(id)} aria-label={`Remove ${label} override`}>Remove</SettingsButton>
                </div>} />
        })}
    </SettingsSection>
}
