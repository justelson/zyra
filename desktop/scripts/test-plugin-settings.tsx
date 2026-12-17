import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { makePluginDirectoryFixture } from './fixtures/plugin-directory-data'

const catalog = makePluginDirectoryFixture()
let desktopHost = true
const preferences = { assistantBackgroundCompactionEnabled: false, assistantPromptPredictionEnabled: false }
mock.module('../src/renderer/src/lib/settings', () => ({ useSettings: () => ({ settings: preferences, preferencesHydrated: true, updateSettings: async () => {} }) }))
const directory = {
    catalog: { ...catalog, plugins: [] } as typeof catalog | null,
    busy: false,
    loading: false,
    error: null as string | null,
    notice: null as string | null,
    projects: [],
    updateAppViewSettings: async () => {},
    updatePluginState: async () => {},
}
mock.module('../src/renderer/src/lib/browser-file-url', () => ({ isElectronRendererRuntime: () => desktopHost }))
mock.module('../src/renderer/src/lib/assistant/store', () => ({ useAssistantStoreSelector: () => null }))
mock.module('../src/renderer/src/pages/plugins/usePluginDirectory', () => ({ usePluginDirectory: () => directory }))
mock.module('../src/renderer/src/pages/plugins/AssistantPluginDetail', () => ({ AssistantPluginDetail: () => <div>Plugin detail</div> }))
const { default: PluginsSettings } = await import('../src/renderer/src/pages/settings/PluginsSettings')
const { default: BetaSettings } = await import('../src/renderer/src/pages/settings/BetaSettings')
const { SettingsSidebarNavigation } = await import('../src/renderer/src/pages/settings/SettingsSidebarNavigation')
const { findAllSettingsSearchMatches } = await import('../src/renderer/src/pages/settings/settings-search')
const renderBeta = () => renderToStaticMarkup(<MemoryRouter initialEntries={['/settings/beta']}><BetaSettings /></MemoryRouter>)
const renderSidebar = (pluginsEnabled: boolean) => renderToStaticMarkup(<MemoryRouter initialEntries={['/settings/beta']}><SettingsSidebarNavigation pluginsEnabled={pluginsEnabled} preloadRoute={() => {}} /></MemoryRouter>)
const render = (route = '/settings/assistant/plugins') => renderToStaticMarkup(<MemoryRouter initialEntries={[route]}><PluginsSettings /></MemoryRouter>)

