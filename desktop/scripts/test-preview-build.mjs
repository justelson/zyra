import assert from 'node:assert/strict'
import { load as loadWorkflow } from 'js-yaml'
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { previewVersion, previewBuilderConfig, preparePreview, previewRequestIdentity, validatePreviewWorktree } from './release/build-preview.mjs'
import { FileMatcher, getMainFileMatchers, getNodeModuleFileMatcher } from 'app-builder-lib/out/fileMatcher.js'
import { computeFileSets, computeNodeModuleFileSets, getDestinationPath } from 'app-builder-lib/out/util/appFileCopier.js'
import { PM } from 'app-builder-lib/out/node-module-collector/index.js'
import { Platform } from 'app-builder-lib/out/core.js'
import { BUNDLED_RENDERER_PACKAGES } from './release/renderer-payload-contract.mjs'
import { previewShards } from './run-dev-preview-behavior.mjs'
assert.equal(previewVersion('0.7.0', 12), '0.7.0-dev.12')
assert.equal(previewVersion('0.7.0-beta.3', 13), '0.7.0-dev.13')
assert.equal(previewVersion('0.7.0-alpha.3', 14), '0.7.0-dev.14')
assert.equal(previewVersion('0.7.0-dev.3', 15), '0.7.0-dev.15')
for (const input of ['latest', '0.7.0;echo nope', '0.7.0-alpha.nope']) assert.throws(() => previewVersion(input, 1))
for (const number of [0, -1, '1;echo nope', 65536]) assert.throws(() => previewVersion('0.7.0', number))
const base = { appId: 'app.zyra.desktop', productName: 'Zyra', beforePack: 'hook.cjs', nsis: { include: 'build/installer.nsh', differentialPackage: true }, fileAssociations: [{ ext: 'txt' }], publish: [{ provider: 'github' }], win: { icon: 'icon.ico' } }
const preview = previewBuilderConfig(base, 'preview-output')
assert.equal(base.appId, 'app.zyra.desktop')
assert.equal(base.nsis.include, 'build/installer.nsh')
assert.equal(base.fileAssociations.length, 1)
assert.equal(preview.appId, 'app.zyra.desktop.preview')
assert.equal(preview.productName, 'Zyra Preview')
assert.equal(preview.executableName, 'Zyra Preview')
assert.equal(preview.beforePack, 'hook.cjs')
assert.equal(preview.nsis.include, 'build/preview-installer.nsh')
assert.equal(preview.nsis.differentialPackage, false)
assert.equal(preview.nsis.useZip, true, 'Manual Dev installs extract directly instead of copying the payload twice')
assert.equal(preview.nsis.oneClick, true, 'Preserve the existing Preview installation directory calculation')
assert.equal(preview.nsis.perMachine, false)
assert.equal(preview.nsis.allowToChangeInstallationDirectory, false)
assert.deepEqual(preview.fileAssociations, [])
assert.deepEqual(preview.protocols, [])
assert.equal(preview.publish, null)
assert.equal(preview.icon, 'resources/icon-dev.png')
assert.equal(preview.win.icon, 'resources/icon-dev.ico')
assert.equal(preview.nsis.installerIcon, 'resources/icon-dev.ico')
assert.equal(preview.nsis.uninstallerIcon, 'resources/icon-dev.ico')
assert.equal(base.win.icon, 'icon.ico', 'Stable icon remains untouched')
const desktopBuild = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).build
const desktopBuildSnapshot = structuredClone(desktopBuild)
// Runtime sources are manifest-tracked. Only dependency type declarations are
// unnecessary at runtime; retain TypeScript implementations and all data assets.
for (const resource of desktopBuild.extraResources.filter(item => /^zyra-runtime(?:\/node_modules)?$/.test(item.to))) {
    const source = path.resolve('fixture-runtime')
    const filter = new FileMatcher(source, path.resolve('fixture-output'), value => value, resource.filter).createFilter()
    const prefix = resource.to.endsWith('/node_modules') ? '' : 'node_modules/'
    const file = { isDirectory: () => false, isFile: () => true }
    for (const declaration of ['index.d.ts', 'index.d.mts', 'index.d.cts', 'nested/types.d.ts'])
        assert.equal(filter(path.join(source, `${prefix}provider/${declaration}`), file), false,
            `Do not install dependency declaration ${declaration} through ${resource.to}`)
    for (const asset of ['index.js', 'index.cjs', 'index.mjs', 'source.ts', 'addon.node', 'sql.wasm', 'LICENSE', 'NOTICE', 'routes.map'])
        assert.equal(filter(path.join(source, `${prefix}provider/${asset}`), file), true, `${asset} remains installed`)
    if (prefix) assert.equal(filter(path.join(source, 'src/runtime/index.d.mts'), file), true,
        'Manifest-tracked source declarations remain intact')
}
const actualPreviewBuild = previewBuilderConfig(desktopBuild, 'preview-output')
for (const key of ['asar', 'asarUnpack']) {
    assert.deepEqual(actualPreviewBuild[key], desktopBuild[key], `Preserve actual Desktop ${key}`)
}
for (let index = 0; index < desktopBuild.extraResources.length; index++) {
    const original = desktopBuild.extraResources[index]
    const filtered = actualPreviewBuild.extraResources[index]
    assert.equal(filtered.from, original.from)
    assert.equal(filtered.to, original.to)
    if (/^zyra-runtime(?:\/node_modules)?$/.test(original.to)) {
        assert.ok(filtered.filter.includes(original.to.endsWith('/node_modules')
            ? '!**/*.{js,cjs,mjs,css}.map' : '!node_modules/**/*.{js,cjs,mjs,css}.map'))
        const source = path.resolve('fixture-runtime')
        const filter = new FileMatcher(source, path.resolve('fixture-output'), value => value, filtered.filter).createFilter()
        const prefix = original.to.endsWith('/node_modules') ? '' : 'node_modules/'
        const file = { isDirectory: () => false, isFile: () => true }
        assert.equal(filter(path.join(source, `${prefix}provider/dist/index.js.map`), file), false)
        for (const asset of ['index.js', 'addon.node', 'sql-wasm.wasm', 'routes.map', 'LICENSE'])
            assert.equal(filter(path.join(source, `${prefix}provider/dist/${asset}`), file), true, `${asset} remains installed`)
        if (!prefix) continue
        assert.equal(filter(path.join(source, 'src/runtime/index.js.map'), file), true, 'Manifest-tracked source files remain intact')
    } else assert.deepEqual(filtered, original)
}
assert.deepEqual(actualPreviewBuild.win.extraResources, desktopBuild.win.extraResources,
    'Preserve actual platform extra resources')
