import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
const hosted = process.env.GITHUB_ACTIONS === 'true'
const checks = scripts['test:dev-preview-behavior:serial'].split(' && ')
export const previewShards = ['checks-1', 'checks-2', 'checks-3', 'checks-4']

// Keep a single source of truth. Unknown checks stay on the UI lane, and
// focus, scroll benchmarks and process probes get the runner to themselves.
export function previewPlan(hosted, shard, commands = checks) {
    if (!hosted) return [[commands]]
    const ui = [], headless = [], exclusive = []
    for (const check of commands) {
        if (/focus|markdown-scroll|mobile-startup|test-chat-display|manual-update-latency/.test(check)) {
            exclusive.push(check)
        } else if (/^(bun scripts\/|node \.\.\/scripts\/)|test:(agent-app|assistant-agent-directory|assistant-workflow-execution|voice-review|assistant-steering|composer-presentation)$/.test(check)) {
            headless.push(check)
        } else {
            ui.push(check)
        }
    }
    if (shard === undefined) return [[ui, headless], [exclusive]]
    const index = previewShards.indexOf(shard)
    if (index < 0) throw new Error('Invalid Preview behavior shard')

    // Split the ordered UI lane at measured suite boundaries. New commands
    // follow their neighbors. A renamed or reordered boundary requires review.
    const offsets = [0,
        ui.indexOf('bun run test:assistant-agent-transcript'),
        ui.indexOf('npm run test:assistant-toast'),
        ui.indexOf('node scripts/test-assistant-sidebar-continuity.mjs --row-hover-actions'),
        ui.length]
    if (new Set(ui).size !== ui.length || offsets.some((offset, i) => i > 0 && offset <= offsets[i - 1])) {
        throw new Error('Review Preview behavior shard boundaries against the serial suite')
    }
    const lane = ui.slice(offsets[index], offsets[index + 1])
    if (index === 0) return [[lane, headless]]
    if (index === previewShards.length - 1) return [[lane], [exclusive]]
    return [[lane]]
}

function run(check) {
    console.log('> ' + check)
    return new Promise((resolve, reject) => {
        // Only fixed package scripts, with the same shell semantics as npm run.
        const child = spawn(check, { cwd: desktop, stdio: 'inherit', shell: true })
        child.once('error', reject)
        child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(check + ' failed (' + (signal || code) + ')')))
    })
}

async function runPlan(plan) {
    for (const [index, lanes] of plan.entries()) {
        const phaseStart = performance.now()
        let failed = false
        const results = await Promise.allSettled(lanes.map(async lane => {
            for (const check of lane) {
                if (failed) return
                const start = performance.now()
                try { await run(check) }
                catch (error) { failed = true; throw error }
                finally {
                    if (hosted) console.log(`Preview timing: ${check} - ${Math.round(performance.now() - start)} ms`)
                }
            }
        }))
        if (hosted) {
            const phase = lanes.length > 1 ? 'parallel' : index === 0 ? 'serial' : 'exclusive'
            console.log(`Preview timing: ${phase} behavior checks - ${Math.round(performance.now() - phaseStart)} ms`)
        }
        const failure = results.find(result => result.status === 'rejected')
        if (failure) throw failure.reason
    }
}

if (import.meta.main) {
    const shard = hosted ? process.env.ZYRA_PREVIEW_BEHAVIOR_SHARD : undefined
    await runPlan(previewPlan(hosted, shard))
    if (shard) console.log(`Preview shard complete: ${shard}`)
}
