import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { RefreshCw, KeyRound, Unplug } from 'lucide-react'
import { isLocalAgentId, type LocalAgentId, CLAUDE_CODE_PROVIDER_ID, HARNESS_PROVIDER_ID, type ChatGptAccountProfile, type ChatGptSignInMethod, type ModelProviderConnection, type OpenAIConnectionMethodStatus } from '@shared/onboarding/contracts'
import { ModelProviderForm } from '@/components/ui/ModelProviderForm'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { SettingsButton, SettingsNotice, SettingsSection } from './settings-layout'
import { ClaudeSubscriptionRow } from './providers/ClaudeSubscriptionRow'
import { HarnessConnectPanel } from './providers/HarnessConnectPanel'
import { ProviderAddPicker } from './providers/ProviderAddPicker'
import { ProviderMethodSwitch } from './providers/ProviderMethodSwitch'
import { families, familyFor, ProviderLogos, type ProviderFamily } from './providers/ProviderLogos'
import { LocalAgentSetup, agentSetup } from './providers/LocalAgentSetup'
import { providerFeatures } from '@shared/assistant/provider-features'
import { createSettingsRowTargetId } from './settings-search'
import { ProviderConnectionRow } from './providers/ProviderConnectionRow'
import { accountLabel, accountPlan, accountStates } from './providers/chatgpt-account-presentation'
import { availableProviderAddChoices, type ProviderAddKind } from './providers/provider-add-options'
import { useModelProviderConnections } from './providers/useModelProviderConnections'

type SetupKind = Exclude<ProviderAddKind, 'openai' | 'openai-codex'> | 'chatgpt' | LocalAgentId
type SetupProps = {
    addProvider: SetupKind
    onAddChatGpt: (method: ChatGptSignInMethod) => Promise<void>
    onConnected: (connection: ModelProviderConnection) => Promise<void>
    onBusyChange: (busy: boolean) => void
    onCancel?: () => void
    disabled: boolean
}

function ProviderSetup({ addProvider, onAddChatGpt, onConnected, onBusyChange, disabled, onCancel }: SetupProps) {
    if (addProvider === 'chatgpt') return <div className="provider-actions provider-auth-methods">
        <SettingsButton variant="accent" disabled={disabled} onClick={() => void onAddChatGpt('browser')}>Continue with browser</SettingsButton>
        <SettingsButton variant="ghost" disabled={disabled} onClick={() => void onAddChatGpt('device-code')}>Use device code instead</SettingsButton>
    </div>
    if (isLocalAgentId(addProvider)) return <LocalAgentSetup provider={addProvider} onConnected={onConnected} onBusyChange={onBusyChange} onCancel={onCancel} disabled={disabled} />
    if (addProvider === 'opencode-harness') return <HarnessConnectPanel onConnected={onConnected} onBusyChange={onBusyChange} onCancel={onCancel} disabled={disabled} />
    return <ModelProviderForm provider={addProvider} onConnected={onConnected} onBusyChange={onBusyChange} disabled={disabled} onCancel={onCancel} />
}

type Props = {
    children: ReactNode
    notices: ReactNode
    onRefresh: () => Promise<void>
    refreshDisabled: boolean
    accounts: ChatGptAccountProfile[]
    chatGptRows: ReactNode
    legacyChatGpt: boolean
    openAiKey: OpenAIConnectionMethodStatus | null
    onAddChatGpt: (method: ChatGptSignInMethod) => Promise<boolean>
    openAiSetup: (disabled: boolean) => ReactNode
    clearOpenAiDraft: () => void
}

