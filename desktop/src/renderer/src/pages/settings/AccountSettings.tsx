import { useCallback, useEffect, useRef, useState } from 'react'
import { AccountResetCreditsSection } from './AccountResetCreditsSection'
import { AccountUsageLimits } from './AccountUsageLimits'
import { SettingsNotice } from './settings-layout'
import { useOpenAIAccountSettings } from './providers/useOpenAIAccountSettings'
import { useChatGptAccountPool } from './providers/useChatGptAccountPool'
import { ChatGptAccountPoolSection } from './providers/ChatGptAccountPoolSection'
import { ChatGptLimitsLoading } from './providers/ChatGptLimitsLoading'
import { OpenAIConnectionNotices } from './providers/OpenAIConnectionRows'
import { useClaudeLimits } from './providers/useClaudeLimits'
import { ClaudeLimitsSection } from './providers/ClaudeLimitsSection'

export default function AccountSettings({ onRefreshReady }: { onRefreshReady?: (refresh: (() => Promise<void>) | null) => void } = {}) {
    const connection = useOpenAIAccountSettings({ usageActive: true })
    const pool = useChatGptAccountPool()
    const claude = useClaudeLimits()
    const refreshClaude = claude.refresh
    const { settings, updateSettings, overview, overviewLoading, overviewError, loadOverview, applyAccountOverview } = connection
    const refreshPool = pool.refresh
    const reconnectPending = useRef(false)
    const [reconnecting, setReconnecting] = useState(false)
    const reconnect = async (accountId: string) => {
        if (reconnectPending.current || pool.busy || connection.connectionBusy || !connection.desktopHost) return
        reconnectPending.current = true
        setReconnecting(true)
        try {
            await connection.connectChatGpt('browser', accountId)
            await refreshPool()
            void refreshPool(true)
        } finally {
            reconnectPending.current = false
            setReconnecting(false)
        }
    }
    const refreshUsage = useCallback(async () => {
        const results = await Promise.allSettled([refreshPool(true), loadOverview(true), refreshClaude()])
        const failed = results.find(result => result.status === 'rejected')
        if (failed?.status === 'rejected') throw failed.reason
    }, [refreshPool, loadOverview, refreshClaude])
    useEffect(() => {
        onRefreshReady?.(pool.busy || pool.refreshing || claude.refreshing ? null : refreshUsage)
        return () => onRefreshReady?.(null)
    }, [onRefreshReady, pool.busy, pool.refreshing, claude.refreshing, refreshUsage])

    const onModeChange = (assistantUsageDisplayMode: typeof settings.assistantUsageDisplayMode) => updateSettings({ assistantUsageDisplayMode })
    const claudeSection = <ClaudeLimitsSection source={claude} mode={settings.assistantUsageDisplayMode} onModeChange={onModeChange} />
    if (pool.initialLoading && (!pool.snapshot || (pool.snapshot.accounts.length > 0 && pool.snapshot.accounts.every(account => !account.usage)))) {
        return <><ChatGptLimitsLoading />{claudeSection}</>
    }
    // A legacy account can still have reset credits even when it reports no usage windows.
    const legacyAccount = connection.usageCards.length || overview?.resetCredits?.length || overview?.availableResetCount
        || overview?.authMode?.startsWith('chatgpt') || overview?.account?.type === 'chatgpt' || overviewError || overview?.resetCreditsError
    const noChatGpt = pool.snapshot ? !pool.snapshot.accounts.length : pool.supported === false && !legacyAccount
    if (!pool.error && noChatGpt) {
        if (claude.connection) return claudeSection
        if (claude.refreshing && !claude.failed) return <div role="status" className="text-xs text-[var(--settings-text-secondary)]">Checking provider limits…</div>
    }
    if (!pool.snapshot && (pool.supported === false || connection.usageCards.length > 0)) return <>
        {pool.error ? <SettingsNotice tone="warning">{pool.error}</SettingsNotice> : null}
        {overviewError ? <SettingsNotice tone="error">{overviewError}</SettingsNotice> : null}
        <AccountUsageLimits cards={connection.usageCards} mode={settings.assistantUsageDisplayMode} onModeChange={onModeChange}
            loading={connection.initialAccountLoading} error={overview?.usageError} fetchedAt={overview?.fetchedAt} />
        <AccountResetCreditsSection overview={overview} loading={overviewLoading} onOverviewChange={applyAccountOverview} />
        {claudeSection}
    </>
    return <><ChatGptAccountPoolSection pool={pool} mode={settings.assistantUsageDisplayMode}
        onReconnect={connection.desktopHost ? accountId => void reconnect(accountId) : undefined} reconnecting={reconnecting || connection.connectionBusy}
        onModeChange={onModeChange}
        onRefresh={() => { void loadOverview(true); void refreshClaude() }}
        notice={<OpenAIConnectionNotices connection={connection} />} />
        {claudeSection}
    </>
}
