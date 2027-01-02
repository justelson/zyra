import { useEffect, useState } from 'react'
import type { AssistantModelInfo } from '@shared/assistant/contracts'
import type { ZyraMemoryPolicy } from '@shared/contracts/memory-contracts'
import { ChatDefaultModelPicker } from './ChatDefaultModelPicker'
import { SettingsDetails } from './SettingsDetails'
import { SettingsButton, SettingsInput, SettingsRow, SettingsSwitch } from './settings-layout'

type PolicyKey = keyof ZyraMemoryPolicy

export function MemoryPolicySettings({ enabled, models, catalogLoading, catalogError }: {
    enabled: boolean
    models: AssistantModelInfo[]
    catalogLoading: boolean
    catalogError: string | null
}) {
    const [policy, setPolicy] = useState<ZyraMemoryPolicy | null>(null)
    const [saving, setSaving] = useState<PolicyKey | null>(null)
    const [error, setError] = useState<{ key?: PolicyKey; message: string } | null>(null)
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
        let current = true
        async function load() {
            try {
                const result = await window.devscope.memory.getPolicy()
                if (!current) return
                if (result.success) setPolicy(result.policy)
                else setError({ message: result.error })
            } catch {
                if (current) setError({ message: 'Could not load memory settings.' })
            }
        }
        void load()
        return () => { current = false }
    }, [attempt])

    async function save<K extends PolicyKey>(key: K, value: ZyraMemoryPolicy[K]) {
        if (!enabled || !policy || saving || value === policy[key]) return
        setError(null)
        setSaving(key)
        try {
            const result = await window.devscope.memory.setPolicy({ [key]: value })
            if (!result.success) throw new Error(result.error)
            setPolicy(result.policy)
        } catch (cause) {
            setError({ key, message: cause instanceof Error ? cause.message : 'Could not save memory settings.' })
        } finally {
            setSaving(null)
        }
    }

    if (!policy) return <div className="flex items-center justify-between gap-3 px-4 py-3 text-xs text-[var(--settings-text-secondary)]">
        {error ? <><span role="alert">{error.message}</span><SettingsButton onClick={() => { setError(null); setAttempt(attempt + 1) }}>Retry</SettingsButton></>
            : <span role="status">Loading memory settings…</span>}
    </div>

    const failure = (key: PolicyKey) => error?.key === key ? <span role="alert" className="block text-[color:color-mix(in_srgb,var(--status-danger)_65%,var(--settings-text))]">{error.message}</span> : null
    const pinned = policy.consolidationModel !== 'auto'
    const missing = pinned && !catalogLoading && !catalogError && !models.some(model => model.id === policy.consolidationModel)
    return <>
        <SettingsRow title="Learn from tool-assisted chats"
            description={<>Only your own safe messages, never tool results or external content.{failure('allowToolChats')}</>}
            status={saving === 'allowToolChats' ? 'Saving…' : null}
            control={<SettingsSwitch label="Learn from tool-assisted chats" checked={policy.allowToolChats} disabled={!enabled || !!saving}
                onCheckedChange={value => void save('allowToolChats', value)} />} />
        <SettingsRow title="Low quota threshold"
            description={<>Pause automatic updates below this much remaining quota. Set 0% to disable.{failure('minRemainingPercent')}</>}
            info="Only applies when the provider reports how much quota remains."
            status={saving === 'minRemainingPercent' ? 'Saving…' : null}
            control={<QuotaThreshold value={policy.minRemainingPercent} disabled={!enabled} saving={!!saving} onCommit={value => void save('minRemainingPercent', value)} />} />
        <SettingsDetails label="Advanced memory settings">
            <SettingsRow title="Consolidation model"
                description={failure('consolidationModel') || (missing ? 'Your saved model is unavailable. Reconnect it or use the processing model.' : null)}
                info="Combines saved details into a summary. By default, this uses your memory processing model."
                status={saving === 'consolidationModel' ? 'Saving…' : null}
                control={<ChatDefaultModelPicker ariaLabel="Memory consolidation model" models={models}
                    value={pinned ? policy.consolidationModel : ''} onValueChange={value => void save('consolidationModel', value || 'auto')}
                    emptyChoice={{ label: 'Same as processing model', hint: 'Use the model selected for processing memory.' }}
                    missingHint={catalogError ? 'Saved model · Could not check availability' : undefined}
                    loading={catalogLoading} saving={saving === 'consolidationModel'} disabled={!enabled || (!!saving && saving !== 'consolidationModel')} />} />
        </SettingsDetails>
    </>
}

function QuotaThreshold({ value, disabled, saving, onCommit }: { value: number; disabled: boolean; saving: boolean; onCommit: (next: number) => void }) {
    const [draft, setDraft] = useState<string | null>(null)
    const invalid = draft !== null && (!/^\d+$/.test(draft) || Number(draft) > 100)
    function commit() {
        if (draft !== null && !invalid) onCommit(Number(draft))
        setDraft(null)
    }
    return <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2 text-xs text-[var(--settings-text-secondary)]">
            <SettingsInput aria-label="Low quota threshold in percent" type="number" className="max-w-[5rem] tabular-nums" disabled={disabled}
                min={0} max={100} step={1} value={draft ?? value} aria-invalid={invalid} readOnly={saving}
                onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => {
                    if (event.key === 'Escape') { event.stopPropagation(); setDraft(null) }
                    if (event.key === 'Enter') { event.preventDefault(); if (!invalid) commit() }
                }} />
            <span aria-hidden="true">%</span>
        </div>
        {invalid && <span role="alert" className="text-xs text-[color:color-mix(in_srgb,var(--status-danger)_65%,var(--settings-text))]">Enter a whole number from 0 to 100.</span>}
    </div>
}