catalog.appViews.enabled = false
let html = renderBeta()
assert.match(html, /aria-label="Prompt prediction" aria-checked="false"/)
preferences.assistantPromptPredictionEnabled = true
assert.match(renderBeta(), /aria-label="Prompt prediction" aria-checked="true"/)
assert.match(html, /aria-label="Enable plugins" aria-checked="false"/)
assert.match(html, /aria-label="Background compaction" aria-checked="false"/)
assert.match(html, /early.*may use additional tokens/)
assert.match(renderSidebar(false), /href="\/settings\/beta"/)
assert.doesNotMatch(renderSidebar(false), /href="\/settings\/assistant\/plugins"/)
assert.match(renderSidebar(true), /href="\/settings\/assistant\/plugins"/)
assert.ok(!findAllSettingsSearchMatches('plugins').some(match => match.destination.id === 'plugins'))
assert.ok(findAllSettingsSearchMatches('plugins', true).some(match => match.destination.id === 'plugins'))
for (const query of ['plugins', 'background compaction', 'prompt prediction']) {
    const match = findAllSettingsSearchMatches(query).find(match => match.destination.id === 'beta')
    assert.ok(match?.target && html.includes(`data-settings-search-target="${match.target.targetId}"`), `${query} finds the Beta switch`)
}
assert.doesNotMatch(render(), /Enable plugins|Show app views in Chat|Browse store/)
directory.catalog!.pluginsEnabled = true
assert.match(renderBeta(), /aria-label="Enable plugins" aria-checked="true"/)
html = render()
assert.doesNotMatch(html, /Enable plugins|Background compaction/)
assert.match(html, /zyra-settings-row/, 'app views uses the shared settings row')
assert.match(html, /<h3[^>]*text-\[13px\][^>]*>Show app views in Chat<\/h3>/, 'labels use the settings typography')
assert.match(html, /<p[^>]*text-\[var\(--settings-text-secondary\)\][^>]*>Interactive views/, 'helper copy uses settings colors without plugin wrapper variables')
assert.match(html, /role="switch"[^>]*aria-checked="false"/)
assert.doesNotMatch(html, /Open app views/)
assert.match(html, /No plugins installed\./)
assert.equal((html.match(/Browse store<\/button>/g) || []).length, 1, 'one labeled browse action serves empty and populated states')
assert.match(html, /<button[^>]*border-\[var\(--settings-border\)\][^>]*>[\s\S]*?Browse store<\/button>/, 'browse uses the shared settings button')
assert.doesNotMatch(html, /class="plugin-(?:detail-row|button|icon-button|help)/, 'store styles do not leak into settings controls or empty states')
assert.ok(html.indexOf('Installed plugins') < html.indexOf('Show app views in Chat'), 'installed plugins are the primary workflow')

catalog.appViews.enabled = true
catalog.appViews.displayMode = 'automatic'
directory.busy = true
html = render()
assert.match(html, /aria-label="Open app views"/)
assert.match(html, /<option value="automatic" selected="">Automatically<\/option>/)
assert.match(html, /role="switch"[^>]*disabled=""/)
assert.match(html, /<select[^>]*disabled=""/)

directory.busy = false
directory.catalog = { ...catalog, pluginsEnabled: true, pluginsOptedIn: false }
assert.doesNotMatch(render(), /Browse store/, 'legacy installed plugins do not imply explicit opt-in')
assert.doesNotMatch(render(`/settings/assistant/plugins?plugin=${catalog.plugins[0].id}`), /Plugin detail/)
preferences.assistantBackgroundCompactionEnabled = true
assert.match(renderBeta(), /aria-label="Enable plugins" aria-checked="false"/)
assert.match(renderBeta(), /aria-label="Background compaction" aria-checked="true"/)
directory.catalog = { ...catalog, pluginsEnabled: true, pluginsOptedIn: true }
html = render()
assert.match(html, /aria-label="Installed Plugins"/)
assert.match(html, /aria-label="Open Review Helper"/)
assert.match(html, /aria-label="Keep Review Helper active"/)
assert.match(html, /aria-label="Search installed plugins"/)
assert.match(html, /plugin-settings-version/)
assert.doesNotMatch(html, /No plugins installed\./)
assert.equal((html.match(/Browse store<\/button>/g) || []).length, 1)
assert.match(render('/settings/assistant/plugins?plugin=missing'), /role="alert"[^>]*>That plugin is no longer installed\./)
assert.match(render(`/settings/assistant/plugins?plugin=${catalog.plugins[0].id}`), /Plugin detail/)

directory.catalog = null
directory.loading = true
assert.match(render(), /role="status"[^>]*>Loading plugins/)
desktopHost = false
assert.match(render(), /Manage plugins in Zyra Desktop\./)
desktopHost = true
directory.loading = false
directory.error = 'Fixture error'
html = renderBeta()
assert.match(html, /aria-label="Enable plugins" aria-checked="false" disabled=""/)
assert.match(html, /aria-label="Background compaction" aria-checked="true" class=/, 'plugin service failure does not block compaction')
assert.match(render(), /role="alert"[\s\S]*Fixture error/)
directory.error = null
directory.notice = 'Fixture notice'
assert.match(render(), /role="status"[\s\S]*Fixture notice/)
console.log('Beta switches, opt-in navigation and search, installed plugins and app views: ok')
