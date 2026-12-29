import { useEffect, useState } from 'react'
import { Copy, ExternalLink } from 'lucide-react'
import { BROWSER_CLIENT_HOST_ORIGIN } from '@shared/browser-assistant-bridge'
import { isElectronRendererRuntime } from '@/lib/browser-file-url'
import { ComputerUseSettings } from './ComputerUseSettings'
import { ChromeBrowserConnectionSettings } from './ChromeBrowserConnectionSettings'
import { MobileConnectionSettings } from './MobileConnectionSettings'
import { SettingsPageTabs } from './SettingsPageTabs'
import { SettingsHoverActionButton } from './SettingsHoverActionButton'
import { createSettingsRowTargetId } from './settings-search'
import {
    SettingsNotice,
    SettingsPageContainer,
    SettingsRow,
    SettingsSection
} from './settings-layout'

type ConnectionActionStatus = {
    label: string
    tone: 'ready' | 'danger'
    detail?: string
}

export type ConnectionsSettingsView = 'device' | 'chrome' | 'mobile'

export default function ConnectionsSettings({ view = 'device' }: { view?: ConnectionsSettingsView }) {
    const desktopHost = isElectronRendererRuntime()

    return (
        <SettingsPageContainer title="Devices" navigation={<SettingsPageTabs family="devices" />}>
            {view === 'device' ? <>
                <ThisDeviceSettings desktopHost={desktopHost} />
                {desktopHost ? <ComputerUseSettings /> : null}
            </> : null}
            {view === 'chrome' ? (
                <div data-settings-search-target={createSettingsRowTargetId('Chrome browser', 'Zyra Browser extension')} tabIndex={-1}>
                    {desktopHost
                        ? <ChromeBrowserConnectionSettings />
                        : <DesktopOnlyConnectionNotice title="Chrome browser" message="Open Zyra Desktop on this computer to manage the Chrome connection." />}
                </div>
            ) : null}
            {view === 'mobile' ? (
                <div data-settings-search-target={createSettingsRowTargetId('Trusted devices', 'Other devices')} tabIndex={-1}>
                    {desktopHost
                        ? <MobileConnectionSettings />
                        : <DesktopOnlyConnectionNotice title="Mobile & trusted devices" message="Open Zyra Desktop on this computer to manage mobile and trusted-device access." />}
                </div>
            ) : null}
        </SettingsPageContainer>
    )
}

export function ThisDeviceSettings({ desktopHost }: { desktopHost: boolean }) {
    const [actionStatus, setActionStatus] = useState<ConnectionActionStatus | null>(null)

    useEffect(() => {
        if (!actionStatus || actionStatus.tone === 'danger') return
        const timer = window.setTimeout(() => setActionStatus(null), 3_000)
        return () => window.clearTimeout(timer)
    }, [actionStatus])

    const copyLocalBrowserLink = async () => {
        try {
            const result = await window.devscope.copyToClipboard(BROWSER_CLIENT_HOST_ORIGIN)
            if (!result.success) throw new Error(result.error || 'Could not copy the browser link.')
            setActionStatus({ label: 'Link copied', tone: 'ready' })
        } catch (error) {
            setActionStatus({
                label: 'Copy failed',
                tone: 'danger',
                detail: error instanceof Error ? error.message : 'Could not copy the browser link.'
            })
        }
    }

    const openLocalBrowserClient = async () => {
        try {
            const result = await window.devscope.openBrowserPreviewExternal(BROWSER_CLIENT_HOST_ORIGIN)
            if (!result.success) throw new Error(result.error || 'Could not open the local browser client.')
            setActionStatus({ label: 'Opened', tone: 'ready' })
        } catch (error) {
            setActionStatus({
                label: 'Open failed',
                tone: 'danger',
                detail: error instanceof Error ? error.message : 'Could not open the local browser client.'
            })
        }
    }

    return (
        <SettingsSection title="This device">
            <SettingsRow
                title="Zyra in your browser"
                description="Use your chats, files and approvals in a browser."
                info={<div className="space-y-2"><p>The local browser client includes projects and terminals on this computer.</p><code className="block break-all text-[11px]">{BROWSER_CLIENT_HOST_ORIGIN}</code></div>}
                status={actionStatus?.label || (desktopHost ? 'This computer' : 'Connected')}
                statusTone={actionStatus?.tone || (desktopHost ? 'info' : 'ready')}
                statusTitle={actionStatus?.detail}
                control={(
                    <>
                        <SettingsHoverActionButton label="Copy link" icon={<Copy size={13} />} variant="ghost" onClick={() => void copyLocalBrowserLink()} />
                        {desktopHost ? <SettingsHoverActionButton label="Open" accessibleLabel="Open Zyra in your browser" icon={<ExternalLink size={13} />} onClick={() => void openLocalBrowserClient()} /> : null}
                    </>
                )}
            />
            <SettingsRow
                title="Connection scope"
                description="The local browser client accepts connections from this computer only."
                status="Local only"
                statusTone="ready"
            />
        </SettingsSection>
    )
}

function DesktopOnlyConnectionNotice({ title, message }: { title: string; message: string }) {
    return (
        <SettingsSection title={title}>
            <SettingsNotice tone="neutral">{message}</SettingsNotice>
        </SettingsSection>
    )
}
