import { KeyRound, MonitorSmartphone, RefreshCw, Unplug } from 'lucide-react'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { SettingsProviderIcon } from '../SettingsProviderIcon'
import { SettingsActionsMenu } from '../SettingsActionsMenu'
import { SettingsButton, SettingsInput, SettingsNotice } from '../settings-layout'
import { ProviderConnectionRow } from './ProviderConnectionRow'
import { createSettingsRowTargetId } from '../settings-search'
import { connectionStatusLabel, connectionStatusTone, type useOpenAIAccountSettings } from './useOpenAIAccountSettings'
import { ChatGptAuthenticationSuccess } from './ChatGptAuthenticationSuccess'
import { ChatGptDeviceCodeDialog } from './ChatGptDeviceCodeDialog'

type Connection = ReturnType<typeof useOpenAIAccountSettings>

export function OpenAIConnectionNotices({ connection }: { connection: Connection }) {
    const { desktopHost, connectionError, connectionAction, connectionBusy, refreshAll, cancelChatGpt } = connection
    return <>
        {!desktopHost && <SettingsNotice tone="neutral">Open Zyra Desktop on this computer to manage OpenAI credentials.</SettingsNotice>}
        {connectionError && <SettingsNotice tone="error">{connectionError}<SettingsButton variant="ghost" disabled={connectionBusy} onClick={() => void refreshAll()}>Retry</SettingsButton></SettingsNotice>}
        {connectionAction === 'chatgpt' && !connection.chatGptDeviceCodeOpen && <SettingsNotice>
            Waiting for ChatGPT sign-in…
            {connection.chatGptDeviceCode && <SettingsButton onClick={connection.showChatGptDeviceCode}>Show code</SettingsButton>}
            <SettingsButton variant="ghost" onClick={() => void cancelChatGpt()}>Cancel sign-in</SettingsButton>
        </SettingsNotice>}
    </>
}

export function OpenAIKeySetup({ connection, disabled }: { connection: Connection; disabled: boolean }) {
    const { apiKeyConnection, apiKeyDraft, setApiKeyDraft, replacingApiKey, resetApiKeyDraft, setDisconnectMethod } = connection
    if (apiKeyConnection?.configured && !replacingApiKey) return <div className="provider-actions">
        <SettingsButton disabled={disabled} onClick={() => resetApiKeyDraft(true)}><KeyRound size={13} />Replace key</SettingsButton>
        <SettingsButton disabled={disabled} variant="ghost" className="provider-remove" onClick={() => setDisconnectMethod('api-key')}><Unplug size={13} />Remove key</SettingsButton>
    </div>
    return <form className="provider-form" onSubmit={event => {
        event.preventDefault()
        if (!disabled && apiKeyDraft.trim()) void connection.connectApiKey()
    }}>
        <div className="provider-fields">
            <label className="provider-field-wide">{replacingApiKey ? 'New API key' : 'API key'}
                <SettingsInput type="password" autoFocus={replacingApiKey} value={apiKeyDraft} autoComplete="off" spellCheck={false}
                    disabled={disabled} onChange={event => setApiKeyDraft(event.currentTarget.value)} placeholder="sk-…" required />
            </label>
        </div>
        <div className="provider-form-footer">
            <p>Uses OpenAI API credits, separate from your ChatGPT subscription.</p>
            <div className="provider-actions">
                {replacingApiKey && <SettingsButton variant="ghost" disabled={disabled} onClick={() => resetApiKeyDraft()}>Cancel</SettingsButton>}
                <SettingsButton type="submit" variant="accent" disabled={!apiKeyDraft.trim() || disabled}>
                    {connection.connectionAction === 'api-key' ? 'Verifying…' : 'Verify and save'}
                </SettingsButton>
            </div>
        </div>
    </form>
}

// The legacy single-account row is only shown when there is no account-pool snapshot.
// Sign-in and confirmation surfaces stay mounted independently of the expanded provider.
export function OpenAIConnectionRows({ connection, showChatGpt = true, showNotices = true }: { connection: Connection; showChatGpt?: boolean; showNotices?: boolean }) {
    const { desktopHost, connectionAction, disconnectMethod, setDisconnectMethod, chatGptAuthenticationSuccessOpen, setChatGptAuthenticationSuccessOpen,
        chatGptDeviceCode, chatGptDeviceCodeOpen, dismissChatGptDeviceCode, connectChatGpt, cancelChatGpt, disconnect,
        chatGptConnection, connectionBusy } = connection
    return <>
        {showNotices && <OpenAIConnectionNotices connection={connection} />}
        {showChatGpt && chatGptConnection?.configured ? (<ProviderConnectionRow
            title="ChatGPT subscription"
            searchTargetId={createSettingsRowTargetId('OpenAI connections', 'ChatGPT subscription')}
            description="Use your subscription for ChatGPT models, Voice and usage limits."
            icon={<SettingsProviderIcon provider="chatgpt" />}
            status={desktopHost ? connectionStatusLabel(chatGptConnection) : 'Managed in Desktop'}
            statusTone={desktopHost ? connectionStatusTone(chatGptConnection) : 'muted'}
            statusTitle={chatGptConnection.detail || undefined}
            control={desktopHost ? (
                <SettingsActionsMenu label={connectionAction === 'chatgpt' ? 'Waiting…' : 'Manage'} ariaLabel="Manage ChatGPT connection" disabled={connectionBusy} items={[
                    { id: 'reconnect', label: 'Reconnect', icon: <RefreshCw size={13} />, onSelect: () => void connectChatGpt() },
                    { id: 'reconnect-device-code', label: 'Reconnect with device code', icon: <MonitorSmartphone size={13} />, onSelect: () => void connectChatGpt('device-code') },
                    { id: 'disconnect', label: 'Disconnect', icon: <Unplug size={13} />, danger: true, separatorBefore: true, onSelect: () => setDisconnectMethod('chatgpt') }
                ]} />
            ) : <span className="text-xs text-sparkle-text-muted">Managed in Desktop</span>}
        />) : null}
        <ConfirmModal
            isOpen={disconnectMethod !== null}
            title={disconnectMethod === 'chatgpt' ? 'Disconnect ChatGPT?' : 'Remove OpenAI API key?'}
            message={disconnectMethod === 'chatgpt'
                ? 'Zyra will remove the ChatGPT OAuth connection from Pi. Completed onboarding stays complete, but ChatGPT models, Voice, usage, and resets will require reconnection.'
                : 'Zyra will remove the OpenAI API key from Pi. Chats configured for API models may require another working connection.'}
            confirmLabel={connectionAction === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}
            variant="warning"
            onCancel={() => { if (connectionAction !== 'disconnect') setDisconnectMethod(null) }}
            onConfirm={() => void disconnect()}
        />
        <ChatGptAuthenticationSuccess open={chatGptAuthenticationSuccessOpen} onClose={() => setChatGptAuthenticationSuccessOpen(false)} />
        <ChatGptDeviceCodeDialog open={chatGptDeviceCodeOpen} deviceCode={chatGptDeviceCode} onClose={dismissChatGptDeviceCode} onCancel={() => void cancelChatGpt()} />
    </>
}
