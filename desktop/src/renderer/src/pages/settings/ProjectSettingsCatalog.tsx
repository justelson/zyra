import { useMemo, useState } from 'react'
import { Archive, ChevronRight, CircleAlert, Copy, FolderOpen, FolderPlus, Image, MoreVertical, Plus, RotateCcw, X } from 'lucide-react'
import { FileActionsMenu } from '@/components/ui/FileActionsMenu'
import type { AssistantProject, AssistantProjectCatalog, AssistantProjectMigrationCandidate } from '@shared/assistant/contracts'
import { AssistantProjectIcon } from '../assistant/AssistantProjectIcon'
import { getAssistantProjectIconSourcePath } from '../assistant/assistant-project-choices'
import { SettingsActionsMenu } from './SettingsActionsMenu'
import { SettingsListPagination } from './SettingsListPagination'
import { paginateSettingsItems } from './settings-list-page'
import { SettingsButton, SettingsDialog, SettingsInput, SettingsNotice, SettingsSection, SettingsSelect } from './settings-layout'

const catalogActionButtonClass = '!h-8 !w-8 !text-[var(--settings-text-secondary)] hover:!bg-[var(--settings-row-hover)] hover:!text-[var(--settings-text)] focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)] disabled:cursor-not-allowed disabled:opacity-45'

type CatalogProps = {
    catalog: AssistantProjectCatalog
    loading: boolean
    error: string | null
    creating: boolean
    onCreate: () => Promise<void>
    onOpenHome: (project: AssistantProject) => Promise<unknown>
    onAddFolder: (projectId: string, access: 'read-only' | 'read-write') => Promise<unknown>
    onLocateFolder: (project: AssistantProject, folder: AssistantProject['folders'][number]) => Promise<unknown>
    onRemoveFolder: (projectId: string, folderId: string) => Promise<unknown>
    onArchive: (projectId: string, archived: boolean) => Promise<unknown>
    onImport: (candidate: AssistantProjectMigrationCandidate) => Promise<unknown>
    onDismiss: (candidateId: string) => Promise<unknown>
    hasCustomIcon: (project: AssistantProject) => boolean
    onChangeIcon: (project: AssistantProject) => Promise<unknown>
    onRemoveIcon: (project: AssistantProject) => Promise<unknown>
    onConfigureDiscovery: () => void
}

function shortPath(path: string) {
    return path.split(/[\\/]+/).filter(Boolean).slice(-2).join(' / ') || path
}

