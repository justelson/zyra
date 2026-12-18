import { useState } from 'react'
import { Info } from 'lucide-react'
import { Choice, Sheet, Fact } from './Panel'
import { Balance } from './Balance'
import { forecast, hour, precision, duration, stamp, type Report } from './forecast'
export function Outlook({
    report: r,
    windows,
    factor,
    change
}: {
    report: Report
    windows: Report[]
    factor: number
    change: (v: number) => void
}) {
    const [help, show] = useState(false)
    const f = forecast(r, windows, factor),
        unit = r.unit === hour ? 'hour' : 'day'
    const options = { '0.5': '50% less', '0.75': '25% less', '1': 'Current pace', '1.25': '25% more', '1.5': '50% more' }
    const tone = !f ? 'idle' : f.early || f.first ? 'critical' : f.used >= 85 ? 'warning' : 'good'
    return (
        <aside id="outlook">
            <div className="sub forecastHeading">
                <h2>{r.label} forecast</h2>
                <button className="icon" aria-label="How the forecast works" onClick={() => show(true)}>
                    <Info size={14} />
                </button>
                {f && f.rate > 0 && (
                    <Choice
                        label="Forecast pace"
                        value={String(factor)}
                        change={(v) => change(Number(v))}
                        className="pacePick"
                        options={options}
                        caption={factor === 1 ? 'Adjust pace' : undefined}
                    />
                )}
            </div>
            <div id="impact" className={tone}>
                <strong>
                    {!f ? (
                        r.valid ? (
                            'Collecting readings'
                        ) : (
                            'Forecast unavailable'
                        )
                    ) : r.used === 100 ? (
                        'Limit reached'
                    ) : f.first ? (
                        (windows.find((o) => o.id !== r.id)?.label || 'Other') + ' limit first'
                    ) : !f.rate ? (
                        'No recent usage'
                    ) : f.early ? (
                        'Runs out ' + duration(f.until - f.finish) + ' early'
                    ) : f.used >= 99.99 ? (
                        'Lasts until reset'
                    ) : (
                        <Balance used={f.used} label={r.label + ' at reset'} suffix=" at reset" />
                    )}
                </strong>
            </div>
            <p>
                {!f
                    ? r.valid
                        ? 'Waiting for a longer sample.'
                        : 'A fresh limit and reset time are needed.'
                    : f.early
                      ? 'Expected ' + stamp(f.end)
                      : r.recent
                        ? 'Based on the last ' + duration(r.elapsed) + '.'
                        : 'Based on the average since this window began.'}
            </p>
            <div className="paceFacts">
                {Number.isFinite(r.reset) && <Fact name={r.label + ' reset'}>{stamp(r.reset)}</Fact>}
                {f && (
                    <>
                        <Fact name={factor === 1 ? 'Recent pace' : 'Test pace'}>
                            {precision(f.rate * r.unit)}% per {unit}
                        </Fact>
                        {f.early && (
                            <Fact name="Pace to last until reset">
                                {f.target}% per {unit}
                            </Fact>
                        )}
                    </>
                )}
            </div>
            {help && (
                <Sheet title="How the forecast works" close={() => show(false)}>
                    <p className="quiet">
                        Each solid line connects readings from this account. The dashed line estimates usage up to reset. Stripes
                        mark time without capacity.
                    </p>
                    <p className="quiet">
                        The forecast uses changes observed over the last {unit}. With only one reading it uses the window average
                        after five minutes. An older reading, a passed reset or an unknown duration prevents a forecast.
                    </p>
                    {windows.length > 1 && (
                        <p className="quiet">
                            Each window resets independently. If another allowance runs out first, the estimate pauses usage until
                            that window resets. A short reset does not replenish the weekly allowance.
                        </p>
                    )}
                    {f && (
                        <>
                            <Fact name="Time to reset">{duration(f.until)}</Fact>
                            <Fact name="Pace to last until reset">
                                {f.target}% per {unit}
                            </Fact>
                        </>
                    )}
                    <p className="quiet">
                        Changing pace only tests a scenario here. Account routing and usage limits stay the same.
                    </p>
                </Sheet>
            )}
        </aside>
    )
}
