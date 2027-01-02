import { isDefaultRowLayout, validateRowLayout, type SidebarRowLayout } from './sidebar-row-layout'
import { UI_SCREENS } from './ui-screens'

// Public IDs describe user-visible objects, never DOM paths or session IDs.
export type UiProperty = { type: 'enum' | 'number' | 'color'; label?: string; default: string | number; values?: readonly string[]; min?: number; max?: number; writable: boolean }
export type UiPart = { id: string; label: string; parent: string | null; states: readonly string[]; properties: Record<string, UiProperty>; protection: 'normal' | 'protected' | 'native' }
export type UiPartConfig = { version: 1; overrides: Record<string, Record<string, string | number>>; sidebarRowLayout?: SidebarRowLayout }
const part = (id: string, label: string, parent: string | null, states: string[] = [], protection: UiPart['protection'] = 'normal'): UiPart => ({ id, label, parent, states, protection, properties: {} })
const background: UiProperty = { type: 'color', default: 'theme', writable: true }
const radius: UiProperty = { type: 'number', min: 0, max: 24, default: 'theme', writable: true }
const surface = (id: string, label: string, parent: string, corners = true): UiPart => ({ ...part(id,label,parent), properties: corners ? { background, radius } : { background } })
const actionVisibility = (label: string, initial: 'hover' | 'dim' | 'auto' = 'hover'): UiProperty => ({
    label, type: 'enum', default: initial, writable: true,
    values: initial === 'auto' ? ['auto', 'hover', 'dim', 'always'] : ['hover', 'dim', 'always']
})
const withActions = (area: UiPart, label: string, initial?: 'hover' | 'dim' | 'auto'): UiPart => ({
    ...area, properties: { ...area.properties, actionVisibility: actionVisibility(label, initial) }
})
export const UI_PARTS: readonly UiPart[] = [
    part('workspace', 'Workspace', null), part('sidebar', 'Chat sidebar', 'workspace', ['empty','populated']),
    { ...part('sidebar.chatRow', 'Chat row', 'sidebar', ['selected','pinned','settled','ready','working','approval','input','failed','stopped','done']), properties: {
        modelHover: { label: 'Model name on hover', type: 'enum', values: ['truncate', 'fade', 'hide', 'reserve'], default: 'truncate', writable: true },
        actionVisibility: actionVisibility('Chat actions'),
        density: { type: 'enum', values: ['compact','default','comfortable'], default: 'default', writable: true },
        radius: { type: 'number', min: 0, max: 24, default: 'theme', writable: true },
        background: { type: 'color', default: 'theme', writable: true }, motion: { type: 'number', min: 0, max: 400, default: 'theme', writable: true }
    } },
    ...Object.entries({ title:'Chat title', activityIndicator:'Chat activity', actions:'Chat actions', context:'Work context', model:'Model and presence' }).map(([id,label]) => part(`sidebar.chatRow.${id}`, label, 'sidebar.chatRow')),
    withActions(part('sidebar.projectRow', 'Project row', 'sidebar'), 'Project actions', 'dim'),
    surface('chat.timeline','Message timeline','screen.assistant',false),
    surface('chat.header','Conversation header','screen.assistant'),
    withActions(surface('chat.composer','Message composer','screen.assistant'), 'Remove attachment'),
    withActions(surface('chat.userMessage','User message bubble','screen.assistant'), 'Time and actions', 'auto'),
    withActions(surface('chat.assistantMessage','Assistant response','screen.assistant'), 'Copy button'),
    withActions(part('workspace.inspectorTab', 'Inspector tab', 'workspace'), 'Close tab'),
    withActions(part('workspace.terminalSession', 'Terminal session', 'workspace'), 'Close terminal'),
    withActions(part('workspace.fileShortcut', 'Pinned file', 'workspace'), 'Unpin button'),
    withActions(part('workspace.fileRow', 'File tree row', 'workspace'), 'File menu'),
    withActions(part('workspace.fileHeader', 'File preview header', 'workspace'), 'Copy path'),
    withActions(part('workspace.resourceVersion', 'Visualization version', 'workspace'), 'Compare and restore'),
    surface('settings.section','Settings section card','workspace'),
    surface('settings.row','Settings row','settings.section'),
    part('permission.approval','Action approval','workspace',['pending','responding'],'protected'),
    part('connection.recovery','Connection recovery','workspace',[],'protected'),
    ...UI_SCREENS.map(([,id,label]) => surface(id,label,'workspace',false)),
    part('native.filePicker','System file picker',null,[],'native')
]
// Hydration is tolerant of missing/invalid historical settings; new writes remain strict.
export function loadUiPartConfig(input: unknown): UiPartConfig {
    const result: UiPartConfig = { version: 1, overrides: {} }
    if (!object(input) || input.version !== 1 || !object(input.overrides)) return result
    if (Object.hasOwn(input, 'sidebarRowLayout')) {
        try {
            const layout = validateRowLayout(input.sidebarRowLayout)
            if (!isDefaultRowLayout(layout)) result.sidebarRowLayout = layout
        } catch { /* Obsolete layouts do not invalidate unrelated overrides. */ }
    }
    for (const [id, changes] of Object.entries(input.overrides)) {
        if (!byId.has(id) || !object(changes)) continue
        for (const [key, value] of Object.entries(changes)) {
            try {
                const valid = validateUiPartConfig({ version: 1, overrides: { [id]: { [key]: value } } }).overrides[id]
                if (valid) Object.assign(result.overrides[id] ??= {}, valid)
            } catch { /* Drop only the obsolete property, retaining its valid siblings. */ }
        }
    }
    return result
}
// Apply only named edits; the stored format stays version 1. A property's catalog
// default removes its override. Validate each change before combining the batch.
export function applyUiPartEdits(current: unknown, request: unknown): UiPartConfig {
    if (!object(request) || Object.keys(request).length !== 1 || !Array.isArray(request.edits) || !request.edits.length || request.edits.length > 64) throw Error('Expected 1–64 UI part edits')
    const config = validateUiPartConfig(current)
    for (const edit of request.edits) {
        if (!object(edit) || Object.keys(edit).length !== 3 || typeof edit.part !== 'string' || typeof edit.property !== 'string' || !Object.hasOwn(edit,'value')) throw Error('Each edit requires part, property and value')
        const {part,property,value} = edit
        const change = validateUiPartConfig({version:1,overrides:{[part]:{[property]:value}}})
        if (change.overrides[part]) Object.assign(config.overrides[part] ??= {}, change.overrides[part])
        else if (config.overrides[part]) { delete config.overrides[part][property]; if (!Object.keys(config.overrides[part]).length) delete config.overrides[part] }
    }
    return config
}
const byId = new Map(UI_PARTS.map(p => [p.id,p]))
const object = (x: unknown): x is Record<string,unknown> => !!x && typeof x === 'object' && !Array.isArray(x) && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null)
export function validateUiPartConfig(input: unknown): UiPartConfig {
    if (!object(input) || input.version !== 1 || !object(input.overrides) || Object.keys(input).some(k => k !== 'version' && k !== 'overrides' && k !== 'sidebarRowLayout')) throw Error('Unsupported UI parts configuration')
    const overrides: UiPartConfig['overrides'] = {}
    for (const [id, changes] of Object.entries(input.overrides)) {
        const p = byId.get(id)
        if (!p || p.protection !== 'normal' || !object(changes)) throw Error(`Invalid part: ${id}`)
        for (const [key, value] of Object.entries(changes)) {
            const spec = Object.hasOwn(p.properties,key) ? p.properties[key] : undefined
            if (!spec?.writable) throw Error(`Unknown or protected property: ${id}.${key}`)
            if (value === spec.default) continue
            if (!(spec.type === 'color' && typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) || spec.type === 'enum' && typeof value === 'string' && spec.values?.includes(value) || spec.type === 'number' && typeof value === 'number' && Number.isInteger(value) && value >= spec.min! && value <= spec.max!)) throw Error(`Invalid ${id}.${key}`)
            ;(overrides[id] ??= {})[key] = value
        }
    }
    const layout = Object.hasOwn(input, 'sidebarRowLayout') ? validateRowLayout(input.sidebarRowLayout) : null
    return layout && !isDefaultRowLayout(layout) ? { version: 1, overrides, sidebarRowLayout: layout } : { version: 1, overrides }
}
