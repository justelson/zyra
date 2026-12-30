import { buildMetadata, isPreviewDistribution } from '@shared/distribution-identity'
import { Download, RefreshCw, Rocket } from 'lucide-react'
import { getUpdateActionLabel, useAppUpdates } from '@/lib/app-updates'
import { formatDesktopVersion, resolveDesktopBuildChannel } from '@/lib/release-build-metadata'
import { useWindowChrome } from '@/lib/useWindowChrome'
import { getZyraPlatformLabel } from '@shared/platform-window-chrome'
import { SettingsDetails } from './SettingsDetails'
import { SettingsActionsMenu } from './SettingsActionsMenu'
import { AboutLinks } from './AboutLinks'
import { RuntimeLifecycleSection } from './RuntimeLifecycleSection'
import { SettingsKeyValueList } from './SettingsKeyValueList'
import { createSettingsRowTargetId } from './settings-search'
import { getSettingsUpdateAction } from './settings-update-action'
import {
    SettingsButton,
    SettingsNotice,
    SettingsPageContainer,
    SettingsRow,
    SettingsSection
} from './settings-layout'

// Keep this in sync with the compact TUI brand source in src/zyra-logo.mjs.
const ZYRA_ASCII_LOGO = [
    '┏━━━┳┓ ┏┳━┳━━┓',
    '┣━━┃┃┃ ┃┃┏┫┏┓┃',
    '┃┃━━┫┗━┛┃┃┃┏┓┃',
    '┗━━━┻━┓┏┻┛┗┛┗┛',
    '    ┏━┛┃',
    '    ┗━━┛'
] as const

