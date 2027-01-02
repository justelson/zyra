import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { SettingsRow, SettingsSection, SettingsSwitch } from '../../pages/settings/settings-layout'
import { AssistantModelPicker } from '../../pages/assistant/AssistantModelPicker'
import { accountState } from '../../pages/settings/providers/provider-directory'
import { accountStates } from '../../pages/settings/providers/chatgpt-account-presentation'
import { useReview } from './context'
import { DefaultModels } from './Models'
import { Mark, Help } from './Row'
import type { Sample } from './samples'

export function Appearance({ light, onTheme, motion, onMotion }: {
    light: boolean; onTheme: () => void; motion: boolean; onMotion: () => void
}) {
    return <SettingsSection title="Preview appearance">
        <SettingsRow title="Light theme" description="Use Zyra’s light palette." control={<SettingsSwitch label="Light theme" checked={light} onCheckedChange={onTheme} />} />
        <SettingsRow title="Reduce motion" description="Skip panel and meter animations." control={<SettingsSwitch label="Reduce motion" checked={motion} onCheckedChange={onMotion} />} />
    </SettingsSection>
}

export function ChatDefaults() {
    return <>
        <DefaultModels />
        <SettingsSection title="Model picker">
            <Link className="pv-setting pv-link" to="/draft">
                <span>Try the picker in a new chat</span><ChevronRight size={15} />
            </Link>
            <Link className="pv-setting pv-link" to="/settings/providers/models">
                <span>Manage visible models</span><ChevronRight size={15} />
            </Link>
        </SettingsSection>
    </>
}

export function Voice() {
    const { sample, edit } = useReview()
    const primary = sample.accounts.find(a => a.primary)
    const state = primary && accountState(primary)
    return <SettingsSection title="Voice access">
        <SettingsRow title="ChatGPT voice" description={primary ? 'Voice and dictation use your primary ChatGPT account.' : 'No ChatGPT account connected.'}
            control={<SettingsSwitch label="ChatGPT voice" checked={sample.voice} disabled={!primary}
                onCheckedChange={enabled => edit({ type: 'voice', enabled }, 'Sample preference updated')} />} />
        <div className="pv-setting"><span className="pv-flex">Primary account <Help label="About voice access">Voice can send audio from this computer and paired devices to ChatGPT. Review your account terms before opting in. This preview never records audio.</Help></span>
            <Link to="/settings/providers" className="pv-inline-link">{primary?.alias ?? 'Connections'}{state && state !== 'ready' ? ' · ' + accountStates[state] : ''}<ChevronRight size={13} /></Link>
        </div>
    </SettingsSection>
}

export function Writing() {
    const { sample, edit } = useReview()
    return <SettingsSection title="Commit messages and pull requests">
        <SettingsRow title="Writing service" description="This choice is separate from chat models." control={
            <select aria-label="Writing service" value={sample.git} onChange={event => edit({ type: 'git', choice: event.target.value as Sample['git'] }, 'Writing preference updated')}>
                <option value="off">Off</option><option value="gemini">Gemini</option><option value="groq">Groq</option>
            </select>} />
        {sample.git !== 'off' && <div className="pv-setting"><span className="pv-flex"><Mark id={sample.git} size={16} />{sample.git === 'gemini' ? 'Gemini' : 'Groq'}</span><span className="pv-muted">Sample connection</span></div>}
    </SettingsSection>
}

export function Draft() {
    const { directory, sample, draft, setDraft } = useReview()
    const [open, setOpen] = useState(false)
    const root = useRef<HTMLDivElement>(null)
    const trigger = useRef<HTMLButtonElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const positions = useRef(new Map<string, number>())
    const models = useMemo(() => directory.entries.flatMap(entry => entry.state === 'ready'
        ? entry.models.filter(model => !sample.hidden.includes(model.id)).map(model => ({ ...model, providerLabel: entry.name }))
        : []), [directory, sample.hidden])
    const selected = draft.model ? models.find(model => model.id === draft.model) : directory.selected
    const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }) }
    useEffect(() => {
        if (!open) return
        root.current?.querySelector<HTMLButtonElement>('[role=tab][tabindex="0"]')?.focus({ preventScroll: true })
        const outside = (event: PointerEvent) => {
            if (!root.current?.contains(event.target as Node)) setOpen(false)
        }
        document.addEventListener('pointerdown', outside)
        return () => document.removeEventListener('pointerdown', outside)
    }, [open])
    return <div className="pv-draft">
        <h1>What’s on your mind?</h1>
        <div className="pv-composer">
            <textarea value={draft.text} onChange={e => setDraft({ text: e.target.value, model: draft.model || selected?.id || '' })}
                placeholder="Message Zyra…" aria-label="Draft message" />
            {draft.model && !selected && <p role="status" className="pv-missing-model">This draft’s model is unavailable. {models.length ? 'Choose another model.' : 'Review your connections.'}</p>}
            <div className="pv-draft-footer">
                <span className="pv-flex">Draft only <Help label="About this draft">Messages stay in this preview. The model you pick here applies only to this draft.</Help></span>
                {models.length ? <div ref={root} className="pv-choose" onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) close() }}>
                    <button type="button" ref={trigger} className="pv-choose-button" aria-expanded={open} aria-label="Choose chat model" onClick={() => setOpen(!open)}>
                        {selected && <Mark id={selected.id.split('/')[0]} size={16} />}<strong>{selected?.label ?? 'Choose model'}</strong><ChevronDown size={14} />
                    </button>
                    {open && <div className="pv-picker" role="group" aria-label="Model picker">
                        <AssistantModelPicker models={models} selectedId={selected?.id ?? ''} latestModelId={null} speed={false} listRef={listRef}
                            positions={positions} startWithSearch={false} onBack={close} onChoose={model => { setDraft({ ...draft, model }); close() }} />
                    </div>}
                </div> : <Link className="pv-inline-link" to="/settings/providers">View connections <ChevronRight size={13} /></Link>}
            </div>
        </div>
        <Link className="pv-inline-link" to="/settings/providers">Manage providers <ChevronRight size={14} /></Link>
    </div>
}
