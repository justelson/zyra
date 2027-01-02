const { app, BrowserWindow, session } = require('electron')
const { join } = require('node:path')
const { writeFile } = require('node:fs/promises')
const [, , dir, captures] = process.argv
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.setPath('userData', join(dir, 'profile'))
setTimeout(() => { console.error('Settings picker fixture timed out'); app.exit(1) }, 45000)
app.whenReady().then(async () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true }))
    const win = new BrowserWindow({ show: false, focusable: false, frame: false, useContentSize: true, width: 900, height: 850,
        webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false } })
    const view = win.webContents
    view.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.on('paint', () => {})
    view.startPainting()
    view.on('console-message', event => { if (event.level === 'error' || event.message.startsWith('PASS:')) console.log(event.message) })
    await win.loadFile(join(dir, 'index.html'))
    const run = expr => view.executeJavaScript(`(async()=>{try{return await window.pickers.${expr}}catch(error){console.error(error.stack);throw error}})()`)
    await run('exercise()')
    for (const [size, width, height] of [['desktop', 900, 850], ['narrow', 390, 844]]) {
        win.setContentSize(width, height)
        for (const theme of ['dark', 'light']) {
            for (const scene of ['memory-pinned', 'memory-follow', 'titles', 'compaction']) {
                await run(`show('${scene}', '${theme}', ${width})`)
                if (!captures) continue
                view.invalidate()
                await new Promise(resolve => setTimeout(resolve, 90))
                const image = await view.capturePage(undefined, { stayHidden: true, stayAwake: true })
                if (image.isEmpty()) throw Error('Empty picker capture')
                await writeFile(join(captures, `${scene}-${size}-${theme}.png`), image.toPNG())
            }
        }
    }
    win.setContentSize(320, 480)
    await run('compact()')
    if (win.isVisible() || win.isFocused() || win.isFocusable()) throw Error('Picker review must remain hidden and non-focusable')
    console.log('PASS: open Memory (pinned and provider), Titles and Compaction in light and dark at desktop and narrow widths')
    app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
