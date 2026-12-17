import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

export function SettingsDetails({ label, children }: { label: string; children: ReactNode }) {
    return (
        <details className="group border-t border-[var(--settings-row-divider)]">
            <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between px-4 py-2 text-[12px] font-medium text-[var(--settings-text-secondary)] hover:bg-[var(--settings-row-hover)] [&::-webkit-details-marker]:hidden">
                {label}
                <ChevronDown size={13} aria-hidden="true" className="text-[var(--settings-text-muted)] transition-transform group-open:rotate-180 motion-reduce:transition-none" />
            </summary>
            <div className="border-t border-[var(--settings-row-divider)]">{children}</div>
        </details>
    )
}
