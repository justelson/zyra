import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Copy, Download, Expand, GitCompareArrows, Search, WrapText, PanelLeft, Paperclip, X } from 'lucide-react'
import { getVisualizationThreadAliases, useSavedVisualization } from '@/pages/assistant/visualization-context'
import {
    type VisualizationResource,
    type VisualizationRevision,
    type VisualizationUseDetail,
} from '@shared/visualization-resources'
import {
    nextVisualizationVersion,
    revisionLineDiff,
    visualizationDate,
    visualizationEmbed,
    visualizationExport,
} from './visualization-resource-utils'
import { guardVisualization, leaveVisualization } from './visualization-leave'
import './visualization-editor.css'
import { VisualizationSource } from './VisualizationSource'
import { VisualizationVersions } from './VisualizationVersions'
const Editor = lazy(() => import('./VisualizationEditor'))

const HtmlPreview = lazy(() =>
    import('../visualization/VisualizationPreview').then((module) => ({
        default: module.VisualizationPreview,
    })),
)
const MermaidPreview = lazy(() =>
    import('../markdown/MermaidDiagram').then((module) => ({ default: module.MermaidDiagram })),
)
const ScenePreview = lazy(() =>
    import('../scene3d/Scene3DViewer').then((module) => ({ default: module.Scene3DViewer })),
)
const Workspace = lazy(() =>
    import('./VisualizationWorkspace').then((module) => ({ default: module.VisualizationWorkspace })),
)
const tabs = ['Preview', 'Code', 'Versions'] as const
const iconClass =
    'inline-flex size-6 shrink-0 items-center justify-center rounded text-sparkle-text-muted hover:bg-[var(--surface-hover)] hover:text-sparkle-text disabled:opacity-40 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent-primary)]'

