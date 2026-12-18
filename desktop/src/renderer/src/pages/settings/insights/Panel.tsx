import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, X } from 'lucide-react'
import './insights.css'

export function Choice({
    label,
    value,
    options,
    change,
    icon,
    caption,
    className = ''
}: {
    label: string
    value: string
    options: Record<string, string>
    change: (key: string) => void
    icon?: ReactNode
    caption?: ReactNode
    className?: string
}) {
    return (
        <label className={'choose ' + className}>
            {icon}
            {caption ?? options[value]}
            <ChevronDown size={14} />
            <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
                {Object.entries(options).map(([key, name]) => (
                    <option key={key} value={key}>
                        {name}
                    </option>
                ))}
            </select>
        </label>
    )
}

export function Sheet({ title, close, children }: { title: ReactNode; close: () => void; children: ReactNode }) {
    const sheet = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const node = sheet.current!
        const doc = node.ownerDocument
        const previous = doc.activeElement as HTMLElement | null
        node.querySelector<HTMLButtonElement>('[aria-label="Close details"]')?.focus({ preventScroll: true })
        return () => previous?.focus({ preventScroll: true })
    }, [])
    return createPortal(
        <div
            className="insights-overlay"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget) close()
            }}
        >
            <div
                className="provider-insights"
                id="sheet"
                role="dialog"
                aria-modal="true"
                aria-labelledby="detailName"
                ref={sheet}
                onKeyDown={(e) => {
                    const node = sheet.current!
                    if (!node.contains(e.target as Node) || node.ownerDocument.querySelector('.zyra-settings-dialog')) return
                    if (e.key === 'Escape') {
                        e.stopPropagation()
                        close()
                    }
                    if (e.key === 'Tab') {
                        const targets = Array.from(
                            node.querySelectorAll<HTMLElement>(
                                'button:enabled, select:enabled, input:enabled, a[href], [tabindex="0"]'
                            )
                        ).filter((el) => el.offsetWidth)
                        const first = targets[0],
                            last = targets[targets.length - 1]
                        if (e.target === (e.shiftKey ? first : last)) {
                            e.preventDefault()
                            ;(e.shiftKey ? last : first)?.focus()
                        }
                    }
                }}
            >
                <div className="sheetTop">
                    <h2 id="detailName">{title}</h2>
                    <button className="icon" aria-label="Close details" onClick={close}>
                        <X size={16} />
                    </button>
                </div>
                <div id="detail">{children}</div>
            </div>
        </div>,
        document.body
    )
}
export function Fact({ name, children }: { name: ReactNode; children: ReactNode }) {
    return (
        <div className="detailrow">
            <span>{name}</span>
            <strong>{children}</strong>
        </div>
    )
}
export function Swatch({ color, name }: { color: string; name: string }) {
    return (
        <span>
            <i className="swatch" style={{ background: color }} />
            {name}
        </span>
    )
}
export const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(x, max))
export function usePlot() {
    const ref = useRef<HTMLDivElement>(null)
    const [size, setSize] = useState({ width: 0, height: 0 })
    const [pointer, setPointer] = useState<{ index: number; x: number; y: number } | null>(null)
    useLayoutEffect(() => {
        const node = ref.current!
        const clear = () => setPointer(null)
        setSize({ width: node.clientWidth, height: node.clientHeight })
        const observer = new ResizeObserver(() => {
            clear()
            const width = node.clientWidth,
                height = node.clientHeight
            setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
        })
        observer.observe(node)
        window.addEventListener('scroll', clear, true)
        return () => {
            observer.disconnect()
            window.removeEventListener('scroll', clear, true)
        }
    }, [])
    return { ref, ...size, pointer, setPointer }
}
export function Tip({ x, y, children }: { x: number; y: number; children: ReactNode }) {
    const ref = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const el = ref.current!,
            w = el.offsetWidth,
            h = el.offsetHeight
        const left = x + w + 24 > innerWidth ? x - w - 16 : x + 16
        el.style.left = clamp(left, 8, innerWidth - w - 8) + 'px'
        el.style.top = clamp(left < 8 ? (y > h + 20 ? y - h - 18 : y + 18) : y - h * 0.43, 8, innerHeight - h - 8) + 'px'
    })
    return (
        <div className="tooltip" role="status" ref={ref}>
            {children}
        </div>
    )
}
