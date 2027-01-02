import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, RefreshCw } from 'lucide-react'
import { describeMemoryJob } from './memory-job-status'
import type { ZyraMemoryOverview, ZyraMemoryJobStatus } from '@shared/contracts/memory-contracts'
import { ModelCompactionSettings } from './ModelCompactionSettings'
import { useSettings } from '@/lib/settings'
import type { AssistantModelInfo } from '@shared/assistant/contracts'
import { MemoryPolicySettings } from './MemoryPolicySettings'
import { DeleteSavedMemory } from './DeleteSavedMemory'
import { SavedMemoryNotes } from './SavedMemoryNotes'
import { memorySummarySections } from './memory-summary'
import { loadSettingsModels, subscribeSettingsModels } from './settings-model-catalog-cache'
import { SettingsPageLink } from './SettingsPageTabs'
import { ChatDefaultModelPicker, supportsBackgroundModel } from './ChatDefaultModelPicker'
import { SettingsInfoTooltip } from './SettingsInfoTooltip'
import { SettingsKeyValueList } from './SettingsKeyValueList'
import {
    SettingsButton,
    SettingsNotice,
    SettingsPageContainer,
    SettingsRow,
    SettingsSection,
    SettingsSelect,
    SettingsSwitch
} from './settings-layout'
import { createSettingsRowTargetId } from './settings-search'

type LoadState =
    | { status: 'loading'; overview: ZyraMemoryOverview | null; error: null }
    | { status: 'ready'; overview: ZyraMemoryOverview; error: null }
    | { status: 'error'; overview: ZyraMemoryOverview | null; error: string }

export type MemorySettingsView = 'overview' | 'inspect'

export default function MemorySettings({ view = 'overview' }: { view?: MemorySettingsView }) {
    // Never carry a snapshot of deleted content between inspector visits.
    const [state, setState] = useState<LoadState>({ status: 'loading', overview: null, error: null })
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const [copiedValue, setCopiedValue] = useState<string | null>(null)
    const requestIdRef = useRef(0)
    const copiedTimerRef = useRef<number | null>(null)

    const load = useCallback(async (afterDelete = false) => {
        const requestId = ++requestIdRef.current
        if (afterDelete) { setSelectedId(null); setCopiedValue(null) }
        setState((current) => ({ status: 'loading', overview: afterDelete ? null : current.overview, error: null }))
        try {
            const result = await window.devscope.memory.getOverview()
            if (requestId !== requestIdRef.current) return
            if (!result.success) {
                setState((current) => ({ status: 'error', overview: current.overview, error: result.error }))
                return
            }
            setState({ status: 'ready', overview: result.overview, error: null })
            setSelectedId(current => result.overview.memoryLayers.some(layer => layer.id === current) ? current : result.overview.memoryLayers[0]?.id ?? null)
        } catch (error) {
            if (requestId !== requestIdRef.current) return
            setState((current) => ({
                status: 'error',
                overview: current.overview,
                error: error instanceof Error ? error.message : 'Could not load local memory.'
            }))
        }
    }, [])

    useEffect(() => {
        // The overview only needs job metadata. Raw memory layers are opened on demand.
        if (view === 'inspect') void load()
        else setState({ status: 'loading', overview: null, error: null })
        return () => {
            requestIdRef.current += 1
            if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
        }
    }, [load, view])

    const copyValue = useCallback(async (value: string) => {
        try {
            const result = await window.devscope.copyToClipboard(value)
            if (result?.success === false) throw new Error(result.error || 'Could not copy this value.')
            setCopiedValue(value)
            if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
            copiedTimerRef.current = window.setTimeout(() => {
                copiedTimerRef.current = null
                setCopiedValue((current) => current === value ? null : current)
            }, 1400)
        } catch (error) {
            setState((current) => ({
                status: 'error',
                overview: current.overview,
                error: error instanceof Error ? error.message : 'Could not copy this value.'
            }))
        }
    }, [])

    return (
        <SettingsPageContainer title={view === 'inspect' ? 'Saved memory' : 'Context & memory'} navigation={<></>} backTo="/settings/assistant/memory" backLabel="Context & memory" showSettingsBack={view === 'inspect'}>
            {view === 'overview' ? (
                <MemoryOverviewView />
            ) : (
                <MemoryInspectView
                    state={state}
                    selectedId={selectedId}
                    setSelectedId={setSelectedId}
                    load={load}
                    copiedValue={copiedValue}
                    copyValue={copyValue}
                />
            )}
        </SettingsPageContainer>
    )
}

