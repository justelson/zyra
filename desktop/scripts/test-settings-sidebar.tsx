import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { SettingsSidebarNavigation } from '../src/renderer/src/pages/settings/SettingsSidebarNavigation'
import { SETTINGS_DESTINATIONS, SETTINGS_NAVIGATION_ITEMS, findSettingsDestinationById, findSettingsNavigationItem, getSettingsCategoryDestinations, getSettingsCategoryEntry } from '../src/renderer/src/pages/settings/settings-navigation'

const render = (route: string, hidden = false, pluginsEnabled = true) => renderToStaticMarkup(
    <MemoryRouter initialEntries={[route]}><SettingsSidebarNavigation pluginsEnabled={pluginsEnabled} hidden={hidden} preloadRoute={() => { throw Error('Rendering must not preload page modules') }} /></MemoryRouter>
)
const anchors = (html: string) => html.match(/<a\b[^>]*>/g) || []
const appSource = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
assert.deepEqual(SETTINGS_NAVIGATION_ITEMS.map(item => item.id), ['app', 'assistant', 'workspace', 'account', 'data'])
assert.deepEqual(getSettingsCategoryDestinations('assistant').map(item => item.id), ['assistant', 'archived', 'providers', 'plugins', 'skills', 'voice', 'memory'])
assert.notEqual(findSettingsDestinationById('plugins')?.icon, findSettingsDestinationById('skills')?.icon, 'Plugins and Skills need distinct navigation icons')
assert.doesNotMatch(render('/settings/assistant', false, false), /href="\/settings\/assistant\/plugins"/, 'Plugins are hidden until enabled')
assert.ok(render('/settings/assistant/plugins').includes('aria-current="page"'), 'Plugins is reachable as an Assistant settings page')
assert.deepEqual(getSettingsCategoryDestinations('account').map(item => item.id), ['connections'])
assert.deepEqual(getSettingsCategoryDestinations('workspace').map(item => item.id), ['projects', 'files-editor', 'terminal-runtime', 'source-control', 'browser-control'])
assert.deepEqual(getSettingsCategoryDestinations('data').map(item => item.id), ['privacy', 'diagnostics', 'about'])
assert.equal(getSettingsCategoryEntry('workspace').id, 'projects')
assert.equal(getSettingsCategoryEntry('account').id, 'connections', 'the old account category opens Devices')
for (const path of ['/settings/providers', '/settings/providers/models', '/settings/providers/limits', '/settings/providers/usage', '/settings/providers/writing', '/settings/account/providers']) {
    assert.equal(findSettingsNavigationItem(path).id, 'assistant', `${path} belongs to Assistant`)
    const html = render(path)
    const assistantSection = html.slice(html.indexOf('<section aria-label="Assistant settings">'), html.indexOf('<section aria-label="Workspace settings">'))
    const providerAnchor = anchors(assistantSection).find(tag => tag.includes('href="/settings/providers"'))
    assert.ok(providerAnchor?.includes('aria-current="page"'), `${path} selects Providers under Assistant`)
}
const groupedIds = SETTINGS_NAVIGATION_ITEMS.flatMap(item => getSettingsCategoryDestinations(item.id).map(page => page.id))
const primary = SETTINGS_DESTINATIONS.filter(destination => !destination.parentId)
assert.equal(new Set(groupedIds).size, primary.length)
assert.equal(groupedIds.length, primary.length, 'each primary destination belongs to exactly one visible group')
for (const destination of SETTINGS_DESTINATIONS) {
    assert.ok(appSource.includes(`<Route path="${destination.to.slice('/settings/'.length)}" element={<`), 'each page remains wired to its real route')
    for (const route of [destination.to, ...(destination.legacyPaths || [])]) {
        const html = render(route)
        const active = anchors(html).filter(tag => tag.includes('aria-current="page"'))
        assert.equal(active.length, 1, 'canonical and legacy links identify exactly one current page')
        const parent = SETTINGS_DESTINATIONS.find(page => page.id === (destination.parentId || destination.id))!
        assert.ok(active[0].includes(`href="${parent.to}"`))
        assert.equal(anchors(html).length, primary.length, 'all primary pages are available without expanding a category')
        assert.ok(!html.includes('<button') && !html.includes('aria-expanded'), 'group headings cannot add a hidden navigation step')
        for (const page of primary) assert.equal(anchors(html).filter(tag => tag.includes(`href="${page.to}"`)).length, 1)
    }
}
for (const category of SETTINGS_NAVIGATION_ITEMS) {
    assert.ok(appSource.includes(`<Route path="${category.id}" element={<SettingsCategoryRedirect categoryId="${category.id}" />}`), 'legacy category URLs redirect to a useful entry page')
}
assert.ok(render('/settings/app/general', true).startsWith('<div hidden=""'), 'search can hide and restore the same navigation component')
const styles = readFileSync(new URL('../src/renderer/src/index.css', import.meta.url), 'utf8')
assert.match(styles, /\.settings-sidebar-scrollbar,\s*\.settings-content-scrollbar\s*\{\s*scrollbar-gutter: stable;/)
console.log('Settings sidebar: one-click destinations with nested-view ownership, five groups, current/legacy routes, category redirects and stable scroll space: ok')
