import { useId, useState } from 'react'
import type { AssistantUpdateChatMemoryInput } from '@shared/assistant/contracts'
import { effectiveChatMemory, type ChatMemoryChoices } from '@shared/assistant/chat-memory'
import { cn } from '@/lib/utils'
import { useSettings } from '@/lib/settings'

const choices = [
    ['memoryUse', 'Use saved memory'],
    ['memoryContribute', 'Learn from this chat']
] as const

export function AssistantChatMemoryControls({ chat }: { chat: AssistantUpdateChatMemoryInput }) {
    const { settings, preferencesHydrated, preferencesError } = useSettings()
    const hint = useId()
    const [error, setError] = useState(false)
    const [pending, setPending] = useState<ChatMemoryChoices>({})
    const memory = effectiveChatMemory(preferencesHydrated && !preferencesError && settings.assistantMemoryEnabled === true, { ...chat, ...pending })
    const update = window.devscope.assistant.updateChatMemory
    if (!update) return null

    const change = async (key: keyof ChatMemoryChoices) => {
        if (!memory.memoryEnabled || pending[key] !== undefined) return
        const value = !memory[key]
        setError(false)
        setPending(current => ({ ...current, [key]: value }))
        try {
            const result = await update({ sessionId: chat.sessionId, threadId: chat.threadId, [key]: value })
            if (!result.success) setError(true)
        } catch {
            setError(true)
        } finally {
            setPending(current => {
                const next = { ...current }
                delete next[key]
                return next
            })
        }
    }

    return <div role="group" aria-label="Memory for this chat" className="mt-1 border-t border-[var(--surface-divider)] pt-1">
        {choices.map(([key, label]) => <button key={key} type="button" role="switch" aria-checked={memory[key]}
            disabled={!memory.memoryEnabled} aria-describedby={!memory.memoryEnabled ? hint : undefined}
            aria-busy={pending[key] !== undefined} onClick={() => void change(key)}
            className="flex min-h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-[12px] font-medium text-sparkle-text enabled:hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-primary)] disabled:cursor-not-allowed disabled:text-[color:color-mix(in_srgb,var(--color-text)_65%,var(--color-bg))]">
            {label}
            <span aria-hidden="true" className={cn('flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors motion-reduce:transition-none',
                memory[key] ? 'bg-[var(--accent-primary)]' : 'bg-[color-mix(in_srgb,var(--color-text)_30%,transparent)]')}>
                <span className={cn('size-3 rounded-full bg-white shadow-sm transition-transform motion-reduce:transition-none', memory[key] && 'translate-x-3')} />
            </span>
        </button>)}
        {!memory.memoryEnabled && <p id={hint} className="px-2 pb-1 pt-0.5 text-[11px] text-[color:color-mix(in_srgb,var(--color-text)_75%,var(--color-bg))]">
            {preferencesError ? 'Memory settings unavailable.' : preferencesHydrated ? 'Memory is off in Settings.' : 'Checking memory settings…'}
        </p>}
        {error && <p role="alert" className="px-2 py-1 text-[11px] text-rose-400">Couldn’t confirm this change. Try again.</p>}
    </div>
}
