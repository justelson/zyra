import { useLayoutEffect, useRef } from 'react'

// Both provider dialogs render through a portal outside the inert launcher.
export function useSetupDialogFocus(selected: string | null) {
    const content = useRef<HTMLDivElement>(null)
    const previous = useRef<string | null>(null)
    useLayoutEffect(() => {
        const panel = content.current
        const dialog = panel?.closest<HTMLElement>('[role=dialog]')
        if (!panel || !dialog) return
        const choice = panel.querySelector<HTMLElement>(`[data-choice="${previous.current}"]`)
        const target = selected ? panel.querySelector<HTMLInputElement>('input:enabled') ?? panel : choice ?? panel.querySelector('button')
        target?.focus({ preventScroll: true })
        previous.current = selected
        const keepFocus = (event: KeyboardEvent) => {
            if (event.key !== 'Tab') return
            const controls = [...dialog.querySelectorAll<HTMLElement>('button:enabled:not([tabindex="-1"]),input:enabled,select:enabled,a[href]')]
            const first = controls[0], last = controls.at(-1)
            if (first && last && (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
                event.preventDefault()
                ;(event.shiftKey ? last : first).focus()
            }
        }
        dialog.addEventListener('keydown', keepFocus)
        return () => dialog.removeEventListener('keydown', keepFocus)
    }, [selected])
    return content
}
