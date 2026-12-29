const { app, BrowserWindow, session } = require('electron')
const { join } = require('node:path')
const { createServer } = require('node:http')
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs')
const { pathToFileURL } = require('node:url')
const { BrowserViewManager } = require('../../src/main/browser-view-manager')
const { registerTrustedIpcSender, ipcMain } = require('../../src/main/ipc/trusted-ipc')
const { attachWindowStateEvents } = require('../../src/main/window-state-events')
const { configureShortcutOverrides } = require('../../src/shared/keybindings')
const { once } = require('node:events')
const wait = ms => new Promise(resolve => setTimeout(resolve,ms))
const visible = process.argv.includes('--visible')
const youtube = visible && process.argv.includes('--youtube')
const trace = process.argv.includes('--trace') ? (...values)=>console.log('TRACE',...values) : ()=>{}
const evidence = process.env.ZYRA_FULLSCREEN_EVIDENCE
app.commandLine.appendSwitch('mute-audio')
app.setPath('userData',join(__dirname,'profile'))
let owner, manager, server, record, page
const host = script => owner.webContents.executeJavaScript(script)
const guest = script => page.executeJavaScript(script)
const timeout = setTimeout(()=>{console.error('FAIL test timed out');finish(1)},75000)
async function until(check,message,limit=2500) {
    const expires = Date.now()+limit
    while(Date.now()<expires) {
        if (await check()) return
        await wait(40)
    }
    throw new Error(message)
}
async function inspect() {
    const {dom, address} = await host(`(()=>{
        const input = document.querySelector('input[aria-label="Browser address"]')
        const r = input?.getBoundingClientRect()
        return {dom:!!document.querySelector('[data-browser-fullscreen=true]'),
            address:!!r?.width && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===input}
    })()`)
    const html = await guest('!!document.fullscreenElement')
    const bounds = record.view.getBounds()
    const win = owner.getContentBounds()
    return {dom,address,html,native:owner.isFullScreen(),player:record.fullscreen,focused:page.isFocused(),
        visible:record.view.getVisible(),owner:owner.isFocused(),max:owner.isMaximized(),
        bounds:[bounds.x,bounds.y,bounds.width,bounds.height],win:[win.width,win.height]}
}
async function capture(name) {
    if (!evidence) return
    mkdirSync(evidence,{recursive:true})
    const save = async (target,suffix) => {
        let image
        await until(async()=>{
            image = await target.capturePage().catch(()=>null)
            return image && !image.isEmpty()
        },'Capture '+name+' '+suffix,1500)
        writeFileSync(join(evidence,name+'-'+suffix+'.png'),image.toPNG())
    }
    // Capturing the owner while a native guest has focus can blur the page on Windows.
    await save(page,'video')
    if(name !== 'fullscreen') await save(owner.webContents,'shell')
}
function key(keyCode,target=page) {
    if(!owner.isFocused() || !target.isFocused()) throw new Error('Test paused because keyboard ownership changed')
    target.sendInputEvent({type:'keyDown',keyCode})
    if(keyCode.length===1)target.sendInputEvent({type:'char', keyCode:keyCode.toLowerCase()})
    target.sendInputEvent({type:'keyUp',keyCode})
}
async function expectState(label,player,full) {
    await until(async()=>{
        const s=await inspect()
        const [x,y,w,h]=s.bounds
        return s.native===full && s.dom===full && s.html===player && s.player===player &&
            s.visible && s.address!==full && (full ? !x && !y && Math.abs(w-s.win[0])<=1 && Math.abs(h-s.win[1])<=1 : y>0)
    },label+' did not settle')
    await wait(95)
    const s=await inspect()
    if(s.native!==full || s.dom!==full || s.html!==player || s.player!==player || s.address===full || (!full && !s.bounds[1]))throw new Error(label+' reverted')
    console.log('PASS',label, JSON.stringify(s))
}
async function checkYouTubeSearch() {
    const point = await guest(`(()=>{
        const input = document.querySelector('input[name="search_query"]')
        if (!input || input.value) return null
        const r = input.getBoundingClientRect()
        const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2)
        return document.elementFromPoint(x,y) === input ? { x, y } : null
    })()`)
    if (!point || !owner.isFocused() || !page.isFocused()) throw new Error('Search field is not ready')
    page.sendInputEvent({ type:'mouseMove', ...point })
    for (const type of ['mouseDown','mouseUp']) page.sendInputEvent({type,...point,button:'left',clickCount:1})
    await until(()=>guest('document.activeElement.matches(\'input[name="search_query"]\')'),'Search input was not focused')
    key('F')
    await wait(500)
    if (!await guest('document.activeElement.value === "f"')) throw new Error('F did not type in YouTube search')
    await expectState('F types normally in YouTube search',false,false)
    key('Backspace')
    key('Escape')
}
async function run() {
    server=createServer((_,res)=>{ res.setHeader('Content-Type','text/html');res.end(readFileSync(join(__dirname,'player.html'))) })
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const url = youtube ? 'https://www.youtube.com/watch?v=jNQXAC9IVRw' : 'http://127.0.0.1:'+server.address().port+'/'
    const isolated=session.fromPartition('fullscreen-test')
    isolated.setPermissionRequestHandler((_,permission,done)=>done(permission==='fullscreen'))
    isolated.setPermissionCheckHandler((_,permission)=>permission==='fullscreen')
    isolated.on('will-download',event=>event.preventDefault())
    if(!youtube)isolated.webRequest.onBeforeRequest(({url},done)=>done({cancel:/^https?:/.test(url) && !url.startsWith('http://127.0.0.1:')}))
    configureShortcutOverrides(()=>({}))
    owner = new BrowserWindow({show:false,frame:false,width:1040,height:680,backgroundColor:'#101010',webPreferences:{
        sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,preload:join(__dirname,'preload.cjs')
    }})
    owner.removeMenu()
    const local = pathToFileURL(join(__dirname,'index.html'))
    local.searchParams.set('url',url)
    registerTrustedIpcSender(owner.webContents, value=>value===local.href)
    attachWindowStateEvents(owner)
    ipcMain.on('window:setFullScreen',(_,value)=>{trace('setFullScreen',value);owner.setFullScreen(value===true)})
    ipcMain.handle('window:isFullScreen',()=>owner.isFullScreen())
    owner.webContents.on('console-message',event=>{if(event.level==='error')console.error('Renderer:',event.message.slice(0,280))})
    for(const name of ['enter-full-screen','leave-full-screen','focus','blur'])owner.on(name,()=>trace('window',name))
    manager=new BrowserViewManager({resolveOwnerId:win=>win===owner?'accessory:fullscreen':null,popupManager:{registerGuest(){}}})
    manager.registerIpc()
    await owner.loadURL(local.href)
    await until(()=>{
        record=[...manager.records.values()].find(item=>item.url?.startsWith(url.split('?')[0])||item.view.webContents.getURL().startsWith(url.split('?')[0]))
        return !!record
    },'Guest failed to start',youtube?18000:6000)
    page=record.view.webContents
    for(const name of ['enter-html-full-screen','leave-html-full-screen','focus','blur'])page.on(name,()=>trace('guest',name))
    page.on('before-input-event',(_,input)=>{if(['KeyF','F11','Escape'].includes(input.code))trace('input',input.type,input.code)})
    if(visible) {
        if(process.argv.includes('--maximized')) owner.maximize()
        owner.show()
        await until(()=>owner.isVisible() && owner.isFocused() && !owner.isMinimized(),'Test window is not active')
    }
    await until(()=>record.view.getVisible(),'page not presented')
    if(youtube) {
        await until(()=>guest('document.readyState==="complete" && !!document.querySelector(".html5-video-player .ytp-fullscreen-button") && document.querySelector("video")?.readyState>=2'),'YouTube player unavailable',20000)
        await wait(1300)
        if (await guest('!!document.querySelector(".ad-showing,.ytp-error")')) throw new Error('Player unavailable')
        await guest('document.querySelector("video").pause()')
        console.log('Player',JSON.stringify(await guest('({error:!!document.querySelector(".ytp-error"), ad:!!document.querySelector(".ad-showing"),controls:!!document.querySelector(".ytp-fullscreen-button")})')))
    } else await until(()=>guest('document.querySelector("video")?.readyState>=2'),'Local video did not start')
    await wait(240)
    await expectState('initial',false,false)
    if(!visible)return
    await capture('ordinary')
    page.focus()
    await until(()=>page.isFocused(),'guest did not take initial focus')
    const initial = await inspect()
    for(const [press,label,html,full] of [
        ['F','F enters video',true,true], ['F','F returns to browser',false,false],
        ['F','F repeats',true,true],['Escape','Escape leaves video',false,false],
        ['F11','F11 enters browser',false,true], ['F','F over F11',true,true],
        ['F','F leaves F11 intact',false,true], ['F11','F11 returns to browser',false,false],
        ['F11','F11 again',false,true], ['F','Nested player',true,true],
        ['Escape','Escape leaves F11 intact',false,true],['Escape','Escape from browser',false,false],
        ['F','F before F11',true,true], ['F11','F11 exits all',false,false]
    ]) {
        key(press)
        await expectState(label,html,full)
        if(label==='F enters video')await capture('fullscreen')
    }
    if(!youtube) {
        key('F')
        await expectState('Player before switching tabs',true,true)
        const nextId=await host('window.controller.createTab('+JSON.stringify(url+'second')+')')
        await until(async()=>{
            const next=manager.records.get(nextId)
            const s=await inspect()
            return next?.view.getVisible() && next.view.getBounds().y>0 && !s.visible &&
                !s.player && !s.native && !s.html && !s.dom && s.address
        },'Switching tabs did not release the fullscreen player')
        await host('window.controller.activateTab('+JSON.stringify(record.tabId)+')')
        await expectState('Returning to the video tab restores the toolbar',false,false)
        page.focus()
        await until(()=>page.isFocused(),'video did not regain focus')
        key('F')
        await expectState('Player before switching workspace',true,true)
        await host('window.activate(false)')
        await until(async()=>!record.fullscreen && !owner.isFullScreen() && !record.view.getVisible(),'Inactive player is still covering the window')
        await host('window.activate(true)')
        await expectState('Returning to the workspace shows the address bar',false,false)
    } else {
        await checkYouTubeSearch()
    }
    const final=await inspect()
    if(String(initial.win)!==String(final.win)||String(initial.bounds)!==String(final.bounds)||initial.max!==final.max) throw new Error('Window size or maximization changed')
    await capture('restored')
    console.log('PASS Window restored')
}
function finish(status) {
    clearTimeout(timeout)
    server?.close()
    manager?.dispose()
    if(owner&&!owner.isDestroyed())owner.destroy()
    app.exit(status)
}
app.whenReady().then(run).then(()=>finish(0)).catch(async err=>{
    console.error('FAIL',err.message,err.stack?.split('\n').slice(1,3))
    if(owner&&!owner.isDestroyed()){
        console.error('Workspace',await host('({hasToolbar:!!document.querySelector("form"), content:document.body.innerText.slice(0,200)})').catch(()=>null))
        if(page&&!page.isDestroyed()){
            console.error('State',await inspect().catch(()=>null))
            if(youtube)console.error('Player state',await guest('({title:document.title.slice(0,80),message:document.querySelector(".ytp-error")?.textContent.slice(0,110),active:document.activeElement.tagName})').catch(()=>null))
            await capture('failed').catch(()=>{})
        }
    }
    finish(1)
})