function MemoryOverviewView() {
    const { settings, updateSettings } = useSettings()
    const { job, error: jobError } = useMemoryJobStatus()
    const memoryModel = useMemoryModelPreference()
    const status = describeMemoryJob(settings.assistantMemoryEnabled, job, jobError)

    return (
        <>
            <ModelCompactionSettings />

            <SettingsSection title="Memory" headerAction={<div className="flex items-center gap-1.5 text-[12px] text-[var(--settings-text-secondary)]">
                <span role="status" data-memory-status>{status.label}</span>
                <SettingsInfoTooltip label="Memory update status"><p>{status.detail}</p></SettingsInfoTooltip>
            </div>}>
                <SettingsRow
                    title="Remember useful details"
                    description="Save context from chats and use it in future conversations."
                    control={<SettingsSwitch checked={settings.assistantMemoryEnabled} onCheckedChange={(assistantMemoryEnabled) => updateSettings({ assistantMemoryEnabled })} label="Enable memory" />}
                />
                <SettingsRow
                    title="Processing model"
                    description={memoryModel.error || (memoryModel.unavailablePreference
                        ? 'Your saved model is unavailable. Reconnect it or choose another for memory updates.' : null)}
                    info="Follow chat provider uses the provider’s preferred memory model or the chat model. This also handles consolidation unless you choose a separate model."
                    status={memoryModel.saving ? 'Saving…' : null}
                    control={(
                        <ChatDefaultModelPicker
                            value={memoryModel.preference === 'auto' ? '' : memoryModel.preference ?? ''}
                            models={memoryModel.models}
                            onValueChange={(value) => void memoryModel.save(value || 'auto')}
                            ariaLabel="Memory processing model"
                            emptyChoice={memoryModel.preference === null ? undefined : {
                                label: 'Follow chat provider',
                                hint: 'Use Zyra’s preferred model for that provider. If unavailable, use the chat model.'
                            }}
                            placeholder="Preference unavailable"
                            missingHint={memoryModel.catalogError ? 'Saved model · Could not check availability' : undefined}
                            loading={memoryModel.loading}
                            saving={memoryModel.saving}
                            disabled={!settings.assistantMemoryEnabled || memoryModel.preference === null}
                        />
                    )}
                />
                {typeof window.devscope.memory.getPolicy === 'function' && <MemoryPolicySettings enabled={settings.assistantMemoryEnabled}
                    models={memoryModel.models} catalogLoading={memoryModel.catalogLoading} catalogError={memoryModel.catalogError} />}
                <SettingsPageLink to="/settings/assistant/memory/inspect" title="Inspect saved memory" description={typeof window.devscope.memory.clearSavedMemory === 'function' ? 'Review saved details, inspect files or delete memory.' : 'Read saved context and copy its file locations.'} />
            </SettingsSection>
        </>
    )
}

function useMemoryModelPreference() {
    const [preference, setPreference] = useState<string | null>(null)
    const [models, setModels] = useState<AssistantModelInfo[]>([])
    const [loading, setLoading] = useState(true)
    const [catalogLoading, setCatalogLoading] = useState(true)
    const [catalogError, setCatalogError] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        let mounted = true
        void window.devscope.memory.getModelPreference().then((result) => {
            if (!mounted) return
            if (result.success) setPreference(result.preference)
            else setError(result.error || 'Memory model preference could not be loaded.')
            setLoading(false)
        }).catch((loadError) => {
            if (!mounted) return
            setError(loadError instanceof Error ? loadError.message : 'Memory model preference could not be loaded.')
            setLoading(false)
        })
        const receive = (available: AssistantModelInfo[]) => {
            setModels(available)
            setCatalogLoading(false)
            setCatalogError(null)
        }
        // A newer host catalog can arrive before the initial list request finishes.
        let received = false
        const unsubscribeModels = subscribeSettingsModels(next => { received = true; receive(next) })
        void loadSettingsModels().then(next => {
            if (mounted && !received) receive(next)
        }).catch(() => {
            if (!mounted || received) return
            setCatalogLoading(false)
            setCatalogError('Could not load models. You can still follow the chat provider.')
        })
        return () => { mounted = false; unsubscribeModels() }
    }, [])

    const save = useCallback(async (nextPreference: string) => {
        const previous = preference
        setPreference(nextPreference)
        setSaving(true)
        setError(null)
        try {
            const result = await window.devscope.memory.setModelPreference(nextPreference)
            if (!result.success) throw new Error(result.error || 'Memory model preference could not be saved.')
            setPreference(result.preference)
        } catch (saveError) {
            setPreference(previous)
            setError(saveError instanceof Error ? saveError.message : 'Memory model preference could not be saved.')
        } finally {
            setSaving(false)
        }
    }, [preference])

    const selectableModels = useMemo(() => models.filter(supportsBackgroundModel), [models])
    const unavailablePreference = !catalogLoading && preference && preference !== 'auto' && !selectableModels.some(model => model.id === preference)
    return { preference, models: selectableModels, loading: loading || catalogLoading, saving, error: error || catalogError, catalogLoading, catalogError, unavailablePreference, save }
}

