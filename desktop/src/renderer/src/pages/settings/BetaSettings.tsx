import { isElectronRendererRuntime } from '@/lib/browser-file-url'
import { useSettings } from '@/lib/settings'
import { usePluginDirectory } from '../plugins/usePluginDirectory'
import { isPluginOptInEnabled } from '../plugins/usePluginsEnabled'
import { SettingsButton, SettingsNotice, SettingsPageContainer, SettingsRow, SettingsSection, SettingsSwitch } from './settings-layout'

export default function BetaSettings() {
    const { settings, updateSettings, preferencesHydrated, preferencesError } = useSettings()
    const desktopHost = isElectronRendererRuntime()
    const directory = usePluginDirectory(desktopHost, null, { includeProjects: false })
    const { catalog, busy, loading, error } = directory

    return <SettingsPageContainer title="Beta">
        <SettingsSection title="Beta features">
            <SettingsRow
                title="Plugins"
                description={desktopHost ? 'Show Plugins in the sidebar and Settings. Turning this off keeps installed plugins and their permissions.' : 'Manage plugins in Zyra Desktop.'}
                control={<SettingsSwitch
                    label="Enable plugins"
                    checked={isPluginOptInEnabled(catalog)}
                    disabled={!desktopHost || !catalog || busy || loading}
                    onCheckedChange={pluginsEnabled => void directory.updateAppViewSettings({ pluginsEnabled })}
                />}
            />
            {error ? <div role="alert" className="flex items-center justify-between gap-3 px-4 py-2">
                <SettingsNotice tone="error">{error}</SettingsNotice>
                <SettingsButton disabled={busy || loading} onClick={() => void directory.loadCatalog()}>Retry</SettingsButton>
            </div> : null}
            <SettingsRow
                title="Prompt prediction"
                description="Suggest replies using extra tokens and keep them on this device until your next message."
                info="Hold Tab and press 1–5 to preview, then tap Tab to insert the full draft. Esc hides suggestions and Tab brings them back."
                control={<SettingsSwitch
                    label="Prompt prediction"
                    checked={settings.assistantPromptPredictionEnabled === true}
                    disabled={!desktopHost || !preferencesHydrated}
                    onCheckedChange={assistantPromptPredictionEnabled => void updateSettings({ assistantPromptPredictionEnabled })}
                />}
            />
            <SettingsRow
                title="Background compaction"
                description="Prepare a summary early before context fills up, which may use additional tokens."
                control={<SettingsSwitch
                    label="Background compaction"
                    checked={settings.assistantBackgroundCompactionEnabled === true}
                    disabled={!preferencesHydrated}
                    onCheckedChange={assistantBackgroundCompactionEnabled => void updateSettings({ assistantBackgroundCompactionEnabled })}
                />}
            />
            {preferencesError ? <SettingsNotice tone="error">{preferencesError}</SettingsNotice> : null}
        </SettingsSection>
    </SettingsPageContainer>
}
