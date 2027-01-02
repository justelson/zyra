import { useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { OnboardingAuthStatus } from '@shared/onboarding/contracts'
import { ProviderLogos, type ProviderFamily } from '@/pages/settings/providers/ProviderLogos'
import { ProviderSetupDialog } from './ProviderSetupDialog'
import { ProviderHelpDialog } from './ProviderHelpDialog'

export type ProviderStepProps = {
    status: OnboardingAuthStatus | null
    loading: boolean
    activity: 'checking' | 'chatgpt' | 'api-key' | null
    error: string | null
    onRefresh: () => Promise<void>
    onConnectChatGpt: () => Promise<void>
    onCancelChatGpt: () => Promise<void>
    onConnectApiKey: (apiKey: string) => Promise<void>
}

// The persisted step name is retained for users resuming an existing setup.
export function ConnectOpenAiStep({ onSkip, ...props }: ProviderStepProps & { onSkip: (() => Promise<void>) | undefined }) {
    const { status, loading, error, onRefresh } = props
    const [panel, setPanel] = useState<ProviderFamily | 'help'>()
    const launcher = useRef<HTMLButtonElement | null>(null)
    function close() {
        setPanel(undefined)
        requestAnimationFrame(() => launcher.current?.focus({ preventScroll: true }))
    }
    const connected = status?.verified === true
    const statusCopy = loading ? 'Checking your connection…' : error || (connected ? status.label || 'Connected' : '')
    return <div className="mx-auto w-full max-w-[560px] text-center" data-onboarding-sign-in inert={Boolean(panel)}>
        <h1 id="onboarding-step-title" className="text-[28px] font-medium tracking-[-0.035em] text-sparkle-text">Connect to your provider</h1>
        <p className="mt-3 text-[13px] leading-5 text-sparkle-text-secondary">Choose how Zyra connects to the models you use.</p>
        <div className="provider-launcher mt-6"><ProviderLogos dialog disabled={loading} onChoose={(next, button) => {
            launcher.current = button
            setPanel(next)
        }} /></div>
        <button type="button" aria-haspopup="dialog" className="mt-4 min-h-8 text-[13px] text-sparkle-text-secondary underline underline-offset-4 hover:text-sparkle-text" onClick={event => {
            launcher.current = event.currentTarget
            setPanel('help')
        }}>Why do I need to connect a provider?</button>
        {panel === 'help' ? <ProviderHelpDialog onClose={close} onSkip={connected ? undefined : onSkip} />
            : panel && <ProviderSetupDialog {...props} family={panel} onClose={close} />}
        <div className="mt-1 flex items-center justify-center gap-2 text-[12px] leading-5" role={error ? 'alert' : 'status'} aria-live="polite">
            {loading && <RefreshCw size={12} className="shrink-0 motion-safe:animate-spin" />}
            <span className={error ? 'text-[var(--status-danger)]' : connected ? 'text-[var(--status-success)]' : 'text-sparkle-text-muted'}>{statusCopy}</span>
            {!loading && error && <button type="button" onClick={() => void onRefresh()} className="shrink-0 text-sparkle-text-secondary underline underline-offset-2">Check again</button>}
        </div>
    </div>
}
