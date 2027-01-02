import { createContext, useContext, type ReactNode } from 'react'
import { parseRowItem, type RowItem, type SidebarRowLayout, type VisibleLine } from '@shared/sidebar-row-layout'
import type { UiPartConfig } from '@shared/ui-parts'

export const SidebarRowContext = createContext<UiPartConfig | undefined>(undefined)
export const useSidebarRowLayout = () => useContext(SidebarRowContext)?.sidebarRowLayout
export type RowContent = Partial<Record<RowItem, ReactNode | ((form?: string) => ReactNode)>>
const lines: VisibleLine[] = ['top', 'middle', 'bottom']

/** Real inbox rows and the settings sample use the same renderer and width constraints. */
export function SidebarRowContents({ layout, content, actions }: {
    layout: SidebarRowLayout
    content: RowContent
    actions?: ReactNode
}) {
    const preferences = useContext(SidebarRowContext)?.overrides['sidebar.chatRow']
    const modelHover = preferences?.modelHover ?? 'truncate'
    const actionsVisible = preferences?.actionVisibility === 'always' || preferences?.actionVisibility === 'dim'
    const rendered = lines.map(line => {
        const items = layout[line].map(token => {
            const { item, form } = parseRowItem(token)
            const source = content[item]
            const child = typeof source === 'function' ? source(form) : source
            if (item !== 'spacer' && (child == null || child === false)) return null
            return { item, form, child }
        }).filter(entry => entry !== null)
        const nonempty = items.some(entry => entry.item !== 'spacer')
        const keep = line !== 'top' && layout.keep?.includes(line)
        return { line, items, visible: nonempty || keep }
    }).filter(row => row.visible)
    const slot = [...rendered].reverse().find(row => !layout[row.line].includes('time'))?.line
    return <div data-custom-row className="relative z-10 flex min-w-0 flex-col gap-y-1 px-2.5 py-2 text-xs text-sparkle-text-secondary">
        {rendered.map(({ line, items }) => {
            const controls = line === slot ? actions : null
            // Only a right-aligned wide model can share the controls' space.
            // A badge after it must remain reachable, even with the menu open.
            const model = items.findIndex(({ item, form }) => item === 'model' && form === 'wide')
            const shared = !!controls && modelHover !== 'reserve' && model > 0 && items[model - 1].item === 'spacer'
                && items.slice(model + 1).every(({ item }) => ['pin', 'agents', 'terminals', 'phone'].includes(item))
            const gap = shared && model < items.length - 1 ? 'gap-1' : 'gap-1.5'
            return <div key={line} data-row-line={line} data-shared-actions={shared || undefined}
                className={`relative flex min-h-5 min-w-0 flex-wrap items-center ${gap} ${controls && !shared ? 'pr-[max(3.25rem,52px)]' : ''}`}>
                {items.map(({ item, form, child }, index) => {
                    if (item === 'spacer') return shared && index === model - 1 ? null : <span key={index} className="min-w-0 flex-1" />
                    if (shared && index === model) return <div key={item} data-row-item={item} data-row-form={form} data-model-actions={modelHover}
                        data-actions-visible={actionsVisible || undefined}
                        className="relative ml-auto inline-flex max-w-max basis-0 grow-[70] items-center justify-end">
                        {child}
                        {controls}
                    </div>
                    const text = item === 'projectName' || (item === 'workspace' || item === 'model') && form !== 'compact'
                    const sizing = item === 'title' ? 'min-w-12 basis-12 grow-[100] text-sm text-sparkle-text'
                        : text ? 'min-w-0 max-w-max basis-0 grow-[80] truncate' : 'shrink-0'
                    return <span key={item} data-row-item={item} data-row-form={form}
                        className={`inline-flex max-w-full items-center gap-1.5 ${sizing}`}>{child}</span>
                })}
                {!shared && controls}
            </div>
        })}
        {actions && !slot && <div className="relative h-5">{actions}</div>}
    </div>
}