function MemoryInspectView({ state, selectedId, setSelectedId, load, copiedValue, copyValue }: {
    state: LoadState
    selectedId: string | null
    setSelectedId: (id: string) => void
    load: (afterDelete?: boolean) => Promise<void>
    copiedValue: string | null
    copyValue: (value: string) => Promise<void>
}) {
    const overview = state.overview
    const [deleted, setDeleted] = useState(false)
    const sections = useMemo(() => memorySummarySections(overview?.memoryLayers.find(layer => layer.id === 'memory_summary')?.content ?? ''), [overview])
    const selectedLayer = useMemo(
        () => overview?.memoryLayers.find((layer) => layer.id === selectedId) || overview?.memoryLayers[0] || null,
        [overview, selectedId]
    )

    return (
        <>
            <SettingsSection title="Summary" headerAction={<div className="flex items-center gap-1">
                <SettingsButton variant="ghost" className="!text-[var(--settings-text-secondary)]" aria-label="Refresh saved memory" onClick={() => { setDeleted(false); void load() }} disabled={state.status === 'loading'}>
                    <RefreshCw size={13} className={state.status === 'loading' ? 'animate-spin' : ''} /><span className="hidden sm:inline">Refresh</span>
                </SettingsButton>
                {typeof window.devscope.memory.clearSavedMemory === 'function' && <DeleteSavedMemory disabled={state.status === 'loading'} onDeleted={() => { setDeleted(true); void load(true) }} />}
            </div>}>
                {deleted && <p role="status" className="px-4 py-3 text-[13px]">Saved memory deleted. Your chats are unchanged.</p>}
                {state.status === 'error' && <p role="alert" className="px-4 py-3 text-xs text-[color:color-mix(in_srgb,var(--status-danger)_65%,var(--settings-text))]">{state.error}</p>}
                {sections.length ? sections.map(({ title, items }) => <div key={title} className="px-4 py-3">
                    <h3 className="text-[13px] font-medium">{title}</h3>
                    <ul className="mt-1 list-disc space-y-1 pl-4 text-[13px] leading-5 text-[var(--settings-text-secondary)] [overflow-wrap:anywhere]">
                        {items.map(({ text, folder }, index) => <li key={index}>{text}
                            {folder && <span className="block text-[11px]" aria-label={`Project folder: ${folder}`}>{folder}</span>}
                        </li>)}
                    </ul>
                </div>) : !deleted && state.status !== 'error' && <p className="px-4 py-3 text-[13px] text-[var(--settings-text-secondary)]">
                    {state.status === 'loading' ? 'Loading saved memory…' : overview?.memoryLayers.length ? 'No summary by topic yet. You can read the files below.' : 'No memory summary yet.'}
                </p>}
            </SettingsSection>

            {state.status === 'ready' && typeof window.devscope.memory.listSavedNotes === 'function' && <SavedMemoryNotes onChange={() => setDeleted(false)} />}

            <SettingsSection title="Layers">
                {overview?.memoryLayers.length && selectedLayer ? (
                    <>
                        <SettingsRow
                            title="Memory layer"
                            description="Choose a file to read its saved context."
                            status={formatBytes(selectedLayer.size)}
                            info={<div className="space-y-2"><p>{selectedLayer.summary || 'No stable summary yet.'}</p><p>Updated {new Date(selectedLayer.updatedAt).toLocaleString()}</p><code className="block break-all text-[11px]">{selectedLayer.filePath}</code></div>}
                            control={<div className="flex items-center gap-1"><SettingsSelect value={selectedLayer.id} onChange={(event) => setSelectedId(event.target.value)} aria-label="Memory layer">{overview.memoryLayers.map((layer) => <option key={layer.id} value={layer.id}>{layer.title}</option>)}</SettingsSelect><MemoryCopyButton value={selectedLayer.filePath} label={`${selectedLayer.title} path`} copiedValue={copiedValue} onCopy={copyValue} /></div>}
                        />
                        <pre
                            data-settings-search-target={createSettingsRowTargetId('Layers', 'File content')}
                            tabIndex={0}
                            aria-label={`${selectedLayer.title} content`}
                            className="max-h-[400px] overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] border-t border-[var(--settings-row-divider)] p-4 font-mono text-[12px] leading-5 text-[var(--settings-text-secondary)] [scrollbar-gutter:stable]"
                        >{selectedLayer.content || 'This memory layer is empty.'}</pre>
                    </>
                ) : <SettingsNotice>{state.status === 'loading' ? 'Loading memory layers…' : state.status === 'error' ? 'Memory layers could not be loaded.' : 'No memory layers were found.'}</SettingsNotice>}
            </SettingsSection>

            <SettingsSection title="Locations">
                {overview ? <SettingsKeyValueList label="Memory locations" items={[
                    ['root', 'Zyra data', overview.rootPath],
                    ['memory', 'Memory files', overview.memoryDirectory],
                    ['sessions', 'Chat records', overview.sessionsDirectory],
                    ['cli', 'CLI entry', overview.cliPath]
                ].map(([id, label, value]) => ({ id, label, value: <div className="flex min-w-0 items-center justify-end gap-2"><code className="min-w-0 truncate text-[11px]" title={value}>{value}</code><MemoryCopyButton value={value} label={`${label} path`} copiedValue={copiedValue} onCopy={copyValue} /></div> }))} /> : <SettingsNotice>{state.status === 'loading' ? 'Loading locations…' : 'Locations are unavailable.'}</SettingsNotice>}
            </SettingsSection>

            <SettingsSection title="Recommended prompts">
                {overview?.recommendedPrompts.length ? overview.recommendedPrompts.map((prompt) => (
                    <SettingsRow key={prompt} title={<span className="block truncate" title={prompt}>{prompt}</span>} description="Copy this suggestion into a chat." control={<MemoryCopyButton value={prompt} label="suggested prompt" copiedValue={copiedValue} onCopy={copyValue} />} />
                )) : <SettingsNotice>{state.status === 'loading' ? 'Loading suggestions…' : 'No recommended prompts are available.'}</SettingsNotice>}
            </SettingsSection>
        </>
    )
}

