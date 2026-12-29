import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, FolderSearch, LoaderCircle, Plus } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import type { DevScopeInstalledIde } from '@shared/contracts/devscope-project-contracts'
import type { ProjectLaunchers } from './DevScopeProjectActions'
import { usePortfolioGit } from './usePortfolioGit'
import { useSettings } from '@/lib/settings'
import { DevScopeIcon } from '@/components/ui/DevScopeIcon'
import { DevScopeProjectRow } from './DevScopeProjectRow'
import { DevScopeDiscoveryPanel } from './DevScopeDiscoveryPanel'
import { DevScopePagination } from './DevScopePagination'
import { DevScopePortfolioToolbar, type SearchField } from './DevScopePortfolioToolbar'
import { pathKey, projectTags, sortPortfolioProjects, type ProjectSortOrder } from './devscopePortfolioPaths'
import { useDevScopePortfolio } from './useDevScopePortfolio'

const STATE_KEY = 'zyra:devscope:browse'
function lastBrowse() {
    try {
        const value = JSON.parse(sessionStorage.getItem(STATE_KEY) || '{}')
        return {
            query: typeof value.query === 'string' ? value.query as string : '',
            field: value.searchField === 'name' || value.searchField === 'path' ? value.searchField as SearchField : 'both' as const,
            technology: typeof value.technology === 'string' ? value.technology as string : '',
            page: Number.isInteger(value.page) && value.page > 0 ? Number(value.page) : 1,
            archived: Boolean(value.showArchived)
        }
    } catch { return null }
}
export function DevScopePortfolio() {
    const navigate = useNavigate()
    const { settings } = useSettings()
    const configuredRoots = [settings.projectsFolder, ...settings.additionalFolders]
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
    const portfolio = useDevScopePortfolio(configuredRoots)
    const [last] = useState(lastBrowse)
    const [query, setQuery] = useState(last?.query ?? '')
    const [technology, setTechnology] = useState(last?.technology ?? '')
    const deferredQuery = useDeferredValue(query)
    const [searchField, setSearchField] = useState<SearchField>(last?.field ?? 'both')
    const [sortOrder, setSortOrder] = useState<ProjectSortOrder>(() => {
        try {
            const saved = localStorage.getItem(STATE_KEY + ':sort')
            if (saved === 'name' || saved === 'oldest') return saved
        } catch { /* Storage can be disabled. */ }
        return 'recent'
    })
    const [showArchived, setShowArchived] = useState(last?.archived ?? false)
    const [discoveryOpen, setDiscoveryOpen] = useState(false)
    const [working, setWorking] = useState(false)
    const [message, setMessage] = useState('')
    const [editors, setEditors] = useState<DevScopeInstalledIde[]>([])
    const editorFetch = useRef(false)
    const [notice, setNotice] = useState('')
    useEffect(() => {
        if (!notice) return
        const id = window.setTimeout(() => setNotice(''), 2500)
        return () => window.clearTimeout(id)
    }, [notice])
    const [githubBusy, setGithubBusy] = useState(false)
    const [githubMessage, setGithubMessage] = useState('')
    const [githubMatches, setGithubMatches] = useState<Record<string, string>>({})
    const [page, setPage] = useState(last?.page ?? 1)
    const [pageSize, setPageSize] = useState(() => {
        try {
            const saved = Number(localStorage.getItem(STATE_KEY + ':size'))
            if (saved === 24 || saved === 48) return saved
        } catch { /* Use default. */ }
        return 12
    })
    const listTopRef = useRef<HTMLDivElement>(null)
    useEffect(() => {
        try {
            localStorage.setItem(STATE_KEY + ':sort', sortOrder)
            localStorage.setItem(STATE_KEY + ':size', String(pageSize))
        } catch { /* Use in-memory selections. */ }
    }, [sortOrder, pageSize])
    const catalog = useMemo(() => portfolio.projects.map(project => ({
        ...project, tags: projectTags(project)
    })), [portfolio.projects])
    const technologies = useMemo(() => Array.from(new Set(catalog.flatMap(project => project.tags))).sort(), [catalog])
    const selectedTech = technologies.includes(technology) ? technology : ''
    const archivedCount = portfolio.projects.filter(project => project.archived).length

    useEffect(() => { if (archivedCount === 0) setShowArchived(false) }, [archivedCount])

    const projects = useMemo(() => {
        const needle = deferredQuery.trim().toLocaleLowerCase()
        const matches = catalog.filter(project => {
            if (selectedTech && !project.tags.includes(selectedTech)) return false
            if (project.archived !== showArchived) return false
            if (!needle) return true
            const nameMatches = project.displayName.toLocaleLowerCase().includes(needle)
            const pathMatches = project.path.toLocaleLowerCase().includes(needle)
            return searchField === 'name' ? nameMatches : searchField === 'path' ? pathMatches : nameMatches || pathMatches ||
                project.tags.some(tag => tag.toLocaleLowerCase().includes(needle))
        })
        return sortPortfolioProjects(matches, sortOrder).sort((a, b) => Number(b.pinned) - Number(a.pinned))
    }, [catalog, deferredQuery, selectedTech, searchField, showArchived, sortOrder])
    const totalPages = Math.max(1, Math.ceil(projects.length / pageSize))
    const currentPage = Math.min(page, totalPages)
    const visible = projects.slice((currentPage - 1) * pageSize, currentPage * pageSize)
    const visiblePathsKey = visible.map(project => project.path).join('\0')
    const { overview: gitOverview, checking: checkingGit, invalidate } = usePortfolioGit(visiblePathsKey)
    const iconOverrides = useMemo(
        () => new Map(Object.entries(settings.projectIconOverrides).map(([path, icon]) => [pathKey(path), icon])),
        [settings.projectIconOverrides]
    )

    const changePage = (next: number) => {
        setPage(next)
        listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    const openProject = (path: string) => {
        try { sessionStorage.setItem(STATE_KEY, JSON.stringify({ query, searchField, technology: selectedTech, page: currentPage, showArchived })) }
        catch { /* Navigation works without storage. */ }
        navigate(`/accessories/project/${encodeURIComponent(path)}`)
    }
    const withWork = async (action: () => Promise<void>) => {
        setWorking(true)
        setMessage('')
        try { await action() }
        catch (cause) { setMessage(cause instanceof Error ? cause.message : 'Could not update projects.') }
        finally { setWorking(false) }
    }
    const addProjectFolder = () => void withWork(async () => {
        const choice = await window.devscope.selectFolder()
        if (!choice.success || !choice.folderPath) return
        const result = await portfolio.addProject(choice.folderPath)
        openProject(result.path)
    })
    const addLocation = () => void withWork(async () => {
        const choice = await window.devscope.selectFolder()
        if (choice.success && choice.folderPath) portfolio.addRoot(choice.folderPath)
    })
    const launchers: ProjectLaunchers = {
        editors,
        loadEditors() {
            if (editorFetch.current) return
            editorFetch.current = true
            void window.devscope.listInstalledIdes().then(result => {
                if (result.success) setEditors(result.ides)
                else editorFetch.current = false
            }).catch(() => { editorFetch.current = false })
        },
        run: (path, target, editor) => void withWork(async () => {
            const result = target === 'files' ? await window.devscope.openInExplorer(path)
                : target === 'terminal' ? await window.devscope.openInTerminal(path, settings.defaultShell)
                    : target === 'editor' && editor ? await window.devscope.openProjectInIde(path, editor)
                        : await window.devscope.copyToClipboard(path)
            if (!result.success) throw new Error(result.error || 'Could not perform this action.')
            if (target === 'copy') setNotice('Path copied')
        })
    }
    const refreshAll = () => void withWork(async () => {
        await portfolio.refresh(true)
        invalidate()
    })
    const discoverGitHub = async () => {
        setGithubBusy(true)
        setGithubMessage('')
        try {
            const result = await window.devscope.discoverLocalGitHubProjects(portfolio.projects.map(project => project.path))
            if (!result.success) throw new Error(result.error || 'Could not check GitHub.')
            setGithubMatches(Object.fromEntries(result.matches.map(match => [pathKey(match.path), match.fullName])))
            setGithubMessage(`${result.matches.length} local ${result.matches.length === 1 ? 'project' : 'projects'} matched from ${result.repositoryCount} accessible GitHub repositories.`)
        } catch (cause) {
            setGithubMessage(cause instanceof Error ? cause.message : 'Could not check GitHub.')
        } finally { setGithubBusy(false) }
    }

    return <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl px-5 pb-16 pt-7 sm:px-8">
            <header className="flex flex-wrap items-center justify-between gap-4 pb-2">
                <div className="flex min-w-0 items-center gap-3">
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-[var(--surface-divider)] bg-white/[0.035] text-sparkle-text"><DevScopeIcon size={23} /></div>
                    <div><h1 className="text-xl font-semibold tracking-tight text-sparkle-text">DevScope</h1><p className="mt-0.5 text-xs text-sparkle-text-secondary">Find a project, inspect changes or run a script.</p></div>
                </div>
                <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setDiscoveryOpen(true)} className="inline-flex h-8 items-center gap-2 rounded-md border border-[var(--surface-divider)] px-3 text-xs font-medium text-sparkle-text-secondary hover:bg-[var(--surface-hover)] hover:text-sparkle-text"><FolderSearch size={15} />Discover projects</button>
                    <button type="button" onClick={addProjectFolder} disabled={working} className="inline-flex items-center gap-2 rounded-md bg-[var(--accent-primary)] px-3 py-2 text-xs font-semibold text-[var(--accent-on-primary)] hover:brightness-110 disabled:opacity-50"><Plus size={15} />Add folder</button>
                </div>
            </header>
            {notice ? <div role="status" className="fixed bottom-6 left-1/2 z-20 -translate-x-1/2 rounded-lg border border-[var(--surface-divider)] bg-[var(--surface-floating)] px-3 py-2 text-xs shadow-lg">{notice}</div> : null}
            {message || portfolio.error ? <div role="alert" className="mt-4 rounded-md border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-300">{message || portfolio.error}</div> : null}
            <section ref={listTopRef} aria-label="Project portfolio">
                <DevScopePortfolioToolbar
                    query={query}
                    technology={selectedTech}
                    technologies={technologies}
                    onTechnologyChange={value => { setTechnology(value); setPage(1) }}
                    onOpenFirst={() => { if (query === deferredQuery && visible[0]) openProject(visible[0].path) }}
                    onQueryChange={value => { setQuery(value); setPage(1) }}
                    searchField={searchField}
                    onSearchFieldChange={value => { setSearchField(value); setPage(1) }}
                    sortOrder={sortOrder}
                    onSortOrderChange={value => { setSortOrder(value); setPage(1) }}
                    view={portfolio.view}
                    onViewChange={portfolio.setView}
                    refreshing={working || checkingGit || portfolio.loading}
                    onRefresh={refreshAll}
                />
                {archivedCount > 0 ? <div className="mt-4 flex items-center gap-5 border-b border-[var(--surface-divider)] text-xs">
                    <button type="button" onClick={() => { setShowArchived(false); setPage(1) }} className={`border-b-2 pb-2 ${!showArchived ? 'border-[var(--accent-primary)] text-sparkle-text' : 'border-transparent text-sparkle-text-muted hover:text-sparkle-text'}`}>Active</button>
                    <button type="button" onClick={() => { setShowArchived(true); setPage(1) }} className={`flex items-center gap-1.5 border-b-2 pb-2 ${showArchived ? 'border-[var(--accent-primary)] text-sparkle-text' : 'border-transparent text-sparkle-text-muted hover:text-sparkle-text'}`}><Archive size={12} />Archived</button>
                </div> : null}
                {portfolio.loading && portfolio.projects.length === 0
                    ? <div className="flex justify-center py-20 text-sparkle-text-muted"><LoaderCircle size={20} className="animate-spin" /></div>
                    : projects.length === 0
                        ? <div className="py-16 text-center"><div className="text-sm font-medium">{query || selectedTech ? 'No matching projects' : showArchived ? 'No archived projects' : 'No code projects found'}</div><p className="mt-1 text-xs text-sparkle-text-muted">{query || selectedTech ? 'Try another search or clear your filters.' : 'Add a project folder or choose a location to discover from.'}</p>{query || selectedTech ? <button type="button" onClick={() => { setTechnology(''); setQuery(''); setSearchField('both'); setPage(1) }} className="mt-4 rounded-md border border-[var(--surface-divider)] px-3 py-2 text-xs hover:bg-white/5">Clear filters</button> : !showArchived ? <button type="button" onClick={() => setDiscoveryOpen(true)} className="mt-4 rounded-md border border-[var(--surface-divider)] px-3 py-2 text-xs hover:bg-white/5">Discover projects</button> : null}</div>
                        : <div className={portfolio.view === 'cards' ? 'mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3' : archivedCount > 0 ? 'rounded-b-lg border-x border-b border-[var(--surface-divider)] bg-[var(--surface-floating)]' : 'mt-4 rounded-lg border border-[var(--surface-divider)] bg-[var(--surface-floating)]'}>
                            {visible.map(project => <DevScopeProjectRow
                                key={pathKey(project.path)}
                                project={project}
                                iconPath={iconOverrides.get(pathKey(project.path)) || project.projectIconPath}
                                git={gitOverview[pathKey(project.path)]}
                                githubName={githubMatches[pathKey(project.path)]}
                                view={portfolio.view}
                                onOpen={() => openProject(project.path)}
                                onArchive={() => portfolio.setArchived(project.path, !project.archived)}
                                onRename={name => portfolio.rename(project.path, name)}
                                onPin={() => portfolio.togglePin(project.path)}
                                launchers={launchers}
                            />)}
                        </div>}
                <DevScopePagination page={currentPage} pageSize={pageSize} total={projects.length} onPageChange={changePage} onPageSizeChange={value => { setPageSize(value); setPage(1) }} />
            </section>
        </div>
        {discoveryOpen ? <DevScopeDiscoveryPanel
            locations={portfolio.roots}
            working={working}
            onClose={() => setDiscoveryOpen(false)}
            onAddLocation={addLocation}
            onRemoveLocation={portfolio.removeRoot}
            onAddProject={addProjectFolder}
            onDiscoverGitHub={() => void discoverGitHub()}
            githubBusy={githubBusy}
            githubMessage={githubMessage}
        /> : null}
    </div>
}
