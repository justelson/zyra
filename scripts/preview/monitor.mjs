import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { config, matches } from './dispatch.mjs'

export function assertIdentity(run, state) {
    if (!matches(run, state.sha, state.requestId) || run.head_sha !== state.workflowSha ||
        (state.runId && state.runId !== run.id) || (state.attempt && state.attempt !== run.run_attempt)) {
        throw new Error('Preview run, request, helper revision or attempt changed. Inspect status before continuing.')
    }
}

export function summary(run) {
    return {
        runId: run.id, attempt: run.run_attempt, number: run.run_number, workflowSha: run.head_sha,
        url: `https://github.com/${config.helper}/actions/runs/${run.id}/attempts/${run.run_attempt}`,
        conclusion: run.conclusion, status: run.status, createdAt: run.created_at,
        hostedSeconds: run.status === 'completed' ? (Date.parse(run.updated_at) - Date.parse(run.created_at)) / 1000 : null
    }
}

export function locate(client, sha, prior) {
    const run = prior?.runId ? client.run(prior.runId) : client.find(sha, prior?.requestId)[0]
    if (run && !matches(run, sha, prior?.requestId)) throw new Error('Unexpected helper run identity.')
    return run
}

// Persist the request identity BEFORE sending the only POST. Even a dropped response
// must be reconciled with the helper, never replayed by a watcher or a new agent.
export async function monitor({ client, source, store, prior, options, report, wait = sleep }) {
    const { sha, pr } = source
    let run = locate(client, sha, prior)
    let state = prior
    if (prior && prior.pr !== pr) throw new Error('Different PR scope from the recorded request.')
    if (options.retry) {
        if (!run || run.status !== 'completed' || client.find(sha).some(other => other.status !== 'completed')) {
            throw new Error('Retry requires a resolved terminal run and no outstanding builds.')
        }
        run = state = null
    }
    if (!state) {
        if (!run && options.command === 'resume') throw new Error('No matching delivery to resume. No build requested.')
        state = { schema: 1, ...config, sha, pr, timeline: [], workflowSha: run?.head_sha || client.helperSha(),
            requestId: run ? run.display_title.split(' request:')[1] || null : randomUUID(),
            startedAt: new Date().toISOString(), requestedInstall: Boolean(options.install) }
        if (!run) {
            client.verifySource(source)
            store.update(state, 'dispatch-pending')
            report(`Requesting ${sha.slice(0, 12)} from ${config.helper}`)
            try {
                const id = client.dispatch(state)
                store.update(state, 'submitted', { runId: id })
            } catch {
                throw new Error('Dispatch unconfirmed. Use preview:resume to reconcile the request. Do not submit another build.')
            }
        }
    }
    const deadline = Date.now() + 90 * 60 * 1000
    let last = '', failures = 0
    for (let poll = 0; Date.now() < deadline; poll++) {
        try {
            run ??= locate(client, sha, state)
            failures = 0
        } catch (error) {
            if (++failures >= 3 || !error.message.startsWith('GitHub lookup failed')) throw error
            await wait(5000 * failures)
            continue
        }
        if (!run) {
            if (poll >= 11) throw new Error('Request not yet visible. Check the helper, then preview:resume. No duplicate was sent.')
            await wait(5000)
            continue
        }
        assertIdentity(run, state)
        const info = summary(run)
        if (run.status !== last) {
            report(`Dev.${info.number} · ${info.conclusion || info.status} · ${info.url}`)
            last = run.status
        }
        if (run.status === 'completed') {
            const jobs = client.jobs(run)
            const problems = jobs.flatMap(job => job.steps.filter(step => ['failure', 'cancelled', 'timed_out'].includes(step.status)).map(step => step.name))
            if (run.conclusion !== 'success') {
                store.update(state, 'build-failed', { ...info, jobs })
                throw new Error(`Dev.${info.number} ${run.conclusion}: ${problems.join(', ') || info.url}. No automatic retry.`)
            }
            store.update(state, state.conclusion === 'success' ? state.stage : 'built', { ...info, jobs })
            return { state, run }
        }
        store.update(state, 'building', info)
        if (options.noWait) return { state, run }
        await wait(20000)
        run = null
    }
    throw new Error('Watch timed out. The hosted job was not cancelled. Continue with preview:resume.')
}
