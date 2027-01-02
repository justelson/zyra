import { useEffect, useState } from 'react'
import { ChevronRight, LoaderCircle, Monitor, KeyRound, Globe, Server } from 'lucide-react'
import { SettingsButton } from '../../pages/settings/settings-layout'
import { useReview } from './context'
import { type SampleMethod } from './samples'
import { Help } from './Row'

// This view uses predefined sample choices only. It cannot accept or send account credentials.
const endpoints = ['Ollama', 'LocalAI', 'llama.cpp']
export function SetupPanel({ kind, close, active }: { kind: SampleMethod; close: (created?: string) => void; active: boolean }) {
    const { directory, sample, edit } = useReview()
    const [pending, setPending] = useState(false)
    const [index, setIndex] = useState(0)
    const local = kind === 'custom'
    const app = kind === 'opencode-harness'
    const account = kind === 'openai-codex'
    const name = endpoints[index]
    const label = directory.entries.some(entry => entry.name === name) ? name + ' ' + sample.nextId : name
    useEffect(() => {
        if (!active) { setPending(false); return }
        if (!pending) return
        const timer = window.setTimeout(() => {
            edit({ type: 'add', kind, label: local ? label : undefined }, 'Sample connection added')
            close(local ? 'custom-demo-' + sample.nextId : kind)
        }, 550)
        return () => window.clearTimeout(timer)
    }, [active, pending, kind, local, label, sample.nextId, edit, close])

    const Icon = local ? Server : app ? Monitor : account ? Globe : KeyRound
    return <div className="pv-detail-wrap">
        {local ? <div className="pv-options" role="group" aria-label="Sample endpoint">
            {endpoints.map((item, n) => <button type="button" key={item} disabled={pending} aria-pressed={n === index} onClick={() => setIndex(n)}>{item}</button>)}
        </div> : null}
        <div className="pv-setup-note">
            <Icon size={15} />
            <span>{local ? 'Sample local server · ' + label : app ? 'Sample installation on this computer' : account ? 'Sample browser sign-in' : 'Sample key · •••• 8T2P'}</span>
            <Help label="About this preview">This preview only uses sample data. No sign-in, API request or payment takes place.</Help>
        </div>
        <div className="pv-footer">
            <span>{account ? 'Uses a subscription.' : app ? 'Uses the account in the installed app.' : local ? 'Runs on this computer.' : 'API usage is billed separately.'}</span>
            <div className="pv-flex">
                <SettingsButton variant="ghost" onClick={() => { setPending(false); close() }}>Cancel</SettingsButton>
                <SettingsButton variant="accent" disabled={pending} onClick={() => setPending(true)}>
                    {pending ? <><LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" />Checking…</> : <>Connect sample <ChevronRight size={13} /></>}
                </SettingsButton>
            </div>
        </div>
    </div>
}
