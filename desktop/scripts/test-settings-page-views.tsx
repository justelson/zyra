import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { SETTINGS_PAGE_VIEWS, type SettingsPageFamily } from '../src/renderer/src/pages/settings/settings-page-views'
import { SETTINGS_DESTINATIONS, SETTINGS_NAVIGATION_ITEMS, findSettingsDestination, getSettingsCategoryDestinations } from '../src/renderer/src/pages/settings/settings-navigation'
import { SETTINGS_SEARCH_TARGETS, createSettingsRowTargetId, findAllSettingsSearchMatches, findSettingsSearchTargets, resolveSettingsSearchLocation } from '../src/renderer/src/pages/settings/settings-search'
import { SettingsPageTabs } from '../src/renderer/src/pages/settings/SettingsPageTabs'
import { AppearanceAccentPicker } from '../src/renderer/src/pages/settings/appearance/AppearanceAccentPicker'
import { ACCENT_COLORS, SettingsProvider } from '../src/renderer/src/lib/settings'
import { ChatDefaultsSettings } from '../src/renderer/src/pages/settings/ChatDefaultsSettings'
import ProviderModelsPage from '../src/renderer/src/pages/settings/providers/ProviderModelsPage'
import { PickerVisibility } from '../src/renderer/src/pages/settings/providers/PickerVisibility'
import { invalidateSettingsModels, rememberSettingsModels } from '../src/renderer/src/pages/settings/settings-model-catalog-cache'
import { SettingsSidebarNavigation } from '../src/renderer/src/pages/settings/SettingsSidebarNavigation'

