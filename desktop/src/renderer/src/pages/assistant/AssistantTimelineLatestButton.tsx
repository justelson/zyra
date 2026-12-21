import type { RefObject } from 'react'
import { ArrowDown } from 'lucide-react'
import { cn } from '@/lib/utils'

export function AssistantTimelineLatestButton(props: { buttonRef?: RefObject<HTMLButtonElement | null>; visible: boolean; label: string; pending?: boolean; onClick: () => void }) {
    return <button ref={props.buttonRef} type="button" onClick={props.onClick} disabled={props.pending}
        className={cn('pointer-events-auto inline-flex items-center gap-2 rounded-full border border-white/20 bg-black/70 px-3 py-2 text-xs font-medium text-white shadow-lg shadow-black/20 backdrop-blur-xl backdrop-saturate-150 transition-all hover:border-white/30 hover:bg-black/80', props.visible ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-2 opacity-0')}
        style={{ color: 'light-dark(#10141b, #fff)', backgroundColor: 'light-dark(rgb(255 255 255 / .74), rgb(7 10 16 / .72))', boxShadow: 'inset 0 1px 0 #ffffff35, 0 3px 14px #0003' }}
        title={props.label} aria-busy={props.pending || undefined}>
        <ArrowDown size={13} aria-hidden="true" />{props.label}
    </button>
}
