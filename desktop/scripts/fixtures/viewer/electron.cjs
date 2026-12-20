const {app, BrowserWindow} = require('electron')
const {join} = require('node:path')
const {mkdirSync,writeFileSync} = require('node:fs')
const {ZYRA_VIEWER_TEST_URL:url,ZYRA_VIEWER_TEST_DIR:scratch} = process.env
console.log('Viewer Electron fixture starting')
if (!/^http:\/\/127\.0\.0\.1:\d+\/scripts\/fixtures\/viewer\/index\.html$/.test(url)) throw Error('Invalid viewer fixture')
app.setPath('userData',scratch)
app.disableHardwareAcceleration()
const screenshots = process.argv.includes('--screenshots')
const output = join(__dirname,'../../../../docs.local/reviews/viewer-tests')
const fail = reason => { console.error('Viewer test failed:',reason); app.exit(1) }
setTimeout(()=>fail('renderer timeout'),process.env.ZYRA_OFFICE_ONLY ? 240000 : 90000)
app.whenReady().then(async()=>{
    const win = new BrowserWindow({show:false,width:1280,height:800,useContentSize:true,webPreferences:{backgroundThrottling:false, sandbox:true, partition:'viewer-test'}})
    const page = win.webContents
    page.setWindowOpenHandler(()=>({action:'deny'}))
    page.on('will-navigate',event=>event.preventDefault())
    page.session.webRequest.onBeforeRequest((details,cb)=>cb({cancel: !details.url.startsWith(new URL(url).origin+'/') && !details.url.startsWith('ws://'+new URL(url).host+'/') && !/^(data|blob):/.test(details.url)}))
    page.on('render-process-gone',(_,details)=>fail(details.reason))
    const errors=[]
    page.on('console-message',event=>{
        const text=event.message
        if(text.startsWith('VIEWER ') || text.startsWith('Markdown editor could not initialize'))console.log(text)
        else if(event.level==='error') { errors.push(text.slice(0,350));console.error(errors.at(-1)) }
    })
    await win.loadURL(process.env.ZYRA_OFFICE_ONLY ? url + '?office=1' : url)
    const run = name => page.executeJavaScript(`window.viewerTest.${name}()`)
    const capture = async name => {
        if(!screenshots)return
        mkdirSync(output,{recursive:true})
        await page.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
        const image=await page.capturePage()
        if(image.isEmpty())throw Error('Empty capture')
        writeFileSync(join(output,name+'.png'),image.toPNG())
    }
    try {
        if (process.env.ZYRA_OFFICE_ONLY) {
            await require('./office.cjs')({page, scratch, capture, run})
            if(errors.length)throw Error(errors.join('\n'))
            app.exit(0);return
        }
        await run('trees'); await capture('trees'); await run('cleanupTrees')
        if (process.env.ZYRA_TREE_ONLY) { if(errors.length) throw Error(errors.join('\n'));app.exit(0);return }
        for(const step of ['peek','dock','focus','exitFocus','edit','returnToChat','narrow','close']){
            await run(step)
            await capture(step)
        }
        const position=await run('cardCenter')
        for(const clickCount of [1,2]){
            for(const type of ['mouseDown','mouseUp'])page.sendInputEvent({type,button:'left',clickCount,...position})
        }
        await run('doubleClick')
        if(errors.length)throw Error(errors.join('\n'))
        console.log('Viewer Electron workflow passed'+(screenshots?' • '+output:''))
        app.exit(0)
    } catch(error){await capture('failure');fail(error)}
}).catch(fail)
