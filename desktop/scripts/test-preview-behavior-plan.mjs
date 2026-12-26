import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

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
console.log(`Verified ${checks.length} distinct Preview behavior checks.`)
