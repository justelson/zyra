import { useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { providerFeatures } from '@shared/assistant/provider-features'
import { CLAUDE_CODE_PROVIDER_ID, isLocalAgentId } from '@shared/onboarding/contracts'
import { ModelProviderForm } from '@/components/ui/ModelProviderForm'
import { SettingsProviderIcon } from '@/pages/settings/SettingsProviderIcon'
import { SettingsButton, SettingsDialog, SettingsInput } from '@/pages/settings/settings-layout'
import { ClaudeSignIn } from '@/pages/settings/providers/ClaudeSignIn'
import { useClaudeSubscription } from '@/pages/settings/providers/useClaudeSubscription'
import { LocalAgentSetup, agentSetup } from '@/pages/settings/providers/LocalAgentSetup'
import { families, familyFor, type ProviderFamily } from '@/pages/settings/providers/ProviderLogos'
import { ProviderMethodSwitch } from '@/pages/settings/providers/ProviderMethodSwitch'
import { useSetupDialogFocus } from './useSetupDialogFocus'
import type { ProviderStepProps } from './ConnectOpenAiStep'

// The installed OpenCode harness requires completed onboarding. Every other
// connection shares the same provider families as Settings and the Limits page.
type Route = Exclude<ProviderFamily['routes'][number], 'opencode-harness'>
const routes = (family: ProviderFamily) => family.routes.filter((id): id is Route => id !== 'opencode-harness')
const label = (id: Route) => id === 'openai-codex' ? 'ChatGPT subscription' : providerFeatures(id).label
const method = (id: Route) => isLocalAgentId(id) ? agentSetup[id].protocol : id === 'claude-code' ? 'Claude Code'
    : id === 'openai-codex' ? 'Browser' : id === 'custom' ? 'Local or hosted' : 'API key'

type DialogProps = ProviderStepProps & { family: ProviderFamily; onClose: () => void }

function ClaudeSetup({ disabled, onBusyChange, onRefresh, onConnected }: Pick<Parameters<typeof useClaudeSubscription>[0], 'disabled' | 'onBusyChange' | 'onRefresh' | 'onConnected'>) {
    const session = useClaudeSubscription({ open: true, disabled, refreshRevision: 0, onBusyChange, onRefresh, onConnected })
    return <ClaudeSignIn session={session} firstRun />
}

function OpenAiSetup({ subscription, step }: { subscription: boolean; step: DialogProps }) {
    const [key, setKey] = useState('')
    const [visible, setVisible] = useState(false)
    const { loading, error, activity, onCancelChatGpt, onConnectChatGpt, onConnectApiKey } = step
    const pending = activity === 'chatgpt'
    return <form className="provider-form" onSubmit={event => {
        event.preventDefault()
        if (loading) return
        if (subscription) void onConnectChatGpt()
        else if (key.trim()) { setVisible(false); void onConnectApiKey(key.trim()); setKey('') }
    }}>
        {!subscription && <div className="provider-fields"><label className="provider-field-wide">OpenAI API key
            <span className="flex gap-2"><SettingsInput id="onboarding-api-key" type={visible ? 'text' : 'password'} autoComplete="off" spellCheck={false}
                value={key} disabled={loading} placeholder="sk-…" onChange={e => setKey(e.target.value)} required />
                <SettingsButton aria-label={visible ? 'Hide API key' : 'Show API key'} disabled={loading} onClick={() => setVisible(!visible)}>{visible ? 'Hide' : 'Show'}</SettingsButton></span>
        </label></div>}
        <div className="provider-form-footer">
            <p>{subscription ? pending ? 'Finish signing in in your browser…' : 'Use your ChatGPT account.' : 'API usage is billed separately from ChatGPT.'}</p>
            <div className="provider-actions">{pending ? <SettingsButton onClick={() => void onCancelChatGpt()}>Cancel sign-in</SettingsButton>
                : <SettingsButton type="submit" variant="accent" disabled={loading || (!subscription && !key.trim())}>{subscription ? 'Continue with browser' : loading ? 'Verifying…' : 'Connect'}</SettingsButton>}</div>
        </div>
        {error && <p role="alert" className="text-[var(--status-danger)]">{error}</p>}
    </form>
}

export function ProviderSetupDialog(step: DialogProps) {
    const { family, loading, status, onRefresh, onClose } = step
    const [selected, setSelected] = useState<Route | null>(() => routes(family)[0])
    const [busy, setBusy] = useState(false)
    const content = useSetupDialogFocus(selected)
    const current = selected ? familyFor(selected)! : family
    const options = routes(current)
    const paired = options.length > 1
    const initialStatus = useRef(status)
    useEffect(() => {
        if ((selected === 'openai' || selected === 'openai-codex') && !loading && status !== initialStatus.current && status?.verified && status.provider === selected) onClose()
    }, [selected, loading, status, onClose])
    const connected = async () => { await onRefresh(); onClose() }
    const canClose = !loading && (!busy || selected === CLAUDE_CODE_PROVIDER_ID)
    return <SettingsDialog open title={selected ? (paired ? current.name : label(selected)) : 'Connect to your provider'}
        titleIcon={selected && <SettingsProviderIcon provider={selected} size={17} />}
        headerAction={selected && <SettingsButton variant="ghost" disabled={busy || loading} onClick={() => setSelected(null)}>Change</SettingsButton>}
        contentClassName={selected ? 'provider-setup-body' : '!p-0'} className="provider-setup-dialog" onClose={() => { if (canClose) onClose() }}>
        {!selected ? <div ref={content} className="provider-choices">
            {families.flatMap(routes).map(id => <button key={id} data-choice={id} type="button" onClick={() => setSelected(id)} disabled={loading}>
                <SettingsProviderIcon provider={id} size={18} /><span>{label(id)}</span>
                <span className="provider-detail">{method(id)}</span><ChevronRight size={14} aria-hidden="true" />
            </button>)}
        </div> : <>
            {paired && <ProviderMethodSwitch family={current} selected={selected} options={options} onSelect={setSelected} disabled={busy || loading} />}
            <div key={selected} ref={content} tabIndex={-1} data-provider={selected} className="provider-setup-fields outline-none">
            {selected === CLAUDE_CODE_PROVIDER_ID ? <ClaudeSetup disabled={busy || loading} onBusyChange={setBusy} onRefresh={onRefresh} onConnected={connected} />
                : isLocalAgentId(selected) ? <LocalAgentSetup provider={selected} onBusyChange={setBusy} disabled={loading} onConnected={connected} />
                : selected === 'openai' || selected === 'openai-codex' ? <OpenAiSetup subscription={selected === 'openai-codex'} step={step} />
                : <ModelProviderForm provider={selected} firstRun disabled={loading} onConnected={connected} onBusyChange={setBusy} />}
            </div>
        </>}
    </SettingsDialog>
}
