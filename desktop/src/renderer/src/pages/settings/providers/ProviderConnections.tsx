import { useOpenAIAccountSettings } from './useOpenAIAccountSettings'
import { ModelProviderConnections } from '../ModelProviderConnections'
import { SettingsPageLink } from '../SettingsPageTabs'
import { SettingsNotice, SettingsSection } from '../settings-layout'
import { OpenAIConnectionNotices, OpenAIConnectionRows, OpenAIKeySetup } from './OpenAIConnectionRows'
import { ChatGptConnectionRows } from './ChatGptConnectionRows'
import { useChatGptAccountPool } from './useChatGptAccountPool'

export default function ProviderConnections() {
    const connection = useOpenAIAccountSettings({ connectionsActive: true })
    const pool = useChatGptAccountPool({ usageActive: false })
    const legacyChatGpt = !pool.snapshot && !pool.initialLoading
    return <>
        <ModelProviderConnections onRefresh={async () => { await Promise.all([connection.refreshAll(), pool.refresh()]) }}
            refreshDisabled={connection.connectionBusy || pool.busy || pool.initialLoading}
            notices={<><OpenAIConnectionNotices connection={connection} />{pool.error ? <SettingsNotice tone="error">{pool.error}</SettingsNotice> : null}</>}
            accounts={pool.snapshot?.accounts ?? []}
            chatGptRows={<ChatGptConnectionRows connection={connection} pool={pool} />}
            legacyChatGpt={legacyChatGpt && connection.chatGptConnection?.configured === true}
            openAiKey={connection.apiKeyConnection}
            onAddChatGpt={async method => {
                const verified = await connection.connectChatGpt(method)
                await pool.refresh()
                return verified
            }}
            openAiSetup={disabled => <OpenAIKeySetup connection={connection} disabled={disabled} />}
            clearOpenAiDraft={connection.resetApiKeyDraft}>
            <OpenAIConnectionRows showNotices={false} showChatGpt={legacyChatGpt} connection={connection} />
        </ModelProviderConnections>
        <SettingsSection title="Other uses">
            <SettingsPageLink to="/settings/providers/writing" title="Git writing services" description="Manage Groq and Gemini keys used for commits and pull requests." />
        </SettingsSection>
    </>
}
