import assert from 'node:assert/strict'
import type { ClaudeLimit } from '../src/shared/onboarding/contracts'
import { claudeReports } from '../src/renderer/src/pages/settings/providers/claude-limits'

const now = Date.UTC(2026, 11, 31, 23, 59)
const limit: ClaudeLimit = { window: 'five_hour', status: 'allowed', observedAt: now - 1_000, overage: false }
const used = (patch: Partial<ClaudeLimit>) => claudeReports([{ ...limit, ...patch }], 'used', now)[0]
const left = (utilization?: number) => claudeReports([{ ...limit, utilization }], 'remaining', now)[0]

assert.deepEqual(claudeReports(undefined, 'remaining', now), [])
for (const utilization of [undefined, -0.01, 1.1, NaN, Infinity]) {
    assert.equal(used({ utilization }).ratio, null)
    assert.equal(left(utilization).amount, null)
}
assert.equal(used({ utilization: 0 }).amount, '0% used')
assert.equal(used({ utilization: 0.0001 }).amount, '<0.1% used')
assert.equal(left(0.0001).amount, '>99.9% left')
assert.equal(left(0.9999).amount, '<0.1% left')
assert.equal(left(1).amount, '0% left')
assert.equal(used({ status: 'rejected' }).amount, null, 'status alone cannot supply a percentage')
assert.equal(used({ resetsAt: NaN }).reset, null)
assert.equal(used({ observedAt: Infinity }), undefined)
assert.equal(used({ resetsAt: now + 1, utilization: 0.4 }).amount, '40% used')
const expired = used({ resetsAt: now, utilization: 1, status: 'rejected' })
assert.equal(expired.amount, null)
assert.equal(expired.status, 'Report expired')

const reports = [{ ...limit, window: 'seven_day_opus' }, limit, { ...limit, window: 'seven_day' }]
assert.deepEqual(claudeReports(reports, 'used', now).map(row => row.name), ['5-hour', 'Weekly', 'Weekly · Opus'])
assert.equal(reports[0].window, 'seven_day_opus', 'display order does not mutate the provider response')
console.log('PASS: Claude window order, timestamps, expiry, missing values and percentage boundaries')
