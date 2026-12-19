import { X, Plus } from 'lucide-react'
import { SortableContext, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { useDroppable } from '@dnd-kit/core'
import { CSS } from '@dnd-kit/utilities'
import { memo, useEffect, useRef, type ReactNode } from 'react'
import { FileEntryIcon } from '@/components/ui/FileEntryIcon'
import { cn } from '@/lib/utils'
import type { PreviewTab } from './types'
import { PreviewFileStatus } from './PreviewHeaderFileActions'

type PreviewTabStripProps = {
    tabs: PreviewTab[]
    activeTabId: string | null
    activeTabDirty?: boolean
    activeTabAction?: ReactNode
    iconTheme: 'light' | 'dark'
    canCreateSiblingFile?: boolean
    onSelectTab: (tabId: string) => void
    onCloseTab: (tabId: string) => void
    onCreateSiblingFile?: () => void
}

function SortablePreviewTab({
    tab,
    active,
    activeTabDirty = false,
    activeTabAction,
    iconTheme,
    onSelect,
    onClose,
    registerNode
}: {
    tab: PreviewTab
    active: boolean
    activeTabDirty?: boolean
    activeTabAction?: ReactNode
    iconTheme: 'light' | 'dark'
    onSelect: () => void
    onClose: () => void
    registerNode: (tabId: string, node: HTMLDivElement | null) => void
}) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: `preview-tab:${tab.id}`,
        data: { type: 'preview-tab', tabId: tab.id, file: tab.file }
    })

    return (
        <div
            ref={(node) => {
                setNodeRef(node)
                registerNode(tab.id, node)
            }}
            onClick={(event) => {
                if (!(event.target as Element).closest('button')) onSelect()
            }}
            className={cn(
                'group/tab relative inline-flex h-full min-w-0 max-w-[220px] items-center gap-1.5 border-r border-[var(--surface-divider)] px-2 text-[11px] font-normal transition-[background-color,color,opacity] duration-150',
                active ? 'bg-[var(--surface-active)] text-sparkle-text' : 'bg-transparent text-sparkle-text-secondary hover:bg-[var(--surface-hover)] hover:text-sparkle-text',
                isDragging && 'z-20 opacity-80'
            )}
            style={{
                transform: CSS.Translate.toString(transform),
                transition
            }}
            {...attributes}
            {...listeners}
            onPointerDown={(event) => {
                if (!(event.target as Element).closest('button')) listeners?.onPointerDown?.(event)
            }}
            onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return
                if (event.key === ' ') {
                    listeners?.onKeyDown?.(event)
                    return
                }
                if (event.key === 'Enter') {
                    event.preventDefault()
                    onSelect()
                }
            }}
            title={tab.file.displayName || tab.file.name}
        >
            <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
                <FileEntryIcon
                    pathValue={tab.file.path || tab.file.name}
                    kind={tab.file.type === 'directory' ? 'directory' : 'file'}
                    theme={iconTheme}
                    className="size-3.5 shrink-0"
                />
            </span>
            <span className="min-w-0 flex-1 truncate text-left">{tab.file.displayName || tab.file.name}</span>
            <PreviewFileStatus file={tab.file} dirty={active && activeTabDirty} />
            {active && activeTabAction}
            <button
                type="button"
                onClick={(event) => {
                    event.stopPropagation()
                    onClose()
                }}
                className={cn(
                    'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-sparkle-text-muted transition-colors',
                    active ? 'hover:bg-black/[0.12] hover:text-sparkle-text-secondary' : 'hover:bg-white/[0.06] hover:text-sparkle-text-secondary'
                )}
                title={`Close ${tab.file.displayName || tab.file.name}`}
            >
                <X size={10} />
            </button>
        </div>
    )
}

export const PreviewTabStrip = memo(function PreviewTabStrip({
    tabs,
    activeTabId,
    activeTabDirty = false,
    activeTabAction,
    iconTheme,
    canCreateSiblingFile = false,
    onSelectTab,
    onCloseTab,
    onCreateSiblingFile
}: PreviewTabStripProps) {
    const { setNodeRef: setStripDropRef, isOver: isStripDropOver } = useDroppable({
        id: 'preview-tab-strip',
        data: { type: 'preview-tab-strip' }
    })
    const { setNodeRef: setNewTabDropRef, isOver: isNewTabDropOver } = useDroppable({
        id: 'preview-new-tab',
        data: { type: 'preview-new-tab' }
    })
    const viewportRef = useRef<HTMLDivElement | null>(null)
    const tabNodeMapRef = useRef(new Map<string, HTMLDivElement | null>())

    useEffect(() => {
        if (!activeTabId) return
        const viewportNode = viewportRef.current
        const activeNode = tabNodeMapRef.current.get(activeTabId)
        if (!viewportNode || !activeNode) return

        const viewportRect = viewportNode.getBoundingClientRect()
        const activeRect = activeNode.getBoundingClientRect()

        if (activeRect.left < viewportRect.left) {
            viewportNode.scrollBy({
                left: activeRect.left - viewportRect.left - 16,
                behavior: 'smooth'
            })
            return
        }

        if (activeRect.right > viewportRect.right) {
            viewportNode.scrollBy({
                left: activeRect.right - viewportRect.right + 16,
                behavior: 'smooth'
            })
        }
    }, [activeTabId])

    const registerNode = (tabId: string, node: HTMLDivElement | null) => {
        tabNodeMapRef.current.set(tabId, node)
    }

    return (
        <div className="flex h-full min-w-0 flex-1 items-stretch overflow-hidden">
            <div
                ref={(node) => {
                    setStripDropRef(node)
                    viewportRef.current = node
                }}
                onDoubleClick={(event) => {
                    if (event.target !== event.currentTarget) return
                    onCreateSiblingFile?.()
                }}
                className={cn(
                    'h-full min-w-0 flex-1 overflow-x-auto overflow-y-hidden custom-scrollbar',
                    isStripDropOver && 'bg-white/[0.02]'
                )}
            >
                <div className="inline-flex h-full min-w-max items-stretch">
                    <SortableContext items={tabs.map((tab) => `preview-tab:${tab.id}`)} strategy={horizontalListSortingStrategy}>
                        {tabs.map((tab) => (
                            <SortablePreviewTab
                                key={tab.id}
                                tab={tab}
                                active={tab.id === activeTabId}
                                activeTabDirty={activeTabDirty}
                                activeTabAction={activeTabAction}
                                iconTheme={iconTheme}
                                onSelect={() => onSelectTab(tab.id)}
                                onClose={() => onCloseTab(tab.id)}
                                registerNode={registerNode}
                            />
                        ))}
                    </SortableContext>
                    {canCreateSiblingFile ? (
                        <button
                            ref={setNewTabDropRef}
                            type="button"
                            onClick={onCreateSiblingFile}
                            className={cn(
                                'inline-flex h-full w-7 shrink-0 items-center justify-center border-r border-[var(--surface-divider)] bg-transparent text-sparkle-text-muted transition-colors duration-150',
                                isNewTabDropOver
                                    ? 'bg-[var(--surface-active)] text-sparkle-text'
                                    : 'hover:bg-[var(--surface-hover)] hover:text-sparkle-text focus-visible:bg-[var(--surface-hover)] focus-visible:text-sparkle-text'
                            )}
                            title="New file in current directory"
                        >
                            <Plus size={12} />
                        </button>
                    ) : null}
                </div>
            </div>
        </div>
    )
})
