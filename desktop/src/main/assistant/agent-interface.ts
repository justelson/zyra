import { NO_CHAT_WALLPAPER, isChatWallpaper } from '../../shared/chat-wallpaper'
import { DEFAULT_ROW_LAYOUT, ROW_FORMS, ROW_ITEMS, ROW_LAYOUT_PRESETS } from '../../shared/sidebar-row-layout'
import { applyUiPartEdits, loadUiPartConfig, UI_PARTS, validateUiPartConfig } from '../../shared/ui-parts'
import { getThemeAppearance, getThemeDefinition, isThemeId, THEMES } from '../../shared/preferences/theme-catalog'
import { STYLE_GUIDE } from '../../shared/preferences/interface-theme-css'
import { plainRecord, presetAccent, readThemeLibrary, THEME_ROLES, validateInterfaceTheme, validateThemeId, validateThemeLibrary } from '../../shared/preferences/interface-themes'
import { DEFAULT_DEVICE_SETTINGS } from '../../shared/preferences/default-settings'

const INTERFACE_KEYS = ['themeId', 'theme', 'appearance', 'sidebarRowLayout', 'edits', 'wallpaper']
const GUIDE = {
    intent: 'Only restyle Zyra at the user’s request. Use settings with area interface. Preview patch, then apply the identical patch with expectedRevision. Re-read after conflicts. Undo uses the completed receipt.',
    theme: 'Select an existing themeId, or save a theme under a new lowercase id (48 characters max). Reusing a saved id replaces it. Required theme fields are name and appearance (light or dark). Optional fields are baseTheme, canvas, accent, colors, variants.light, variants.dark and css. Use #RRGGBB. Choose appearance on the patch for light, dark or system. Use a built-in to switch back. The custom ID, when present, restores the colors and fonts saved by hand.',
    rows: 'sidebarRowLayout changes expanded Agent Inbox cards. Use a preset name, {} for stock, or top, middle, bottom and hidden arrays in reading order. Place each item once. Keep title and time visible. Use up to six spacers. Forms use item:form. Optional keep can include middle and bottom. Settled and standard rows stay compact.',
    edits: 'For a specific surface use edits, an array of {part,property,value}. A default value removes that override. Unmentioned parts stay intact. Protected controls and native dialogs have no editable properties.',
    hover: 'Use actionVisibility on supported areas: hover, dim or always. User message auto follows the display mode. On sidebar.chatRow, modelHover controls a trailing wide model after a spacer on the actions line (as in Two lines): truncate keeps a prefix, fade softens the end, hide replaces the name, reserve keeps separate space. Keyboard focus also reveals actions.',
    wallpaper: 'Partial wallpaper edits preserve the current image and framing. Use an existing local asset ID or import through appearance.import_chat_wallpaper. Fit is cover or contain. x, y and opacity are integers from 0 to 100.',
    scope: 'Themes, row layout and interface details use shared Zyra preferences. Wallpaper is per surface. A preview describes values. It does not verify pixels.',
    examples: [
        { themeId: 'ink-blue', theme: { name: 'Ink Blue', appearance: 'dark', canvas: '#121824', accent: '#65B9FA' } },
        { sidebarRowLayout: 'Title first', edits: [{ part: 'chat.composer', property: 'radius', value: 14 }] },
        { wallpaper: { opacity: 40 } }
    ]
}

function savedCustom(value: unknown) {
    if (!plainRecord(value) || !isThemeId(value.baseTheme) || !plainRecord(value.tokens)) return null
    return { baseTheme: value.baseTheme, tokens: value.tokens, uiFont: value.uiFont,
        codeFont: value.codeFont, accentColor: value.accentColor }
}

export function readInterface(snapshot: Record<string, unknown>, requested?: unknown) {
    const prefs = { ...DEFAULT_DEVICE_SETTINGS, ...snapshot }
    const library = readThemeLibrary(prefs.appearanceThemeLibrary)
    const parts = loadUiPartConfig(prefs.appearanceUiParts)
    const fixedMode = prefs.appearanceThemeMode === 'system' ? null : prefs.appearanceThemeMode
    const custom = savedCustom(prefs.appearanceCustomTheme)
    const activeCustom = prefs.appearanceCustomThemeActive && custom && fixedMode === getThemeAppearance(custom.baseTheme) &&
        custom.baseTheme === (fixedMode === 'light' ? prefs.appearanceLightTheme : prefs.appearanceDarkTheme)
    const currentId = library.selected ?? (activeCustom ? 'custom'
        : fixedMode === 'dark' ? prefs.appearanceDarkTheme : fixedMode === 'light' ? prefs.appearanceLightTheme : null)
    const id = requested === undefined ? currentId : requested
    const theme = isThemeId(id) ? getThemeDefinition(id)
        : id === 'custom' ? custom
            : typeof id === 'string' && Object.hasOwn(library.themes, id) ? library.themes[id] : null
    if (requested !== undefined && !theme) throw Error('Unknown interface theme. Read the available themes first.')
    return {
        current: { themeId: currentId, appearance: prefs.appearanceThemeMode, light: prefs.appearanceLightTheme, dark: prefs.appearanceDarkTheme,
            agentInbox: prefs.assistantAgentInboxSidebarEnabled, reduceMotion: prefs.accessibilityReduceMotion },
        builtIn: THEMES.map(({ id, name }) => ({ id, name, appearance: getThemeAppearance(id) })),
        saved: [
            ...(custom ? [{ id: 'custom', name: 'Custom', appearance: getThemeAppearance(custom.baseTheme) }] : []),
            ...Object.entries(library.themes).map(([id, entry]) => ({ id, name: entry.name, appearance: entry.appearance }))
        ],
        theme, colors: THEME_ROLES, styles: STYLE_GUIDE, sidebarRowLayout: parts.sidebarRowLayout ?? DEFAULT_ROW_LAYOUT,
        rowItems: ROW_ITEMS, forms: ROW_FORMS, presets: Object.keys(ROW_LAYOUT_PRESETS),
        overrides: parts.overrides, parts: UI_PARTS, wallpaper: prefs.appearanceChatWallpaper, guide: GUIDE
    }
}

