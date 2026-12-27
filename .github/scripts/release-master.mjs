import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const owner = 'justelson/zyra'
const master = '/git/ref/heads/master'
const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const sha = /^[0-9a-f]{40}$/

function requireState(condition, reason) {
    if (!condition) throw new Error(reason)
}

function github(path, update) {
    const args = ['api', 'repos/' + owner + path]
    // Large releases can have hundreds of patches. Only the ancestry fields matter.
    if (path.startsWith('/compare/')) {
        args.push('--jq', '{status, merge_base_commit: {sha: .merge_base_commit.sha}}')
    }
    if (update) {
        requireState(path === '/git/refs/heads/master' && update.force === false && sha.test(update.sha),
            'Only a non-forced master update is supported')
        args.push('--method', 'PATCH', '--input', '-')
    }
    return JSON.parse(execFileSync('gh', args, {
        input: update && JSON.stringify(update), encoding: 'utf8', timeout: 30_000,
        maxBuffer: 8 * 1024 * 1024
    }))
}

function published(release) {
    requireState(Number.isSafeInteger(release?.id) && release.id > 0 && stable.test(release.tag_name) &&
        release.draft === false && release.prerelease === false && release.published_at,
        'Expected a published, stable vX.Y.Z release')
}

function resolveTag(api, tag) {
    let { object } = api('/git/ref/tags/' + tag)
    // A lightweight tag points at the commit. Annotated tags can point to other tags.
    const seen = new Set()
    while (object.type === 'tag') {
        requireState(sha.test(object.sha) && !seen.has(object.sha) && seen.size < 8, 'Invalid annotated tag chain')
        seen.add(object.sha)
        object = api('/git/tags/' + object.sha).object
    }
    requireState(object.type === 'commit' && sha.test(object.sha), 'Release tag must resolve to a commit')
    return object.sha
}

function checkVersion(api, commit, tag) {
    for (const file of ['package.json', 'desktop/package.json']) {
        const contents = api('/contents/' + file + '?ref=' + commit)
        requireState(contents.encoding === 'base64', 'Cannot verify ' + file)
        const pkg = JSON.parse(Buffer.from(contents.content, 'base64').toString('utf8'))
        requireState('v' + pkg.version === tag, 'Release tag disagrees with ' + file)
    }
}

function branchTip(api) {
    const { object } = api(master)
    requireState(object.type === 'commit' && sha.test(object.sha), 'Invalid master tip')
    return object.sha
}

function contains(api, tip, commit) {
    if (tip === commit) return true
    const comparison = api('/compare/' + tip + '...' + commit + '?per_page=1')
    const base = comparison.merge_base_commit?.sha
    if (comparison.status === 'behind' && base === commit) return true
    if (comparison.status === 'ahead' && base === tip) return false
    throw new Error('Release and master diverged. Preserve both histories through review. No forced update.')
}

export function syncRelease({ repository, eventName, action, release, ref, eventSha }, api = github) {
    requireState(repository === owner, 'Only the public Zyra repository can sync master')
    const manual = eventName === 'workflow_dispatch' && ref === 'refs/heads/master'
    requireState(manual || (eventName === 'release' && action === 'published'), 'Unsupported event')
    const identity = manual ? api('/releases/latest') : release
    published(identity)
    const tag = identity.tag_name
    if (!manual) requireState(ref === 'refs/tags/' + tag && sha.test(eventSha), 'Unexpected release event ref')

    function verifySource() {
        const repo = api('')
        requireState(repo.full_name === owner && repo.default_branch === 'master', 'Unexpected owner or default branch')
        const live = api('/releases/' + identity.id)
        published(live)
        requireState(live.id === identity.id && live.tag_name === tag, 'The published release changed')
        const commit = resolveTag(api, tag)
        // Branch names can move. Never substitute a branch tip for the published tag.
        requireState(manual || commit === eventSha, 'Tag no longer matches the published event')
        for (const target of [identity.target_commitish, live.target_commitish]) {
            requireState(!sha.test(target) || target === commit, 'Tag differs from the frozen release target')
        }
        return commit
    }

    const commit = verifySource()
    checkVersion(api, commit, tag)
    const before = branchTip(api)
    let result = 'master already contains the release'
    if (!contains(api, before, commit)) {
        result = 'read-only check: master can fast-forward'
        if (!manual) {
            requireState(verifySource() === commit && branchTip(api) === before, 'Source or master changed. Recheck before retrying.')
            // GitHub enforces ancestry again at write time, including concurrent pushes.
            api('/git/refs/heads/master', { sha: commit, force: false })
            result = 'fast-forwarded master'
        }
    }
    requireState(verifySource() === commit, 'Published source changed during verification')
    const after = branchTip(api)
    if (!manual) requireState(contains(api, after, commit), 'Live master is missing the released commit')
    else requireState(after === before, 'master changed during the read-only check')
    return { tag, commit, before, after, result }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const env = process.env
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
    const { tag, commit, before, after, result } = syncRelease({
        repository: env.GITHUB_REPOSITORY, eventName: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF,
        action: event.action, release: event.release, eventSha: env.GITHUB_SHA
    })
    const summary = [tag + ' at ' + commit, result, 'master before ' + before, 'master after ' + after].join('\n\n')
    console.log(summary)
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n')
}