function useMemoryJobStatus(): { job: ZyraMemoryJobStatus | null; error: string | null } {
    const [job, setJob] = useState<ZyraMemoryJobStatus | null>(null)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        let mounted = true
        let pending = false
        const read = async () => {
            if (pending || document.hidden) return
            pending = true
            try {
                const result = await window.devscope.memory.getJobStatus()
                if (mounted) {
                    if (result.success) { setJob(result.status); setError(null) }
                    else setError(result.error || 'Could not check memory updates.')
                }
            } catch {
                if (mounted) setError('Could not check memory updates; retrying automatically.')
            } finally {
                pending = false
            }
        }
        void read()
        const timer = window.setInterval(() => void read(), 5000)
        document.addEventListener('visibilitychange', read)
        return () => {
            mounted = false
            window.clearInterval(timer)
            document.removeEventListener('visibilitychange', read)
        }
    }, [])

    return { job, error }
}

function MemoryCopyButton({ value, label, copiedValue, onCopy }: {
    value: string
    label: string
    copiedValue: string | null
    onCopy: (value: string) => Promise<void>
}) {
    const copied = copiedValue === value
    return (
        <SettingsButton
            variant="ghost"
            onClick={() => void onCopy(value)}
            aria-label={copied ? `Copied ${label}` : `Copy ${label}`}
            title={copied ? `Copied ${label}` : `Copy ${label}`}
            className="size-8 px-0"
        >
            {copied ? <Check size={13} /> : <Copy size={13} />}
        </SettingsButton>
    )
}

function formatBytes(value: number): string {
    if (value < 1024) return `${value} B`
    if (value < 1024 * 1024) return `${Math.round(value / 102.4) / 10} KB`
    return `${Math.round(value / 1024 / 102.4) / 10} MB`
}
