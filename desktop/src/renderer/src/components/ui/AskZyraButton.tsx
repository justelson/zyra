import type { ButtonHTMLAttributes } from 'react'
import { Message2Sparkle } from './FileSparkIcons'
import { cn } from '@/lib/utils'

export function AskZyraButton({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
    return <button type="button" aria-label="Ask Zyra" {...props} className={cn(
        'inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-md border border-[var(--surface-divider)] bg-[var(--surface-floating)] px-2 text-[11px] font-medium text-sparkle-text transition-colors',
        'hover:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] disabled:opacity-50',
        className
    )}>
        <Message2Sparkle size={16} className="shrink-0"/>
        <span className="viewer-action-label">Ask Zyra</span>
    </button>
}