assert.deepEqual(desktopBuild, desktopBuildSnapshot, 'Actual stable build configuration remains unchanged')

async function testPreviewFileCollection() {
    const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'zyra-preview-files-'))
    try {
        const appDir = path.join(fixtureRoot, 'app')
        const destination = path.join(fixtureRoot, 'package')
        const stable = {
            files: [...desktopBuild.files],
            asar: true,
            asarUnpack: ['node_modules/node-pty/**'],
            extraResources: [{ from: '.release/zyra-runtime', to: 'zyra-runtime', filter: ['**/*'] }],
            win: {}, directories: { output: 'dist' }
        }
        const stableSnapshot = structuredClone(stable)
        const config = previewBuilderConfig(stable, path.join(fixtureRoot, 'dist'))
        const metadata = { name: 'preview-file-fixture', version: '1.0.0', main: 'out/main/index.js',
            dependencies: { 'fixture-prod': '1.0.0', ...Object.fromEntries(BUNDLED_RENDERER_PACKAGES.map(name => [name, '1.0.0'])) }, devDependencies: { 'fixture-dev': '1.0.0' } }
        const fixtureFiles = {
            'package.json': JSON.stringify(metadata),
            'out/main/index.js': "import 'fixture-prod'",
            'out/main/chunks/shared.mjs': 'export const shared = true',
            'out/preload/index.cjs': 'module.exports = {}',
            'out/renderer/index.html': '<script src="assets/app.js"></script>',
            'out/renderer/assets/app.js': 'export {}',
            'out/renderer/assets/style.css': 'body {}',
            'out/renderer/assets/editor.worker.js': 'self.onmessage = () => {}',
            'resources/icon-dev.ico': 'icon fixture',
            'resources/branding/icons/logo.png': 'logo fixture',
            'resources/branding/icons/logo-source.png': 'source artwork',
            'resources/routes.map': 'application data, not a source map',
            'src/main/index.ts': 'raw desktop source',
            'scripts/release/build.mjs': 'build script',
            'electron.vite.config.ts': 'build configuration',
            'dist/old-installer.exe': 'old output',
            '.release/zyra-runtime/src/zyra-sdk.mjs': 'separate runtime staging',
            'node_modules/fixture-prod/package.json': JSON.stringify({ name: 'fixture-prod', version: '1.0.0',
                main: 'index.js', dependencies: { 'fixture-transitive': '1.0.0' } }),
            'node_modules/fixture-prod/index.js': 'module.exports = {}',
            'node_modules/fixture-prod/build/Release/addon.node': 'native fixture; collection only',
            'node_modules/fixture-prod/dist/sql-wasm.js': 'module.exports = {}',
            'node_modules/fixture-prod/dist/sql-wasm.wasm': 'wasm fixture; collection only',
            'node_modules/fixture-prod/dist/routes.map': 'runtime data',
            'node_modules/fixture-prod/LICENSE': 'license fixture',
            'node_modules/fixture-transitive/package.json': JSON.stringify({ name: 'fixture-transitive', version: '1.0.0', main: 'index.js' }),
            'node_modules/fixture-transitive/index.js': 'module.exports = {}',
            'node_modules/fixture-transitive/NOTICE': 'legal notice fixture',
            'node_modules/fixture-dev/package.json': JSON.stringify({ name: 'fixture-dev', version: '1.0.0', main: 'index.js' }),
            'node_modules/fixture-dev/index.js': 'development-only dependency'
        }
        const maps = []
        for (const name of BUNDLED_RENDERER_PACKAGES) {
            fixtureFiles[`node_modules/${name}/package.json`] = JSON.stringify({ name, version: '1.0.0', main: 'index.js' })
            fixtureFiles[`node_modules/${name}/index.js`] = 'raw package already compiled into the renderer'
        }
        for (const ext of ['js', 'cjs', 'mjs', 'css']) {
            for (const prefix of ['out/renderer/assets', 'node_modules/fixture-prod/dist']) {
                const file = `${prefix}/compiled.${ext}.map`
                fixtureFiles[file] = '{"version":3,"sources":[]}'
                maps.push(file)
            }
        }
        for (const [file, content] of Object.entries(fixtureFiles)) {
            const target = path.join(appDir, file)
            await mkdir(path.dirname(target), { recursive: true })
            await writeFile(target, content)
        }
        // Exercise the same two collection passes as PlatformPackager.copyAppFiles;
        // no Electron download, archive creation, or native execution is needed.
        const info = { appDir, projectDir: appDir, buildResourcesDir: 'build', config, appInfo: { type: 'commonjs' },
            nodePackageName: metadata.name, debugLogger: { isEnabled: false },
            getWorkspaceRoot: async () => appDir, getPackageManager: async () => PM.TRAVERSAL,
            isPrepackedAppAsar: false, areNodeModulesHandledExternally: false }
        const platformPackager = { info, config, platform: Platform.WINDOWS }
        const macroExpander = value => value
        const matchers = getMainFileMatchers(appDir, destination, macroExpander, config.win,
            platformPackager, config.directories.output, false)
        const appSets = await computeFileSets(matchers, null, platformPackager, false)
        const dependencyMatcher = getNodeModuleFileMatcher(appDir, destination, macroExpander, config.win, info)
        const dependencySets = await computeNodeModuleFileSets(platformPackager, dependencyMatcher)
        const names = sets => new Set(sets.flatMap(set => set.files.map(file =>
            path.relative(destination, getDestinationPath(file, set)).split(path.sep).join('/'))))
        const appFiles = names(appSets)
        const dependencyFiles = names(dependencySets)
        const collected = new Set([...appFiles, ...dependencyFiles])
        for (const name of BUNDLED_RENDERER_PACKAGES)
            assert.ok(![...collected].some(file => file.startsWith(`node_modules/${name}/`)),
                `Do not install the raw ${name} package alongside its renderer bundle`)
        const baselinePackager = { ...platformPackager, config: stable, info: { ...info, config: stable } }
        const baselineMatchers = getMainFileMatchers(appDir, destination, macroExpander, stable.win,
            baselinePackager, path.join(fixtureRoot, 'stable-dist'), false)
        const baselineFiles = names(await computeFileSets(baselineMatchers, null, baselinePackager, false))
        for (const file of ['src/main/index.ts', 'scripts/release/build.mjs',
            'out/renderer/assets/compiled.js.map']) {
            assert.ok(baselineFiles.has(file), `Fixture must reproduce the existing packaging waste: ${file}`)
        }
        for (const file of ['package.json', 'out/main/index.js', 'out/main/chunks/shared.mjs',
            'out/preload/index.cjs', 'out/renderer/index.html', 'out/renderer/assets/app.js',
            'out/renderer/assets/style.css', 'out/renderer/assets/editor.worker.js',
            'resources/icon-dev.ico', 'resources/branding/icons/logo.png', 'resources/routes.map']) {
            assert.ok(appFiles.has(file), `Compiled app/resource missing from real collection: ${file}`)
        }
        for (const file of ['node_modules/fixture-prod/package.json', 'node_modules/fixture-prod/index.js',
            'node_modules/fixture-prod/build/Release/addon.node', 'node_modules/fixture-prod/dist/sql-wasm.js',
            'node_modules/fixture-prod/dist/sql-wasm.wasm', 'node_modules/fixture-prod/dist/routes.map',
            'node_modules/fixture-prod/LICENSE', 'node_modules/fixture-transitive/index.js',
            'node_modules/fixture-transitive/NOTICE']) {
            assert.ok(dependencyFiles.has(file), `Automatic production dependency missing: ${file}`)
            assert.ok(!appFiles.has(file), `Dependencies must come from the separate production pass: ${file}`)
        }
        for (const file of ['src/main/index.ts', 'scripts/release/build.mjs', 'electron.vite.config.ts',
            'dist/old-installer.exe', '.release/zyra-runtime/src/zyra-sdk.mjs',
            'resources/branding/icons/logo-source.png', ...maps]) {
            assert.ok(!collected.has(file), `Development artifact leaked into preview: ${file}`)
        }
        assert.ok(![...collected].some(file => file.startsWith('node_modules/fixture-dev/')),
            'Real dependency discovery must omit devDependencies')
        assert.deepEqual(stable, stableSnapshot, 'Preview configuration must not mutate stable packaging')
        assert.deepEqual(config.asar, stable.asar)
        assert.deepEqual(config.asarUnpack, stable.asarUnpack)
        assert.equal(config.extraResources[0].to, stable.extraResources[0].to)
        assert.deepEqual(stable, stableSnapshot, 'Dev installer optimizations leave stable configuration intact')
    } finally {
        const resolved = path.resolve(fixtureRoot)
        assert.equal(path.dirname(resolved), path.resolve(tmpdir()), 'Cleanup stays within the temporary fixture root')
        assert.ok(path.basename(resolved).startsWith('zyra-preview-files-'))
        await rm(resolved, { recursive: true, force: true })
    }
}
await testPreviewFileCollection()
const installer = await readFile(new URL('../build/preview-installer.nsh', import.meta.url), 'utf8')
assert.match(installer, /customInit[\s\S]*MB_OKCANCEL[\s\S]*Dev channel \$\{VERSION\}/)
assert.match(installer, /Existing Zyra Preview settings and history are preserved/)
assert.match(installer, /Dev updates are installed manually/)
assert.doesNotMatch(installer, /WriteReg|FileWrite|DeleteReg|ZyraInstallFileIcons|StrCpy \$INSTDIR/)
const workflow = await readFile(new URL('../../.github/workflows/windows-preview.yml', import.meta.url), 'utf8')
assert.ok(workflow.includes("run-name: Preview ${{ inputs.source_sha }}${{ inputs.request_id && format(' request:{0}', inputs.request_id) || '' }}"), 'Token-bearing previews match the relay and candidate policy; legacy direct requests retain their plain SHA title')
assert.match(workflow, /workflow_dispatch:/)
assert.doesNotMatch(workflow, /^\s*(push|pull_request|issue_comment|schedule|workflow_run):/m)
const secretReference = /\bsecrets\s*(?:\.|\[)/i
for (const expression of ["${{ secrets.TOKEN }}", "${{ secrets['TOKEN'] }}", '${{ secrets [ "TOKEN" ] }}']) {
    assert.match(expression, secretReference, 'Both property and indexed secret references are rejected')
}
assert.doesNotMatch('${{ inputs.source_sha }}', secretReference)
assert.doesNotMatch(workflow, secretReference)
assert.match(workflow, /runs-on: windows-2025/)
assert.equal(workflow.match(/retention-days: 7/g)?.length, 2)
assert.match(workflow, /group: windows-preview-.*inputs.source_repository.*inputs.source_pr.*inputs.source_sha.*inputs.target/)
assert.match(workflow, /cancel-in-progress: true/)
assert.match(workflow, /default: windows-x64/)
assert.match(workflow, /brand:release-assets -- --preview/)
assert.match(workflow, /persist-credentials: false/)
assert.doesNotMatch(workflow, /gh release|release:package|build-tui-release/)
const definition = loadWorkflow(workflow)
assert.deepEqual(Object.keys(definition.on), ['workflow_dispatch'])
assert.deepEqual(definition.permissions, { contents: 'read', actions: 'read' })
assert.deepEqual(Object.keys(definition.jobs), ['preview'])
const { strategy, steps, name } = definition.jobs.preview
assert.deepEqual(previewShards, ['checks-1', 'checks-2', 'checks-3', 'checks-4'])
const plans = /^\$\{\{ fromJSON\(vars\.ZYRA_PREVIEW_SINGLE_RUNNER == 'true' && '([^']+)' \|\| '([^']+)'\) \}\}$/.exec(strategy.matrix)
assert.ok(plans, 'Only the repository operator may select the one-runner plan')
assert.deepEqual(JSON.parse(plans[1]), { lane: ['package'], serial: [true] })
assert.deepEqual(JSON.parse(plans[2]), { lane: [...previewShards, 'package'], serial: [false] })
assert.equal(strategy['fail-fast'], true)
assert.equal(name, 'Windows preview (${{ matrix.lane }})')
const packageOnly = "matrix.lane == 'package'"
const step = command => {
    const matches = steps.filter(s => s.run?.includes(command))
    assert.equal(matches.length, 1, command)
    return matches[0]
}
const restore = steps.find(s => s.uses?.startsWith('actions/cache/restore@'))
const save = steps.find(s => s.uses?.startsWith('actions/cache/save@'))
const source = steps.find(s => s.with?.path === 'source')
const control = steps.find(s => s.with?.path === 'control')
assert.equal(source.with.ref, '${{ inputs.source_sha }}')
assert.equal(control.with.ref, '${{ github.sha }}')
for (const checkout of [source, control]) assert.equal(checkout.with['persist-credentials'], false)
assert.ok(steps.indexOf(source) < steps.indexOf(restore))
assert.ok(steps.indexOf(restore) < steps.indexOf(step('build-preview.mjs prepare .')), 'Cache key must precede run-specific version rewrites')
assert.match(restore.with.key, /hashFiles\('source\/package-lock.json', 'source\/desktop\/package-lock.json'\)/)
assert.equal(restore.with['restore-keys'], undefined)
assert.equal(save.with.key, '${{ steps.npm-cache.outputs.cache-primary-key }}')
assert.equal(save.if, "matrix.lane == 'checks-1' && steps.npm-cache.outputs.cache-primary-key && steps.npm-cache.outputs.cache-hit != 'true'")
for (const cache of [restore, save]) assert.equal(cache.with.path, '${{ runner.temp }}/preview-npm/_cacache')
for (const command of ['build-preview.mjs prepare .', 'npm ci --ignore-scripts', 'npm --prefix desktop ci', 'build-preview.mjs validate .'])
    assert.equal(step(command).if, undefined, `Every worktree must run ${command}`)
const capability = steps.find(s => s.id === 'behavior')
assert.ok(steps.indexOf(source) < steps.indexOf(capability) && steps.indexOf(capability) < steps.indexOf(restore))
assert.equal(capability.if, "matrix.lane != 'package'")
assert.match(capability.run, /git grep .*'process\.env\.ZYRA_PREVIEW_BEHAVIOR_SHARD' \$env:ZYRA_BUILD_SOURCE_SHA -- desktop\/scripts\/run-dev-preview-behavior\.mjs/)
const behaviorSteps = steps.filter(s => s.run === 'npm --prefix desktop run test:dev-preview-behavior')
assert.equal(behaviorSteps.length, 2)
const [behavior, localBehavior] = behaviorSteps
assert.equal(localBehavior.id, 'verify-behavior')
assert.equal(localBehavior.if, 'matrix.serial')
assert.equal(localBehavior.env, undefined, 'The full runner must receive no shard instruction')
assert.equal(behavior.if, "matrix.lane != 'package' && (steps.behavior.outputs.sharded == 'true' || matrix.lane == 'checks-1')")
assert.equal(behavior.env.ZYRA_PREVIEW_BEHAVIOR_SHARD, "${{ steps.behavior.outputs.sharded == 'true' && matrix.lane || '' }}")
assert.equal(steps.filter(s => s.env?.ZYRA_PREVIEW_BEHAVIOR_SHARD).length, 1)
const validate = steps.indexOf(step('build-preview.mjs validate .'))
for (const command of ['run test:preview-infra', 'run typecheck', 'run privacy-check', 'run test:native-abi']) {
    assert.equal(step(command).if, packageOnly)
    assert.ok(steps.indexOf(step(command)) < validate)
}
assert.ok(steps.indexOf(localBehavior) < validate)
assert.ok(steps.indexOf(behavior) < validate && validate < steps.indexOf(save))
const gate = steps.find(s => s.uses?.startsWith('actions/github-script@'))
const buildStep = step('build-preview.mjs build .')
assert.equal(buildStep.if, packageOnly)
assert.ok(validate < steps.indexOf(buildStep) && steps.indexOf(buildStep) < steps.indexOf(gate))
assert.equal(gate.id, 'join')
assert.equal(gate.if, `${packageOnly} || github.run_attempt != '1'`)
assert.equal(gate.env.PREVIEW_LANE, '${{ matrix.lane }}')
assert.equal(gate.env.PREVIEW_SERIAL, '${{ matrix.serial }}')
assert.equal(gate.env.PREVIEW_LOCAL_CHECKS, '${{ steps.verify-behavior.outcome }}')
assert.ok(gate['timeout-minutes'] > 0)
assert.doesNotMatch(workflow, /continue-on-error/)
const uploads = steps.filter(s => s.uses?.startsWith('actions/upload-artifact@'))
assert.equal(uploads.length, 2)
for (const upload of uploads) {
    assert.equal(upload.if, `${packageOnly} && steps.join.outcome == 'success'`)
    assert.ok(steps.indexOf(gate) < steps.indexOf(upload))
    assert.ok(upload.with.name.endsWith('-${{ github.run_id }}-${{ github.run_attempt }}'))
}

// Exercise the actual inline join, without a token, network, runner or real timers.
const join = new (async () => {}).constructor('github', 'context', 'process', 'setTimeout', gate.with.script)
const context = { repo: { owner: 'example', repo: 'helper' }, runId: 123, sha: 'b'.repeat(40) }
const singleRunner = (outcome, lane = 'package') => join({}, context, { env: {
    GITHUB_RUN_ATTEMPT: '1', PREVIEW_LANE: lane, PREVIEW_SERIAL: 'true', PREVIEW_LOCAL_CHECKS: outcome
} })
await singleRunner('success')
for (const state of [undefined, '', 'failure', 'skipped', 'cancelled']) await assert.rejects(singleRunner(state), /full local behavior suite/)
await assert.rejects(singleRunner('success', 'checks-1'), /full local behavior suite/)
const checks = previewShards.map(lane => ({ name: `Windows preview (${lane})`, run_id: 123, run_attempt: 2,
    head_sha: context.sha, status: 'completed', conclusion: 'success' }))
const packageJob = { ...checks[0], name: 'Windows preview (package)', status: 'in_progress', conclusion: null }
async function simulateJoin(lane, ...polls) {
    const github = { request: async (route, params) => {
        assert.equal(route, 'GET /repos/{owner}/{repo}/actions/runs/{run_id}/attempts/{attempt_number}/jobs')
        assert.deepEqual(params, { ...context.repo, run_id: 123, attempt_number: 2 })
        assert.ok(polls.length, 'Unexpected poll')
        return { data: { jobs: polls.shift() } }
    } }
    await join(github, context, { env: { GITHUB_RUN_ATTEMPT: '2', PREVIEW_LANE: lane } }, resolve => resolve())
    assert.equal(polls.length, 0, 'No upload while checks are pending')
}
for (const [index, shard] of previewShards.entries()) {
    const others = checks.filter((_, i) => i !== index)
    const changed = fields => [...others, { ...checks[index], ...fields }]
    await simulateJoin('package', changed({ status: 'in_progress', conclusion: null }), checks)
    await simulateJoin(shard, [...others, packageJob])
    await assert.rejects(simulateJoin(shard, checks), /Preview checks/, 'Checks-only rerun')
    await assert.rejects(simulateJoin(shard, [packageJob]), /Preview checks/, 'Partial matrix rerun')
    for (const jobs of [others, [...checks, checks[index]], ...[
        { name: 'Other' }, { run_id: 456 }, { run_attempt: 1 }, { head_sha: 'a'.repeat(40) },
        { conclusion: 'failure' }, { conclusion: 'cancelled' }, { conclusion: 'skipped' }, { conclusion: null }
    ].map(changed)]) await assert.rejects(simulateJoin('package', jobs), /Preview checks/)
}
await assert.rejects(simulateJoin('package', []), /Preview checks/)
await assert.rejects(simulateJoin('checks-5', [...checks, packageJob]), /Preview checks/)

const root = await mkdtemp(path.join(tmpdir(), 'zyra-preview-contract-'))
try {
    await mkdir(path.join(root, 'desktop'))
    for (const file of ['package.json', 'desktop/package.json']) await writeFile(path.join(root, file), JSON.stringify({ version: '0.7.0', build: base }))
    for (const file of ['package-lock.json', 'desktop/package-lock.json']) await writeFile(path.join(root, file), JSON.stringify({ version: '0.7.0', packages: { '': { version: '0.7.0' } } }))
    await writeFile(path.join(root, 'desktop', 'app-source.js'), 'committed source')
    await mkdir(path.join(root, 'desktop', 'resources'), { recursive: true })
    await writeFile(path.join(root, 'desktop', 'resources', 'icon-dev.ico'), 'committed icon')
    await writeFile(path.join(root, '.gitignore'), '.release/\ndesktop/.env*\ndesktop/node_modules/\n')
    await writeFile(path.join(root, 'desktop', 'line-endings.js'), 'first\nsecond\n')
    await mkdir(path.join(root, 'desktop', 'scripts', 'maint'), {recursive:true})
    await mkdir(path.join(root, 'desktop', 'resources', 'branding', 'icons'), {recursive:true})
    // Deterministic committed generator fixture: validation must derive, not trust, outputs.
    await writeFile(path.join(root, 'desktop', 'scripts', 'maint', 'generate_branding_assets.py'), "from pathlib import Path\nroot = Path(__file__).resolve().parents[2]\n(root / 'resources' / 'icon-dev.ico').write_bytes(b'expected preview icon')\n")
    await writeFile(path.join(root, 'desktop', 'resources', 'branding', 'icons', 'zyra-flat-approved-source.png'), 'fixture source artwork')
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git('init'); git('add', '.')
    git('-c', 'user.name=Preview fixture', '-c', 'user.email=preview@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture')
    const sha = git('rev-parse', 'HEAD')
    const env = { ZYRA_BUILD_SOURCE_SHA: sha, ZYRA_BUILD_SOURCE_REPOSITORY: 'example/source', ZYRA_BUILD_SOURCE_PR: '24', ZYRA_BUILD_REQUEST_ID: 'delivery:abc-123', GITHUB_RUN_ID: '123', GITHUB_RUN_NUMBER: '7', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: 'b'.repeat(40) }
    assert.equal(previewRequestIdentity({ ...env, ZYRA_BUILD_SOURCE_PR: '' }).sourcePr, null)
    assert.equal(previewRequestIdentity({ ...env, ZYRA_BUILD_REQUEST_ID: '' }).requestId, null)
    for (const id of ['request with spaces', 'request;echo nope', 'a'.repeat(129), '../file']) assert.throws(() => previewRequestIdentity({ ...env, ZYRA_BUILD_REQUEST_ID: id }), /Invalid explicit request/)
    for (const target of ['macos', 'windows-arm64', 'linux']) assert.throws(() => previewRequestIdentity({ ...env, ZYRA_BUILD_TARGET: target }), /Unsupported/)
    for (const pr of ['0', '-1', '24;echo nope', '024']) assert.throws(() => previewRequestIdentity({ ...env, ZYRA_BUILD_SOURCE_PR: pr }), /Invalid source PR/)
    assert.throws(() => previewRequestIdentity({ ...env, GITHUB_SHA: 'main' }), /workflow SHA/)
    await assert.rejects(preparePreview(root, { ...env, ZYRA_BUILD_SOURCE_SHA: 'a'.repeat(40) }), /does not match/)
    const result = await preparePreview(root, env)
    assert.equal(result.version, '0.7.0-dev.7')
    assert.equal(result.sourceVersion, '0.7.0')
    const request = JSON.parse(await readFile(path.join(root, '.release', 'preview-request.json'), 'utf8'))
    assert.deepEqual(request, { channel: 'dev', target: 'windows-x64', sourcePr: '24', requestId: 'delivery:abc-123', runId: '123', runAttempt: '2', workflowSha: 'b'.repeat(40), sourceSha: sha, sourceRepository: 'example/source', sourceVersion: '0.7.0', version: '0.7.0-dev.7' })
    for (const file of ['package.json', 'package-lock.json', 'desktop/package.json', 'desktop/package-lock.json']) {
        const pkg = JSON.parse(await readFile(path.join(root, file), 'utf8'))
        assert.equal(pkg.version, result.version)
        if (pkg.packages) assert.equal(pkg.packages[''].version, result.version)
    }
    assert.equal(git('rev-parse', 'HEAD'), sha, 'CI-only version derivation does not invent a source commit')
    await assert.rejects(validatePreviewWorktree(root, { ...env, ZYRA_BUILD_SOURCE_SHA: 'a'.repeat(40) }), /does not match requested SHA/)
    // Exercise only the CLI's non-building validation phase on the disposable fixture.
    const summary = path.join(root, '.release', 'timings.md')
    const timing = execFileSync(process.execPath, [fileURLToPath(new URL('./release/build-preview.mjs', import.meta.url)), 'validate', root], {
        encoding: 'utf8', env: { ...process.env, ...env, GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', GITHUB_STEP_SUMMARY: summary }
    }).trim()
    assert.match(timing, /^Preview timing: Validate source after tests - \d+ ms$/)
    assert.equal(await readFile(summary, 'utf8'), `- ${timing}\n`)
    await mkdir(path.join(root, 'desktop', 'node_modules'), {recursive:true})
    await writeFile(path.join(root, 'desktop', 'node_modules', 'generated-fixture'), 'expected derived dependency output')
    await validatePreviewWorktree(root, env)
    await writeFile(path.join(root, 'desktop', '.env.production'), 'NODE_ENV=development\n')
    await assert.rejects(validatePreviewWorktree(root, env), /ignored build input/)
    await rm(path.join(root, 'desktop', '.env.production'))
    await writeFile(path.join(root, 'desktop', 'line-endings.js'), 'first\r\nsecond\r\n')
    await validatePreviewWorktree(root, env)
    git('update-index', '--assume-unchanged', 'desktop/app-source.js')
    await writeFile(path.join(root, 'desktop', 'app-source.js'), 'hidden postinstall edit')
    await assert.rejects(validatePreviewWorktree(root, env), /unexpected tracked changes/)
    await writeFile(path.join(root, 'desktop', 'app-source.js'), 'committed source')
    git('update-index', '--no-assume-unchanged', 'desktop/app-source.js')
    const builderPath = path.join(root, '.release', 'preview-builder.json')
    const trustedBuilder = await readFile(builderPath)
    await writeFile(builderPath, Buffer.from(`${trustedBuilder.toString('utf8')} `))
    await assert.rejects(validatePreviewWorktree(root, env), /metadata differs from exact trusted derivation/)
    await writeFile(builderPath, trustedBuilder)
    const requestPath = path.join(root, '.release', 'preview-request.json')
    const trustedRequest = await readFile(requestPath)
    await writeFile(requestPath, Buffer.from(`${trustedRequest.toString('utf8')} `))
    await assert.rejects(validatePreviewWorktree(root, env), /metadata differs from exact trusted derivation/)
    await writeFile(requestPath, trustedRequest)
    const sourceFile = path.join(root, 'desktop', 'app-source.js')
    await writeFile(sourceFile, 'untrusted postinstall edit')
    assert.equal(git('rev-parse', 'HEAD'), sha, 'Commit-pointer-only validation misses a real tracked postinstall edit')
    await assert.rejects(validatePreviewWorktree(root, env), /unexpected tracked changes/)
    await writeFile(sourceFile, 'committed source')
    const fakeIcon = path.join(root, 'desktop', 'resources', 'icon-dev.ico')
    await writeFile(fakeIcon, 'expected preview icon')
    await validatePreviewWorktree(root, env)
    await writeFile(fakeIcon, 'arbitrary branding bytes')
    await assert.rejects(validatePreviewWorktree(root, env), /branding output differs from committed generator result/)
    await writeFile(fakeIcon, 'committed icon')
    const packagePath = path.join(root, 'desktop/package.json')
    const transformedPackage = await readFile(packagePath)
    await writeFile(packagePath, Buffer.from(`${transformedPackage.toString('utf8').replace('0.7.0-dev.7', '0.7.0-dev.7 ' )}`))
    await assert.rejects(validatePreviewWorktree(root, env), /exact version rewrite/)
    await writeFile(packagePath, transformedPackage)
    await writeFile(sourceFile, 'staged source edit')
    git('add', 'desktop/app-source.js')
    await assert.rejects(validatePreviewWorktree(root, env), /staged changes/)
    git('reset', '--', 'desktop/app-source.js')
    await writeFile(sourceFile, 'committed source')
    await writeFile(path.join(root, 'desktop', 'injected.js'), 'untracked import')
    await assert.rejects(validatePreviewWorktree(root, env), /untracked files/)
    await rm(path.join(root, 'desktop', 'injected.js'))
    await rm(sourceFile)
    await assert.rejects(validatePreviewWorktree(root, env), /tracked source file is missing/)
    await writeFile(sourceFile, 'committed source')
    await assert.rejects(preparePreview(root, env), /clean source/)
} finally { await rm(root, { recursive: true, force: true }) }
console.log('Preview packaging: real app/production file collection, isolated installer, four lockstep versions, exact source checkout and request-only Windows workflow passed')