const source = (name: string) => readFileSync(new URL(`../src/renderer/src/${name}`, import.meta.url), 'utf8')
const app = source('App.tsx')
const routes = new Set([...app.matchAll(/<Route path="([^"]+)"/g)].map(match => `/settings/${match[1]}`))
const primary = SETTINGS_NAVIGATION_ITEMS.flatMap(group => getSettingsCategoryDestinations(group.id))
assert.equal(primary.length, 20, 'Beta is a standalone destination alongside the existing settings pages')
assert.ok(primary.some(page => page.to === '/settings/beta' && page.label === 'Beta'))
assert.deepEqual(getSettingsCategoryDestinations('assistant').map(page => page.label), ['Chats', 'Archived chats', 'Providers', 'Plugins', 'Skills', 'Voice', 'Context & memory'])
assert.deepEqual(getSettingsCategoryDestinations('account').map(page => page.label), ['Devices'])
assert.ok(primary.every(page => !/OpenAI|AI providers/.test(page.label)))
for (const page of SETTINGS_DESTINATIONS) {
    assert.equal(findSettingsDestination(page.to)?.id, page.id, 'the most specific inner route wins over its parent')
    assert.ok(routes.has(page.to), `${page.id} has a real route`)
    assert.ok(SETTINGS_SEARCH_TARGETS[page.id]?.length, `${page.id} has searchable controls`)
    assert.equal(new Set(SETTINGS_SEARCH_TARGETS[page.id].map(target => target.targetId)).size, SETTINGS_SEARCH_TARGETS[page.id].length)
    const markup = renderToStaticMarkup(<MemoryRouter initialEntries={[page.to]}><SettingsSidebarNavigation pluginsEnabled preloadRoute={() => {}} /></MemoryRouter>)
    assert.equal((markup.match(/aria-current="page"/g) || []).length, 1, `${page.id} highlights exactly one sidebar parent`)
    const parent = SETTINGS_DESTINATIONS.find(value => value.id === (page.parentId || page.id))!
    const activeTag = markup.match(/<a\b[^>]*aria-current="page"[^>]*>/)?.[0] || ''
    assert.ok(activeTag.includes(`href="${parent.to}"`), `${page.id} highlights ${parent.id}`)
    for (const target of SETTINGS_SEARCH_TARGETS[page.id]) assert.equal(resolveSettingsSearchLocation(page.id, target.targetId)?.pathname, page.to, `${page.id}: ${target.label} stays on its owning view`)
}
for (const [family, views] of Object.entries(SETTINGS_PAGE_VIEWS)) for (const view of views) {
    const html = renderToStaticMarkup(<MemoryRouter initialEntries={[view.to]}><SettingsPageTabs family={family as SettingsPageFamily} /></MemoryRouter>)
    assert.equal((html.match(/aria-current="page"/g) || []).length, 1, `${family}/${view.id} has one current inner view`)
}
for (const [oldPage, section, label, destination] of [
    ['general', 'Interface', 'Chat rail', '/settings/app/appearance/layout'],
    ['assistant', 'Assistant defaults', 'Model', '/settings/assistant/chat-defaults'],
    ['assistant', 'Assistant defaults', 'Permission mode', '/settings/assistant/chat-defaults'],
    ['assistant', 'Output and history', 'Canonical diagnostics', '/settings/data/diagnostics'],
    ['assistant', 'Reasoning and context', 'Context limit', '/settings/assistant/memory'],
    ['appearance', 'Theme', 'UI font', '/settings/app/appearance/typography'],
    ['appearance', 'Theme', 'Accent primary', '/settings/app/appearance/colors'],
    ['about', 'Terminal', 'zyra command', '/settings/workspace/terminal'],
    ['account', 'OpenAI connections', 'ChatGPT subscription', '/settings/providers']
]) assert.equal(resolveSettingsSearchLocation(oldPage, createSettingsRowTargetId(section, label))?.pathname, destination)

for (const query of ['default model', 'new chat model']) {
    assert.deepEqual(findAllSettingsSearchMatches(query).map(match => match.target?.label || match.destination.description), [], `${query} must not advertise a separate model setting`)
}
const defaults = renderToStaticMarkup(<SettingsProvider><ChatDefaultsSettings /></SettingsProvider>)
assert.match(defaults, /last model.*chose in the composer/)
assert.doesNotMatch(defaults, /Default assistant model|Default model/)
const choices = findSettingsSearchTargets('chat-defaults', 'composer choices')[0]
assert.ok(choices && defaults.includes(`data-settings-search-target="${choices.targetId}"`))
for (const label of ['Model', 'Reasoning effort', 'Permission mode']) {
    assert.equal(resolveSettingsSearchLocation('assistant', createSettingsRowTargetId('Assistant defaults', label))?.targetId, choices.targetId)
}
assert.equal(findSettingsSearchTargets('chat-defaults', 'new chats')[0]?.targetId, choices.targetId)

const renderEmptyPicker = (loading: boolean, loadError: string | null = null) => renderToStaticMarkup(
    <PickerVisibility models={[]} hidden={new Set()} lastPickedModel="" titleModel="" loading={loading} loadError={loadError} onRefresh={() => {}} />
)
assert.match(renderEmptyPicker(true), /disabled=""[\s\S]*Refresh[\s\S]*Loading models/)
const failed = renderEmptyPicker(false, 'Catalog request failed')
assert.match(failed, /Refresh[\s\S]*Catalog request failed/)
assert.doesNotMatch(failed, /No models available/)
const empty = renderEmptyPicker(false)
assert.match(empty, /Model picker[\s\S]*Refresh[\s\S]*Visible models[\s\S]*No models available/)
assert.doesNotMatch(empty, /Manage \(|No models match/)
rememberSettingsModels([{ id: 'claude-code/example', label: 'Example' }, { id: 'anthropic/example', label: 'Example' }])
const models = renderToStaticMarkup(<SettingsProvider><ProviderModelsPage /></SettingsProvider>)
invalidateSettingsModels()
assert.doesNotMatch(models, /New chats|Default model|Default assistant model/)
assert.match(models, /Model picker[\s\S]*Refresh[\s\S]*Manage \(2 of 2\)[\s\S]*Automatic titles[\s\S]*aria-label="Chat title model"[\s\S]*Delegated work/)
for (const query of ['visible models', 'title refresh model', 'refresh chat titles']) {
    const target = findSettingsSearchTargets('provider-models', query)[0]
    assert.ok(target && models.includes(`data-settings-search-target="${target.targetId}"`), `${query} lands on the actual row`)
}

assert.deepEqual(SETTINGS_PAGE_VIEWS.files.map(view => view.label), ['Preview', 'Editor'])
assert.equal(resolveSettingsSearchLocation('files-editor', createSettingsRowTargetId('File preview', 'Python run target')), null)
assert.equal(resolveSettingsSearchLocation('terminal-runtime', createSettingsRowTargetId('Terminal', 'Preview panel height')), null)
assert.match(app, /path="workspace\/files\/run" element=\{<Navigate to="\/settings\/workspace\/files" replace \/>\}/)

const accents = renderToStaticMarkup(<AppearanceAccentPicker value={ACCENT_COLORS[0]} background="#000000" onChange={() => {}} />)
assert.equal((accents.match(/type="radio"/g) || []).length, ACCENT_COLORS.length, 'accent choices use native keyboard-operable radios')
assert.equal((accents.match(/checked=""/g) || []).length, 1)
assert.match(source('pages/settings/AppearanceSettings.tsx'), /useAppearanceSettingsController\(view === 'typography'\)/, 'theme and layout views do not fetch font-management data')
assert.match(source('pages/settings/MemorySettings.tsx'), /overview\.memoryDirectory[\s\S]*overview\.sessionsDirectory[\s\S]*overview\.cliPath/, 'the real memory locations remain available in Inspect')
const controller = source('pages/settings/providers/useOpenAIAccountSettings.ts')
assert.match(controller, /if \(!usageActive\) return\s+const polling = startAccountOverviewPolling/)
assert.match(controller, /if \(desktopHost && connectionsActive\) void loadConnectionState/)
assert.match(controller, /polling\.dispose\(\)/)
assert.match(source('pages/settings/AccountSettings.tsx'), /useOpenAIAccountSettings\(\{ usageActive: true \}\)/)
assert.match(source('pages/settings/providers/ProviderConnections.tsx'), /useOpenAIAccountSettings\(\{ connectionsActive: true \}\)/)
assert.doesNotMatch(source('pages/settings/ModelProviderConnections.tsx'), /<AgentRoleModels/)
assert.match(source('pages/settings/SettingsShell.tsx'), /details\.open = true/, 'search reveals collapsed details before focusing a control')
console.log('Settings views: 20 primary pages, routed inner views, parent selection, migrated search, scoped provider reads and writing-provider boundaries: ok')