export function interfacePatch(snapshot: Record<string, unknown>, input: unknown): Record<string, unknown> {
    if (!plainRecord(input) || !Object.keys(input).length || Object.keys(input).some(key => !INTERFACE_KEYS.includes(key))) {
        throw Error('Read settings for area interface and provide only supported patch fields')
    }
    const prefs = { ...DEFAULT_DEVICE_SETTINGS, ...snapshot }
    const result: Record<string, unknown> = {}
    const { themeId, theme, appearance, sidebarRowLayout, edits, wallpaper } = input
    if (appearance !== undefined && appearance !== 'dark' && appearance !== 'light' && appearance !== 'system') throw Error('Invalid appearance')
    if (theme !== undefined && themeId === undefined) throw Error('A theme needs a themeId')
    if (themeId !== undefined || appearance !== undefined) {
        const library = readThemeLibrary(prefs.appearanceThemeLibrary)
        if (theme !== undefined) {
            validateThemeId(themeId)
            validateInterfaceTheme(theme)
        }
        let mode = appearance
        if (themeId === 'custom') {
            const custom = savedCustom(prefs.appearanceCustomTheme)
            if (!custom) throw Error('There is no saved custom theme')
            const side = getThemeAppearance(custom.baseTheme)
            if (mode && side !== mode) throw Error('Use the appearance of the saved custom theme')
            mode = side
            result[side === 'light' ? 'appearanceLightTheme' : 'appearanceDarkTheme'] = custom.baseTheme
            if (custom.accentColor) result.accentColor = custom.accentColor
            if (custom.uiFont) result.appearanceUiFont = custom.uiFont
            if (custom.codeFont) result.appearanceCodeFont = custom.codeFont
            if (library.selected) result.appearanceThemeLibrary = { ...library, selected: null }
        } else if (isThemeId(themeId)) {
            const side = getThemeAppearance(themeId)
            if (mode && mode !== 'system' && mode !== side) throw Error('Choose a preset for the requested appearance')
            result[side === 'light' ? 'appearanceLightTheme' : 'appearanceDarkTheme'] = themeId
            result.accentColor = presetAccent(themeId)
            if (library.selected) result.appearanceThemeLibrary = { ...library, selected: null }
            mode ??= side
        } else if (themeId !== undefined) {
            validateThemeId(themeId)
            const saved = theme !== undefined ? theme : library.themes[themeId]
            validateInterfaceTheme(saved)
            const themes = { ...library.themes, [themeId]: saved }
            result.appearanceThemeLibrary = validateThemeLibrary({ selected: themeId, themes })
            if (mode && mode !== 'system' && mode !== saved.appearance && !saved.variants?.[mode as 'light' | 'dark']) {
                throw Error('This theme needs a variant for that appearance')
            }
            mode ??= saved.appearance
        }
        result.appearanceThemeMode = mode
        result.appearanceCustomThemeActive = themeId === 'custom'
    }
    if (edits !== undefined || sidebarRowLayout !== undefined) {
        const current = loadUiPartConfig(prefs.appearanceUiParts)
        const parts = edits === undefined ? current : applyUiPartEdits(current, { edits })
        const layout = typeof sidebarRowLayout === 'string' && Object.hasOwn(ROW_LAYOUT_PRESETS, sidebarRowLayout)
            ? ROW_LAYOUT_PRESETS[sidebarRowLayout] : sidebarRowLayout
        result.appearanceUiParts = layout === undefined ? parts : validateUiPartConfig({ ...parts, sidebarRowLayout: layout })
    }
    if (wallpaper !== undefined) {
        if (!plainRecord(wallpaper) || !Object.keys(wallpaper).length) throw Error('Choose a wallpaper property')
        const next = { ...NO_CHAT_WALLPAPER, ...prefs.appearanceChatWallpaper, ...wallpaper }
        if (!isChatWallpaper(next)) throw Error('Invalid wallpaper. Choose a local image and valid framing.')
        result.appearanceChatWallpaper = next
    }
    return result
}
