import { useContext, useId } from 'react'
import { BalanceContext } from './Balance'
import { Tip, Fact, clamp, usePlot } from './Panel'
import { forecast, stamp, hour, type Report } from './forecast'
export function CapacityChart({
    report: r,
    windows,
    small = false,
    factor = 1
}: {
    report: Report
    windows: Report[]
    small?: boolean
    factor?: number
}) {
    const { amount, word } = useContext(BalanceContext)
    const { ref, width: w, height: h, pointer, setPointer } = usePlot(),
        id = useId()
    const f = forecast(r, windows, factor)
    const peer = !small && windows.find((o) => o.period > 0 && o.period < r.period)
    const sessions = peer ? peer.all.filter((p) => p.at >= r.start && p.at <= r.at) : []
    const top = 26,
        base = h - (sessions.length ? 70 : 29),
        left = small ? 38 : 43,
        right = Math.max(w - 18, left + 1)
    const color = r.period <= 6 * hour ? 'var(--b)' : 'var(--a)',
        future = small && !f?.early ? color : f?.early ? 'var(--warn)' : 'var(--green)'
    const x = (time: number) => left + ((time - r.start) / r.period) * (right - left),
        y = (v: number) => base - (amount(v) / 100) * (base - top)
    const path = (list: { at: number; used: number }[]) =>
        list.map((p, i) => (i ? 'L' : 'M') + x(p.at) + ' ' + y(p.used)).join(' ')
    const samples = r.samples.length ? r.samples : [r]
    const ticks = Math.max(2, Math.min(8, Math.floor((right - left) / 57)))
    const points = [...samples, ...(f ? f.points.slice(1) : [])]
    const index = pointer?.index ?? samples.length - 1,
        point = points[index]
    const clear = () => setPointer(null)
    return (
        <div
            ref={ref}
            className={small ? 'windowPlot' : undefined}
            id={small ? undefined : 'capacityChart'}
            tabIndex={0}
            role="group"
            aria-label={r.label + ' limit. Use arrow keys to inspect readings.'}
            onBlur={clear}
            onPointerLeave={clear}
            onPointerCancel={clear}
            onPointerMove={(e) => {
                if (!r.valid) return
                const px = e.clientX - e.currentTarget.getBoundingClientRect().left
                const i = points.reduce(
                    (best, p, j) => (Math.abs(x(p.at) - px) < Math.abs(x(points[best].at) - px) ? j : best),
                    0
                )
                setPointer({ index: i, x: e.clientX, y: e.clientY })
            }}
            onKeyDown={(e) => {
                if (e.key === 'Escape' && pointer) {
                    e.stopPropagation()
                    clear()
                }
                if (!r.valid || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return
                e.preventDefault()
                const box = e.currentTarget.getBoundingClientRect(),
                    i = clamp(index + (e.key === 'ArrowRight' ? 1 : -1), 0, points.length - 1)
                setPointer({ index: i, x: box.left + x(points[i].at), y: box.top + y(points[i].used) })
            }}
        >
            {!r.valid ? (
                <div className="noWindow">
                    Refresh to check this window. A current reading, duration and reset time are needed.
                </div>
            ) : (
                w > 0 &&
                h > 100 && (
                    <svg width="100%" height="100%" aria-hidden>
                        <defs>
                            <linearGradient id={id + 'fill'} x1="0" x2="0" y1="0" y2="1">
                                <stop stopColor={color} stopOpacity=".22" />
                                <stop offset="1" stopColor={color} stopOpacity=".01" />
                            </linearGradient>
                            <pattern
                                id={id + 'stripe'}
                                patternUnits="userSpaceOnUse"
                                width="7"
                                height="7"
                                patternTransform="rotate(33)"
                            >
                                <path d="M0 0V7" stroke={future} opacity=".32" />
                            </pattern>
                        </defs>
                        {(small ? [0, 50, 100] : [0, 25, 50, 75, 100]).map((t) => {
                            const yy = base - ((base - top) * t) / 100
                            return (
                                <g key={t}>
                                    <path
                                        d={'M' + left + ' ' + yy + 'H' + right}
                                        stroke="var(--grid)"
                                        strokeDasharray={t ? '3 4' : undefined}
                                    />
                                    <text y={yy + 4}>{t}%</text>
                                </g>
                            )
                        })}
                        {Array.from({ length: ticks }, (_, i) => {
                            const at = r.start + (r.period * i) / (ticks - 1)
                            return (
                                <text
                                    key={i}
                                    x={x(at)}
                                    textAnchor={i === 0 ? 'start' : i === ticks - 1 ? 'end' : 'middle'}
                                    y={h - 5}
                                >
                                    {new Date(at).toLocaleString(
                                        [],
                                        r.period >= 48 * hour
                                            ? { weekday: 'short' }
                                            : { hour: '2-digit', minute: '2-digit', hour12: false }
                                    )}
                                </text>
                            )
                        })}
                        {samples.length > 1 && (
                            <>
                                <path
                                    d={path(samples) + 'L' + x(r.at) + ' ' + base + 'L' + x(samples[0].at) + ' ' + base + 'Z'}
                                    fill={'url(#' + id + 'fill)'}
                                />
                                <path d={path(samples)} stroke={color} strokeWidth="2.3" strokeLinejoin="round" fill="none" />
                            </>
                        )}
                        <path d={'M' + x(r.at) + ' ' + top + 'V' + base} stroke="var(--grid)" />
                        <text className="currentLabel" x={x(r.at)} y={13} textAnchor="middle">
                            Now
                        </text>
                        {right - x(r.at) > 64 && (
                            <text x={right} y="13" textAnchor="end">
                                Reset
                            </text>
                        )}
                        {f && (
                            <>
                                {f.early && (
                                    <rect
                                        x={x(f.end)}
                                        y={top}
                                        width={right - x(f.end)}
                                        height={base - top}
                                        fill={'url(#' + id + 'stripe)'}
                                    />
                                )}
                                <path
                                    d={path(f.points)}
                                    stroke={future}
                                    strokeWidth={2}
                                    strokeDasharray="4 5"
                                    strokeLinecap="round"
                                    fill="none"
                                />
                                <circle cx={x(f.end)} cy={y(f.used)} r={3.5} fill={future} />
                            </>
                        )}
                        <circle cx={x(r.at)} cy={y(r.used)} r="5" stroke="var(--surface)" strokeWidth={2} fill={color} />
                        {!!sessions.length && peer && (
                            <g className="sessions">
                                <text y={base + 35}>{peer.period / hour}h</text>
                                <path
                                    stroke="var(--b)"
                                    strokeWidth="1.5"
                                    fill="none"
                                    d={sessions
                                        .map(
                                            (p, i) =>
                                                (i && sessions[i - 1].reset === p.reset ? 'L' : 'M') +
                                                x(p.at) +
                                                ' ' +
                                                (base + 45 - amount(p.used) * 0.3)
                                        )
                                        .join(' ')}
                                />
                                <circle
                                    r="3"
                                    fill="var(--b)"
                                    cx={x(sessions[sessions.length - 1].at)}
                                    cy={base + 45 - amount(sessions[sessions.length - 1].used) * 0.3}
                                />
                            </g>
                        )}
                        {pointer && point && <circle cx={x(point.at)} cy={y(point.used)} r={5} fill="var(--text)" />}
                    </svg>
                )
            )}
            {pointer && point && r.valid && (
                <Tip x={pointer.x} y={pointer.y}>
                    <b>{stamp(point.at)}</b>
                    <Fact name={index < samples.length ? 'Reported' : factor === 1 ? 'Projected' : 'Scenario'}>
                        {amount(point.used)}% {word}
                    </Fact>
                </Tip>
            )}
        </div>
    )
}
