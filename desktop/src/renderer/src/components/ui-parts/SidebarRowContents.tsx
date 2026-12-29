import { createContext, useContext, type ReactNode } from 'react'
import { parseRowItem, type RowItem, type SidebarRowLayout, type VisibleLine } from '@shared/sidebar-row-layout'

export const SidebarRowContext = createContext<SidebarRowLayout | undefined>(undefined)
export const useSidebarRowLayout = () => useContext(SidebarRowContext)
export type RowContent = Partial<Record<RowItem, ReactNode | ((form?: string) => ReactNode)>>
const lines: VisibleLine[] = ['top', 'middle', 'bottom']

/** Real inbox rows and the settings sample use the same renderer and width constraints. */
export function SidebarRowContents({ layout, content, actions }: {
    layout: SidebarRowLayout
    content: RowContent
    actions?: ReactNode
}) {
    const rendered = lines.map(line => {
        const items = layout[line].map((token, index) => {
            const { item, form } = parseRowItem(token)
            const source = content[item]
            const child = typeof source === 'function' ? source(form) : source
            if (item === 'spacer') return <span key={index} className="min-w-0 flex-1" />
            if (child === null || child === undefined || child === false) return null
            const text = item === 'projectName' || (item === 'workspace' || item === 'model') && form !== 'compact'
            const sizing = item === 'title' ? 'min-w-12 basis-12 grow-[100] text-sm text-sparkle-text'
                : text ? 'min-w-0 max-w-max basis-0 grow-[80] truncate' : 'shrink-0'
            return <span key={item} data-row-item={item} data-row-form={form}
                className={`inline-flex max-w-full items-center gap-1.5 ${sizing}`}>{child}</span>
        })
        const nonempty = items.some((node, index) => node && layout[line][index] !== 'spacer')
        const keep = line !== 'top' && layout.keep?.includes(line)
        return { line, items, visible: nonempty || keep }
    }).filter(row => row.visible)
    const slot = [...rendered].reverse().find(row => !layout[row.line].includes('time'))?.line
    return <div data-custom-row className="relative z-10 flex min-w-0 flex-col gap-y-1 px-2.5 py-2 text-xs text-sparkle-text-secondary">
        {rendered.map(({ line, items }) => <div key={line} data-row-line={line}
            className={`relative flex min-h-5 min-w-0 flex-wrap items-center gap-1.5 ${actions && line === slot ? 'pr-[52px]' : ''}`}>
            {items}
            {line === slot && actions}
        </div>)}
        {actions && !slot && <div className="relative h-5">{actions}</div>}
    </div>
}
