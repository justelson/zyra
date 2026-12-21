import { build } from 'esbuild'
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import electron from 'electron'
import tailwind from 'tailwindcss'
import postcss from 'postcss'
import config from '../tailwind.config.js'

const desktop = resolve(import.meta.dirname,'..')
const source = join(desktop,'src/renderer/src')
const temp = await mkdtemp(join(tmpdir(),'zyra-html-focus-'))
const evidence = resolve(desktop,'../docs.local/reviews/shortcuts')
try {
    const component = join(source,'components/ui/file-preview/HtmlRenderedPreview.tsx')
    await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import Preview from '@/components/ui/file-preview/HtmlRenderedPreview';
        createRoot(document.querySelector('main')).render(<Preview filePath="game.html" fileName="game.html" content="" isExpanded viewport="responsive" />)`,loader:'tsx',resolveDir:desktop},
        alias:{'@':source,'@shared':join(desktop,'src/shared')},bundle:true,jsx:'automatic',outfile:join(temp,'app.js'),define:{'import.meta.hot':'false'},
        plugins:[{name:'fixture',setup(b){
            b.onResolve({filter:/^\.\/utils$/},args=>args.importer.endsWith('HtmlRenderedPreview.tsx')?{path:'local',namespace:'fixture'}:undefined)
            b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`export const getFileUrl=()=> './game.html'`}))
        }}]})
    const css=await postcss([tailwind({...config,content:[component.replaceAll('\\','/')]})]).process('@tailwind base;@tailwind utilities;',{from:undefined})
    await writeFile(join(temp,'index.html'),`<!doctype html><style>${css.css} body{--accent-primary:#75bcff;background:#14171c;color:white;font:14px Segoe UI;padding:14px}main{margin-top:14px;height:340px}button{background:#262e38;padding:6px 14px;border-radius:6px}</style><button>Files</button>　game.html<main></main><script src="app.js"></script>`)
    await writeFile(join(temp,'game.html'),`<!doctype html><style>body{background:#0a1927;color:#ecf4fc;text-align:center;font:17px Segoe UI;padding:55px}strong{color:#81ded3;font-size:30px}div{font-size:42px;margin-top:22px}</style><strong>Keyboard test</strong><p>Click inside and press the arrow keys or Space.</p><div id="keys"></div><script>addEventListener('keydown',e=>{keys.textContent+=({ArrowRight:'→ ',ArrowLeft:'← ',' ':'Space '})[e.key]||e.key})</script>`)
    await mkdir(evidence,{recursive:true})
    await writeFile(join(temp,'main.cjs'),`const {app,BrowserWindow}=require('electron'),assert=require('node:assert/strict'),fs=require('node:fs');app.setPath('userData',__dirname+'/profile');app.disableHardwareAcceleration();setTimeout(()=>app.exit(2),20000);
    app.whenReady().then(async()=>{
        const win=new BrowserWindow({show:false,focusable:false,skipTaskbar:true,width:600,height:426,useContentSize:true,webPreferences:{offscreen:true,sandbox:true,backgroundThrottling:false}})
        const page=win.webContents, pause=()=>new Promise(r=>setTimeout(r,300)), js=s=>page.executeJavaScript(s)
        page.on('paint',()=>{});await win.loadFile(__dirname+'/index.html');await pause()
        // Offscreen documents stay inactive at the OS level. Emulate active CSS
        // focus inside this one disposable renderer without focusing its window.
        page.debugger.attach();await page.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
        const frame=page.mainFrame.frames[0];assert.ok(frame,'game iframe mounted')
        const glow=async()=>{const state=await js('[document.activeElement.tagName,document.hasFocus(),document.querySelector("iframe").matches(":focus"),getComputedStyle(document.querySelector("[data-html-preview-focus]")).opacity]');console.log(state);return state[3]}
        const click=async(x,y)=>{for(const type of ['mouseMove','mouseDown','mouseUp'])page.sendInputEvent({type,x,y,button:'left',clickCount:1});await pause()}
        const key=async keyCode=>{for(const type of ['keyDown','keyUp'])page.sendInputEvent({type,keyCode});await pause()}
        const shot=async name=>fs.writeFileSync(${JSON.stringify(evidence)}+'/'+name+'.png',(await page.capturePage(undefined,{stayHidden:true})).toPNG())
        assert.equal(await glow(),'0');await shot('before-focus');await click(250,220)
        await key('Right');await key('Left');await key('Space');await shot('keyboard-focus')
        const text=()=>frame.executeJavaScript('document.getElementById("keys").textContent.trim()')
        assert.equal(await text(),'→ ← Space');assert.equal(await glow(),'1');await click(36,28);await key('Right');await shot('after-focus')
        assert.equal(await text(),'→ ← Space');assert.equal(await glow(),'0');assert.ok(!win.isVisible()&&!win.isFocused());console.log('PASS: iframe arrow and Space input, focus ring and release');app.exit(0)
    }).catch(error=>{console.error(error);app.exit(1)})`)
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE
    const result=spawnSync(electron,[join(temp,'main.cjs')],{env,windowsHide:true,stdio:'inherit',timeout:30000})
    if(result.status!==0) throw result.error ?? Error('Focus check failed')
} finally { await rm(temp,{recursive:true,force:true,maxRetries:5}) }