export type VisualizationResourceViewProps = {
    resource: VisualizationResource
    initialVersion?: number
    initialTab?: (typeof tabs)[number]
    threadId?: string
    relatedResources?: VisualizationResource[]
    onSaved?: (resource: VisualizationResource) => void
    readOnly?: boolean
    allowExpand?: boolean
    compact?: boolean
    onBrowse?: () => void
    browsing?: boolean
    onClose?: () => void
    onUseVersion?: (detail: VisualizationUseDetail) => void
    onOpenTurn?: (turnId: string) => void
}
export function VisualizationResourceView({
    resource: original,
    onSaved,
    readOnly = false,
    initialVersion,
    initialTab = 'Preview',
    threadId,
    relatedResources,
    allowExpand = true,
    compact = false,
    onBrowse,
    browsing,
    onClose,
    onUseVersion,
    onOpenTurn,
}: VisualizationResourceViewProps) {
    const [saved, setSaved] = useState<VisualizationResource>()
    const resource = saved && saved.id === original.id && saved.latestVersion > original.latestVersion ? saved : original
    const [draft, setDraft] = useState<{ source: string; expected: number; base: number; restore?: boolean }>()
    const [saving, setSaving] = useState(false)
    const [wrap, setWrap] = useState(true)
    const [find, setFind] = useState(0)
    const [pending, setPending] = useState<() => void>()
    const dialog = useRef<HTMLDialogElement>(null)
    const inflight = useRef(false)
    const dirty = !!draft
    useLayoutEffect(() => {
        if (!dirty) return
        const unregister = guardVisualization(leave => {
            if (!inflight.current) setPending(current => current ?? leave)
        })
        const block = (event: BeforeUnloadEvent) => {
            event.preventDefault()
            event.returnValue = true
            if (!inflight.current) setPending(() => () => window.close())
        }
        window.addEventListener('beforeunload', block)
        return () => { unregister(); window.removeEventListener('beforeunload', block) }
    }, [dirty])
    useLayoutEffect(() => {
        if (!pending) return
        if (dirty) dialog.current?.showModal()
        else { setPending(undefined); pending() }
    }, [pending, dirty])
    const [saveError, setSaveError] = useState('')
    const writable = !readOnly && !!threadId && resource.sourceLoaded !== false && typeof window !== 'undefined' && !!window.devscope?.assistant?.reviseVisualization
    const [version, setVersion] = useState(initialVersion ?? resource.latestVersion)
    const [tab, setTab] = useState<(typeof tabs)[number]>(initialTab)
    const [expanded, setExpanded] = useState(false)
    const [compareVersion, setCompareVersion] = useState<number | null>(null)
    const [notice, setNotice] = useState('')
    const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
    const uid = useId()
    const previousResource = useRef({
        id: resource.id,
        initialVersion,
        latestVersion: resource.latestVersion,
    })
    useEffect(() => {
        const previous = previousResource.current
        if (previous.id !== resource.id || previous.initialVersion !== initialVersion) {
            setVersion(initialVersion ?? resource.latestVersion)
            setCompareVersion(null)
            setNotice('')
            setExpanded(false)
        } else if (!dirty && previous.latestVersion !== resource.latestVersion) {
            setVersion((current) =>
                nextVisualizationVersion(
                    current,
                    previous.latestVersion,
                    resource.latestVersion,
                    initialVersion,
                ),
            )
        }
        previousResource.current = { id: resource.id, initialVersion, latestVersion: resource.latestVersion }
    }, [resource.id, initialVersion, resource.latestVersion, dirty])
    useEffect(() => {
        if (!notice) return
        const id = window.setTimeout(() => setNotice(''), 3000)
        return () => window.clearTimeout(id)
    }, [notice])
    const revision = resource.versions.find((item) => item.version === version)
    const comparison = resource.versions.find((item) => item.version === compareVersion)
    const accept = (next: VisualizationResource) => {
        if (next.id === resource.id) {
            setSaved(next); setVersion(next.latestVersion); setCompareVersion(null); setTab('Preview')
        }
        onSaved?.(next)
    }
    const restore = (item: VisualizationRevision) => {
        setDraft({ source:item.source, expected:resource.latestVersion, base:item.version, restore:true })
        setVersion(item.version); setCompareVersion(null); setSaveError(''); setTab('Preview')
    }
    const changeSource = (source: string) => {
        if (!writable || !revision || inflight.current) return
        setSaveError('')
        setDraft(current => source === revision.source ? undefined : {
            source, expected:current?.expected ?? resource.latestVersion, base:revision.version,
        })
    }
    const changeTab = (name: typeof tab) => {
        setFind(0)
        if (name === 'Versions') leaveVisualization(() => setTab(name))
        else setTab(name)
    }
    const canSave = writable && !!draft && !saving && (draft.restore || draft.source !== revision?.source)
    const save = async () => {
        const revise = window.devscope.assistant.reviseVisualization
        if (!revise || !threadId || !draft || !canSave || inflight.current) return
        inflight.current = true
        setSaving(true); setSaveError('')
        try {
            const result = await revise({ threadId, id:resource.id, source:draft.source, baseVersion:draft.base, expectedVersion:draft.expected,
                changeNote:`${draft.restore ? 'Restored' : 'Edited'} v${draft.base}` })
            if (!result.success || !result.resource) throw new Error(!result.success ? result.error : 'Could not save this version.')
            setDraft(undefined); accept(result.resource)
        } catch (error) { setSaveError(error instanceof Error ? error.message : 'Could not save this version.') }
        finally { inflight.current = false; setSaving(false) }
    }
    const alternatives = resource.versions.filter((item) => item.version !== version)
    const diff = useMemo(
        () => (comparison && revision ? revisionLineDiff(comparison.source, revision.source) : []),
        [comparison, revision],
    )
    const useRevision = () => {
        if (!revision || !threadId) return
        const detail: VisualizationUseDetail = {
            threadId,
            id: resource.id,
            version: revision.version,
            title: revision.title,
            kind: resource.kind,
        }
        try {
            if (onUseVersion) onUseVersion(detail)
            else useSavedVisualization(detail)
            onClose?.()
        } catch (error) {
            setNotice(error instanceof Error ? error.message : 'Could not use this version in chat.')
        }
    }
    const copyText = async (text: string, success: string) => {
        try {
            const result = await window.devscope.copyToClipboard(text)
            setNotice(result.success ? success : result.error || 'Could not copy.')
        } catch {
            setNotice('Could not copy.')
        }
    }
    const download = () => {
        const exported = visualizationExport(resource, version)
        const url = URL.createObjectURL(new Blob([exported.source], { type: exported.mime }))
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = exported.filename
        anchor.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
    const tools = tab === 'Code' && <span className="inline-flex items-center gap-0.5" role="toolbar" aria-label="Code actions">
        {!comparison && <>
            <button type="button" title="Find (Ctrl+F)" aria-label="Find in code" className={iconClass} onClick={() => setFind(n => n+1)}><Search size={13}/></button>
            <button type="button" title="Word wrap" aria-label="Word wrap" aria-pressed={wrap} className={`${iconClass} aria-pressed:text-[var(--accent-primary)]`} onClick={() => setWrap(!wrap)}><WrapText size={14}/></button>
        </>}
        {!draft && alternatives.length > 0 && <button type="button" aria-label="Compare versions" title={comparison ? 'Show source without comparison' : 'Compare with another version'} aria-pressed={!!comparison}
            className={`${iconClass} aria-pressed:text-[var(--accent-primary)]`} onClick={() => setCompareVersion(comparison ? null : revision?.parentVersion || alternatives[0]!.version)}><GitCompareArrows size={13}/></button>}
        {comparison && <select aria-label="Compare against version" title="Compare against version" value={compareVersion!} onChange={event => setCompareVersion(Number(event.target.value))} className="h-6 rounded bg-[var(--color-bg)] px-1 text-[10px] text-sparkle-text-secondary">
            {alternatives.map(item => <option key={item.version} value={item.version}>v{item.version}</option>)}
        </select>}
    </span>
    return (
        <section
            className="visualization-detail flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-sparkle-text"
            aria-label="Visualization details"
        >
            <div className="visualization-heading shrink-0">
            <header className="flex items-center gap-1 px-2">
                {compact && <button type="button" className={iconClass} aria-label="Back to Resources" title="Back to Resources" onClick={() => onClose && leaveVisualization(onClose)}><ArrowLeft size={15} /></button>}
                {onBrowse && <button type="button" className={iconClass} aria-label="Browse visualizations" title="Browse visualizations" aria-expanded={browsing} onClick={onBrowse}><PanelLeft size={15} /></button>}
                <h2
                    id={`${uid}-title`}
                    className="min-w-0 truncate text-xs font-medium"
                    title={revision?.title || resource.title}
                >
                    {revision?.title || resource.title}
                </h2>
                {revision && (
                    <time dateTime={revision.createdAt} className="sr-only">
                        {visualizationDate(revision.createdAt)}
                    </time>
                )}
                <select
                    disabled={saving}
                    aria-label="Visualization version"
                    title="Choose saved version"
                    value={version}
                    onChange={(event) => {
                        const next = Number(event.target.value)
                        leaveVisualization(() => { setVersion(next); setCompareVersion(null); setTab(tab) })
                    }}
                    className="h-6 max-w-16 shrink-0 rounded border-0 bg-transparent px-1 text-[11px] text-sparkle-text-secondary outline-none hover:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent-primary)]"
                >
                    {[...resource.versions]
                        .sort((a, b) => b.version - a.version)
                        .map((item) => (
                            <option key={item.version} value={item.version}>
                                v{item.version}
                            </option>
                        ))}
                </select>
                {onClose && !compact && (
                    <button
                        type="button"
                        className={`${iconClass} ml-auto`}
                        aria-label="Close visualization details"
                        title="Close visualization"
                        onClick={() => leaveVisualization(onClose)}
                    >
                        <X size={13} />
                    </button>
                )}
            </header>
            <div className="visualization-tabs flex items-center px-1">
                <div
                    role="tablist"
                    aria-label="Visualization views"
                    className="flex min-w-0 items-center self-stretch"
                >
                    {tabs.map((name, index) => (
                        <button
                            key={name}
                            ref={(element) => {
                                tabRefs.current[index] = element
                            }}
                            type="button"
                            role="tab"
                            id={`${uid}-tab-${name}`}
                            aria-controls={`${uid}-panel`}
                            disabled={saving}
                            aria-selected={tab === name}
                            tabIndex={tab === name ? 0 : -1}
                            className={`self-stretch border-b-2 px-2.5 text-[11px] ${tab === name ? 'border-[var(--accent-primary)] text-sparkle-text' : 'border-transparent text-sparkle-text-muted hover:text-sparkle-text'}`}
                            onClick={() => changeTab(name)}
                            onKeyDown={(event) => {
                                const next =
                                    event.key === 'ArrowRight'
                                        ? (index + 1) % tabs.length
                                        : event.key === 'ArrowLeft'
                                          ? (index + tabs.length - 1) % tabs.length
                                          : event.key === 'Home'
                                            ? 0
                                            : event.key === 'End'
                                              ? tabs.length - 1
                                              : -1
                                if (next >= 0) {
                                    event.preventDefault()
                                    changeTab(tabs[next]!)
                                    tabRefs.current[next]?.focus()
                                }
                            }}
                        >
                            {name}
                        </button>
                    ))}
                </div>
                {allowExpand && <div className="w-6 shrink-0">
                    {!draft && (
                        <button
                            type="button"
                            aria-label="Expand visualization"
                            title="Open visualization workspace"
                            className={iconClass}
                            onClick={() => setExpanded(true)}
                        >
                            <Expand size={12} />
                        </button>
                    )}
                </div>}
            </div>
            </div>
            <div
                role="tabpanel"
                id={`${uid}-panel`}
                aria-labelledby={`${uid}-tab-${tab}`}
                tabIndex={0}
                className="custom-scrollbar flex min-h-0 min-w-0 flex-1 flex-col overflow-auto"
            >
                {!revision ? (
                    <p role="alert" className="p-3">
                        This version is unavailable.
                    </p>
                ) : tab === 'Preview' ? (
                    (!expanded || !allowExpand) && <ResourcePreview resource={resource} revision={draft ? { ...revision, source:draft.source } : revision} />
                ) : tab === 'Code' ? (
                    comparison ? (
                        <pre
                            aria-label={`Changes from v${comparison.version} to v${version}`}
                            className="min-h-full min-w-full p-3 font-mono text-xs leading-5"
                        >
                            {diff.map((line, index) => (
                                <div
                                    key={index}
                                    className={
                                        line.kind === 'added'
                                            ? 'bg-emerald-500/10'
                                            : line.kind === 'removed'
                                              ? 'bg-red-500/10'
                                              : 'text-sparkle-text-muted'
                                    }
                                    style={{
                                        color:
                                            line.kind === 'added'
                                                ? 'color-mix(in srgb, var(--color-text) 70%, #22b5aa)'
                                                : line.kind === 'removed'
                                                  ? 'color-mix(in srgb, var(--color-text) 70%, #e45b6d)'
                                                  : undefined,
                                    }}
                                >
                                    <span className="mr-3 inline-block w-14 select-none text-right opacity-50">
                                        {line.oldLine || ''} {line.newLine || ''}
                                    </span>
                                    {line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}
                                    {line.text || ' '}
                                </div>
                            ))}
                        </pre>
                    ) : (
                        <Suspense fallback={<VisualizationSource source={draft?.source ?? revision.source} />}>
                            <Editor key={version} kind={resource.kind} value={draft?.source ?? revision.source} readOnly={!writable || saving}
                                wrap={wrap} find={find} onChange={changeSource} onSave={() => void save()} />
                        </Suspense>
                    )
                ) : (
                    <VisualizationVersions resource={resource} version={version}
                        preview={item => <ResourcePreview resource={resource} revision={item} />}
                        open={next => { setVersion(next); setCompareVersion(null); setTab('Preview') }}
                        compare={next => { setCompareVersion(next); setTab('Code') }}
                        restore={writable ? restore : undefined} />
                )}
            </div>
            {pending && dirty && <dialog ref={dialog} aria-labelledby={`${uid}-leave`} onCancel={event => { event.preventDefault(); if (!saving) setPending(undefined) }}
                className="m-auto w-[min(360px,90vw)] rounded-xl border border-[var(--surface-divider)] bg-[var(--color-bg)] p-4 text-sparkle-text shadow-2xl">
                <h3 id={`${uid}-leave`} className="text-sm font-semibold">Save changes before leaving?</h3>
                <p className="my-3 text-xs text-sparkle-text-secondary">Save your changes to {revision?.title} as a new version. Earlier versions will stay intact.</p>
                {saveError && <p role="alert" className="mb-2 break-words text-xs text-[var(--status-danger)]">{saveError}</p>}
                <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
                    <button type="button" disabled={saving} className="rounded-md px-2 py-1.5 hover:bg-[var(--surface-hover)]" onClick={() => setPending(undefined)}>Keep editing</button>
                    <button type="button" disabled={saving} className="rounded-md px-2 py-1.5 hover:bg-[var(--surface-hover)]" onClick={() => setDraft(undefined)}>Discard changes</button>
                    <button type="button" disabled={!canSave} className="rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-[var(--accent-on-primary)]" onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button>
                </div>
            </dialog>}
            {draft ? <footer className="flex min-h-8 shrink-0 flex-wrap items-center justify-end gap-2 border-t border-[var(--surface-divider)] px-2 py-0.5 text-[11px]">
                {saveError && <span role="alert" className="w-full break-words text-[var(--status-danger)]">{saveError}</span>}
                {draft.restore && <span className="mr-auto text-sparkle-text-muted">Restore v{draft.base}</span>}
                {tools}
                <button type="button" className={iconClass} aria-label="Copy code" title="Copy code" onClick={() => void copyText(draft.source, 'Source copied.')}><Copy size={12}/></button>
                <button type="button" disabled={saving} onClick={() => setDraft(undefined)} className="rounded px-2 py-1 hover:bg-[var(--surface-hover)]">Discard</button>
                <button type="button" disabled={!canSave} onClick={() => void save()} className="rounded-md bg-[var(--accent-primary)] px-2 py-1 font-medium text-[var(--accent-on-primary)] disabled:opacity-40">{saving ? 'Saving…' : 'Save as new version'}</button>
            </footer> : <footer className="flex min-h-8 shrink-0 flex-wrap items-center gap-1 border-t border-[var(--surface-divider)] px-2 py-0.5">
                <button
                    type="button"
                    disabled={!revision || !threadId}
                    title={
                        !threadId
                            ? 'Open a chat to use this version'
                            : 'Add this exact version as agent context'
                    }
                    className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium text-[var(--accent-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-40"
                    onClick={useRevision}
                >
                    <Paperclip size={13} />
                    Use in chat
                </button>
                <span className="ml-auto flex items-center gap-0.5">
                    {tools}
                    {onOpenTurn && revision?.origin?.turnId && getVisualizationThreadAliases(threadId).includes(revision.origin.threadId) && (
                        <button
                            type="button"
                            title="Source turn"
                            className="px-1 text-[10px] text-sparkle-text-muted hover:text-sparkle-text"
                            onClick={() => onOpenTurn(revision.origin!.turnId!)}
                        >
                            Source turn
                        </button>
                    )}
                    <button
                        type="button"
                        aria-label={tab === 'Code' ? 'Copy code' : 'Copy embed'}
                        title={tab === 'Code' ? 'Copy code' : 'Copy pinned embed'}
                        disabled={!revision}
                        className={iconClass}
                        onClick={() => revision && (tab === 'Code'
                            ? void copyText(revision.source, 'Source copied.')
                            : void copyText(visualizationEmbed(resource.id, version), `Copied pinned embed for v${version}.`))}
                    >
                        <Copy size={12} />
                    </button>
                    <button
                        type="button"
                        aria-label="Export source"
                        title="Export source"
                        disabled={!revision}
                        className={iconClass}
                        onClick={download}
                    >
                        <Download size={12} />
                    </button>
                </span>
                {notice && (
                    <span
                        role="status"
                        aria-live="polite"
                        className="w-full text-[10px] text-sparkle-text-muted"
                    >
                        {notice}
                    </span>
                )}
            </footer>}
            {allowExpand && expanded && (
                <Suspense fallback={null}>
                    <Workspace
                        resource={resource}
                        initialVersion={version}
                        initialTab={tab}
                        resources={relatedResources}
                        threadId={threadId}
                        readOnly={readOnly}
                        onSaved={accept}
                        onClose={() => setExpanded(false)}
                        onUseVersion={detail => {
                            if (onUseVersion) onUseVersion(detail)
                            else useSavedVisualization(detail)
                            setExpanded(false)
                            onClose?.()
                        }}
                        onOpenTurn={onOpenTurn}
                    />
                </Suspense>
            )}
        </section>
    )
}
function ResourcePreview({
    resource,
    revision,
}: {
    resource: VisualizationResource
    revision: VisualizationRevision
}) {
    if (resource.sourceLoaded === false) return <div role="status" className="grid min-h-64 flex-1 place-items-center text-xs text-sparkle-text-muted">Loading preview…</div>
    return (
        <div className={`flex min-h-0 min-w-0 flex-1 flex-col [&>section]:flex-1 ${resource.kind === 'html' ? 'p-3' : ''}`}>
            <Suspense
                fallback={
                    <div
                        role="status"
                        className="grid min-h-64 flex-1 place-items-center text-xs text-sparkle-text-muted"
                    >
                        Loading preview…
                    </div>
                }
            >
                {resource.kind === 'html' ? (
                    <HtmlPreview
                        streaming={false}
                        hideHeader
                        fill
                        block={{
                            kind: 'visualization',
                            start: 0,
                            title: revision.title,
                            summary: revision.summary,
                            height: revision.height,
                            state: 'complete',
                            html: revision.source,
                        }}
                    />
                ) : resource.kind === 'mermaid' ? (
                    <div className="flex min-h-0 flex-1 flex-col [&>div]:flex-1">
                        <MermaidPreview chart={revision.source} fill hideExpand />
                    </div>
                ) : (
                    <ScenePreview source={revision.source} expanded />
                )}
            </Suspense>
        </div>
    )
}
