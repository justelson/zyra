import assert from 'node:assert/strict'
import { interfacePatch, readInterface } from '../src/main/assistant/agent-interface'
import { getThemeDefinition } from '../src/shared/preferences/theme-catalog'
import { presetAccent, resolveInterfaceTheme, validateThemeLibrary } from '../src/shared/preferences/interface-themes'
import { compileInterfaceCss } from '../src/shared/preferences/interface-theme-css'
import { DEFAULT_ROW_LAYOUT, ROW_LAYOUT_PRESETS } from '../src/shared/sidebar-row-layout'
import { sanitizeDevicePreferenceValue } from '../src/main/setup/device-preferences-service'

const theme = {
    name: 'Harbor', appearance: 'dark', canvas: '#092335', accent: '#23b6d4',
    variants: { light: { bg: '#f8ffff' } }, css: '[data-zyra-part="chat.composer"]:hover { border-radius: 18px }'
} as const
const custom = { baseTheme: 'vercel', tokens: getThemeDefinition('vercel').tokens,
    accentColor: presetAccent('vercel'), uiFont: 'bricolage', codeFont: 'jetbrains' }
const prefs = { appearanceCustomTheme: custom, appearanceCustomThemeActive: true, appearanceThemeMode: 'dark' }
const create = { themeId: 'harbor', theme, sidebarRowLayout: 'Title first' }
const saved = { ...prefs, ...interfacePatch(prefs, create) }
const builtin = { ...saved, ...interfacePatch(saved, { themeId: 'paper-light' }) }
assert.equal(readInterface(builtin).current.themeId, 'paper-light')
assert.equal((readInterface(builtin, 'harbor').theme as typeof theme).name, 'Harbor')
assert.equal(readInterface(builtin).saved.some(entry => entry.id === 'custom'), true)
const again = { ...builtin, ...interfacePatch(builtin, { themeId: 'harbor', appearance: 'system' }) }
assert.equal(readInterface(again).current.themeId, 'harbor')
assert.deepEqual(readInterface(again).sidebarRowLayout, ROW_LAYOUT_PRESETS['Title first'])
const hoverAreas = ['sidebar.chatRow', 'sidebar.projectRow', 'chat.userMessage', 'chat.assistantMessage', 'chat.composer',
    'workspace.inspectorTab', 'workspace.terminalSession', 'workspace.fileShortcut', 'workspace.fileRow', 'workspace.fileHeader', 'workspace.resourceVersion']
const hoverEdits = hoverAreas.map(part => ({ part, property: 'actionVisibility', value: 'always' }))
const customized = { ...again, ...interfacePatch(again, { edits: [...hoverEdits, { part: 'sidebar.chatRow', property: 'modelHover', value: 'fade' }] }) }
assert.deepEqual(readInterface(customized).sidebarRowLayout, readInterface(again).sidebarRowLayout)
for (const { part } of hoverEdits) assert.equal(readInterface(customized).overrides[part].actionVisibility, 'always')
assert.equal(readInterface(customized).overrides['sidebar.chatRow'].modelHover, 'fade')
const reset = interfacePatch(customized, { edits: [{ part: 'sidebar.chatRow', property: 'modelHover', value: 'truncate' }] })
assert.deepEqual(readInterface({ ...customized, ...reset }).overrides['sidebar.chatRow'], { actionVisibility: 'always' })
const restored = { ...again, ...interfacePatch(again, { themeId: 'custom' }) }
assert.equal(readInterface(restored).current.themeId, 'custom')
assert.deepEqual(readInterface(restored).theme, custom)
assert.equal(readInterface(restored).current.appearance, 'dark')
assert.deepEqual(readInterface({ ...again, ...interfacePatch(again, { sidebarRowLayout: {} }) }).sidebarRowLayout, DEFAULT_ROW_LAYOUT)
assert.deepEqual(resolveInterfaceTheme(theme, 'vercel').tokens.bg, theme.canvas)
assert.equal(resolveInterfaceTheme(theme, 'paper-light').tokens.bg, '#f8ffff')
for (const [key, value] of Object.entries(interfacePatch(again, { themeId: 'custom' }))) {
    assert.deepEqual(sanitizeDevicePreferenceValue(key, value), value, key)
}
for (const invalid of [
    { themeId: 'custom', appearance: 'light' }, { themeId: 'paper-light', theme },
    { themeId: 'absent' }, { themeId: 'constructor', theme }, { theme: {} },
    { ...create, theme: { ...theme, canvas: '#000' } }, { ...create, theme: { ...theme, baseTheme: 'paper-light' } },
    { ...create, theme: { ...theme, colors: { unregistered: '#ff0000' } } },
    { appearance: ['dark'] }, { appearance: 'auto' }, { wallpaper: { url: 'https://example.invalid' } },
    { edits: [{ part: 'permission.approval', property: 'radius', value: 4 }] },
    { edits: [{ part: 'permission.approval', property: 'actionVisibility', value: 'hover' }] },
    { edits: [{ part: 'sidebar.chatRow', property: 'modelHover', value: 'unknown' }] },
    { edits: [{ part: 'chat.composer', property: 'actionVisibility', value: 'hidden' }] },
    { sidebarRowLayout: { ...DEFAULT_ROW_LAYOUT, middle: [], hidden: ['title', 'workspace'] } },
    { sidebarRowLayout: { ...DEFAULT_ROW_LAYOUT, middle: ['title', 'title:wrap'] } },
    { sidebarRowLayout: { ...DEFAULT_ROW_LAYOUT, middle: ['title:compact'] } },
    { sidebarRowLayout: { ...DEFAULT_ROW_LAYOUT, keep: ['top'] } }
]) assert.throws(() => interfacePatch(again, invalid), JSON.stringify(invalid))
assert.throws(() => interfacePatch({}, { themeId: 'custom' }))
assert.throws(() => validateThemeLibrary({ selected: null, themes: Object.fromEntries(Array.from({ length: 33 }, (_, i) => ['a' + i, theme])) }))
assert.equal(compileInterfaceCss(theme.css), '[data-zyra-part="chat.composer"]:hover{border-radius:18px}')
for (const css of ['body {font-weight:500}', '[data-zyra-part="permission.approval"]{background-color:#112233}',
    '[data-zyra-part="chat.composer"] button{font-weight:500}', theme.css + 'html{display:none}',
    ...['position:fixed', 'background-color:url(example)', 'border-radius:25px', 'display:none', 'opacity:0', 'font-weight:700!important']
        .map(rule => '[data-zyra-part="chat.composer"]{' + rule + '}')]) {
    assert.throws(() => compileInterfaceCss(css), css)
    assert.throws(() => interfacePatch(again, { ...create, theme: { ...theme, css } }), css)
}
console.log('Interface tools restore saved themes and reject invalid colors, selectors, protected controls and unreadable row layouts')
