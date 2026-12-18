import { useLayoutEffect, useRef, useState, createContext, useContext } from 'react'
import { precision } from './forecast'
export type Mode = 'remaining' | 'used'
export function useBalance(mode: Mode, change?: (mode: Mode) => void) {
    const target = mode === 'used' ? 1 : 0
    const [progress, set] = useState(target)
    const painted = useRef(target as number)
    useLayoutEffect(() => {
        const start = painted.current
        if (
            start === target ||
            document.body.classList.contains('zyra-reduce-motion') ||
            window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ) {
            painted.current = target
            set(target)
            return
        }
        const now = performance.now()
        let frame: number
        const settle = window.setTimeout(() => {
            cancelAnimationFrame(frame)
            painted.current = target
            set(target)
        }, 380)
        const tick = (t: number) => {
            const v = Math.min(1, Math.max(0, (t - now) / 360))
            painted.current = start + (target - start) * (1 - (1 - v) ** 3)
            set(painted.current)
            if (v < 1) frame = requestAnimationFrame(tick)
        }
        frame = requestAnimationFrame(tick)
        return () => {
            window.clearTimeout(settle)
            cancelAnimationFrame(frame)
        }
    }, [target])
    return {
        mode,
        amount: (used: number) => precision((100 - used) * (1 - progress) + used * progress),
        word: mode === 'remaining' ? 'left' : 'used',
        toggle: change ? () => change(mode === 'remaining' ? 'used' : 'remaining') : undefined
    }
}
export const BalanceContext = createContext<ReturnType<typeof useBalance>>({
    mode: 'remaining',
    word: 'left',
    amount: (n) => 100 - n,
    toggle: undefined
})
export function Balance({
    used,
    label,
    ring = false,
    suffix = ''
}: {
    used: number
    label: string
    ring?: boolean
    suffix?: string
}) {
    const { amount, word, mode, toggle } = useContext(BalanceContext)
    const hint = mode === 'remaining' ? 'Show used percentages' : 'Show remaining percentages'
    return (
        <button
            type="button"
            className="flipBalance"
            data-chatgpt-mode-toggle
            data-mode={mode}
            aria-label={label + ' · ' + precision(mode === 'remaining' ? 100 - used : used) + '% ' + word + '. ' + hint}
            title={hint}
            onClick={toggle}
            disabled={!toggle}
        >
            {ring ? (
                <>
                    <b>{amount(used)}%</b>
                    <span className="mobileMode"> {word}</span>
                </>
            ) : (
                <>
                    <strong>{amount(used)}%</strong> {word}
                    {suffix}
                </>
            )}
        </button>
    )
}
