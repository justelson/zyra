import { useId, useMemo } from 'react'
import { emptyUsageTotals, type UsageSummary } from '@shared/assistant/usage-summary'
import type { UsageChartView } from '@shared/assistant/usage-chart'
import { Fact, Swatch, Tip, usePlot, clamp } from '../insights/Panel'
import { dates, metrics, format, percent, add, value, type Measure } from './analysis-data'
import { formatUsageTokens, formatUsageDate } from './usage-presentation'
export type Series = { id: string; name: string; color: string; daily: UsageSummary['daily']; previous?: boolean }
export type Span = [number, number]
function buckets(series: Series[], interval: UsageChartView) {
    const stride = interval === 'weekly' ? 7 : 1,
        n = series[0]?.daily.length || 0
    const running = series.map(() => emptyUsageTotals())
    return Array.from({ length: Math.ceil(n / stride) }, (_, i) => {
        const first = i * stride,
            end = Math.min(n, first + stride),
            start = interval === 'cumulative' ? 0 : first
        const values = series.map(({ daily }, j) => {
            const t = interval === 'cumulative' ? running[j] : emptyUsageTotals()
            for (let k = first; k < end; k++) if (daily[k]) add(t, daily[k])
            return { ...t }
        })
        return { start, end, values, tick: formatUsageDate(series[0].daily[first].date) }
    })
}
// Harmonic slopes keep each segment within its two recorded end values.
function curve(pts: number[][]) {
    const d = pts.slice(1).map((p, i) => p[1] - pts[i][1])
    const slope = pts.map((_, i) => (d[i - 1] * d[i] > 0 ? (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]) : 0))
    let path = 'M' + pts[0].join(' ')
    for (let i = 1; i < pts.length; i++) {
        const [x, y] = pts[i - 1],
            [u, v] = pts[i],
            dx = (u - x) / 3
        path += ' C' + [x + dx, y + slope[i - 1] / 3, u - dx, v - slope[i] / 3, u, v].join(' ')
    }
    return path
}
export function AnalysisPlot({
    series,
    metric,
    interval = 'daily',
    bars = false,
    small = false,
    select,
    selection,
    highlight
}: {
    series: Series[]
    metric: Measure
    interval?: UsageChartView
    bars?: boolean
    small?: boolean
    select: (span: Span) => void
    selection?: Span
    highlight?: string
}) {
    const id = useId(),
        { ref, width: w, height: h, pointer, setPointer } = usePlot()
    const points = useMemo(() => buckets(series, interval), [series, interval])
    const n = points.length,
        compare = series.some((p) => p.previous),
        stacked = bars && !compare
    const steps = small ? 2 : 4,
        base = h - 27,
        left = metric === 'cost' ? 51 : 45,
        right = Math.max(left + 1, w - 12)
    const dx = (right - left) / (bars || n <= 1 ? Math.max(1, n) : n - 1),
        bw = Math.min(58, dx * (dx > 12 ? 0.69 : 0.87))
    const x = (i: number) => left + dx * (bars || n === 1 ? i + 0.5 : i)
    const active = pointer && points[pointer.index] ? pointer : null,
        chosen = active?.index ?? (selection ? selection[1] - 1 : n - 1)
    const index = (client: number) =>
        clamp(Math.round((client - ref.current!.getBoundingClientRect().left - x(0)) / dx), 0, n - 1)
    const { drawing, y } = useMemo(() => {
        const peak = points.reduce(
            (max, p) =>
                Math.max(
                    max,
                    stacked
                        ? p.values.reduce((a, b) => a + value(b, metric), 0)
                        : Math.max(...p.values.map((t) => value(t, metric)))
                ),
            0
        )
        const raw = Math.max(peak, metric === 'cost' ? 0.01 : steps) / steps,
            pow = 10 ** Math.floor(Math.log10(raw))
        const step = ([1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10].find((k) => k * pow >= raw) ?? 10) * pow
        const y = (v: number) => base - ((base - 9) * v) / (step * steps)
        const count = Math.min(n, Math.max(2, Math.floor((right - left) / (small ? 68 : 84))))
        const drawing =
            w && h > 40 && n ? (
                <>
                    {Array.from({ length: steps + 1 }, (_, i) => (
                        <g key={i}>
                            <path
                                d={'M' + left + ' ' + y(i * step) + 'H' + right}
                                stroke="var(--grid)"
                                strokeDasharray={i ? '3 4' : undefined}
                            />
                            <text y={y(i * step) + 4}>
                                {metric === 'cost' ? '$' : ''}
                                {i * step < 1 && i ? +(i * step).toPrecision(3) : formatUsageTokens(i * step)}
                            </text>
                        </g>
                    ))}
                    {Array.from({ length: count }, (_, i) => {
                        const j = count === 1 ? 0 : Math.round((i * (n - 1)) / (count - 1))
                        return (
                            <text key={j} x={Math.min(w - 24, x(j))} y={h - 4} textAnchor="middle">
                                {points[j].tick}
                            </text>
                        )
                    })}
                    {bars
                        ? points.map((p, i) => {
                              let sum = 0
                              return (
                                  <g className="column" key={i}>
                                      {p.values.map((t, j) => {
                                          const amount = value(t, metric),
                                              bottom = y(sum),
                                              top = y(sum + amount),
                                              width = compare ? bw * 0.465 : bw,
                                              mid = x(i) + (compare ? (j - 0.5) * bw * 0.535 : 0)
                                          if (stacked) sum += amount
                                          return (
                                              <rect
                                                  key={j}
                                                  x={mid - width / 2}
                                                  width={width}
                                                  y={top}
                                                  height={Math.max(0, bottom - top)}
                                                  rx={Math.min(2, width * 0.1)}
                                                  fill={series[j].color}
                                              />
                                          )
                                      })}
                                  </g>
                              )
                          })
                        : series.map((s, j) => {
                              const pts = points.map((p, i) => [x(i), y(value(p.values[j], metric))]),
                                  path = curve(pts),
                                  gradient = id + 'g' + j
                              return (
                                  <g key={s.id} opacity={highlight && highlight !== s.id ? 0.24 : 1}>
                                      <defs>
                                          <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                                              <stop stopColor={s.color} stopOpacity={s.previous ? 0.05 : 0.19} />
                                              <stop offset="1" stopColor={s.color} stopOpacity=".005" />
                                          </linearGradient>
                                      </defs>
                                      <path
                                          d={path + ' L' + x(n - 1) + ' ' + base + ' L' + x(0) + ' ' + base + 'Z'}
                                          fill={'url(#' + gradient + ')'}
                                      />
                                      <path
                                          className="wave"
                                          d={path}
                                          strokeLinecap="round"
                                          fill="none"
                                          stroke={s.color}
                                          strokeWidth={small || n > 120 ? 1.7 : 2.25}
                                          strokeDasharray={s.previous ? '5 5' : undefined}
                                      />
                                      {n <= 7 && pts.map(([a, b], i) => <circle key={i} cx={a} cy={b} r={3} fill={s.color} />)}
                                  </g>
                              )
                          })}
                </>
            ) : null
        return { drawing, y }
    }, [points, w, h, bars, metric, highlight, series, small, id])
    const point = points[chosen]
    const clear = () => setPointer(null)
    const open = (i: number) => {
        clear()
        if (points[i]) select([points[i].start, points[i].end])
    }
    return (
        <div
            ref={ref}
            id={small ? 'trend' : 'graph'}
            tabIndex={0}
            aria-label={metrics[metric] + '. Arrow keys inspect dates. Enter opens details.'}
            role="group"
            onPointerMove={(e) => setPointer({ index: index(e.clientX), x: e.clientX, y: e.clientY })}
            onPointerLeave={clear}
            onPointerCancel={clear}
            onBlur={clear}
            onClick={(e) => open(index(e.clientX))}
            onKeyDown={(e) => {
                if (e.key === 'Enter') open(chosen)
                if (e.key === 'Escape' && active) {
                    clear()
                    e.stopPropagation()
                }
                if (n && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
                    e.preventDefault()
                    const i =
                            e.key === 'Home'
                                ? 0
                                : e.key === 'End'
                                  ? n - 1
                                  : clamp(chosen + (e.key === 'ArrowLeft' ? -1 : 1), 0, n - 1),
                        box = e.currentTarget.getBoundingClientRect()
                    setPointer({ index: i, x: box.left + x(i), y: box.top + h / 2 })
                }
            }}
        >
            <svg aria-hidden="true" width="100%" height="100%">
                {drawing}
                {drawing && point && (active || selection) && (
                    <g className="pin">
                        {!active && selection && (
                            <rect
                                x={x(selection[0]) - 4}
                                width={x(chosen) - x(selection[0]) + 8}
                                height={base}
                                fill="var(--a)"
                                opacity=".12"
                            />
                        )}
                        <path d={'M' + x(chosen) + ' 3V' + base} stroke="var(--muted)" strokeDasharray="3 4" />
                        {!bars &&
                            point.values.map((t, j) => (
                                <circle
                                    key={j}
                                    cx={x(chosen)}
                                    cy={y(value(t, metric))}
                                    r="4"
                                    fill={series[j].color}
                                    stroke="var(--surface)"
                                    strokeWidth="1.6"
                                />
                            ))}
                    </g>
                )}
            </svg>
            {active && point && (
                <Tip x={active.x} y={active.y}>
                    <b>{dates(series[0].daily.slice(point.start, point.end))}</b>
                    {series.map((s, j) => (
                        <Fact key={s.id} name={<Swatch color={s.color} name={s.name} />}>
                            {format(point.values[j], metric)}
                        </Fact>
                    ))}
                    {compare ? (
                        <>
                            <small>{dates(series[1].daily.slice(point.start, point.end))}</small>
                            <Fact name="Change">
                                {percent(
                                    value(point.values[0], metric) - value(point.values[1], metric),
                                    value(point.values[1], metric)
                                )}
                            </Fact>
                        </>
                    ) : (
                        series.length > 1 && (
                            <Fact name={metrics[metric]}>
                                {format(
                                    point.values.reduce((a, t) => {
                                        add(a, t)
                                        return a
                                    }, emptyUsageTotals()),
                                    metric
                                )}
                            </Fact>
                        )
                    )}
                </Tip>
            )}
        </div>
    )
}