export default function AboutSettings() {
    const { runtime } = useWindowChrome()
    const {
        updateState,
        pendingAction,
        actionError,
        openModal,
        checkForUpdates,
        downloadUpdate,
        installUpdate,
        skippedVersion,
        skipAvailableVersion,
        remindLater,
        clearSkippedVersion,
        resumePreviousAgent
    } = useAppUpdates()

    const busy = pendingAction !== null
    const updateStatus = updateState?.status ?? 'idle'
    const updatesEnabled = updateState?.enabled === true
    const primaryUpdateAction = getSettingsUpdateAction(updateStatus, updatesEnabled, busy)
    const availableVersion = updateState?.availableDisplayVersion || updateState?.availableVersion || null
    const downloadedVersion = updateState?.downloadedDisplayVersion || updateState?.downloadedVersion || null
    const checkedAt = updateState?.checkedAt ? new Date(updateState.checkedAt) : null
    const checkedAtLabel = checkedAt && !Number.isNaN(checkedAt.getTime()) ? checkedAt.toLocaleString() : null
    const packageVersion = updateState?.currentVersion || runtime.appVersion || __ZYRA_DESKTOP_VERSION__
    const displayVersion = isPreviewDistribution() ? `v${packageVersion}` : updateState?.currentDisplayVersion || formatDesktopVersion(packageVersion)
    const releaseChannel = resolveDesktopBuildChannel(packageVersion, isPreviewDistribution() || import.meta.env.DEV)
    const platformLabel = getZyraPlatformLabel(runtime.platform)
    const runtimeLabel = runtime.platform === 'browser'
        ? `Hosted by Zyra Desktop · ${runtime.architecture}`
        : `Electron ${runtime.electronVersion || 'unknown'} · ${runtime.architecture}`

    const checkAgain = () => {
        clearSkippedVersion()
        void checkForUpdates()
    }
    const updateError = actionError || (updateStatus === 'error' ? updateState?.message || 'Update failed' : null)
    const updateTitle = updateState?.installationRecovery ? getUpdateActionLabel(updateState)
        : updateError ? <span role="alert" className="text-[var(--status-danger)]">Update failed</span>
        : !updatesEnabled ? (import.meta.env.DEV ? 'Development build' : 'Manual updates')
        : updateStatus === 'idle' || (updateStatus === 'up-to-date' && !updateState?.checkedAt) ? `Installed: ${displayVersion}`
        : getUpdateActionLabel(updateState)
    const updateHint = updateState?.installationRecovery ? 'Review the previous installation in Update Center.'
        : !updatesEnabled ? (import.meta.env.DEV ? 'Automatic updates are off when running from source.' : 'Download new versions from Releases.')
        : updateStatus === 'downloaded' ? 'Review running work before restarting.'
        : updateStatus === 'available' || updateStatus === 'downloading' ? `Installed: ${displayVersion}`
        : checkedAtLabel ? `Last checked ${checkedAtLabel}` : 'Not checked in this session'
    const updateMenu = [
        ...(updateStatus === 'available' ? [
            { id: 'later', label: 'Remind later', onSelect: remindLater },
            { id: 'skip', label: 'Skip this version', onSelect: skipAvailableVersion }
        ] : []),
        ...(primaryUpdateAction.id !== 'check' ? [{ id: 'check', label: 'Check for newer updates', onSelect: checkAgain }] : []),
        { id: 'center', label: 'Open Update Center', onSelect: openModal }
    ]

    return (
        <SettingsPageContainer navigation={<></>}>
            <div className="flex flex-col items-center px-1 pt-1 text-center">
                <h1 className="sr-only">About Zyra</h1>
                <pre role="img" aria-label="Zyra" className="select-none text-left font-mono text-[12px] leading-[1.15] text-[var(--accent-primary)]">{ZYRA_ASCII_LOGO.join('\n')}</pre>
                <div className="mt-3 flex flex-col items-center justify-center gap-1">
                    <span className="text-[18px] font-medium text-[var(--settings-text)]">{isPreviewDistribution() ? 'Zyra Dev' : 'Zyra'}</span>
                    <span aria-label="App version" className="font-mono text-[11px] text-[var(--settings-text-muted)]">{displayVersion}</span>
                </div>
                <p className="mt-2 max-w-[34rem] text-[12px] leading-5 text-[var(--settings-text-secondary)]">Your projects, providers and tools.</p>
            </div>

            <SettingsSection title="Updates">
                {!updateState ? <SettingsNotice>Loading the desktop update service…</SettingsNotice> : <SettingsRow
                    searchTargetId={createSettingsRowTargetId('Updates', 'Update status')}
                    title={updateTitle}
                    description={updateHint}
                    info={updateError || updateState.disabledReason}
                    control={<div className="flex items-center gap-1" tabIndex={-1} data-settings-search-target={createSettingsRowTargetId('Updates', 'Update actions')}>
                        {primaryUpdateAction.disabled || updateState.installationRecovery ? <SettingsButton onClick={openModal}>Open Update Center</SettingsButton> : <>
                            <SettingsButton variant={primaryUpdateAction.id === 'install' ? 'accent' : 'outline'}
                                onClick={primaryUpdateAction.id === 'download' ? downloadUpdate : primaryUpdateAction.id === 'install' ? installUpdate : checkAgain}>
                                {primaryUpdateAction.id === 'download' ? <Download size={12} /> : primaryUpdateAction.id === 'install' ? <Rocket size={12} /> : <RefreshCw size={12} />}
                                {primaryUpdateAction.label}
                            </SettingsButton>
                            <div tabIndex={-1} data-settings-search-target={updateStatus === 'available' ? createSettingsRowTargetId('Updates', 'Defer this update') : undefined}>
                                <SettingsActionsMenu iconOnly ariaLabel="More update options" items={updateMenu} />
                            </div>
                        </>}
                    </div>}
                />}
                {updateState?.installRecoveryAvailable && window.devscope.updates.resumePreviousAgent ? <SettingsRow title="Previous update" description="Installation did not finish." info="Resume the verified previous agent only after the installer has closed. Partially replaced code requires an installation repair." control={<SettingsButton disabled={busy} onClick={() => void resumePreviousAgent()}>Resume agent</SettingsButton>} /> : null}
                <SettingsDetails label="Update details">
                    <SettingsKeyValueList label="Update details" items={[
                        { id: 'checked', label: 'Last checked', value: checkedAtLabel || 'Not this session' },
                        { id: 'available', label: 'Available version', value: availableVersion || 'None', searchTargetId: createSettingsRowTargetId('Updates', 'Available version') },
                        { id: 'downloaded', label: 'Downloaded version', value: downloadedVersion || 'None', searchTargetId: createSettingsRowTargetId('Updates', 'Downloaded version') },
                        { id: 'progress', label: 'Download progress', value: updateStatus === 'downloading' ? updateState?.downloadPercent == null ? 'In progress' : `${Math.round(updateState.downloadPercent)}%` : 'Inactive', searchTargetId: createSettingsRowTargetId('Updates', 'Download progress') },
                        { id: 'skipped', label: 'Skipped version', value: skippedVersion ? <span className="inline-flex flex-wrap items-center justify-end gap-2">{skippedVersion}<SettingsButton variant="ghost" onClick={clearSkippedVersion}>Clear skip</SettingsButton></span> : 'None', searchTargetId: createSettingsRowTargetId('Updates', 'Skipped version') }
                    ]} />
                </SettingsDetails>
            </SettingsSection>

            <RuntimeLifecycleSection />

            <SettingsSection title="About Zyra">
                <SettingsKeyValueList label="About Zyra" items={[
                    { id: 'version', label: 'Version', value: displayVersion, searchTargetId: createSettingsRowTargetId('About Zyra', 'Version') },
                    { id: 'license', label: 'License', value: 'Apache-2.0', searchTargetId: createSettingsRowTargetId('About Zyra', 'License') }
                ]} />
                <SettingsDetails label="Build details">
                    <SettingsKeyValueList label="Build details" items={[
                        { id: 'package', label: 'Package version', value: packageVersion, searchTargetId: createSettingsRowTargetId('About Zyra', 'Package version') },
                        ...(buildMetadata.sourceSha ? [{ id: 'source', label: 'Source commit', value: <span className="break-all font-mono">{buildMetadata.sourceSha}</span>, searchTargetId: createSettingsRowTargetId('About Zyra', 'Source commit') }] : []),
                        { id: 'channel', label: 'Release channel', value: releaseChannel, searchTargetId: createSettingsRowTargetId('About Zyra', 'Release channel') },
                        { id: 'platform', label: 'Platform', value: platformLabel, searchTargetId: createSettingsRowTargetId('About Zyra', 'Platform') },
                        { id: 'runtime', label: 'Application stack', value: runtimeLabel, searchTargetId: createSettingsRowTargetId('About Zyra', 'Application stack') }
                    ]} />
                </SettingsDetails>
            </SettingsSection>

            <AboutLinks />
        </SettingsPageContainer>
    )
}
