import { getThemeDefinition, type ThemeTokens } from './theme-catalog'
import { getThemeAppearance, isThemeId, type ThemeAppearance, type ThemeId } from './theme-contract'
import { ACCENT_COLORS, type AccentColor } from './accent-presets'
import { compileInterfaceCss } from './interface-theme-css'

export type ThemeOverrides = Partial<ThemeTokens>
export type InterfaceTheme = {
    name: string
    appearance: ThemeAppearance
    baseTheme?: ThemeId
    canvas?: string
    accent?: string
    colors?: ThemeOverrides
    variants?: Partial<Record<ThemeAppearance, ThemeOverrides>>
    css?: string
}
export type ThemeLibrary = { selected: string | null; themes: Record<string, InterfaceTheme> }
export const EMPTY_THEME_LIBRARY: ThemeLibrary = { selected: null, themes: {} }
export const MAX_THEMES = 32
export const THEME_ROLES: Record<keyof ThemeTokens, string> = {
    bg: 'Window background', card: 'Surfaces', text: 'Primary text', textDark: 'Strong text', textDarker: 'Strongest text',
    textSecondary: 'Secondary text', textMuted: 'Quiet text', border: 'Dividers', borderSecondary: 'Secondary dividers',
    primary: 'Primary controls', secondary: 'Secondary controls', accent: 'Highlights'
}

export function plainRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value) &&
        (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}
const hex = (color: unknown) => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)
function validateColors(colors: unknown) {
    if (!plainRecord(colors) || Object.entries(colors).some(([key, color]) => !Object.hasOwn(THEME_ROLES, key) || !hex(color))) {
        throw Error('Use color roles from the interface guide and six-digit hex colors')
    }
}

export function validateThemeId(id: unknown): asserts id is string {
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id) || isThemeId(id) ||
        ['light', 'dark', 'system', 'custom', 'constructor', 'prototype', 'token', 'credentials', 'env', 'headers', 'email'].includes(id)) {
        throw Error('Choose a unique theme ID up to 48 lowercase letters, digits or dashes. Built-ins are reserved.')
    }
}

export function validateInterfaceTheme(theme: unknown): asserts theme is InterfaceTheme {
    if (!plainRecord(theme) || Object.keys(theme).some(key => !['name', 'appearance', 'baseTheme', 'canvas', 'accent', 'colors', 'variants', 'css'].includes(key))
        || typeof theme.name !== 'string' || !theme.name.trim() || theme.name.length > 48 || /[\x00-\x1f]/.test(theme.name)
        || (theme.appearance !== 'dark' && theme.appearance !== 'light')) throw Error('Give the theme a name and a light or dark appearance')
    if (theme.baseTheme !== undefined && (!isThemeId(theme.baseTheme) || getThemeAppearance(theme.baseTheme) !== theme.appearance)) {
        throw Error('The base theme must match the requested appearance')
    }
    if (theme.canvas !== undefined && !hex(theme.canvas) || theme.accent !== undefined && !hex(theme.accent)) throw Error('Use #RRGGBB for canvas and accent')
    if (theme.colors !== undefined) validateColors(theme.colors)
    if (theme.variants !== undefined) {
        if (!plainRecord(theme.variants)) throw Error('Expected light or dark variants')
        for (const [mode, palette] of Object.entries(theme.variants)) {
            if (mode !== 'light' && mode !== 'dark') throw Error('Expected light or dark variants')
            validateColors(palette)
        }
    }
    if (theme.css !== undefined) compileInterfaceCss(theme.css)
}

export function validateThemeLibrary(value: unknown): ThemeLibrary {
    if (!plainRecord(value) || !plainRecord(value.themes) || Object.keys(value).some(key => key !== 'selected' && key !== 'themes') ||
        Object.keys(value.themes).length > MAX_THEMES || JSON.stringify(value).length > 32000) throw Error('Use up to 32 saved themes within 32,000 characters')
    for (const [id, theme] of Object.entries(value.themes)) {
        validateThemeId(id)
        validateInterfaceTheme(theme)
    }
    if (value.selected !== null && (typeof value.selected !== 'string' || !Object.hasOwn(value.themes, value.selected))) {
        throw Error('The selected theme is missing')
    }
    return value as ThemeLibrary
}

export function readThemeLibrary(value: unknown): ThemeLibrary {
    if (!value) return EMPTY_THEME_LIBRARY
    try { return validateThemeLibrary(value) } catch { return EMPTY_THEME_LIBRARY }
}

export function presetAccent(theme: ThemeId): AccentColor {
    return ACCENT_COLORS.find(accent => accent.name === getThemeDefinition(theme).accentColor) ?? ACCENT_COLORS[0]
}

function tint(canvas: string, ink: string, ratio: number) {
    return '#' + [1, 3, 5].map(index => {
        const channel = (value: string) => Number.parseInt(value.slice(index, index + 2), 16)
        return Math.round(channel(canvas) * (1 - ratio) + channel(ink) * ratio).toString(16).padStart(2, '0')
    }).join('')
}

/** Resolve with the same user-chosen light/dark bases on first paint and on system appearance changes. */
export function resolveInterfaceTheme(theme: InterfaceTheme, base: ThemeId) {
    const mode = getThemeAppearance(base)
    const matches = theme.appearance === mode
    const baseTheme = matches && theme.baseTheme ? theme.baseTheme : base
    const tokens: ThemeTokens = { ...getThemeDefinition(baseTheme).tokens }
    const canvas = theme.variants?.[mode]?.bg ?? (matches ? theme.colors?.bg ?? theme.canvas : undefined)
    if (canvas) {
        tokens.bg = canvas
        tokens.card = tint(canvas, tokens.text, 0.055)
        tokens.border = tint(canvas, tokens.text, 0.16)
        tokens.borderSecondary = tint(canvas, tokens.text, 0.1)
        tokens.textSecondary = tint(canvas, tokens.text, 0.78)
        tokens.textMuted = tint(canvas, tokens.text, 0.6)
    }
    const primary = theme.variants?.[mode]?.primary ?? (matches ? theme.colors?.primary : undefined) ?? theme.accent
    const accentColor = primary ? { name: 'Custom', primary, secondary: theme.variants?.[mode]?.secondary ??
        (matches ? theme.colors?.secondary : undefined) ?? tint(primary, tokens.text, 0.23) } : presetAccent(baseTheme)
    if (primary) Object.assign(tokens, { primary, secondary: accentColor.secondary, accent: primary })
    Object.assign(tokens, matches ? theme.colors : undefined, theme.variants?.[mode])
    return { baseTheme, tokens, accentColor }
}