export function ProjectSettingsCatalog(props: CatalogProps) {
    const [view, setView] = useState<'active' | 'detected' | 'archived'>('active')
    const [query, setQuery] = useState('')
    const [requestedPage, setPage] = useState(0)
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const [actionError, setActionError] = useState<string | null>(null)
    const selected = props.catalog.projects.find(project => project.id === selectedId) || null
    const filtered = useMemo(() => {
        const records: Array<AssistantProject | AssistantProjectMigrationCandidate> = view === 'detected'
            ? props.catalog.candidates.filter(candidate => candidate.status === 'pending')
            : props.catalog.projects.filter(project => Boolean(project.archived) === (view === 'archived'))
        const term = query.trim().toLowerCase()
        return term ? records.filter(record => ('folders' in record
            ? `${record.name} ${record.homePath} ${record.folders.map(folder => folder.path).join(' ')}`
            : `${record.suggestedName} ${record.path}`).toLowerCase().includes(term)) : records
    }, [props.catalog, query, view])
    const [expanded, setExpanded] = useState<string | null>(null)
    const [review, setReview] = useState(false)
    const unavailable = filtered.filter((record): record is AssistantProject => 'folders' in record && record.folders.some(folder => !folder.available))
    const page = paginateSettingsItems(filtered.filter(record => !('folders' in record) || record.folders.every(folder => folder.available)), requestedPage)
    const run = async (action: () => Promise<unknown>) => {
        if (busy) return
        setBusy(true); setActionError(null)
        try { await action() } catch (error) { setActionError(error instanceof Error ? error.message : 'Project action failed.') }
        finally { setBusy(false) }
    }
    const projectRow = (record: AssistantProject) => {
        const missing = record.folders.filter(folder => !folder.available)
        const path = (missing[0] || record.folders[0])?.path
        const open = expanded === record.id
        const toggle = () => setExpanded(open ? null : record.id)
        const viewFolders = record.folders.length ? toggle : () => setSelectedId(record.id)
        return <li key={record.id} className="group min-w-0">
            <div className="flex items-center gap-1 px-1 hover:bg-[var(--settings-row-hover)]">
                <button type="button" onClick={viewFolders}
                    aria-label={`View folders for ${record.name}`} aria-expanded={record.folders.length ? open : undefined}
                    className="grid min-h-[46px] min-w-0 flex-1 grid-cols-[23px_minmax(0,1fr)] items-center gap-x-3 pl-1 pr-2 py-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)] sm:grid-cols-[23px_minmax(0,1fr)_39%]">
                    <span className="row-span-2 sm:row-span-1"><AssistantProjectIcon projectPath={getAssistantProjectIconSourcePath(record)} size={22} /></span>
                    <span className="truncate text-[14px] font-medium text-[var(--settings-text)]" title={record.name}>{record.name}</span>
                    <span className="col-start-2 row-start-2 flex min-w-0 items-center gap-2 text-[12.5px] text-[var(--settings-text-secondary)] sm:col-start-3 sm:row-start-1">
                        <span className="truncate" title={path}>{path ? shortPath(path) : 'Project home'}</span>
                        {record.folders.length > 1 && <span className="shrink-0 text-[11px]">{record.folders.length} folders</span>}
                    </span>
                </button>
                {!record.archived && missing.length > 0 && <button type="button" disabled={busy} onClick={() => missing.length === 1 ? void run(() => props.onLocateFolder(record, missing[0])) : setSelectedId(record.id)} className="shrink-0 rounded-md px-1.5 py-2 text-xs text-[var(--accent-primary)] hover:bg-[var(--settings-row-hover)]">Locate folder</button>}
                <FileActionsMenu title={`Manage ${record.name}`} disabled={busy} density="compact" menuWidth={224} triggerIcon={<MoreVertical size={16} />} buttonClassName={`${catalogActionButtonClass} opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100`} openButtonClassName="!bg-[var(--settings-row-hover)] !text-[var(--settings-text)]" items={[
                    ...(path ? [{ id: 'path', label: open ? 'Hide full path' : 'Show full path', icon: <ChevronRight size={13} />, onSelect: toggle },
                        { id: 'copy', label: record.folders.length > 1 ? 'Copy paths' : 'Copy path', icon: <Copy size={13} />, onSelect: () => run(() => navigator.clipboard.writeText(record.folders.map(folder => folder.path).join('\n'))) }] : []),
                    { id: 'folders', label: 'View folders', icon: <FolderOpen size={13} />, onSelect: () => setSelectedId(record.id) },
                    { id: 'home', label: 'Open project home', icon: <FolderOpen size={13} />, onSelect: () => run(() => props.onOpenHome(record)) },
                    ...(!record.archived ? [
                        { id: 'add', label: 'Add folder', icon: <FolderPlus size={13} />, onSelect: () => run(() => props.onAddFolder(record.id, 'read-write')) },
                        { id: 'add-read-only', label: 'Add read-only folder', icon: <FolderPlus size={13} />, onSelect: () => run(() => props.onAddFolder(record.id, 'read-only')) }
                    ] : []),
                    { id: 'change-icon', label: props.hasCustomIcon(record) ? 'Change custom icon' : 'Set custom icon', icon: <Image size={13} />, separatorBefore: true, onSelect: () => run(() => props.onChangeIcon(record)) },
                    ...(props.hasCustomIcon(record) ? [{ id: 'remove-icon', label: 'Remove custom icon', icon: <X size={13} />, onSelect: () => run(() => props.onRemoveIcon(record)) }] : []),
                    { id: 'archive', label: record.archived ? 'Restore project' : 'Archive project', icon: record.archived ? <RotateCcw size={13} /> : <Archive size={13} />, separatorBefore: true, onSelect: () => run(() => props.onArchive(record.id, !record.archived)) }
                ]} />
                <button type="button" onClick={viewFolders} className={`inline-flex shrink-0 items-center justify-center rounded-md ${catalogActionButtonClass}`}
                    aria-label={`${record.folders.length ? open ? 'Hide paths' : 'Show paths' : 'Open folder details'} for ${record.name}`}
                    aria-expanded={record.folders.length ? open : undefined}>
                    <ChevronRight size={14} aria-hidden="true" className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
                </button>
            </div>
            {open && <div className="select-text space-y-1 pb-3 pl-[43px] pr-2 text-xs text-[var(--settings-text-secondary)] [overflow-wrap:anywhere]">
                {record.folders.map(folder => <div key={folder.folderId}>{folder.path}{!folder.available && ' · Unavailable'}</div>)}
            </div>}
        </li>
    }
    return <>
        <SettingsSection title="Project catalog" hideHeader className="flex min-h-0 flex-1 flex-col [content-visibility:visible]" bodyClassName="flex min-h-0 flex-1 flex-col !rounded-none !border-0 !bg-transparent !shadow-none">
            <div className="flex shrink-0 flex-wrap items-center gap-2 pb-4">
                <SettingsInput value={query} onChange={event => { setQuery(event.target.value); setPage(0) }} placeholder="Search projects" aria-label="Search project catalog" className="min-w-0 flex-1 basis-full sm:basis-0 sm:w-auto" />
                <SettingsSelect value={view} onChange={event => { setView(event.target.value as typeof view); setPage(0) }} aria-label="Project catalog view" className="!min-w-0 !w-32"><option value="active">Active ({props.catalog.projects.filter(project => !project.archived).length})</option><option value="detected">Detected ({props.catalog.candidates.filter(candidate => candidate.status === 'pending').length})</option><option value="archived">Archived ({props.catalog.projects.filter(project => project.archived).length})</option></SettingsSelect>
                <SettingsButton onClick={() => void run(props.onCreate)} disabled={props.creating || busy}><Plus size={13} />New project</SettingsButton>
            </div>
            {props.error || actionError ? <SettingsNotice tone="error">{props.error || actionError}</SettingsNotice> : null}
            {props.loading ? <SettingsNotice>Refreshing projects…</SettingsNotice> : null}
            {view === 'detected' ? <div className="flex items-center justify-between gap-3 border-b border-[var(--settings-row-divider)] px-4 py-2.5"><span className="text-[11px] text-[var(--settings-text-secondary)]">Projects found in your chosen folders</span><SettingsButton variant="ghost" onClick={props.onConfigureDiscovery}>Choose folders</SettingsButton></div> : null}
            <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
                <ul aria-label="Projects" className="divide-y divide-[var(--settings-row-divider)]">
                    {page.items.map(record => 'folders' in record ? projectRow(record) : (
                        <li key={record.id} className="flex min-w-0 flex-wrap items-center gap-3 px-1 py-3 sm:flex-nowrap">
                            <span className="flex size-8 shrink-0 items-center justify-center">
                                <AssistantProjectIcon projectPath={record.path} size={24} />
                            </span>
                            <div className="min-w-0 flex-1">
                                <h3 className="truncate text-[13px] font-medium text-[var(--settings-text)]" title={record.suggestedName}>{record.suggestedName}</h3>
                                <p className="mt-0.5 truncate text-[11px] text-[var(--settings-text-secondary)]" title={record.path}>{record.path}</p>
                            </div>
                            <SettingsButton disabled={busy} onClick={() => void run(() => props.onImport(record))}>Review & import</SettingsButton>
                            <FileActionsMenu title={`Actions for ${record.suggestedName}`} disabled={busy} density="compact" menuWidth={224} triggerIcon={<MoreVertical size={16} />} buttonClassName={catalogActionButtonClass} items={[{ id: 'dismiss', label: 'Dismiss suggestion', icon: <X size={13} />, onSelect: () => run(() => props.onDismiss(record.id)) }]} />
                        </li>
                    ))}
                </ul>
                {unavailable.length > 0 && <div className="border-t border-[var(--settings-row-divider)]">
                    <button type="button" aria-expanded={review} onClick={() => setReview(!review)} className="flex min-h-[48px] w-full items-center gap-3 px-2 text-left text-[13px] text-[var(--settings-text)] hover:bg-[var(--settings-row-hover)]">
                        <CircleAlert size={20} className="shrink-0 text-[var(--status-warning)]" />
                        <span className="flex-1">{unavailable.length} {unavailable.length === 1 ? 'project' : 'projects'} with unavailable folders</span>
                        <ChevronRight size={14} className={`transition-transform motion-reduce:transition-none ${review ? 'rotate-90' : ''}`} />
                    </button>
                    {review && <ul aria-label="Projects with unavailable folders">{unavailable.map(projectRow)}</ul>}
                </div>}
                {!props.loading && !props.error && filtered.length === 0 ? <SettingsNotice>{query ? 'No matching projects.' : view === 'active' ? 'No active projects.' : view === 'archived' ? 'No archived projects.' : 'No detected folders to review.'}</SettingsNotice> : null}
            </div>
            <SettingsListPagination {...page} onPageChange={setPage} />
        </SettingsSection>
        <SettingsDialog open={selected !== null} title={selected ? `${selected.name} folders` : 'Project folders'} description="Folder access controls the scope of work in this Project." onClose={() => setSelectedId(null)}
            className="max-w-[640px]" footer={<SettingsButton onClick={() => setSelectedId(null)}>Done</SettingsButton>}>
            {props.error || actionError ? <SettingsNotice tone="error">{props.error || actionError}</SettingsNotice> : null}
            {selected ? <>
                <div className="flex items-center justify-between gap-3">
                    <span className="text-[12px] text-[var(--settings-text-secondary)]">{selected.folders.length} folders</span>
                    {!selected.archived ? <SettingsActionsMenu label="Add folder" disabled={busy} items={[
                        { id: 'write', label: 'Read and write', onSelect: () => run(() => props.onAddFolder(selected.id, 'read-write')) },
                        { id: 'read', label: 'Read only', onSelect: () => run(() => props.onAddFolder(selected.id, 'read-only')) }
                    ]} /> : null}
                </div>
                <div className="max-h-80 overflow-y-auto [scrollbar-gutter:stable] divide-y divide-[var(--settings-row-divider)]">
                    {selected.folders.map(folder => <div key={folder.associationId} className="flex items-center gap-3 py-3">
                        <div className="min-w-0 flex-1">
                            <div className="text-[12px] font-medium">{folder.label}<span className="ml-2 text-[10px] font-normal text-[var(--settings-text-muted)]">{folder.access === 'read-only' ? 'Read only' : 'Read and write'}{!folder.available ? ' · Unavailable' : ''}</span></div>
                            <code title={folder.path} className="mt-1 block truncate text-[11px] text-[var(--settings-text-secondary)]">{folder.path}</code>
                        </div>
                        {!folder.available && !selected.archived && <SettingsButton variant="ghost" disabled={busy} onClick={() => void run(() => props.onLocateFolder(selected, folder))}>Locate folder</SettingsButton>}
                        <SettingsButton variant="ghost" disabled={busy || selected.archived} onClick={() => void run(() => props.onRemoveFolder(selected.id, folder.folderId))}>Detach</SettingsButton>
                    </div>)}
                    {selected.folders.length === 0 ? <SettingsNotice>This Project uses its home folder until you associate another folder.</SettingsNotice> : null}
                </div>
            </> : null}
        </SettingsDialog>
    </>
}
