import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { previewPlan, previewShards } from './run-dev-preview-behavior.mjs'

const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

// Inspect only the fixed package aliases the Preview runner uses. Compare whole
// commands so distinct modes of an Electron probe remain separate checks.
function commands(name, parents = []) {
    assert.ok(!parents.includes(name), `Circular Preview check: ${[...parents, name].join(' -> ')}`)
    assert.equal(typeof scripts[name], 'string', `Missing Preview check: ${name}`)
    return scripts[name].split(' && ').flatMap(command => {
        const alias = /^(?:npm|bun) run (test:[\w:-]+)$/.exec(command)
        return alias ? commands(alias[1], [...parents, name]) : [command]
    })
}

const checks = commands('test:dev-preview-behavior:serial')
const seen = new Set(checks)
const repeats = checks.filter((check, index) => checks.indexOf(check) !== index)
assert.deepEqual(repeats, [], 'Preview should run each behavior check once')

// The Preview plan shares portions of these standalone suites. An edit to
// either path must not silently remove coverage from the combined gate.
for (const suite of ['test:chat-interactions', 'test:assistant-steering', 'test:assistant-composer-queue',
    'test:assistant-agent-chat', 'test:assistant-sidebar-stability', 'test:tool-disclosure', 'test:ui-repair']) {
    for (const check of commands(suite)) assert.ok(seen.has(check), `Preview lost ${suite} check: ${check}`)
}

const serial = scripts['test:dev-preview-behavior:serial'].split(' && ')
assert.equal(scripts['test:dev-preview-behavior'], 'node scripts/run-dev-preview-behavior.mjs')
assert.deepEqual(previewPlan(false), [[serial]], 'Local behavior stays serial')
assert.deepEqual(previewPlan(false, 'checks-1'), [[serial]], 'A local environment variable must never reduce coverage')
const [[ui, headless], [exclusive]] = previewPlan(true)
const plans = previewShards.map(shard => previewPlan(true, shard))
assert.deepEqual(plans.flat(3).sort(), [...serial].sort(), 'All fixed commands and modes must run exactly once')
assert.deepEqual(plans.map(plan => plan[0][0]).flat(), ui, 'UI commands remain in order, one UI lane per runner')
assert.deepEqual(plans[0][0][1], headless)
assert.deepEqual(plans.at(-1)[1], [exclusive], 'Focus, latency, motion and process probes must run alone')
assert.deepEqual(exclusive, serial.filter(check => /focus|markdown-scroll|mobile-startup|test-chat-display|manual-update-latency/.test(check)))
for (const shard of ['', 'package', 'checks-0', 'checks-5', 'checks-1 extra']) {
    assert.throws(() => previewPlan(true, shard), /Invalid Preview behavior shard/)
}
const [first, second] = plans.slice(1).map(plan => plan[0][0][0])
for (const changed of [serial.filter(check => check !== first), [...serial, first],
    serial.map(check => check === first ? second : check === second ? first : check)]) {
    assert.throws(() => previewPlan(true, 'checks-1', changed), /Preview behavior shard boundaries/)
}
const unknown = 'npm run test:future-ui-surface'
assert.equal(previewPlan(true, 'checks-1', [unknown, ...serial])[0][0][0], unknown)
console.log(`Verified ${checks.length} distinct Preview behavior checks across ${plans.length} hosted shards.`)
