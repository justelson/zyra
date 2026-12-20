const {execFileSync} = require('node:child_process')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')

// Detect the distinctive colored text on the composited page. A mounted canvas,
// empty background or loaded document model does not count as readable content.
module.exports = async function office({page, scratch, capture, run}) {
    execFileSync('python',[join(__dirname,'office-samples.py'), scratch], {windowsHide:true})
    const formats = ['docx','xlsx','pptx']
    const samples = Object.fromEntries(formats.map(ext => [ext,readFileSync(join(scratch,'sample.'+ext)).toString('base64')]))
    const js = code => page.executeJavaScript(code)
    await js(`window.viewerTest.office(${JSON.stringify(samples)})`)
    for (const step of ['first','reopen']) for (const ext of formats) {
        if (step === 'first' && !process.env.ZYRA_OFFICE_COLD) {
            const t = performance.now()
            await js(`window.viewerTest.warmOffice('${ext}')`)
            console.log('VIEWER code warmup',ext,Math.round(performance.now()-t))
        }
        const start = performance.now()
        await js(`window.viewerTest.openOffice('${ext}')`)
        let ready = 0
        for (;;) {
            await new Promise(resolve=>setTimeout(resolve, 20))
            if (performance.now() - start > 35000) throw Error(ext+' no text: '+await js(`document.querySelector('.office-preview-root')?.innerText.slice(0,220)`))
            if (!ready) {
                if (!await js(`!!document.querySelector('.office-preview-root canvas')`)) continue
                ready = Math.round(performance.now() - start)
            }
            const data = (await page.capturePage()).toBitmap()
            let hits = 0
            for (let i=0;i<data.length;i+=16) {
                if(data[i+2]>185 && data[i+1]<90 && data[i]>100 && data[i]<180 && ++hits>20) break
            }
            if(hits>20) break
        }
        console.log('VIEWER',ext,step,'canvas',ready,'readable',Math.round(performance.now()-start),'ms')
        await capture(`office-${step}-${ext}`)
        if (!await js(`!!document.querySelector('.viewer-header .office-controls') && !document.querySelector('.office-preview-root .office-controls')`)) throw Error('Office controls missing from header')
        if (step === 'reopen' && ext === 'docx') {
            await js(`document.querySelector('#files').style.width='350px'; void 0`)
            await capture('office-narrow')
            await js(`document.querySelector('[data-office-toggle="find"]').click()`)
            await new Promise(resolve=>setTimeout(resolve,100))
            await capture('office-find')
            await js(`(() => {
                const input=document.querySelector('.office-find input')
                if (document.activeElement!==input || input.clientWidth < 60) throw Error('narrow Find failed')
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'forecast'); input.dispatchEvent(new Event('input',{bubbles:true}))
            })()`)
            await js(`document.querySelector('.office-find').requestSubmit()`)
            await js(`new Promise((resolve,reject)=>{let tries=0;const p=setInterval(()=>{if(++tries>100){clearInterval(p);reject(Error('no matches'))}else if(!document.querySelector('[title="Next match"]').disabled){clearInterval(p);resolve(true)}},50)})`)
            await js(`document.querySelector('[data-office-toggle="zoom"]').click()`)
            await capture('office-zoom')
            const previousZoom = await js(`document.querySelector('[data-office-toggle="zoom"]').textContent`)
            await js(`document.querySelector('.office-zoom-steps [title="Zoom in"]').click()`)
            await new Promise(resolve=>setTimeout(resolve,300))
            if (previousZoom === await js(`document.querySelector('[data-office-toggle="zoom"]').textContent`)) throw Error('Zoom did not change')
            await js(`document.querySelector('.office-fit > button:first-of-type').click()`)
            await new Promise(resolve=>setTimeout(resolve,300))
            if (!await js(`!document.querySelector('.office-fit') && document.activeElement.matches('[data-office-toggle="zoom"]')`)) throw Error('Fit width did not restore focus')
            await js(`document.querySelector('[aria-label="Enter focus mode"]').click()`)
            await js(`new Promise((resolve,reject)=>{let tries=0;const p=setInterval(()=>{
                const field=document.querySelector('[data-file-preview-focus-toolbar] .office-find input')
                if (field?.clientWidth) {clearInterval(p);resolve(true)}
                else if(++tries>100){clearInterval(p);reject(Error('missing focus controls, width: '+document.querySelector('.viewer-header')?.clientWidth))}
            },50)})`)
            await capture('office-focus')
            await js(`document.querySelector('[data-office-toggle="zoom"]').click()`)
            await capture('office-focus-fit')
            await js(`document.querySelector('.office-fit > button:last-of-type').click()`)
            await js(`document.querySelector('[aria-label="Exit focus mode"]').click();document.querySelector('#files').style.width='900px';void 0`)
        }
        await run('closeOffice')
    }
    for (const ext of formats) await js(`window.viewerTest.peekOffice('${ext}')`)
}
