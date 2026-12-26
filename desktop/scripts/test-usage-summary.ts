import assert from 'node:assert/strict'
import { getPricingSnapshot, installModelCatalogPricing } from '../../src/model-pricing/index.mjs'
import { initialParserState, parseHarnessRecord } from '../src/main/assistant/usage/harness-parsers'
import { buildUsageSummary, usageWindow } from '../src/shared/assistant/usage-summary'
import type { AssistantSessionTurnUsageEntry } from '../src/shared/assistant/contracts'
const now = new Date('2026-09-17T12:00:00Z')
const turn = (patch: Partial<AssistantSessionTurnUsageEntry> = {}): AssistantSessionTurnUsageEntry => ({ id:'a', sessionId:'session', threadId:'thread', model:'anthropic/claude-sonnet', state:'completed', requestedAt:'2026-09-17T08:00:00Z', startedAt:null, completedAt:null, assistantMessageId:null, updatedAt:'2026-09-17T08:01:00Z', usage:{inputTokens:100, outputTokens:25, cachedInputTokens:50, cacheWriteTokens:10, totalTokens:999999, reasoningOutputTokens:20, costUsd:.03}, ...patch })
const summarize = (turns: AssistantSessionTurnUsageEntry[], timeZone='UTC') => buildUsageSummary(turns,{days:7,timeZone},now)
const wrapped = summarize([turn({model:'opencode-harness/openai/gpt-6.3-astra',usage:{inputTokens:1000,outputTokens:100,costSource:'unpriced'}})])
assert.equal(wrapped.totals.pricedTurns,1)
assert.equal(wrapped.models[0].provider,'openai')
assert.equal(summarize([turn({model:'opencode/example-free',usage:{inputTokens:100,outputTokens:1,costUsd:0}})]).totals.pricedTurns,1)
assert.equal(summarize([turn({model:'opencode/example',usage:{inputTokens:100,outputTokens:1,costUsd:0}})]).totals.pricedTurns,0)
const result = summarize([turn()])
assert.equal(result.totals.tokens,185,'input + output + caches, never context size or double-counted reasoning')
assert.equal(result.totals.costUsd,.03)
assert.equal(result.models[0].provider,'anthropic')
assert.equal(result.daily.length,7)
assert.equal(result.daily[0].date,'2026-09-11')
assert.equal(result.daily[0].tokens,0)
assert.equal(result.daily[6].tokens,185)
assert.equal(summarize([turn({model:'gpt-5',usage:{inputTokens:100,cachedInputTokens:50,outputTokens:25}})]).totals.tokens,125,'legacy Codex input includes cached tokens')
assert.equal(summarize([turn({usage:{inputTokens:100,cachedInputTokens:50,outputTokens:25,inputIncludesCachedTokens:true}})]).totals.tokens,125,'explicit input convention wins')
assert.equal(summarize([turn(),turn()]).totals.turns,1,'replays deduplicated')
assert.equal(summarize([turn(),turn({updatedAt:'2026-09-17T09:00:00Z',usage:{inputTokens:200}})]).totals.tokens,200,'latest usage wins')
assert.equal(summarize([turn({usage:null})]).totals.meteredTurns,0)
assert.equal(summarize([turn({usage:{inputTokens:0,outputTokens:0,costUsd:0}})]).totals.pricedTurns,1,'reported zero is available')
assert.equal(summarize([turn({usage:{totalTokens:900,sessionCostUsd:30}})]).totals.tokens,0)
assert.equal(summarize([turn({usage:{sessionCostUsd:30}})]).totals.pricedTurns,0,'cumulative cost is never added per turn')
assert.equal(summarize([turn({usage:{inputTokens:-1,outputTokens:NaN,costUsd:Infinity}})]).totals.tokens,0)
assert.equal(summarize([turn({requestedAt:'2026-09-10T23:59:59Z'}),turn({requestedAt:'2026-09-18T00:00:00Z'})]).totals.turns,0,'range bounds and future records excluded')
assert.equal(summarize([turn({requestedAt:'2026-09-10T22:00:00Z'})],'Africa/Dar_es_Salaam').totals.turns,1,'local midnight included')
assert.equal(summarize([turn({model:'custom/my/model'})]).models[0].model,'my/model')
assert.equal(summarize([turn({model:'legacy-unknown'})]).models[0].provider,'unknown')
assert.throws(()=>usageWindow({days:100 as any},now))
assert.throws(()=>usageWindow({timeZone:'not/a-zone'},now))
assert.equal(buildUsageSummary([],{days:90,timeZone:'America/New_York'},new Date('2026-11-05T12:00:00Z')).daily.length,90,'DST preserves calendar days')

// Count real price calculations without replacing the pricing implementation.
const model = 'openai/gpt-usage-fixture'
let rateReads = 0
const short = { get input() { rateReads++; return 2 }, output: 0, cacheRead: 0, cacheWrite: 0 }
installModelCatalogPricing([{
    id: model, pricingFetchedAt: getPricingSnapshot().fetchedAt,
    pricing: { tiers: { standard: { short, long: null, inputTokensAbove: 10000 } } },
}])
rateReads = 0
const response = parseHarnessRecord('pi', {
    timestamp: now.toISOString(),
    message: { role: 'assistant', provider: 'openai', model: 'gpt-usage-fixture', usage: { input: 5000 } },
}, initialParserState('fixture'))!
assert.equal(response.usage?.costSource, 'api-equivalent')
assert.equal(response.usage?.costUsd, .01)
assert.equal(rateReads, 1, 'parsing needs a single estimate for both total and source')
const historicalZero = parseHarnessRecord('pi', {
    timestamp: now.toISOString(),
    message: {
        role: 'assistant', provider: 'openai', model: 'gpt-usage-fixture',
        usage: { input: 5000, cost: { source: 'api-equivalent', pricingFetchedAt: '2026-01-10T12:00:00Z', total: 0 } },
    },
}, initialParserState('historical-zero'))!
assert.equal(historicalZero.usage?.costSource, 'api-equivalent')
assert.equal(historicalZero.usage?.costUsd, 0)
const atOriginalRate = buildUsageSummary([historicalZero], {}, now)
assert.equal(atOriginalRate.totals.costUsd, 0, 'a recorded zero at an earlier rate stays zero after a catalog update')
assert.equal(atOriginalRate.totals.pricedTurns, 1)
const recorded = buildUsageSummary([
    response,
    turn({ id: 'reported', model, usage: { inputTokens: 5000, costUsd: 0, costSource: 'reported' } }),
    turn({ id: 'historical', model, usage: { inputTokens: 5000, costUsd: .25 } }),
], {}, now)
assert.equal(recorded.totals.costUsd, .26)
assert.equal(recorded.totals.pricedTurns, 3)
assert.equal(rateReads, 1, 'aggregation reuses recorded prices, including reported zero')
for (const usage of [
    { costUsd: 0 }, { costUsd: -1 }, { costUsd: Infinity }, { costUsd: .25, costSource: 'unpriced' as const },
]) {
    const fallback = summarize([turn({ model, usage: { inputTokens: 5000, ...usage } })])
    assert.equal(fallback.totals.costUsd, .01)
    assert.equal(fallback.totals.pricedTurns, 1)
}
const zeroRate = summarize([turn({ model, usage: { outputTokens: 100, costUsd: 0 } })])
assert.equal(zeroRate.totals.costUsd, 0)
assert.equal(zeroRate.totals.pricedTurns, 1, 'an actual zero estimate still counts as priced')
console.log('Usage aggregation and recorded price reuse passed.')
