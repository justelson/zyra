import { createPortal } from 'react-dom'
import { useState, useEffect, useRef } from 'react'
import { CalendarDays, ChevronDown, Download, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { usageHarnessLabels, type UsageHarness, type UsageSummary, type UsageRange } from '@shared/assistant/usage-summary'
import { Choice } from '../insights/Panel'
import { tools, usageCsv } from './analysis-data'
function download(s: UsageSummary) {
    const url = URL.createObjectURL(new Blob([usageCsv(s)], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'zyra-usage-' + s.fetchedAt.slice(0, 10) + '.csv'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
}
export function AnalysisToolbar({
    actions,
    summary,
    days,
    selected,
    loading,
    refresh,
    onDays,
    onTools
}: {
    actions?: HTMLElement | null
    summary: UsageSummary | null
    days: UsageRange
    selected: UsageHarness[]
    loading: boolean
    refresh: () => void
    onDays: (d: UsageRange) => void
    onTools: (v: UsageHarness[]) => void
}) {
    const [open, setOpen] = useState(false)
    const root = useRef<HTMLDivElement>(null)
    const all = tools.length === selected.length
    const label = all ? 'All tools' : selected.length === 1 ? usageHarnessLabels[selected[0]] : selected.length + ' tools'
    useEffect(() => {
        if (!open) return
        root.current?.querySelector('input')?.focus({ preventScroll: true })
        const dismiss = (e: PointerEvent) => {
            if (!root.current?.contains(e.target as Node)) setOpen(false)
        }
        document.addEventListener('pointerdown', dismiss)
        return () => document.removeEventListener('pointerdown', dismiss)
    }, [open])
    return (
        <div className="toolbar">
            <h2 className="pageTitle">Usage</h2>
            {actions && createPortal(
                <button type="button" className="flex items-center gap-2 rounded px-1.5 py-1 text-xs text-[var(--settings-text-muted)] hover:text-[var(--settings-text)]"
                    title="Refresh usage" aria-label="Refresh usage" disabled={loading} onClick={refresh}>
                    <span className="hidden sm:inline">Refresh</span>
                    <RefreshCw size={14} className={loading ? 'motion-safe:animate-spin' : ''} />
                </button>, actions
            )}
            <div className="actions">
                <div
                    id="sources"
                    ref={root}
                    onBlur={(e) => {
                        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false)
                    }}
                    onKeyDown={(e) => {
                        if (open && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
                            const nodes = Array.from(e.currentTarget.querySelectorAll<HTMLInputElement>('input:enabled'))
                            const i = nodes.indexOf(e.target as HTMLInputElement)
                            nodes[
                                e.key === 'Home'
                                    ? 0
                                    : e.key === 'End'
                                      ? nodes.length - 1
                                      : (i + (e.key === 'ArrowUp' ? -1 : 1) + nodes.length) % nodes.length
                            ]?.focus()
                            e.preventDefault()
                        }
                        if (e.key === 'Escape') {
                            setOpen(false)
                            root.current?.querySelector('button')?.focus()
                        }
                    }}
                >
                    <button
                        className="control"
                        id="toolButton"
                        aria-label={'Usage source: ' + label}
                        aria-expanded={open}
                        onClick={() => setOpen(!open)}
                    >
                        <SlidersHorizontal size={15} />
                        {label}
                        <ChevronDown size={14} />
                    </button>
                    {open && (
                        <div id="toolMenu">
                            <label>
                                <input
                                    type="checkbox"
                                    ref={(node) => {
                                        if (node) node.indeterminate = !all
                                    }}
                                    checked={all}
                                    onChange={() => onTools(tools)}
                                />
                                All tools
                            </label>
                            {tools.map((tool) => {
                                const state = summary?.sources?.find((s) => s.id === tool),
                                    checked = selected.includes(tool)
                                return (
                                    <label key={tool}>
                                        <input
                                            type="checkbox"
                                            checked={checked}
                                            disabled={selected.length === 1 && checked}
                                            onChange={() =>
                                                onTools(checked ? selected.filter((t) => t !== tool) : [...selected, tool])
                                            }
                                        />
                                        {usageHarnessLabels[tool]}
                                        {state && state.state !== 'ready' && (
                                            <small title={state.error}>
                                                {state.state === 'missing' ? 'No history' : state.state}
                                            </small>
                                        )}
                                    </label>
                                )
                            })}
                        </div>
                    )}
                </div>
                <Choice
                    label="Usage period"
                    value={String(days)}
                    icon={<CalendarDays size={15} />}
                    options={{ 7: 'Last 7 days', 30: 'Last 30 days', 90: 'Last 90 days', 365: 'Last year', all: 'All time' }}
                    change={(v) => onDays(v === 'all' ? v : (Number(v) as UsageRange))}
                />
                <button
                    className="control"
                    title="Download CSV"
                    aria-label="Export usage"
                    disabled={!summary?.totals.turns}
                    onClick={() => summary && download(summary)}
                >
                    <Download size={15} />
                    <span>Export</span>
                </button>
            </div>
        </div>
    )
}
