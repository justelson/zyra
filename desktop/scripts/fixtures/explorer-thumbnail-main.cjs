const {app,BrowserWindow,nativeImage,protocol} = require('electron')
const {join,resolve,dirname} = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const folder = join(__dirname,'images')
app.setPath('userData',join(__dirname,'profile'))
app.setPath('sessionData',join(__dirname,'session'))
protocol.registerSchemesAsPrivileged([{ scheme:'zyra',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true} }])
const captures=process.env.ZYRA_GRID_CAPTURE
setTimeout(()=>{console.error('Grid timed out');app.exit(1)},100000)
app.whenReady().then(async()=>{
    const { serveLocalFileRequest }=require('../../src/main/file-protocol')
    const { resolveProtocolFilePath }=require('../../src/main/local-file-content')
    fs.mkdirSync(folder)
    const bitmap=Buffer.alloc(1280*720*4)
    for(let i=0;i<bitmap.length;i+=4){bitmap[i]=i/32%245;bitmap[i+1]=i/9600%233;bitmap[i+2]=140;bitmap[i+3]=255}
    for(let k=0;k<5;k++) {
        for(let i=2;i<bitmap.length;i+=4)bitmap[i]=42*k
        const bytes=nativeImage.createFromBitmap(bitmap,{width:1280,height:720}).toJPEG(80)
        fs.writeFileSync(join(folder,`sample-${k}.jpg`),bytes)
    }
    for(let i=5;i<1200;i++) fs.linkSync(join(folder,`sample-${i%5}.jpg`),join(folder,`sample-${i}.jpg`))
    let pending=0, peak=0, requests=0, bytes=0
    protocol.handle('zyra',async request=>{
        const path=resolve(resolveProtocolFilePath(request.url))
        assert.equal(require('node:path').relative(folder,dirname(path)),'');assert.match(request.url,/thumbnail=/)
        requests++;peak=Math.max(peak,++pending)
        try {const result=await serveLocalFileRequest(path,request);bytes+=Number(result.headers.get('content-length'));return result}
        finally {pending--}
    })
    const win=new BrowserWindow({show:false,focusable:false,skipTaskbar:true,width:960,height:638,useContentSize:true,webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}})
    win.webContents.setFrameRate(60)
    win.webContents.on('console-message',event=>{if(event.level==='error')console.error(event.message.slice(0,240))})
    const run=script=>win.webContents.executeJavaScript(script)
    await win.loadFile(join(__dirname,'index.html'))
    console.log('Grid ready',process.versions.electron,await run(`mountGrid(${JSON.stringify(folder.replaceAll('\\','/'))})`))
    const idle = await run(`(async()=>{const start=performance.now();for(let i=0;i<8;i++)await new Promise(r=>requestAnimationFrame(r));return Math.round((performance.now()-start)/8)})()`)
    console.log('Idle frame ms:',idle);assert.ok(idle<200,'Hidden renderer is throttled')
    const passes=[]
    for(const reverse of [false,true]){
        const start=performance.now(),cpu=process.cpuUsage();requests=0;peak=pending;bytes=0
        const metrics=await run(`sweep(${reverse})`)
        const delta=process.cpuUsage(cpu)
        const pass={reverse,...metrics,requests,peak,bytes,cpuMs:Math.round((delta.user+delta.system)/1000),elapsed:Math.round(performance.now()-start)}
        passes.push(pass); console.log('GRID',JSON.stringify(pass))
    }
    requests = 0; peak = pending
    const varied = await run('varied()')
    console.log('VARIED', JSON.stringify({ ...varied, requests, peak }))
    assert.ok(varied.frames >= 30 && varied.p95 <= 85, 'Frame pacing regressed over repeated wheel and trackpad movements')
    assert.ok(!varied.empty && varied.coverage > .85 && varied.slowLoaded, 'Cards must stay visible while scrolling')
    assert.ok(peak <= 10, 'A quick direction change must not flood the host')
    if(captures) fs.writeFileSync(join(captures,'wide.png'),(await win.webContents.capturePage()).toPNG())
    win.setContentSize(384,580);await run('new Promise(r=>setTimeout(r,200)).then(settled)')
    if(captures) fs.writeFileSync(join(captures,'narrow.png'),(await win.webContents.capturePage()).toPNG())
    for(const pass of passes){
        assert.ok(pass.requests<220,'Sustained rapid scrolling must skip transient thumbnails')
        assert.ok(pass.peak<=10,'Thumbnail work must stay bounded')
    }
    win.destroy();app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})
