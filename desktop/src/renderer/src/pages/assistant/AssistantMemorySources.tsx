import { createContext, useContext } from 'react'
import { ChevronRight } from 'lucide-react'
import type { MemorySource } from '@shared/assistant/chat-memory'

// Metadata can arrive after the virtual list has memoized an unchanged response.
export const MemorySourcesByMessage = createContext<ReadonlyMap<string, MemorySource[]> | null>(null)

export function AssistantMemorySources({ messageId }: { messageId: string }) {
    const sources = useContext(MemorySourcesByMessage)?.get(messageId)
    if (!sources?.length) return null
    return <details className="group/sources min-w-0 max-w-full text-[color:color-mix(in_srgb,var(--color-text)_70%,var(--color-bg))] open:basis-full">
        <summary className="inline-flex min-h-6 cursor-pointer list-none items-center gap-1 rounded-sm text-[12px] hover:text-sparkle-text focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent-primary)]">
            <ChevronRight size={12} aria-hidden="true" className="group-open/sources:rotate-90" />Memory sources
        </summary>
        <div className="ml-1.5 mt-1 border-l border-[var(--surface-divider)] pl-3 text-[12px] leading-5 [overflow-wrap:anywhere]">
            <p>Supplied to the model for this response:</p>
            <ul className="mt-1 space-y-1.5">
                {sources.map(source => <li key={`${source.path}:${source.lineStart}:${source.lineEnd}`}>
                    <code className="text-[11px] text-sparkle-text">{source.path}:{source.lineStart}{source.lineEnd !== source.lineStart ? `–${source.lineEnd}` : ''}</code>
                    {source.note && <p>{source.note}</p>}
                </li>)}
            </ul>
        </div>
    </details>
}
