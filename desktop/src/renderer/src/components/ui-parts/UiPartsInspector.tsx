import { useEffect, useState } from 'react'
import { Pipette, RotateCcw } from 'lucide-react'
import { applyUiPartEdits, UI_PARTS, type UiProperty } from '@shared/ui-parts'
import { createSettingsSectionTargetId } from '@/pages/settings/settings-search'
import { useInterfaceEditor } from './UiPartsRuntime'
import { ChatRowLayoutEditor } from './ChatRowLayoutEditor'
import { InterfaceSample } from './InterfaceSample'

const choices = UI_PARTS.filter(part => part.protection === 'normal' && Object.keys(part.properties).length)
const group = (id: string) => id.startsWith('sidebar.') || id.startsWith('chat.') ? 'Chat' : id.startsWith('workspace.') ? 'Workspace' : id.startsWith('settings.') ? 'Settings' : 'Screens'
const choiceLabels: Record<string, string> = {
    auto: 'Follow display mode', hover: 'On hover', dim: 'Dim until hover', always: 'Always visible',
    truncate: 'Shorten with …', fade: 'Fade the end', hide: 'Hide name', reserve: 'Keep separate space'
}
const label = (value: string) => value[0].toUpperCase() + value.slice(1)
const field = 'min-w-0 h-8 rounded-md border border-[var(--settings-border)] bg-[var(--settings-control)] px-2 text-xs text-[var(--settings-text)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]'
const button = 'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-[var(--settings-border)] px-2.5 py-1.5 text-xs text-[var(--settings-text)] hover:bg-[var(--settings-control-hover)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:opacity-40'

function PropertyEditor({ name, spec }: { name: string; spec: UiProperty }) {
    const { draft, selected, stage } = useInterfaceEditor()
    const current = draft.overrides[selected]?.[name] ?? spec.default
    const title = spec.label ?? (name === 'motion' ? 'Transition (ms)' : name === 'radius' ? 'Corner radius (px)' : label(name))
    const id = 'ui-edit-' + name
    const change = (value: string | number) => stage(applyUiPartEdits(draft, { edits: [{ part: selected, property: name, value }] }))
    const [typed, setTyped] = useState('')
    useEffect(() => { setTyped(current === 'theme' ? '' : String(current)) }, [current, selected])
    return <div className="flex flex-wrap items-center gap-2 py-3">
        <label htmlFor={id} className="flex-1 text-[13px]">{title}</label>
        {spec.type === 'enum' ? <select id={id} className={field} value={current} onChange={event => change(event.target.value)}>
            {spec.values?.map(value => <option key={value} value={value}>{choiceLabels[value] ?? label(value)}</option>)}
        </select> : spec.type === 'number' ? <input type="number" id={id} min={spec.min} max={spec.max} className={field + ' w-24'}
            placeholder="Theme" value={current === 'theme' ? '' : current}
            onChange={event => {
                const value = event.target.value === '' ? spec.default : Math.round(Math.min(spec.max!, Math.max(spec.min!, Number(event.target.value))))
                if (value === spec.default || Number.isFinite(value)) change(value)
            }} /> : <div className="flex items-center gap-1.5">
                <input className={field + ' w-24 font-mono'} aria-label={title + ' hex'} placeholder="Theme" value={typed} maxLength={7}
                    onBlur={() => setTyped(current === 'theme' ? '' : String(current))}
                    onChange={event => {
                        setTyped(event.target.value)
                        if (/^#[a-f0-9]{6}$/i.test(event.target.value)) change(event.target.value)
                    }} />
                <input id={id} className="size-8 cursor-pointer rounded-md border border-[var(--settings-border)] bg-transparent p-0.5"
                    type="color" value={current === 'theme' ? '#222222' : current} onChange={event => change(event.target.value)} />
            </div>}
        <button type="button" disabled={current === spec.default} onClick={() => change(spec.default)} aria-label={'Reset ' + title}
            title={'Reset ' + title} className="rounded-md p-2 text-[var(--settings-text-secondary)] hover:bg-[var(--settings-control-hover)] disabled:opacity-30"><RotateCcw size={13} /></button>
        {name === 'modelHover' && <p className="w-full text-xs text-sparkle-text-secondary">Use Two lines or place a wide model after a space on the actions line.</p>}
    </div>
}

export function UiPartsInspector() {
    const editor = useInterfaceEditor()
    const { changed, conflict, selected, select, busy, compare, setCompare } = editor
    const part = choices.find(entry => entry.id === selected) ?? choices[0]
    return <section data-ui-inspector tabIndex={-1} data-settings-search-target={createSettingsSectionTargetId('Interface details')} aria-label="Interface details" className="min-w-0 space-y-4 text-[var(--settings-text)] [container-type:inline-size]">
        <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Area to customize" className={field + ' max-w-full flex-1'} value={selected} onChange={event => select(event.target.value)}>
                {['Chat', 'Workspace', 'Settings', 'Screens'].map(name => <optgroup label={name} key={name}>
                    {choices.filter(entry => group(entry.id) === name).map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                </optgroup>)}
            </select>
            <button type="button" className={button} onClick={editor.startPicking} disabled={busy}>
                <Pipette size={14} />Pick in chat
            </button>
        </div>
        <div className="zyra-interface-columns">
            <InterfaceSample />
            <fieldset disabled={busy || conflict || compare} className="min-w-0 divide-y divide-[var(--settings-border)] rounded-xl border border-[var(--settings-border)] bg-[var(--settings-card)] px-4 disabled:opacity-60">
                {part.id === 'sidebar.chatRow' && <ChatRowLayoutEditor />}
                {Object.entries(part.properties).filter(([, spec]) => spec.writable).map(([key, spec]) =>
                    <PropertyEditor key={part.id + key} name={key} spec={spec} />)}
            </fieldset>
        </div>
        <footer className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--settings-border)] bg-[var(--settings-bg)] py-3">
            <span className="mr-auto text-xs text-[var(--settings-text-secondary)]" role="status">{conflict
                ? 'Another window changed these settings. Discard to see the latest version.'
                : editor.status || (changed ? 'Unsaved changes' : '')}</span>
            {editor.canUndo && <button type="button" className={button} disabled={busy} onClick={() => void editor.save(true)}>Undo</button>}
            {changed && <>
                <button type="button" className={button} disabled={busy} onClick={editor.discard}>Discard</button>
                <button type="button" disabled={busy || conflict} onClick={() => { if (compare) setCompare(false); else void editor.save() }}
                    className="rounded-md bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-contrast)] disabled:opacity-40">{compare ? 'Back to preview' : 'Apply'}</button>
            </>}
        </footer>
    </section>
}
