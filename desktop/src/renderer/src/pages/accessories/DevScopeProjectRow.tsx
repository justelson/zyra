import { useState } from 'react'
import { Check, GitBranch, X } from 'lucide-react'
import { DevScopeProjectActions, type ProjectLaunchers } from './DevScopeProjectActions'
import ProjectIcon from '@/components/ui/ProjectIcon'
import type { DevScopeProjectGitOverviewItem } from '@shared/contracts/devscope-git-contracts'
import { projectTechnologyTags } from './devscopePortfolioPaths'
import { ProjectTechPill } from './ProjectTechPill'
import type { PortfolioProject } from './useDevScopePortfolio'

type Props = {
    project: PortfolioProject
    iconPath?: string | null
    git?: DevScopeProjectGitOverviewItem
    githubName?: string
    view: 'list' | 'cards'
    onOpen: () => void
    onArchive: () => void
    onRename: (name: string) => void
    launchers: ProjectLaunchers
    onPin: () => void
}

function GitSummary({ git }: { git?: DevScopeProjectGitOverviewItem }) {
    if (!git) return <span className="text-sparkle-text-muted">Checking Git…</span>
    if (git.error) return <span className="text-sparkle-text-muted" title={git.error}>Git unavailable</span>
    if (!git.isGitRepo) return <span className="text-sparkle-text-muted">Local project</span>
    return <span className="inline-flex min-w-0 items-center gap-1.5 text-sparkle-text-secondary">
        <GitBranch size={12} className="shrink-0" />
        {git.branch && <span className="max-w-24 truncate" title={git.branch}>{git.branch}</span>}
        <span className={git.changedCount ? 'shrink-0 text-[var(--accent-primary)]' : 'shrink-0'}>{git.changedCount ? `${git.changedCount} changed` : 'Clean'}</span>
        {git.unpushedCount > 0 ? <span className="shrink-0 font-medium" title={`${git.unpushedCount} unpushed`}>↑{git.unpushedCount}</span> : null}
    </span>
}

const dateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

export function DevScopeProjectRow({ project, iconPath, git, githubName, view, onOpen, onArchive, onRename, launchers, onPin }: Props) {
    const [renaming, setRenaming] = useState(false)
    const [draftName, setDraftName] = useState(project.displayName)
    const tags = projectTechnologyTags(project)
    const icon = <ProjectIcon projectType={project.type} customIconPath={iconPath} size={view === 'cards' ? 32 : 21} />
    const date = project.lastModified && Number.isFinite(new Date(project.lastModified).getTime())
        ? <time className="shrink-0 text-[11px] text-sparkle-text-muted" dateTime={new Date(project.lastModified).toISOString()} title={`Folder modified ${new Date(project.lastModified).toLocaleString()}`}>{dateFormat.format(project.lastModified)}</time> : null
    const menu = <DevScopeProjectActions project={project} onOpen={onOpen} onArchive={onArchive} onPin={onPin} launchers={launchers} onRename={() => { setDraftName(project.displayName); setRenaming(true) }} />
    const name = renaming ? <form onSubmit={event => { event.preventDefault(); const next = draftName.trim(); if (next) onRename(next); setRenaming(false) }} onClick={event => event.stopPropagation()} className="flex min-w-0 items-center gap-1">
        <input autoFocus aria-label="Project name" value={draftName} onChange={event => setDraftName(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setRenaming(false) }} className="min-w-0 flex-1 rounded border border-[var(--accent-primary)] bg-transparent px-2 py-1 text-sm outline-none" />
        <button type="submit" aria-label="Save project name" className="rounded p-1 hover:bg-white/10"><Check size={14} /></button><button type="button" aria-label="Cancel rename" onClick={() => setRenaming(false)} className="rounded p-1 hover:bg-white/10"><X size={14} /></button>
    </form> : <button type="button" onClick={onOpen} className="block min-w-0 max-w-full truncate text-left text-sm font-semibold text-sparkle-text hover:text-[var(--accent-primary)]">{project.displayName}</button>

    if (view === 'cards') return <article className="group flex min-h-48 min-w-0 flex-col rounded-xl border border-[var(--surface-divider)] bg-[var(--surface-floating)] p-4 transition-colors hover:border-white/20 hover:bg-white/[0.045]">
        <div className="flex items-start justify-between gap-3"><div className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-[var(--surface-divider)] bg-white/[0.035]">{icon}</div>{menu}</div>
        <div className="mt-4 min-w-0">{name}<p className="mt-1 truncate font-mono text-[11px] text-sparkle-text-muted" title={project.path}>{project.path}</p></div>
        <div className="mt-3 flex flex-wrap gap-1.5">{tags.slice(0, 4).map(tag => <ProjectTechPill key={`${tag.kind}:${tag.id}`} technology={tag} />)}</div>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-5 text-[11px]"><GitSummary git={git} />{githubName ? <span title={githubName}>GitHub match</span> : date}</div>
    </article>

    return <div className="group flex min-w-0 items-center gap-3 border-b border-[var(--surface-divider)] px-3 py-3 last:border-b-0 hover:bg-white/[0.035] sm:gap-4 sm:px-4">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-[var(--surface-divider)] bg-white/[0.035]">{icon}</div>
        <div className="min-w-0 flex-1">{name}<p className="mt-0.5 truncate font-mono text-[11px] text-sparkle-text-muted" title={project.path}>{project.path}</p><div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] lg:hidden"><GitSummary git={git} /></div><div className="mt-1.5 flex flex-wrap gap-1 md:hidden">{tags.slice(0, 2).map(tag => <ProjectTechPill key={`${tag.kind}:${tag.id}`} technology={tag} />)}</div></div>
        <div className="hidden max-w-56 shrink-0 flex-wrap justify-end gap-1 md:flex">{tags.slice(0, 2).map(tag => <ProjectTechPill key={`${tag.kind}:${tag.id}`} technology={tag} />)}</div>
        <div className="hidden xl:block">{date}</div>
        <div className="hidden w-52 shrink-0 justify-end text-xs lg:flex"><GitSummary git={git} /></div>
        {githubName ? <span className="hidden text-[10px] text-sparkle-text-muted xl:block" title={githubName}>GitHub match</span> : null}
        {menu}
    </div>
}
