import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getProjectGitOverview } from '../src/main/inspectors/git/read-repo-state'
import { parseGitOverview } from '../src/main/inspectors/git/parse-overview'
import { mock } from 'bun:test'
import { preserveUnavailable } from '../src/renderer/src/pages/accessories/devscopeDiscovery'

const root = mkdtempSync(join(tmpdir(), 'zyra-catalog-'))
const repository = join(root, 'Demo 100%')
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository, windowsHide: true, stdio: 'pipe' })
try {
    mock.module('electron', () => ({ app: { getPath: () => root } }))
    const { scanProjects } = await import('../src/main/services/project-discovery-service')
    mkdirSync(repository)
    const nested = join(repository, 'app')
    mkdirSync(nested)
    writeFileSync(join(root, 'personal.txt'), 'ignored by discovery')
    writeFileSync(join(nested, 'package.json'), '{}')
    writeFileSync(join(repository, 'package.json'), '{"dependencies":{"react":"19"}}')
    git('init', '-b', 'main')
    git('add', '.')
    git('commit', '-m', 'Example')
    git('branch', 'local-base')
    git('branch', '--set-upstream-to=local-base')
    git('commit', '--allow-empty', '-m', 'One local change')
    git('mv', 'package.json', 'old.json')
    writeFileSync(join(nested, 'changed.txt'), 'new')
    const overview = await getProjectGitOverview(repository)
    assert.equal(overview.error, undefined)
    assert.equal(overview.branch, 'main')
    assert.equal(overview.changedCount, 2)
    assert.equal(overview.unpushedCount, 1)
    assert.equal((await getProjectGitOverview(nested)).changedCount, 1)
    assert.deepEqual(parseGitOverview('# branch.head main\0# branch.upstream origin/main\0# branch.ab +4 -1\0' +
        '2 R. (...) new\0? old name\0? file\0! ignored\0'), { branch: 'main', upstream: 'origin/main', ahead: 4, changedCount: 2 })
    const result = await scanProjects(root, { mode: 'discovery' })
    assert.ok(result.success)
    assert.deepEqual(result.projects.map(row => row.name), ['Demo 100%'])
    assert.equal(result.files.length, 0)
    const full = await scanProjects(root)
    assert.ok(full.success)
    assert.equal(full.files.length, 1)
    const direct = await scanProjects(repository, { mode: 'discovery' })
    assert.ok(direct.success)
    assert.deepEqual(direct.projects.map(row => row.path), [repository])
    assert.deepEqual(preserveUnavailable([], direct.projects, new Set([root])), direct.projects)
    assert.deepEqual(preserveUnavailable([], direct.projects, new Set([nested])), [])
    const notProject = await scanProjects(root, { mode: 'project' })
    assert.ok(notProject.success)
    assert.equal(notProject.projects.length, 0)
    console.log('PASS DevScope project-only, catalog and full scans, unavailable locations, branch, nested Git and rename handling')
} finally {
    rmSync(root, { recursive: true, force: true })
}
