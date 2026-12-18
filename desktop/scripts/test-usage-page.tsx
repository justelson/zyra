import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, basename } from 'node:path'
import { existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import config from '../tailwind.config.js'

const directory = await mkdtemp(join(tmpdir(), 'zyra-usage-ui-'))
const output = join(directory,'screenshots')
const source = resolve(import.meta.dir, '../src/renderer/src')
const harness = `
import React,{act} from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router-dom'
import {createSettingsSectionTargetId} from ${JSON.stringify(join(source,'pages/settings/settings-search.ts'))}
import ProvidersSettings from ${JSON.stringify(join(source,'pages/settings/ProvidersSettings.tsx'))}
import {buildUsageSummary} from ${JSON.stringify(resolve(import.meta.dir,'../src/shared/assistant/usage-summary.ts'))}
globalThis.IS_REACT_ACT_ENVIRONMENT=true
window.localStorage.clear()
const check=(value,message)=>{if(!value)throw Error(message)}
const requests=[];let fail=false,hold=null,indexing=false
const turns=[
 {id:'a',harness:'codex',model:'openai/gpt-fixture',requestedAt:'2026-10-11T12:00:00Z',usage:{inputTokens:200000,outputTokens:10000,cachedInputTokens:100000,costUsd:12,costSource:'reported'}},
 {id:'b',harness:'zyra',model:'openai/gpt-fixture',requestedAt:'2026-10-12T12:00:00Z',usage:{inputTokens:30000,outputTokens:5000,costUsd:3,costSource:'reported'}},
 {id:'c',harness:'codex',model:'openai-codex/gpt-fixture',requestedAt:'2026-10-13T12:00:00Z',usage:null},
 ...['claude','pi','opencode','devscope'].map((harness,index)=>({id:'other-'+harness,harness,model:'openai/gpt-fixture',requestedAt:'2026-10-12T12:00:00Z',usage:{inputTokens:1000,outputTokens:100,costUsd:0,costSource:'reported'}}))
]
const summary=input=>({...buildUsageSummary(turns.filter(row=>input.harness==='all'||row.harness===input.harness),input,new Date('2026-10-13T13:00:00Z')),sources:[{id:'codex',state:indexing?'indexing':'ready',files:2,records:2},{id:'zyra',state:'ready',files:1,records:1},{id:'pi',state:'missing',files:0,records:0}]})
window.fixtureOverviewRequests=[]
window.devscope={assistant:{getUsageSummary:async input=>{requests.push(input);if(hold)await hold;if(fail)return {success:false,error:'Synthetic history failure'};return {success:true,summary:summary(input)}}},onboarding:{getChatGptAccounts:async input=>{window.fixturePoolRequests.push(input);return {success:true,pool:{accounts:[],policy:{strategy:'balanced',accountMode:'all',accountIds:[],preferredAccountId:null},checkedAt:'2026-10-13T13:00:00Z'}}}}}
window.fixturePoolRequests=[]
const root=createRoot(document.getElementById('root'))
const flush=()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,30))})
const find=(selector,text)=>[...document.querySelectorAll(selector)].find(node=>node.textContent.trim()===text)
const click=async node=>{check(node,'control exists');await act(async()=>node.click());await flush()}
const select=async(label,value)=>{
 const el=document.querySelector('select[aria-label="'+label+'"]')
 check(el,label+' chooser exists')
 await act(async()=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}))});await flush()
 check(el.value===value,label+' selection reflects the change')
}
const key=async(el,k)=>{await act(async()=>el.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true})));await flush()}
window.fixtureResize=async()=>{await flush();await flush()}
window.fixtureGeometry=()=>{
 const page=document.querySelector('.zyra-settings-page-column').getBoundingClientRect(),chart=document.querySelector('#graph').getBoundingClientRect()
 check(document.documentElement.scrollWidth<=innerWidth+1,'page has no horizontal overflow')
 check(document.querySelectorAll('.zyra-settings-page-column').length===1&&page.width<=761&&(innerWidth<850||page.width===760),'one shared Providers frame')
 check(document.querySelector('nav [aria-label="Refresh usage"]')&&!document.querySelector('.actions [aria-label="Refresh usage"]'),'refresh lives alongside settings tabs')
 check(chart.width>200&&chart.right<=page.right+1&&chart.left>=page.left-1,'chart fits parent')
 const stats=document.querySelectorAll('#metrics .stat')
 check(stats.length===4&&stats[3].getBoundingClientRect().right<=page.right+1,'metrics fit the column')
 const tooltip=document.querySelector('.tooltip');if(tooltip){const rect=tooltip.getBoundingClientRect();check(rect.left>=0&&rect.right<=innerWidth+1,'tooltip stays in viewport')}
 return {width:innerWidth,page:page.width,chart:chart.width}
}
window.fixtureScreenshotReady=false
async function run(){
 let releaseInitial;hold=new Promise(resolve=>{releaseInitial=resolve})
 await act(async()=>root.render(<MemoryRouter initialEntries={['/settings/providers/usage']}><ProvidersSettings view="usage"/></MemoryRouter>));await flush()
 check(document.querySelector('h1')?.textContent==='Providers','Usage keeps the Providers heading')
 const tabs=document.querySelector('[aria-label="providers settings views"]')
 check(tabs&&['Connections','Models','Limits','Usage'].every(label=>[...tabs.querySelectorAll('a')].some(link=>link.textContent===label)),'Usage retains its sibling provider tabs')
 check(tabs.querySelector('[aria-current="page"]')?.textContent==='Usage','Usage tab is active')
 check(!document.querySelector('[aria-label="Back to providers"]'),'no duplicate back-navigation toolbar')
 check(document.body.textContent.includes('Loading usage...')&&document.querySelector('[aria-label="Refresh usage"]').disabled,'initial loading keeps the page shell and prevents duplicate refresh')
 releaseInitial();hold=null;await flush()
 check(requests.length===1&&requests[0].harness==='all'&&requests[0].days===30,'default scope follows real usage hook contract')
 check(document.querySelector('[aria-label="Measurement coverage"]').textContent.includes('6 of 7 records'),'coverage distinguishes missing token counts and prices')
 check(document.querySelector('.stat.selected').textContent.includes('15')&&document.querySelector('.stat.selected').textContent.includes('*'),'partial costs marked in headline')
 check(document.body.textContent.includes('Unmetered'),'missing token counts remain unknown')
 check(document.body.textContent.includes('ChatGPT')&&document.body.textContent.includes('OpenAI'),'same model distinguishes providers')
 for(const metric of document.querySelectorAll('.stat')){
  await click(metric)
  check(metric.getAttribute('aria-pressed')==='true'&&document.querySelectorAll('#graph .wave').length===2,'each metric supports both model series '+JSON.stringify([metric.textContent,metric.getAttribute('aria-pressed'),document.querySelectorAll('#graph .wave').length,document.querySelector('#graph')?.clientWidth]))
 }
 await click(document.querySelector('.stat'))
 check(requests.length===1,'metric switch reuses source data')
 const plot=document.querySelector('#graph')
 await key(plot,'End')
 check(document.querySelector('.tooltip')?.textContent.includes('Unmetered'),'keyboard inspect preserves missing measurement')
 window.fixtureGeometry()
 await key(plot,'Enter')
 check(document.querySelector('#sheet #trend .wave')&&document.querySelector('#resetDay'),'date opens detail with a chart and selected range')
 await click(document.querySelector('#resetDay'))
 await click(document.querySelector('#facts button:nth-child(2)'))
 check(document.querySelector('#overview').textContent.includes('Model cost'),'independent detail metric')
 await click(document.querySelector('[aria-label="Close details"]'))
 await click(document.querySelector('#toolButton'))
 const inputs=document.querySelectorAll('#toolMenu input')
 check(inputs[0]===document.activeElement,'source selector receives focus')
 await key(inputs[0],'ArrowDown')
 check(inputs[1]===document.activeElement,'source selector supports arrow keys')
 for(const input of [...inputs].slice(1))if(!input.parentElement.textContent.includes('Codex'))await click(input)
 check(document.querySelector('#toolButton').textContent.includes('Codex')&&document.querySelector('.stat').textContent.includes('310'),'multi-select filters real day buckets')
 await key(inputs[0],'Escape')
 await select('Usage period','7')
 check(requests.at(-1).days===7,'period requests correct range')
 await click(find('#group button','Tool'))
 check(document.querySelectorAll('#table button').length===1&&document.querySelector('#table button').textContent.includes('Codex'),'breakdown follows selected tools')
 await click(document.querySelector('[aria-label="Bar chart"]'))
 for(const [view,count] of [['weekly',1],['cumulative',7],['daily',7]]){
  await select('Chart view',view)
  check(document.querySelectorAll('#graph .column').length===count,'date grouping '+view)
 }
 await select('Show usage by','compare')
 check(document.querySelectorAll('#graph .column rect').length===14,'paired current and prior bars')
 await select('Show usage by','provider')
 await click(document.querySelector('#legend button'))
 check(document.querySelectorAll('#table button').length===1,'hiding a series filters the table')
 await click(document.querySelector('#legend button[aria-pressed=false]'))
 await click(document.querySelector('#table button'))
 check(document.querySelector('#sheet #trend .wave'),'row opens its own daily series')
 await click(document.querySelector('[aria-label="Close details"]'))
 fail=true;await click(document.querySelector('[aria-label="Refresh usage"]'))
 check(document.body.textContent.includes('Showing the last successful refresh.')&&document.querySelector('#metrics'),'refresh error retains last valid summary')
 fail=false;indexing=true;await click(document.querySelector('[aria-label="Refresh usage"]'))
 check(document.body.textContent.includes('Indexing local history')&&document.querySelector('#metrics'),'indexing retains known totals')
 indexing=false;await click(document.querySelector('[aria-label="Refresh usage"]'))
 check(!document.body.textContent.includes('Indexing local history'),'completed indexing clears its pending label')
 check(window.fixturePoolRequests.length===0&&window.fixtureOverviewRequests.length===0,'Usage never requests account limits')
 await act(async()=>root.unmount());
 localStorage.setItem('zyra:usage-page:v1',JSON.stringify({metric:'limits',days:7,harness:'codex',breakdown:'day',chartView:'weekly'}));
 const restored=createRoot(document.getElementById('root'));
 await act(async()=>restored.render(<MemoryRouter initialEntries={['/settings/providers/usage?setting='+createSettingsSectionTargetId('Breakdown')]}><ProvidersSettings view="usage"/></MemoryRouter>));await flush();
 check(document.querySelector('[data-settings-search-target="'+createSettingsSectionTargetId('Breakdown')+'"]'),'usage search retains its Breakdown target');
 check(document.querySelector('.stat.selected').textContent.includes('Model cost'),'legacy Limits preference falls back to cost')
 check(document.querySelector('[aria-label="Usage period"]').value==='7'&&document.querySelector('[aria-label="Usage source: Codex"]'),'legacy preference preserves scope')
 check(document.querySelector('#group [aria-pressed=true]').textContent==='Model'&&document.querySelector('[aria-label="Chart view"]').value==='weekly','removed day preference migrates to model')
 await click(document.querySelector('#toolButton'));await click(document.querySelector('#toolMenu input'));await click(document.querySelector('#toolButton'))
 await select('Usage period','30')
 await select('Chart view','daily')
 await click(find('#group button','Tool'))
 check(document.querySelectorAll('#table button').length===4,'first four tools')
 const top=document.querySelector('#pages').getBoundingClientRect().top
 await click(document.querySelector('[aria-label="Next page"]'))
 check(document.querySelectorAll('#table button').length===2&&Math.abs(document.querySelector('#pages').getBoundingClientRect().top-top)<2,'last two tools, stable pager')
 await click(document.querySelector('[aria-label="Previous page"]'))
 window.fixtureScreenshotReady=true
 console.log('USAGE_UI_READY')
}
run().catch(error=>console.error('USAGE_UI_FAIL',error.stack||String(error)))
`
try {
 const build=await Bun.build({entrypoints:['usage-ui-harness'],target:'browser',loader:{'.svg':'dataurl','.png':'dataurl'},plugins:[{name:'usage-ui-fixture',setup(builder){
  builder.onLoad({filter:/\.(png|svg)$/},async args=>({contents:'export default '+JSON.stringify('data:'+(args.path.endsWith('.svg')?'image/svg+xml':'image/png')+';base64,'+(await readFile(args.path)).toString('base64')),loader:'js'}))
  builder.onResolve({filter:/^usage-ui-harness$/},()=>({path:'harness',namespace:'fixture'}))
  builder.onResolve({filter:/(ProviderConnections|ProviderModelsPage|AccountSettings)$/},()=>({path:'unused',namespace:'fixture'}))
  builder.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='harness'?harness:'export default function UnusedProviderPage(){throw Error("Usage must not mount another provider page")}',loader:'tsx',resolveDir:resolve(import.meta.dir,'..')}))
  builder.onResolve({filter:/^(@\/|@shared\/)/},args=>{const base=args.path.startsWith('@shared/')?resolve(import.meta.dir,'../src/shared',args.path.slice(8)):join(source,args.path.slice(2));return {path:['','.ts','.tsx','.js','/index.ts','/index.tsx'].map(ext=>base+ext).find(path=>existsSync(path)&&statSync(path).isFile())||base}})
 }}]})
 if(!build.success)throw Error(build.logs.map(String).join('\n'))
 const bundled=await build.outputs.find(row=>row.path.endsWith('.js'))!.text();

 await writeFile(join(directory,'test.js'),bundled)
 const css=await postcss([tailwindcss({...config,content:['./src/renderer/src/pages/settings/**/*.{ts,tsx}','./src/renderer/src/components/ui/*.{ts,tsx}']})]).process('@tailwind base;@tailwind utilities;',{from:undefined})
 const pageCss=(await Promise.all(['usage/UsagePage.css','insights/insights.css'].map(name=>readFile(join(source,'pages/settings',name),'utf8')))).join('\n')
 await writeFile(join(directory,'test.html'),`<style>:root{--settings-bg:#0e151a;--settings-text:#d9ddd8;--settings-text-secondary:#a0aaa7;--settings-text-muted:#717e83;--settings-text-faint:#59676d;--settings-divider:#293138;--settings-control:#1d262d;--settings-nav-active:#33404a;--settings-row-hover:#1d262d;--settings-track:#293138;--settings-surface:#172027;--settings-section:#10181e;--settings-border:#293138;--settings-border-strong:#3b464e;--settings-control-hover:#26323a;--surface-floating:#172027;--surface-divider:#293138;--accent-primary:#ffad40;--accent-secondary:#8095d0;--status-success:#6bce96;--status-warning:#ffad40;--status-error:#ec7581;--color-bg:#0e151a;--color-text:#d9ddd8;--color-text-muted:#717e83;--color-text-secondary:#a0aaa7}body{background:var(--settings-bg);color:var(--settings-text);font:13px Arial}${css.css}\n${pageCss}</style><div id="root"></div><script type="module" src="test.js"></script>`)
 await mkdir(output,{recursive:true})
 await writeFile(join(directory,'main.cjs'),`
 const {app,BrowserWindow}=require('electron'),fs=require('node:fs');app.setPath('userData',${JSON.stringify(join(directory,'profile'))});
 app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1180,height:1020,webPreferences:{backgroundThrottling:false}});let capturing=false;win.webContents.on('console-message',async(event,_level,legacy)=>{const message=typeof legacy==='string'?legacy:event.message;console.log(message);if(message.includes('USAGE_UI_FAIL'))app.exit(1);if(message.includes('USAGE_UI_READY')&&!capturing){capturing=true;try{for(const size of [1180,760,390]){win.setContentSize(size,1020);await win.webContents.executeJavaScript('fixtureResize()');console.log(await win.webContents.executeJavaScript('JSON.stringify(fixtureGeometry())'));fs.writeFileSync(${JSON.stringify(output)}+'/usage-'+size+'.png',(await win.webContents.capturePage()).toPNG())}console.log('USAGE_UI_PASS');app.exit(0)}catch(error){console.error(error);app.exit(1)}}});await win.loadFile(${JSON.stringify(join(directory,'test.html'))})});setTimeout(()=>app.exit(1),45000)
 `)
 const electron=createRequire(import.meta.url)('electron') as string
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE
 const child=spawn(electron,[join(directory,'main.cjs')],{env,stdio:'inherit',windowsHide:true})
 const code=await new Promise<number>((accept,reject)=>{child.on('error',reject);child.on('exit',code=>accept(code??1))})
 if(code!==0)throw Error('Usage renderer fixture exited '+code)
}finally{
 if(dirname(resolve(directory))!==resolve(tmpdir())||!basename(directory).startsWith('zyra-usage-ui-'))throw Error('Unexpected fixture path')
 await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100})
}
