const assert = require('node:assert/strict')
const { app, BrowserWindow, session } = require('electron')
const { join } = require('node:path')
const { mkdir, readFile, rmdir, writeFile } = require('node:fs/promises')
const { pathToFileURL } = require('node:url')
const { registerMemoryHandlers } = require('../../src/main/ipc/handlers/memory-handlers')
const { ipcMain, registerTrustedIpcSender } = require('../../src/main/ipc/trusted-ipc')
const { createOnboardingGatedIpcMain } = require('../../src/main/ipc/onboarding-ipc-gate')

const captures = process.argv[2]?.startsWith('--') ? '' : process.argv[2]
const profile = join(__dirname, 'profile')
const root = join(__dirname, 'data')
assert.equal(process.env.ZYRA_DATA_ROOT, root)
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.setPath('userData', profile)
app.setPath('sessionData', profile)
const timeout = setTimeout(() => { console.error('Memory fixture timed out'); app.exit(1) }, 45000)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

app.whenReady().then(async () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_, done) => done({ cancel: true }))
    const jobDirectory = join(profile, 'assistant', 'agent-server')
    await mkdir(jobDirectory, { recursive: true })
    const job = join(jobDirectory, 'memory-jobs.json')
    await writeFile(job, JSON.stringify({ phase: 'low_quota', pid: process.pid, queued: 1 }))
    const settings = join(root, '.zyra')
    const memory = join(settings, 'memory')
    const history = join(settings, 'sessions', 'orchard.jsonl')
    await mkdir(memory, { recursive: true })
    await mkdir(join(settings, 'sessions'))
    await writeFile(history, 'synthetic history')
    await writeFile(join(memory, 'memory_summary.md'), [
        'v1', '## About you', '- You teach cartography.', '## Preferences', '- Use **metric units** for distances.', '- Show the map before the legend.',
        '## Projects', '- [cwd: /studio/Orchard Atlas] Orchard Atlas is a walking map for the community garden. [source: rollout_summaries/atlas.md]', '## Decisions', '- Mark accessible paths in blue.',
        '## Recent memories', '- The first print review is on Thursday.', '## Other', '<img src="https://invalid.example/">Raw only'
    ].join('\n'))
    await writeFile(join(memory, 'MEMORY.md'), '# Garden handbook\n' + 'LongNote'.repeat(60))
    await writeFile(join(memory, 'recommended-prompts.md'), '- Prompt: Review the map legend.')
    const { changeSavedNote, listSavedNotes } = await import(pathToFileURL(join(__dirname, 'src/memory/memory-actions.mjs')).href)
    const { eligibleEntries, memoryBoundary } = await import(pathToFileURL(join(__dirname, 'src/memory/memory-privacy.mjs')).href)
    const previous = { timestamp: Date.now() - 1000, text: 'Before deletion' }
    await changeSavedNote(root, { action: 'remember', text: 'Use the synthetic map legend.' })
    assert.equal(listSavedNotes(root).length, 1)
    assert.deepEqual(eligibleEntries(root, 'orchard', [previous]), [previous])
    let admitted = false, reads = 0, deletions = 0, failRead = false, failSave = false
    const gate = createOnboardingGatedIpcMain(ipcMain, { isAccessAllowed: () => admitted, allowedBeforeOnboarding: new Set(),
        blockedResult: () => ({ success: false, error: 'Onboarding required' }) })
    registerMemoryHandlers({ handle(channel, handler) {
        gate.handle(channel, async (event, ...args) => {
            if (channel === 'zyra:memory:getOverview') {
                reads++
                if (failRead) return { success: false, error: 'Fixture read failed' }
            }
            if (failSave && channel === 'zyra:memory:setPolicy') return { success: false, error: 'Fixture save failed' }
            if (channel === 'zyra:memory:clearSavedMemory' && args[0] === 'delete-saved-memory') {
                assert.deepEqual(args, ['delete-saved-memory'])
                assert.equal(process.env.ZYRA_DATA_ROOT, root)
                if (++deletions === 1) {
                    // A non-file state entry makes the real action refuse without mutating anything.
                    const invalid = join(memory, 'state.json')
                    await mkdir(invalid)
                    const refused = await handler(event, ...args)
                    await rmdir(invalid)
                    assert.equal(refused.success, false)
                    assert.equal(listSavedNotes(root).length, 1)
                    return refused
                }
                await wait(150)
                failRead = true
            }
            return handler(event, ...args)
        })
    } }, profile)
    const win = new BrowserWindow({ show: false, focusable: false, frame: false, useContentSize: true, width: 900, height: 850,
        webPreferences: { preload: join(__dirname, 'preload.cjs'), offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false } })
    const view = win.webContents
    view.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.on('paint', () => {})
    view.startPainting()
    view.on('console-message', event => { if (event.level === 'error' || event.message.startsWith('PASS:')) console.log(event.message) })
    const page = join(__dirname, 'index.html')
    registerTrustedIpcSender(view, url => url === pathToFileURL(page).href)
    await win.loadFile(page)
    const run = expr => view.executeJavaScript(`(async()=>{try{return await window.memoryChecks.${expr}}catch(error){console.error(error.stack);throw error}})()`)
    const invoke = expr => view.executeJavaScript(`window.fixtureMemory.${expr}`)
    assert.equal((await invoke('getPolicy()')).error, 'Onboarding required')
    admitted = true
    assert.equal((await invoke('clearSavedMemory(true)')).success, false)
    assert.equal((await invoke('clearSavedMemory({confirmation:"delete-saved-memory",path:"elsewhere"})')).success, false)
    assert.equal((await invoke('setPolicy({dataRoot:"elsewhere",allowToolChats:true})')).success, false)
    assert.equal(deletions, 0)
    await run('exercise()')
    await writeFile(job, JSON.stringify({ phase: 'idle', pid: process.pid, queued: 0 }))
    assert.equal(reads, 0, 'Settings overview must not read the content of saved memory')
    failSave = true
    await run('rejectedSave()')
    failSave = false
    const policy = async () => JSON.parse(await readFile(join(settings, 'memory-policy.json'), 'utf8'))
    assert.deepEqual(await policy(), { allowToolChats: true, minRemainingPercent: 0, consolidationModel: 'anthropic/sonnet' })
    const capture = async name => {
        if (!captures) return
        view.invalidate(); await wait(100)
        const image = await view.capturePage(undefined, { stayHidden: true, stayAwake: true })
        assert.ok(!image.isEmpty())
        await writeFile(join(captures, `${name}.png`), image.toPNG())
    }
    for (const [size, width, height] of [['wide', 900, 850], ['narrow', 390, 844]]) {
        win.setContentSize(width, height)
        for (const theme of ['light', 'dark']) {
            await run(`show('${theme}', ${width})`)
            await capture(`overview-${size}-${theme}`)
            await run('picker()')
            await capture(`picker-${size}-${theme}`)
            await run('inspect()')
            await capture(`inspect-${size}-${theme}`)
            await run('notes()')
            await run('confirm()')
            await capture(`delete-${size}-${theme}`)
            await run('cancel()')
        }
    }
    assert.equal(deletions, 0)
    console.log('PASS: real routes, compact picker, inspector and modal in wide/narrow light/dark; cancellation makes no deletion request')
    await run('remove()')
    assert.equal(deletions, 2, 'One failure, one retry; no duplicate submissions')
    failRead = false
    await run('recover()')
    assert.equal(await readFile(history, 'utf8'), 'synthetic history')
    assert.deepEqual(listSavedNotes(root), [])
    await assert.rejects(readFile(join(memory, 'memory_summary.md')), { code: 'ENOENT' })
    const boundary = memoryBoundary(root)
    assert.ok(!boundary.blocked && boundary.after > previous.timestamp)
    const next = { timestamp: boundary.after + 1, text: 'After deletion' }
    assert.deepEqual(eligibleEntries(root, 'orchard', [previous, next]), [next])
    assert.equal((await policy()).allowToolChats, true)
    assert.ok(!win.isVisible() && !win.isFocused() && !win.isFocusable())
    console.log('PASS: trusted gated IPC and real clearSavedMemory: safe retry, generated and explicit removal, intact history, replay boundary and empty refresh')
    clearTimeout(timeout)
    app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
