import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { DEFAULT_ROW_LAYOUT, parseRowItem, ROW_FORMS, ROW_ITEMS, ROW_LAYOUT_PRESETS, ROW_LINES, type RowLine, type SidebarRowLayout } from '@shared/sidebar-row-layout'
import { useInterfaceEditor } from './UiPartsRuntime'

const labels = { top: 'Top', middle: 'Middle', bottom: 'Bottom', hidden: 'Hidden' }
const field = 'min-w-0 rounded-md border border-[var(--settings-border)] bg-[var(--settings-control)] px-2 py-1.5 text-xs text-[var(--settings-text)]'
const nudge = 'rounded p-1 text-sparkle-text-muted hover:bg-[var(--settings-control-hover)] hover:text-sparkle-text disabled:opacity-30'

export function ChatRowLayoutEditor() {
    const editor = useInterfaceEditor()
    const layout = editor.draft.sidebarRowLayout ?? DEFAULT_ROW_LAYOUT
    const preset = Object.entries(ROW_LAYOUT_PRESETS).find(([, value]) => JSON.stringify(value) === JSON.stringify(layout))?.[0]
    const spaces = ROW_LINES.flatMap(line => layout[line]).filter(token => token === 'spacer').length

    function change(edit: (next: SidebarRowLayout) => void) {
        const next = structuredClone(layout)
        edit(next)
        if (!next.keep?.length) delete next.keep
        editor.stage({ ...editor.draft, sidebarRowLayout: next })
    }

    function move(line: RowLine, index: number, target: RowLine, position?: number) {
        change(next => {
            const [token] = next[line].splice(index, 1)
            next[target].splice(position ?? next[target].length, 0, token)
        })
    }

    return <>
        <label className="flex flex-wrap items-center justify-between gap-2 py-3 text-[13px]">
            Row layout
            <select className={field} aria-label="Row layout" value={preset ?? 'Custom'} onChange={event =>
                editor.stage({ ...editor.draft, sidebarRowLayout: ROW_LAYOUT_PRESETS[event.target.value] })}>
                {!preset && <option disabled value="Custom">Custom</option>}
                {Object.keys(ROW_LAYOUT_PRESETS).map(name => <option key={name}>{name}</option>)}
            </select>
        </label>
        {!editor.inboxEnabled && <p className="mb-3 text-xs text-sparkle-text-secondary">Expanded rows appear when Agent Inbox is enabled in Layout.</p>}
        <details className="py-3">
            <summary className="cursor-pointer text-[13px] font-medium">Arrange individual items</summary>
            <p className="mt-2 text-xs text-sparkle-text-secondary">Move items between lines. The title and status stay visible.</p>
            {ROW_LINES.map(line => <section key={line} className="mt-4 text-xs" aria-label={labels[line] + ' line'}>
                <div className="mb-1 flex items-center gap-3">
                    <strong className="flex-1 text-sparkle-text-secondary">{labels[line]}</strong>
                    {(line === 'middle' || line === 'bottom') && <label className="flex items-center gap-1.5 text-[11px]">
                        <input type="checkbox" checked={layout.keep?.includes(line) ?? false} onChange={event => change(next => {
                            next.keep = event.target.checked ? [...(next.keep ?? []), line] : next.keep?.filter(item => item !== line)
                        })} />Keep empty line
                    </label>}
                    {line !== 'hidden' && spaces < 6 && <button type="button" onClick={() => change(next => next[line].push('spacer'))}
                        className="inline-flex items-center gap-1 text-[var(--accent-primary)]"><Plus size={12} />Space</button>}
                </div>
                {layout[line].map((token, index) => {
                    const { item, form } = parseRowItem(token)
                    const title = ROW_ITEMS[item]
                    const options = ROW_FORMS[item]
                    return <div className="flex flex-wrap items-center gap-1.5 py-1" key={item + index}>
                        <span className="min-w-16 flex-1">{title}</span>
                        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1.5">
                            {options && <select className={field} aria-label={title + ' format'} value={form} onChange={event => change(next => {
                                next[line][index] = item + (options[0] === event.target.value ? '' : ':' + event.target.value)
                            })}>{options.map(name => <option key={name} value={name}>{name[0].toUpperCase() + name.slice(1)}</option>)}</select>}
                            {item === 'spacer'
                                ? <button type="button" aria-label="Remove space" onClick={() => change(next => next[line].splice(index, 1))} className={nudge}><X size={14} /></button>
                                : <select className={field} aria-label={title + ' line'} value={line} onChange={event => move(line, index, event.target.value as RowLine)}>
                                    {ROW_LINES.filter(target => target !== 'hidden' || item !== 'title' && item !== 'time').map(target =>
                                        <option key={target} value={target}>{labels[target]}</option>)}
                                </select>}
                            <div className="flex gap-0.5">
                                <button type="button" aria-label={`Move ${title} earlier`} disabled={!index} onClick={() => move(line, index, line, index - 1)} className={nudge}><ArrowUp size={14} /></button>
                                <button type="button" aria-label={`Move ${title} later`} disabled={index + 1 === layout[line].length} onClick={() => move(line, index, line, index + 1)} className={nudge}><ArrowDown size={14} /></button>
                            </div>
                        </div>
                    </div>
                })}
            </section>)}
        </details>
    </>
}