export function ModelProviderConnections({ children, notices, onRefresh, refreshDisabled, accounts, chatGptRows,
    legacyChatGpt, openAiKey, onAddChatGpt, openAiSetup, clearOpenAiDraft }: Props) {
    const providers = useModelProviderConnections()
    const { desktopHost, busy, loading, connections } = providers
    const location = useLocation()
    const [family, setFamily] = useState<ProviderFamily>()
    const [expanded, setExpanded] = useState('')
    const [replacing, setReplacing] = useState('')
    const [removing, setRemoving] = useState<ModelProviderConnection | null>(null)
    const [connecting, setConnecting] = useState(false)
    const [refreshRevision, setRefreshRevision] = useState(0)
    const root = useRef<HTMLDivElement>(null)
    const locked = connecting || busy || loading
    const primary = accounts.find(account => account.primary) ?? accounts[0]
    const openAiConfigured = !!openAiKey?.configured
    const hasConnections = !!primary || legacyChatGpt || openAiConfigured || !!connections.length
    const claude = connections.find(item => item.provider === CLAUDE_CODE_PROVIDER_ID)
    const hasChatGpt = !!primary || legacyChatGpt
    // The subscription can have multiple accounts. Keep its management and
    // sign-in disclosures independent even though they share a provider ID.
    const accountsOpen = expanded === 'chatgpt-accounts'
    const addingAccount = family?.id === 'openai' && expanded === 'openai-codex'
    const choices = availableProviderAddChoices(connections.map(item => item.provider), hasChatGpt, openAiConfigured)
    const available = [
        ...choices.map(choice => choice.id), ...(!claude ? [CLAUDE_CODE_PROVIDER_ID] : []),
        ...Object.keys(agentSetup).filter(id => !connections.some(item => item.provider === id))
    ]
    const requested = useRef('')
    const methods = family?.routes.filter(route => available.includes(route)) ?? []
    const selected = methods.find(route => route === expanded)
    const active = selected ? family?.id : undefined
    function selectMethod(id: string) {
        if (expanded === 'openai') clearOpenAiDraft()
        setReplacing('')
        setExpanded(id)
    }
    function choose(next: ProviderFamily) {
        const close = active === next.id
        setFamily(close ? undefined : next)
        selectMethod(close ? '' : next.routes.find(route => available.includes(route)) ?? '')
    }
    useEffect(() => {
        if (!providers.loaded || locked || refreshDisabled || requested.current === location.key) return
        requested.current = location.key
        const params = new URLSearchParams(location.search)
        const target = params.get('setting')
        const route = families.flatMap(item => [...item.routes]).find(id => {
            const title = id === 'openai' ? 'OpenAI API key' : id === 'openai-codex' ? 'ChatGPT subscription' : providerFeatures(id).label
            return target === createSettingsRowTargetId(id.startsWith('openai') ? 'OpenAI connections' : 'Connections', title)
        })
        const next = route ? familyFor(route) : families.find(item => item.id === params.get('connect'))
        if (!next) return
        const routes = next.routes.filter(id => available.includes(id))
        const manageAccounts = route === 'openai-codex' && hasChatGpt
        setFamily(!manageAccounts && routes.length && (!route || available.includes(route)) ? next : undefined)
        selectMethod(manageAccounts ? 'chatgpt-accounts' : route ?? routes[0] ?? next.routes[0])
    }, [location, providers.loaded, locked, refreshDisabled, available, expanded, hasChatGpt, clearOpenAiDraft])

    function toggle(id: string) {
        if (locked) return
        if (active && expanded === id) root.current?.querySelector<HTMLButtonElement>(`[data-family="${active}"]`)?.focus({ preventScroll: true })
        setFamily(undefined)
        selectMethod(expanded === id ? '' : id)
    }
    function reveal(id: string) {
        setReplacing('')
        setExpanded(id)
        requestAnimationFrame(() => {
            const button = root.current?.querySelector<HTMLButtonElement>(`[data-provider="${CSS.escape(id)}"] .provider-toggle`)
            button?.focus({ preventScroll: true })
            button?.scrollIntoView({ block: 'nearest' })
        })
    }
    async function refresh() {
        setRefreshRevision(value => value + 1)
        await Promise.all([providers.refresh(), onRefresh()])
    }
    async function connected(connection: ModelProviderConnection) {
        setConnecting(false)
        setReplacing('')
        await providers.connected(connection)
        setFamily(undefined)
        reveal(connection.provider)
    }
    async function disconnect(connection: ModelProviderConnection) {
        if (await providers.disconnect(connection.provider)) {
            setRemoving(null)
            const id = connection.provider.startsWith('custom-') ? 'custom' : connection.provider
            setFamily(familyFor(id))
            reveal(id)
        }
    }
    async function addChatGpt(method: ChatGptSignInMethod) {
        if (!await onAddChatGpt(method)) return
        setFamily(undefined)
        setExpanded('chatgpt-accounts')
    }
    function setup(kind: ProviderAddKind | LocalAgentId, onCancel?: () => void) {
        if (kind === 'openai') return openAiSetup(locked || refreshDisabled)
        return <ProviderSetup addProvider={kind === 'openai-codex' ? 'chatgpt' : kind} onAddChatGpt={addChatGpt}
            onConnected={connected} onBusyChange={setConnecting} disabled={locked || refreshDisabled} onCancel={onCancel} />
    }
    const methodSwitch = family && selected && methods.length > 1 ? <ProviderMethodSwitch family={family} options={methods}
        selected={selected} disabled={locked || refreshDisabled} onSelect={selectMethod} /> : null
    const claudeRow = <ClaudeSubscriptionRow connection={claude} methodSwitch={claude ? null : methodSwitch}
        open={expanded === CLAUDE_CODE_PROVIDER_ID} onToggle={() => toggle(CLAUDE_CODE_PROVIDER_ID)}
        disabled={locked} onBusyChange={setConnecting} refreshRevision={refreshRevision} onRefresh={providers.load}
        onConnected={connected}
        onDisconnect={async () => { if (claude) await disconnect(claude) }} />
    const addRows = providers.loaded && desktopHost && <div data-add-provider-row="true" className="divide-y divide-[var(--settings-row-divider)] overflow-clip">
        <div className="provider-launcher"><div className="provider-launcher-inner">
            <span>Connect to your provider</span>
            <ProviderLogos available={available} active={active} onChoose={choose} disabled={locked || refreshDisabled} />
        </div></div>
        {selected === CLAUDE_CODE_PROVIDER_ID && !claude && claudeRow}
        {isLocalAgentId(active) && <ProviderConnectionRow provider={active} title={providerFeatures(active).label} add
            summary={agentSetup[active].protocol} open={expanded === active} disabled={locked} onToggle={() => toggle(active)}>
            {setup(active)}
        </ProviderConnectionRow>}
        {selected && <ProviderAddPicker choices={choices} onSelect={toggle} builtInBusy={refreshDisabled}
            inline={{ open: selected, disabled: locked, anotherAccount: hasChatGpt, methodSwitch, renderSetup: setup }} />}
    </div>
    const refreshButton = desktopHost && <SettingsButton variant="ghost" aria-label="Refresh connections" onClick={() => void refresh()} disabled={locked || refreshDisabled}>
        <RefreshCw size={13} className={loading ? 'motion-safe:animate-spin' : ''} />Refresh
    </SettingsButton>
    const feedback = <>
            {!addingAccount && notices}
            {providers.error && <SettingsNotice tone="error" className="!text-[var(--status-danger)]"><span role="alert">{providers.error}</span>
                <SettingsButton variant="ghost" onClick={() => void refresh()} disabled={locked}>Retry</SettingsButton></SettingsNotice>}
            {!providers.loaded && loading && <SettingsNotice>Checking provider connections…</SettingsNotice>}
    </>
    return <div ref={root} className="flex min-w-0 flex-col gap-6">
        {hasConnections && <SettingsSection title="Connections" displayTitle="Connected" headerAction={refreshButton}>
            {feedback}
            {primary && <ProviderConnectionRow provider="openai-codex" title="ChatGPT subscription"
                description={accountsOpen ? undefined : `${accountLabel(primary)} · ${primary.enabled && primary.state === 'ready' ? accountPlan(primary) : accountStates[primary.enabled ? primary.state : 'paused']}`}
                summary={accounts.some(account => account.state === 'needs-sign-in') ? 'Sign in again' : `${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'}`}
                open={accountsOpen} disabled={locked || refreshDisabled} onToggle={() => toggle('chatgpt-accounts')}>
                <div className="provider-accounts">{chatGptRows}</div>
            </ProviderConnectionRow>}
            {children}
            {openAiConfigured && <ProviderConnectionRow provider="openai" title="OpenAI API" open={expanded === 'openai'}
                summary={openAiKey.verified ? 'API key' : 'Needs attention'} description={!openAiKey.verified && openAiKey.detail}
                disabled={locked || refreshDisabled} onToggle={() => toggle('openai')}>
                {desktopHost ? setup('openai') : 'Manage this key in Zyra Desktop.'}
            </ProviderConnectionRow>}
            {claude && claudeRow}
            {connections.filter(item => item.provider !== CLAUDE_CODE_PROVIDER_ID).map(connection => {
                const { provider, verified, label } = connection
                const local = provider === HARNESS_PROVIDER_ID || isLocalAgentId(provider)
                const kind = local || provider === 'anthropic' || provider === 'opencode' ? provider : 'custom'
                const method = isLocalAgentId(provider) ? agentSetup[provider].protocol : local ? 'Installed app' : 'API key'
                return <ProviderConnectionRow key={provider} provider={provider} title={provider === 'anthropic' ? 'Claude API' : label} description={null}
                    open={expanded === provider} disabled={locked} onToggle={() => toggle(provider)} summary={verified ? method : 'Needs attention'}>
                    {replacing === provider ? setup(kind, () => setReplacing('')) : <>
                        {isLocalAgentId(provider) && <p>{!verified ? 'CLI unavailable. Check the installation and reconnect.' : connection.accountVerified ? 'Account verified at connection.' : 'Models discovered. Check your login and billing in the CLI.'}</p>}
                        <div className="provider-actions">
                            <SettingsButton disabled={locked} onClick={() => setReplacing(provider)}>{local ? <><RefreshCw size={13} />Reconnect</> : <><KeyRound size={13} />{kind === 'custom' ? 'Replace connection' : 'Replace key'}</>}</SettingsButton>
                            <SettingsButton className="provider-remove" disabled={locked} onClick={() => setRemoving(connection)}><Unplug size={13} />Disconnect</SettingsButton>
                        </div>
                    </>}
                </ProviderConnectionRow>
            })}
        </SettingsSection>}
        {(!hasConnections || (desktopHost && providers.loaded)) && <SettingsSection title={hasConnections ? 'Add a connection' : 'Connections'}
            displayTitle={hasConnections ? 'Add a connection' : 'Connections'} headerAction={!hasConnections && refreshButton}>
            {!hasConnections && feedback}
            {!hasConnections && children}
            {addingAccount && notices}
            {addRows}
        </SettingsSection>}
        <ConfirmModal isOpen={Boolean(removing)} title={`Disconnect ${removing?.label || 'provider'}?`}
            message={isLocalAgentId(removing?.provider) ? 'Remove the connection from Zyra? Your CLI login and existing chats will be kept.' : removing?.provider === HARNESS_PROVIDER_ID ? 'Remove this saved harness connection and stop its local server. Your OpenCode login stays untouched. Chats using it will need another connected model.' : 'Remove this saved connection and API key. Chats using it will need another connected model.'}
            confirmLabel={busy ? 'Disconnecting…' : 'Disconnect'} variant="warning" onCancel={() => { if (!busy) setRemoving(null) }}
            onConfirm={() => { if (removing) void disconnect(removing) }} />
    </div>
}
