import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
const hosted = process.env.GITHUB_ACTIONS === 'true'
const checks = scripts['test:dev-preview-behavior:serial'].split(' && ')

// Keep a single source of truth. Unknown checks stay on the UI lane, and
// focus, scroll benchmarks and process probes get the runner to themselves.
function previewPlan(hosted) {
    if (!hosted) return [[checks]]
    const ui = [], headless = [], exclusive = []
    for (const check of checks) {
        if (/focus|markdown-scroll|mobile-startup|test-chat-display|manual-update-latency/.test(check)) {
            exclusive.push(check)
        } else if (/^(bun scripts\/|node \.\.\/scripts\/)|test:(agent-app|assistant-agent-directory|assistant-workflow-execution|voice-review|assistant-steering|composer-presentation)$/.test(check)) {
            headless.push(check)
        } else {
            ui.push(check)
        }
    }
    return [[ui, headless], [exclusive]]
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
    for (const lanes of plan) {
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
            const phase = lanes.length === 1 ? 'exclusive' : 'parallel'
            console.log(`Preview timing: ${phase} behavior checks - ${Math.round(performance.now() - phaseStart)} ms`)
        }
        const failure = results.find(result => result.status === 'rejected')
        if (failure) throw failure.reason
    }
}

await runPlan(previewPlan(hosted))
