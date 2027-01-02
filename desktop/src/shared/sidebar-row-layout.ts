/** The contract is also used by the editor, the settings tool and the inbox renderer. */
export const ROW_LINES = ['top', 'middle', 'bottom', 'hidden'] as const
export type RowLine = typeof ROW_LINES[number]
export type VisibleLine = Exclude<RowLine, 'hidden'>
export const ROW_ITEMS = {
    projectIcon: 'Project icon', projectName: 'Project or activity', title: 'Chat title', time: 'Time and status',
    model: 'Model', pin: 'Pin', agents: 'Agent', terminals: 'Terminal', phone: 'Phone', workspace: 'Folder', spacer: 'Space'
} as const
export type RowItem = keyof typeof ROW_ITEMS
export const ROW_FORMS: Partial<Record<RowItem, readonly string[]>> = {
    title: ['truncate', 'wrap'], model: ['wide', 'compact'], workspace: ['wide', 'compact']
}
export type SidebarRowLayout = Record<RowLine, string[]> & { keep?: ('middle' | 'bottom')[] }
export const DEFAULT_ROW_LAYOUT: SidebarRowLayout = {
    top: ['projectIcon', 'projectName', 'spacer', 'time'], middle: ['title'],
    bottom: ['model', 'pin', 'spacer', 'agents', 'terminals', 'phone'], hidden: ['workspace']
}
export const ROW_LAYOUT_PRESETS: Record<string, SidebarRowLayout> = {
    Standard: DEFAULT_ROW_LAYOUT,
    'Two lines': {
        top: ['title', 'pin', 'spacer', 'time'],
        middle: ['projectIcon', 'projectName', 'spacer', 'model:wide', 'agents', 'terminals', 'phone'],
        bottom: [], hidden: ['workspace']
    },
    'Title first': {
        top: ['title:wrap', 'spacer', 'time'], middle: ['projectIcon', 'projectName', 'spacer', 'pin'],
        bottom: ['model', 'spacer', 'agents', 'terminals', 'phone'], hidden: ['workspace']
    },
    Focus: {
        top: ['title', 'spacer', 'time'], middle: ['model:compact', 'projectName', 'spacer', 'pin', 'agents', 'terminals', 'phone'],
        bottom: [], hidden: ['projectIcon', 'workspace']
    },
    Workspace: {
        top: ['workspace', 'spacer', 'time'], middle: ['title'],
        bottom: ['model', 'spacer', 'pin', 'agents', 'terminals', 'phone'], hidden: ['projectIcon', 'projectName']
    }
}

export function parseRowItem(token: string) {
    const [id, form, extra] = token.split(':')
    if (!Object.hasOwn(ROW_ITEMS, id) || extra !== undefined) throw Error(`Unknown chat row item ${token}`)
    const item = id as RowItem
    const forms = ROW_FORMS[item]
    if (form !== undefined && !forms?.includes(form)) throw Error(`Unsupported format for ${item}`)
    return { item, form: form ?? forms?.[0] }
}

export function validateRowLayout(input: unknown): SidebarRowLayout {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Expected a chat row layout')
    const keys = Object.keys(input)
    if (!keys.length) return structuredClone(DEFAULT_ROW_LAYOUT)
    if (keys.some(key => key !== 'keep' && !ROW_LINES.includes(key as RowLine))) throw Error('Unknown chat row line')
    const layout = input as SidebarRowLayout
    const result = {} as SidebarRowLayout
    const used = new Set<RowItem>()
    let spaces = 0
    for (const line of ROW_LINES) {
        if (!Array.isArray(layout[line]) || layout[line].length > 16) throw Error(`Expected an item list for ${line}`)
        result[line] = layout[line].map(token => {
            if (typeof token !== 'string') throw Error('Expected a chat row item name')
            const { item } = parseRowItem(token)
            if (item === 'spacer') {
                if (line === 'hidden' || ++spaces > 6) throw Error('Use up to six spaces on visible lines')
            } else {
                if (used.has(item)) throw Error(`Place ${item} only once`)
                if (line === 'hidden' && (item === 'title' || item === 'time')) throw Error('Keep the chat title and status visible')
                used.add(item)
            }
            return token
        })
    }
    for (const item of Object.keys(ROW_ITEMS) as RowItem[]) {
        if (item !== 'spacer' && !used.has(item)) throw Error(`Place ${item} on a line or in hidden`)
    }
    if (layout.keep !== undefined) {
        if (!Array.isArray(layout.keep) || layout.keep.some(line => line !== 'middle' && line !== 'bottom') ||
            layout.keep.length !== new Set(layout.keep).size) throw Error('Only middle and bottom can stay open when empty')
        result.keep = [...layout.keep]
    }
    return result
}

export const isDefaultRowLayout = (layout: SidebarRowLayout) => ROW_LINES.every(line =>
    layout[line].join(' ') === DEFAULT_ROW_LAYOUT[line].join(' ')) && !layout.keep?.length
