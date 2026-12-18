import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../../', import.meta.url))
const { SOURCE_REPOSITORY: source, HELPER_REPOSITORY: helper, AUTOMATION_REF: ref } =
    JSON.parse(readFileSync(new URL('../ci/relay/wrangler.jsonc', import.meta.url), 'utf8')).vars
export const config = Object.freeze({ source, helper, ref, target: 'windows-x64' })
const workflow = 'windows-preview.yml'
const path = `.github/workflows/${workflow}`
const actions = `repos/${helper}/actions`
export const fullSha = value => /^[a-f0-9]{40}$/.test(value)
const positive = value => Number.isSafeInteger(value) && value > 0

function git(...args) {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim()
}

export function checkout() {
    // Exclude only the harness's private attachments. Untracked application inputs count.
    const changes = git('status', '--porcelain=v1', '--untracked-files=normal', '--', '.',
        ':(exclude).codex-attachments/', ':(exclude).codex-remote-attachments/')
    return { sha: git('rev-parse', 'HEAD'), branch: git('branch', '--show-current'), dirty: Boolean(changes) }
}

// Keep auth in gh. Never include CLI stderr, response bodies, or headers in receipts/errors.
function github(route, payload) {
    try {
        const args = ['api', '--hostname', 'github.com', '-H', 'X-GitHub-Api-Version: 2026-03-10', route]
        if (payload) args.push('--method', 'POST', '--input', '-')
        const result = execFileSync('gh', args, {
            encoding: 'utf8', input: payload ? JSON.stringify(payload) : undefined,
            stdio: 'pipe', windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 45000,
            env: { ...process.env, GH_PROMPT_DISABLED: '1' }
        })
        return result.trim() ? JSON.parse(result) : null
    } catch (error) {
        const code = /HTTP (\d{3})/.exec(error.stderr || '')?.[1]
        throw new Error(`GitHub ${payload ? 'dispatch' : 'lookup'} failed${code ? ` (HTTP ${code})` : ''}. Check gh auth status and repository access.`)
    }
}

export function matches(run, sha, requestId) {
    const title = `Preview ${sha}`
    return positive(run.id) && positive(run.run_number) && positive(run.run_attempt) &&
        run.repository?.full_name === helper && run.head_repository?.full_name === helper &&
        run.event === 'workflow_dispatch' && [path, `${path}@${ref}`, `${path}@refs/heads/${ref}`].includes(run.path) &&
        run.head_branch === ref && fullSha(run.head_sha) &&
        (requestId ? run.display_title === `${title} request:${requestId}` :
            run.display_title === title || new RegExp(`^${title} request:[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$`).test(run.display_title))
}

export function createClient(api = github) {
    return {
        verifySource({ branch, sha, pr }) {
            if (pr) {
                const pull = api(`repos/${source}/pulls/${pr}`)
                if (pull.state !== 'open' || pull.head?.repo?.full_name !== source || pull.head.sha !== sha) {
                    throw new Error('Expected an open, same-repository PR with the exact checked-out head.')
                }
            } else if (!branch || api(`repos/${source}/branches/${encodeURIComponent(branch)}`).commit?.sha !== sha) {
                throw new Error('Push the intended commit to the matching source branch first, or specify its open --pr.')
            }
        },
        helperSha() {
            const sha = api(`repos/${helper}/branches/${encodeURIComponent(ref)}`).commit?.sha
            if (!fullSha(sha)) throw new Error('Cannot establish the trusted automation revision.')
            return sha
        },
        find(sha, requestId) {
            const found = []
            // Long-lived repositories can exceed GitHub's 1,000-result filtered query limit.
            // Search the full retention window, never treat a truncated search as a miss.
            const since = new Date(Date.now() - 8 * 86400000).toISOString().slice(0, 10)
            const query = `event=workflow_dispatch&branch=${encodeURIComponent(ref)}&created=%3E%3D${since}&per_page=100`
            for (let page = 1; page <= 10; page++) {
                const data = api(`${actions}/workflows/${workflow}/runs?${query}&page=${page}`)
                if (!Array.isArray(data?.workflow_runs) || data.total_count > 1000) throw new Error('Incomplete Preview run inventory. Inspect GitHub before dispatch.')
                for (const run of data.workflow_runs) if (matches(run, sha, requestId)) found.push(run)
                if (page * 100 >= data.total_count) break
            }
            if (requestId && found.length > 1) throw new Error('Ambiguous request identity. Inspect GitHub before continuing.')
            return found.sort((a, b) => b.run_number - a.run_number)
        },
        dispatch({ sha, pr, requestId }) {
            const inputs = { source_repository: source, source_sha: sha, request_id: requestId, target: config.target }
            if (pr) inputs.source_pr = String(pr)
            const response = api(`${actions}/workflows/${workflow}/dispatches`, { ref, inputs })
            return positive(response?.workflow_run_id) ? response.workflow_run_id : null
        },
        run(id) { return api(`${actions}/runs/${id}`) },
        artifacts(id) { return api(`${actions}/runs/${id}/artifacts?per_page=100`).artifacts },
        jobs(run) {
            const result = api(`${actions}/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)
            return result.jobs.map(job => ({
                name: job.name, status: job.conclusion || job.status,
                steps: job.steps.map(step => ({ name: step.name, status: step.conclusion || step.status,
                    seconds: step.completed_at && step.started_at ? (Date.parse(step.completed_at) - Date.parse(step.started_at)) / 1000 : null }))
            }))
        }
    }
}
