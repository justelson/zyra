import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import config from '../tailwind.config.js'
import { SYNTHETIC_VIDEO_BASE64 } from './fixtures/assistant-video-paste-data.mjs'
import { makeTestWav } from './fixtures/attachment-wave'

// Chromium renderer, real composer/portal/CSS, deliberately no native overlay bridge.
// Everything else is synthetic; this never opens the user's browser or saved profile.
const directory = await mkdtemp(join(tmpdir(), 'zyra-browser-composer-'))
const evidence = resolve(import.meta.dir, '../../docs.local/reviews/browser-composer-popover')
const source = (path: string) => JSON.stringify(resolve(import.meta.dir, '../src/renderer/src', path))
const harness = `
import React,{act,useState,useRef} from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router-dom'
import {AssistantComposerView} from ${source('pages/assistant/AssistantComposerView.tsx')}
import {supportsNativeOverlay} from ${source('components/ui/native-overlay-host.ts')}
globalThis.IS_REACT_ACT_ENVIRONMENT=true
window.addEventListener('error',event=>console.error('BROWSER_COMPOSER_PAGEERROR '+(event.error?.stack||event.message)))
window.addEventListener('unhandledrejection',event=>console.error('BROWSER_COMPOSER_PAGEERROR '+(event.reason?.stack||event.reason)))
const check=(value,message)=>{if(!value)throw Error(message)}
const noop=()=>{}
window.devscope={assistant:{listPromptResources:async()=>({success:true,commands:[],skills:[],diagnostics:[]})}}
function Fixture({placement}){
 const [showTraitsDropdown,setShowTraitsDropdown]=useState(false)
 const [selectedEffort,setSelectedEffort]=useState('medium')
 const [selectedModel,setSelectedModel]=useState('openai-codex/gpt-5.4')
 const [selectedRuntimeMode,setSelectedRuntimeMode]=useState('approval-required')
 const [fastModeEnabled,setFastModeEnabled]=useState(false)
 const [modelQuery,setModelQuery]=useState('')
 const [activeModelIndex,setActiveModelIndex]=useState(0)
 const composerRootRef=useRef(null),textareaRef=useRef(null),filePickerRef=useRef(null),mentionListRef=useRef(null),mentionMenuRef=useRef(null),modelDropdownRef=useRef(null),modelListRef=useRef(null),traitsDropdownRef=useRef(null)
 const refs={composerRootRef,textareaRef,filePickerRef,mentionListRef,mentionMenuRef,modelDropdownRef,modelListRef,traitsDropdownRef}
 const [text,setDraft]=useState(''),[recording,setRecording]=useState(false),[contextFiles,setFiles]=useState([])
 const [previewAttachment,setPreviewAttachment]=useState(null)
 window.recordText=t=>act(async()=>{setRecording(true);setDraft(t)})
 window.attachmentExamples=async()=>{
  const art=document.createElement('canvas');art.width=360;art.height=240;const g=art.getContext('2d');
  const sky=g.createLinearGradient(0,0,0,190);sky.addColorStop(0,'#555fa7');sky.addColorStop(.6,'#eb8e8c');sky.addColorStop(1,'#ffd28d');g.fillStyle=sky;g.fillRect(0,0,360,240);
  g.fillStyle='#ffe1ae';g.beginPath();g.arc(228,115,32,0,7);g.fill();
  for(let i=0;i<4;i++){g.fillStyle=['#a35b78','#624572','#383664','#152039'][i];g.beginPath();g.moveTo(0,240);for(let x=0;x<362;x++)g.lineTo(x,135+i*25+19*Math.sin(x/60+i*4)+6*Math.cos(x/26+i*2)+2*Math.sin(x/7));g.lineTo(360,240);g.fill()}
  const photo=art.toDataURL();g.fillStyle='#11141a';g.fillRect(0,0,360,240);g.fillStyle='#3876ed';g.beginPath();g.roundRect(66,85,228,72,15);g.fill();g.fillStyle='#fff';g.font='600 30px Segoe UI';g.fillText('Export',135,130);g.lineWidth=6;g.strokeStyle='#ff9454';g.beginPath();g.ellipse(178,118,145,74,-.08,0,7);g.stroke();
  const quote='Keep the opening shot.'
  const examples=[
    {name:'Opening.mp4',kind:'video',mimeType:'video/mp4',sizeBytes:12582912},
    {name:placement==='center'?'Narration studio recording take 12.wav':'Narration.wav',kind:'file',mimeType:'audio/wav',sizeBytes:96044},
    {name:'Dusk.png',kind:'image',mimeType:'image/png',previewDataUrl:photo,sizeBytes:425984},
    {name:'Brief.pdf',kind:'doc',mimeType:'application/pdf',sizeBytes:248832},
    {name:'Export.png',kind:'image',mimeType:'image/png',previewDataUrl:art.toDataURL(),content:'Zyra Browser annotation:'+String.fromCharCode(10)+JSON.stringify({id:'button',comment:'Move this button',title:'Export panel',elements:[],regions:[{}],strokes:[{}],styleChanges:[]})},
    {name:'Citation',kind:'file',citation:{version:1,sessionId:'preview',messageId:'source',text:quote,start:0,end:quote.length,prefix:'',suffix:'',comment:''}}
  ];await act(async()=>{setFiles(examples.map((file,i)=>({...file,id:'example-'+i,path:new URL(i===1?'Narration.wav':file.name,location.href).href})));setDraft('Can you review these together?')});await new Promise(r=>setTimeout(r,550));
  const items=[...document.querySelectorAll('[data-composer-attachment-layout-id]')];check(items.length===6,'six attachment examples');check(items.every(item=>item.getBoundingClientRect().top===items[0].getBoundingClientRect().top && item.offsetHeight===items[0].offsetHeight),'one row of equal-height cards');
  for(let n=0;n<40&&!document.querySelector('[data-audio-waveform]');n++)await flush()
  const waveform=items[1].querySelector('[data-audio-waveform] path');check(waveform && !items[1].querySelector('.lucide-audio-lines'),'single filled waveform without a duplicate icon');
  const bounds=waveform.getBBox();check(bounds.y<=2.1 && bounds.height>=27.9 && !waveform.isPointInFill(new DOMPoint(1,14)),'measured silence and mirrored peaks');
  const title=Array.from(items[1].querySelectorAll('span')).find(el=>el.textContent===examples[1].name),time=title.nextElementSibling;
  check(time.textContent==='0:03' && time.getBoundingClientRect().right<=items[1].getBoundingClientRect().right && Math.abs(time.getBoundingClientRect().right-title.parentElement.getBoundingClientRect().right)<1,'duration stays at right edge');
  check(title.getBoundingClientRect().right<time.getBoundingClientRect().left && Math.abs(title.getBoundingClientRect().top-time.getBoundingClientRect().top)<4,'title and duration share one row');
  check((title.scrollWidth>title.clientWidth)===(placement==='center') && getComputedStyle(title).textOverflow==='ellipsis','only long titles truncate');
  check(document.querySelector('video')?.videoWidth===64,'original video thumbnail decoded')
 }
 const controller={...refs,placement,contextFiles,text,composerCursor:0,projectRoots:[],queuedMessages:[],removingAttachmentIds:[],inlineMentionTags:[],mentionCandidates:[],projectChoices:[],
  capabilities:{canSend:true,composerAvailable:true,canStop:false,showBusySendActions:false},voiceInput:{isStarting:false,isRecording:recording,isTranscribing:false,isSupported:false,stopBrowserOnInput:noop,durationLabel:'0:05',waveformLevels:Array.from({length:105},(_,i)=>Math.abs(Math.sin(i*31)*Math.sin(i*.4)))},
  submitLabel:'Send',isConnected:true,selectedModel,selectedModelLabel:selectedModel.endsWith('5.4')?'GPT-5.4':'GPT-5.3',selectedEffort,selectedInteractionMode:'default',selectedRuntimeMode,displayedProfile:'fixture',zyraProfile:'concise',EFFORT_OPTIONS:['low','medium','high'],EFFORT_LABELS:{low:'Low',medium:'Medium',high:'High'},
  modelQuery,activeModelIndex,modelsLoading:false,modelsError:null,latestModelId:null,filteredModelOptions:[{id:'openai-codex/gpt-5.4',label:'GPT-5.4'},{id:'openai-codex/gpt-5.3',label:'GPT-5.3'},{id:'opencode-harness/openai/gpt-5.4',label:'GPT-5.4',description:'OpenCode harness route'}].filter(model=>(model.label+' '+model.id).toLowerCase().includes(modelQuery.toLowerCase())),showTraitsDropdown,setShowTraitsDropdown,setSelectedEffort,setSelectedModel,setSelectedRuntimeMode,fastModeEnabled,setFastModeEnabled,effectiveSpeed:fastModeEnabled,selectedModelMetadata:{serviceTiers:selectedModel.endsWith('5.3')?['fast','ultrafast']:['fast']},
  previewAttachment,setPreviewAttachment,removeAttachment:id=>setFiles(old=>old.filter(f=>f.id!==id)),updateAttachment:next=>setFiles(old=>old.map(f=>f.id===next.id?next:f)),setText:noop,setShowMentionMenu:noop,setComposerCursor:noop,setInlineMentionTags:noop,syncScrollAffordance:noop,handlePaste:event=>{const image=event.clipboardData.files[0];if(image)setFiles([{id:'clipboard',name:image.name,path:'/image.png',kind:'image',mimeType:'image/png',previewDataUrl:window.preview}])},handleKeyDown:noop,handleSend:noop,attachFile:noop,setShowModelDropdown:noop,setModelQuery,setActiveModelIndex,onZyraProfileChange:noop}
 return <div className="assistant-conversation-pane" style={{width:'min(760px,calc(100% - 32px))',margin:'280px auto 100px'}}><div className="relative z-40 will-change-transform" data-composer-pane-fixture><AssistantComposerView controller={controller}/></div><output id="choices">{selectedEffort+'|'+selectedModel+'|'+selectedRuntimeMode}</output><button id="outside">Outside fixture action</button></div>
}
const root=createRoot(document.getElementById('root'))
const flush=async()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,60))})
const click=async node=>{check(node,'click target exists');await act(async()=>node.click());await flush()}
const settle=async()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,240))})
const button=text=>[...document.querySelectorAll('button')].find(node=>node.textContent.trim()===text)
const trigger=()=>{
 const node=document.querySelector('button[aria-haspopup="dialog"]:has(.assistant-composer-footer-model-summary)')
 check(node,'model and effort trigger exists')
 const label=node.querySelector('.assistant-composer-footer-model-label').textContent.trim()
 check(label&&node.title.includes(label)&&node.getAttribute('aria-label')===node.title,'trigger describes the selected model at either width')
 return node
}
function unobscured(node,label){
 check(node,label+' exists');const r=node.getBoundingClientRect()
 check(r.width>0&&r.height>0,label+' has layout')
 check(r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1,label+' stays within viewport '+JSON.stringify(r.toJSON()))
 for(const y of [r.top+2,r.top+r.height/2,r.bottom-2]){
  const hit=document.elementFromPoint(r.left+r.width/2,y)
  check(node===hit||node.contains(hit),label+' is fully hit-testable at y='+y+'; hit '+hit?.outerHTML.slice(0,220))
 }
 return r
}
window.fixtureMount=async placement=>{window.fixturePlacement=placement;await act(async()=>root.render(<MemoryRouter><Fixture key={placement} placement={placement}/></MemoryRouter>));await flush();check(!supportsNativeOverlay(),'ordinary browser fallback is active')}
window.inspectAttachments=async()=>{
 const shelf=document.querySelector('[data-attachment-shelf="row"]');const items=[...shelf.querySelectorAll('article')];
 check(shelf.scrollWidth>shelf.clientWidth,'narrow overflow stays inside shelf');shelf.dispatchEvent(new WheelEvent('wheel',{deltaY:300,bubbles:true,cancelable:true}));check(shelf.scrollLeft>0,'wheel scrolls horizontally');
 for(const [index,selector] of ['video[controls]','audio[controls]','img','iframe','img','blockquote'].entries()){
  const opener=items[index].querySelector('button');opener.scrollIntoView({block:'nearest',inline:'nearest'});await click(opener);
  const dialog=document.querySelector('[role=dialog]');check(dialog?.querySelector(selector),'preview opens '+index);
  if(index<2)check(dialog.querySelector(selector).paused,'no autoplay');
  if(index===4)check(dialog.textContent.includes('Move this button'),'annotation comment visible');
  if(index===5)check(dialog.querySelector('textarea') && dialog.querySelector('a'),'citation editor and source preserved');
  await click(dialog.querySelector('[title="Close preview"]'));
 }
 await click(items[5].querySelector('button[aria-label^="Remove"]'));check(shelf.querySelectorAll('article').length===5,'remove only one card');
}
window.checkRecording=async()=>{
 await window.recordText('Please keep recording');await flush()
 const editor=document.querySelector('[data-composer-text-input]')
 const button=()=>document.querySelector('[aria-label="Hide live transcript"],[aria-label="Show live transcript"]')
 check(button() && editor.isContentEditable,'recording has an editable transcript and waveform')
 await click(button());check(button().getAttribute('aria-expanded')==='false' && editor.closest('[inert]'),'hide transcript')
 const canvas=document.createElement('canvas');canvas.width=100;canvas.height=80;const ctx=canvas.getContext('2d');ctx.fillStyle='#245382';ctx.fillRect(0,0,100,80);ctx.fillStyle='#fbd081';ctx.beginPath();ctx.arc(54,38,20,0,7);ctx.fill();window.preview=canvas.toDataURL()
 const data=new DataTransfer();data.items.add(new File([await (await fetch(window.preview)).blob()],'image.png',{type:'image/png'}))
 await act(async()=>button().dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:data})))
 await window.recordText('Please keep recording while I paste this picture');await click(button());await new Promise(r=>setTimeout(r,420))
 check(editor.textContent.endsWith('this picture') && !editor.closest('[inert]'),'hidden speech retained')
 check(document.querySelector('[data-composer-pane-fixture] img'),'pasted image visible')
 await window.recordText(editor.textContent+' into the message.')
 check(editor.getAnimations({subtree:true}).length>0,'new words animate')
 await new Promise(r=>setTimeout(r,225))
}
window.fixtureMotion=async()=>{
 await click(trigger())
 const shell=document.querySelector('[data-composer-controls-motion]')
 check(shell,'composer controls have an animated presence wrapper')
 const entrance=shell.getAnimations().find(animation=>animation.transitionProperty==='opacity')
 check(entrance&&entrance.effect.getComputedTiming().duration===180,'opening starts a bounded fade')
 entrance.currentTime=90
 check(Number(getComputedStyle(shell).opacity)>0&&Number(getComputedStyle(shell).opacity)<1,'opening paints an intermediate opacity')
 entrance.finish();await settle()
 const panel=document.querySelector('[data-model-controls-panel]'),switcher=panel.querySelector('[data-question-transition]')
 const effortHeight=panel.getBoundingClientRect().height
 await click(document.querySelector('[aria-label="Choose model"]'))
 const expand=switcher.getAnimations().find(animation=>animation.transitionProperty==='height')
 check(expand,'model chooser animates its intrinsic height')
 expand.currentTime=110
 const growingHeight=panel.getBoundingClientRect().height
 expand.finish();await settle()
 const modelHeight=panel.getBoundingClientRect().height
 check(growingHeight>effortHeight&&growingHeight<modelHeight,'model chooser grows through intermediate heights')
 await click(document.querySelector('[aria-label="Back to effort"]'))
 const shrink=switcher.getAnimations().find(animation=>animation.transitionProperty==='height')
 check(shrink,'returning to effort animates height too')
 shrink.currentTime=110
 const shrinkingHeight=panel.getBoundingClientRect().height
 shrink.finish();await settle()
 check(shrinkingHeight>effortHeight&&shrinkingHeight<modelHeight,'effort card shrinks through intermediate heights')
 await act(async()=>trigger().click())
 check(document.querySelector('[data-composer-controls-motion]')===shell,'closing retains the same popup for its exit')
 check(shell.inert&&shell.getAttribute('aria-hidden')==='true','closing popup immediately stops accepting input and focus')
 await flush()
 const exit=shell.getAnimations().find(animation=>animation.transitionProperty==='opacity')
 check(exit,'closing animates opacity instead of unmounting abruptly')
 exit.currentTime=90
 check(Number(getComputedStyle(shell).opacity)>0&&Number(getComputedStyle(shell).opacity)<1,'closing paints an intermediate opacity')
 await click(trigger())
 // Let React commit frame-driven state before sampling the compositor. A single
 // timed act batches those updates until its callback has already returned.
 const deadline=performance.now()+1500
 while(shell.isConnected&&performance.now()<deadline&&(shell.inert||Number(getComputedStyle(shell).opacity)!==1))await flush()
 check(document.querySelectorAll('[data-composer-controls-motion]').length===1&&shell.isConnected&&!shell.inert&&Number(getComputedStyle(shell).opacity)===1,'rapid close/reopen reverses without duplicate or stale unmount: connected='+shell.isConnected+', inert='+shell.inert+', opacity='+getComputedStyle(shell).opacity)
 await click(trigger());await settle()
 check(!document.querySelector('[data-composer-controls-motion]'),'exit finally releases the popup and portal')
}
window.fixtureOpen=async()=>{await click(trigger());await settle();window.fixtureCheck()}
window.fixtureCheck=()=>{
 const slider=document.querySelector('[aria-label="Reasoning effort"]')
 unobscured(slider,'reasoning slider');const model=unobscured(document.querySelector('[aria-label="Choose model"]'),'model name in effort card')
 check(document.querySelector('[data-model-chooser]').hidden,'only the effort card is visible initially')
 check(!document.querySelector('[data-effort-card]').textContent.includes('Faster'),'no simultaneous routing/settings rows')
 const popup=slider.closest('[data-native-overlay-content]')
 check(popup&&popup.parentElement===document.body,'fallback popup portals to body outside composer clipping')
 check(!popup.closest('[data-assistant-composer-frame]'),'popup escapes composer frame')
 const anchor=trigger().getBoundingClientRect(),panel=slider.closest('[data-model-controls-panel]').getBoundingClientRect()
 check(panel.width===256&&panel.height<=116,'effort card stays reference-sized: '+JSON.stringify(panel.toJSON()))
 check(window.fixturePlacement==='center'?Math.abs(panel.top-anchor.top-36)<2:Math.abs(panel.bottom-anchor.top+8)<2,'popup follows real trigger geometry through scroll/resize')
 return {viewport:innerWidth,model:model.toJSON(),anchor:anchor.toJSON(),panel:panel.toJSON()}
}
window.fixtureInteractions=async()=>{
 const attach=document.querySelector('[aria-label="Attach files"]').getBoundingClientRect(),accessButton=document.querySelector('[aria-label="Supervised permission mode"]').getBoundingClientRect()
 check(attach.right<=accessButton.left && accessButton.left-attach.right<24 && Math.abs((attach.top+attach.bottom-accessButton.top-accessButton.bottom)/2)<2,'Attach aligns beside the permission control')
 const slider=document.querySelector('[aria-label="Reasoning effort"]')
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,'2');slider.dispatchEvent(new Event('input',{bubbles:true}));slider.dispatchEvent(new Event('change',{bubbles:true}))});await flush()
 check(document.getElementById('choices').textContent.startsWith('high|'),'reasoning selection updates synthetic state')
 const fast=document.querySelector('button[aria-label^="Response speed"]'),fastIcon=fast.querySelector('svg')
 check(fastIcon.getAttribute('fill')==='transparent','Fast is an outline when off')
 getComputedStyle(fastIcon).fill
 await click(fast)
 check(fast.getAttribute('aria-label').startsWith('Response speed: Fast.')&&fastIcon.getAttribute('fill')==='currentColor','Fast is filled when on')
 const fillTransition=fastIcon.getAnimations().find(animation=>animation.transitionProperty==='fill')
 check(fillTransition&&fillTransition.effect.getComputedTiming().duration===200,'Fast starts a bounded fill transition')
 fillTransition.currentTime=100
 const midFill=getComputedStyle(fastIcon).fill
 check(midFill!=='rgba(0, 0, 0, 0)'&&midFill!==getComputedStyle(fastIcon).color,'Fast fill interpolates between states')
 fillTransition.finish()
 check(getComputedStyle(fastIcon).fill===getComputedStyle(fastIcon).color,'Fast settles to a solid filled icon')
 await click(fast)
 check(fast.getAttribute('aria-label').startsWith('Response speed: Standard.')&&fastIcon.getAttribute('fill')==='transparent','Fast returns to an outline when off')
 check(fastIcon.getAnimations().some(animation=>animation.transitionProperty==='fill'),'Fast animates back as well as on')
 const effortBounds=document.querySelector('[data-model-controls-panel]').getBoundingClientRect()
 await click(document.querySelector('[aria-label="Choose model"]'))
 const chooser=document.querySelector('[data-model-chooser]'),modelBounds=chooser.closest('[data-model-controls-panel]').getBoundingClientRect()
 check(document.querySelector('[data-effort-card]').hidden&&!chooser.hidden,'model selection replaces the effort card')
 check(modelBounds.width===304&&Math.abs(modelBounds.right-effortBounds.right)<1,'model chooser expands left from the same right anchor: '+JSON.stringify({effortBounds,modelBounds}))
 const provider=[...chooser.querySelectorAll('button[role="tab"]')].find(node=>node.textContent.includes('OpenCode'))
 check(provider?.getAttribute('aria-selected')==='false','OpenCode is an alternate provider tab')
 await click(provider)
 check(provider.getAttribute('aria-selected')==='true','provider tab activates the matching model list')
 await click(chooser.querySelector('button[data-model-index]'))
 check(document.getElementById('choices').textContent.includes('opencode-harness/'),'choosing an identical model preserves its OpenCode route')
 check(!document.querySelector('button[aria-label^="Response speed"]'),'fast mode is absent for unsupported routes')
 await click(document.querySelector('[aria-label="Choose model"]'))
 await click(document.querySelector('[aria-label="Search models"]'))
 const search=document.querySelector('input[aria-label="Search models"]')
 check(document.activeElement===search,'search is focused only when requested')
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(search,'gpt-5.3');search.dispatchEvent(new Event('input',{bubbles:true}))});await flush()
 const model=[...document.querySelectorAll('button[data-model-index]')].find(node=>node.textContent.includes('GPT-5.3'))
 unobscured(model,'searched model choice');await click(model)
 const speedButton=document.querySelector('button[aria-label^="Response speed"]')
 check(speedButton&&!document.querySelector('select[aria-label="Response speed"]'),'eligible speed control is a single button')
 for(const [index,[current,next,bolts]] of [['Standard','Fast',1],['Fast','Ultra Fast',1],['Ultra Fast','Standard',2],['Standard','Fast',1]].entries()){
   check(speedButton.getAttribute('aria-label')==='Response speed: '+current+'. Switch to '+next+'.','announces current and next speeds')
   const icons=speedButton.querySelectorAll('svg')
   check(icons.length===bolts&&!speedButton.textContent.trim(),'speed is represented by bolts alone')
   if(bolts===2){
     const [rear,front]=[...icons].map(icon=>icon.getBoundingClientRect())
     check(rear.top<front.top&&rear.bottom>front.top&&rear.left>front.left&&rear.left<front.right,'Ultra Fast bolts are offset and overlap')
   }
   if(current==='Standard')check(icons[0].getAttribute('fill')==='transparent','standard returns to an outline')
   if(index<3)await click(speedButton)
 }
 check(document.getElementById('choices').textContent.includes('openai-codex/gpt-5.3'),'model selection updates synthetic state with its exact connection')
 check(document.querySelector('[data-model-chooser]').hidden&&!document.querySelector('[data-effort-card]').hidden,'selection returns to effort without extra panels')
 await click(document.querySelector('[aria-label="Choose model"]'))
 await act(async()=>document.querySelector('[aria-label="Back to effort"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));await flush()
 check(document.querySelector('[data-model-chooser]').hidden,'Escape returns to effort before dismissing controls')
 await click(trigger());await settle();check(!document.querySelector('[aria-label="Reasoning effort"]'),'trigger releases model/reasoning menu after exit')
 await click(document.querySelector('[aria-label="Supervised permission mode"]'))
 const menu=document.querySelector('[aria-label="Permission mode"]');unobscured(menu.querySelector('[role="menuitemradio"]'),'permission choice')
 await click([...menu.querySelectorAll('button')].find(node=>node.textContent.includes('Auto review')))
 check(document.getElementById('choices').textContent.endsWith('auto-review')&&!document.querySelector('[aria-label="Permission mode"]'),'permission selection closes menu')
 const access=document.querySelector('[aria-label="Auto review permission mode"]')
 await click(access);await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));await flush()
 check(!document.querySelector('[aria-label="Permission mode"]'),'Escape closes permission menu')
 await click(access);await act(async()=>document.getElementById('outside').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})));await flush()
 check(!document.querySelector('[aria-label="Permission mode"]'),'outside pointer closes permission menu')
}
window.fixtureReducedMotion=async()=>{
 await click(trigger())
 const fast=document.querySelector('button[aria-label^="Response speed"]'),icon=fast.querySelector('svg')
 check(getComputedStyle(document.querySelector('[data-composer-controls-motion]')).transitionProperty==='none','reduced motion disables popup movement')
 check(getComputedStyle(document.querySelector('[data-question-transition]')).transitionProperty==='none','reduced motion disables panel size animation')
 check(getComputedStyle(fast).transitionProperty==='none'&&getComputedStyle(icon).transitionProperty==='none','reduced motion disables Fast transitions')
 await click(fast)
 check(getComputedStyle(icon).fill===getComputedStyle(icon).color&&icon.getAnimations().length===0,'reduced motion still shows the filled Fast state immediately')
 await click(fast);await click(trigger())
}
console.log('BROWSER_COMPOSER_READY')
`
try {
    console.log('Browser composer fixture: bundling')
    const build = await Bun.build({ entrypoints: ['browser-composer-harness'], target: 'browser', plugins: [{ name: 'browser-composer-fixture', setup(builder) {
        builder.onResolve({ filter: /^browser-composer-harness$/ }, () => ({ path: 'harness', namespace: 'fixture' }))
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: harness, loader: 'tsx', resolveDir: resolve(import.meta.dir, '..') }))
        builder.onLoad({ filter: /\.(svg|png)$/ }, async args => ({ contents: `export default ${JSON.stringify(`data:${args.path.endsWith('.svg') ? 'image/svg+xml' : 'image/png'};base64,${(await readFile(args.path)).toString('base64')}`)}`, loader: 'js' }))
        builder.onResolve({ filter: /^@\/lib\/settings$/ }, () => ({ path: 'settings', namespace: 'mock' }))
        builder.onResolve({ filter: /^@\/lib\/product-analytics$/ }, () => ({ path: 'analytics', namespace: 'mock' }))
        builder.onResolve({ filter: /^@\/components\/ui\/file-preview\/SyntaxPreview$/ }, () => ({ path: 'syntax', namespace: 'mock' }))
        builder.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: args.path === 'settings' ? 'export const useSettings=()=>({settings:{theme:"dark",appearanceResolvedMode:"dark",assistantTranscriptionEngine:"codex",assistantChatGptVoiceEnabled:true,assistantTranscriptionEnabled:true,accentColor:{primary:"#4385ff"}},updateSettings:()=>{}});export const getThemeAppearance=()=>"dark";' : args.path === 'syntax' ? 'export default ()=>null;' : 'export const captureProductEvent=()=>{};', loader: 'tsx' }))
    } }] })
    if (!build.success) throw new Error(build.logs.join('\n'))
    await writeFile(join(directory, 'Opening.mp4'), Buffer.from(SYNTHETIC_VIDEO_BASE64, 'base64'))
    await writeFile(join(directory, 'Narration.wav'), makeTestWav())
    await writeFile(join(directory, 'harness.js'), await build.outputs[0].text())
    console.log('Browser composer fixture: rendering CSS')
    const appCss = postcss.parse(await readFile(resolve(import.meta.dir, '../src/renderer/src/index.css'), 'utf8'))
    appCss.walkAtRules('import', rule => { rule.remove() })
    const styles = await postcss([tailwindcss({ ...config, content: ['./src/renderer/src/pages/assistant/{RouteMark,AssistantModelPicker,ComposerControlsTransition}.tsx', './src/renderer/src/pages/assistant/Assistant{BrowserAnnotationCard,CitationChip,ContextAttachment}.tsx', './src/renderer/src/pages/assistant/AssistantVoiceRecorderBar.tsx', './src/renderer/src/pages/assistant/ComposerTextInput.tsx', './src/renderer/src/pages/assistant/AssistantComposer*.tsx', './src/renderer/src/pages/assistant/AssistantQuestionTransition.tsx', './src/renderer/src/pages/assistant/AssistantAttachment*.tsx', './src/renderer/src/components/ui/*.{ts,tsx}'] })]).process(appCss.toString(), { from: undefined })
    const tokens = await readFile(resolve(import.meta.dir, '../src/renderer/src/styles/theme-tokens.css'), 'utf8')
    await writeFile(join(directory, 'test.css'), tokens + '\n' + styles.css)
    await writeFile(join(directory, 'test.html'), '<link rel="stylesheet" href="test.css"><style>body{background:var(--color-bg);color:var(--color-text);font-family:system-ui;min-height:1200px} :root{--accent-primary:#4385ff}</style><div id="root"></div><script type="module" src="harness.js"></script>')
    await mkdir(evidence, { recursive: true })
    await writeFile(join(directory, 'main.cjs'), `
const {app,BrowserWindow}=require('electron'),fs=require('node:fs');
app.setPath('userData',${JSON.stringify(join(directory, 'profile'))});
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:1100,height:900,webPreferences:{backgroundThrottling:false,offscreen:true}});
 win.webContents.on('paint',()=>{});win.webContents.setFrameRate(60);
 let running=false;win.webContents.on('console-message',async event=>{
  console.log(event.message);
  if(!event.message.includes('BROWSER_COMPOSER_READY')||running)return;running=true;
  const run=code=>win.webContents.executeJavaScript(code);
  try{
   fs.writeFileSync(${JSON.stringify(join(directory,'Brief.pdf'))},await win.webContents.printToPDF({printBackground:true}));
   for(const placement of ['bottom','center']){
    await run('fixtureMount('+JSON.stringify(placement)+')');await run('attachmentExamples()');
    const region=await run('(()=>{const r=document.querySelector("[data-composer-pane-fixture]").getBoundingClientRect();const top=Math.floor(Math.min(r.top,...Array.from(document.querySelectorAll("[data-composer-attachment-layout-id]"),item=>item.getBoundingClientRect().top)))-10;return {x:Math.floor(r.left)-12,y:top,width:Math.ceil(r.width)+24,height:Math.ceil(r.bottom)-top}})()');
    fs.writeFileSync(${JSON.stringify(evidence)}+'/attachments-'+placement+'.png',(await win.webContents.capturePage(region,{stayHidden:true,stayAwake:true})).toPNG());
   }
   win.setContentSize(390,900);await run('new Promise(r=>setTimeout(r,240))');
   fs.writeFileSync(${JSON.stringify(evidence)}+'/attachments-narrow.png',(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
   await run('inspectAttachments()');win.setContentSize(1100,900);await run('scrollTo(0,0);new Promise(r=>setTimeout(r,200))');
   for(const placement of ['bottom','center']){
    await run('fixtureMount('+JSON.stringify(placement)+')');await run('fixtureMotion()');await run('fixtureOpen()');
    console.log(placement+' '+await run('JSON.stringify(fixtureCheck())'));
    fs.writeFileSync(${JSON.stringify(evidence)}+'/'+placement+'-wide.png',(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
    const before=await run('fixtureCheck().anchor.top');await run('scrollTo(0,70);new Promise(r=>setTimeout(r,120))');
    const after=await run('fixtureCheck().anchor.top');if(Math.abs(before-after-70)>1)throw Error('scroll fixture did not move actual anchor');
    console.log('scroll '+await run('JSON.stringify(fixtureCheck())'));
    win.setContentSize(390,900);await run('new Promise(r=>setTimeout(r,180))');
    console.log('narrow '+await run('JSON.stringify(fixtureCheck())'));
    fs.writeFileSync(${JSON.stringify(evidence)}+'/'+placement+'-narrow.png',(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
    await run('fixtureInteractions()');win.setContentSize(1100,900);await run('scrollTo(0,0);new Promise(r=>setTimeout(r,120))');
   }
   for(const width of [1100,390]){
    win.setContentSize(width,900);await run('fixtureMount('+JSON.stringify(width===1100?'bottom':'center')+')');await run('checkRecording()');
    fs.writeFileSync(${JSON.stringify(evidence)}+'/recording-'+width+'.png',(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
   }
   await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
   await run('fixtureMount("bottom")');await run('fixtureReducedMotion()');win.webContents.debugger.detach();
   console.log('BROWSER_COMPOSER_POPOVER_PASS');app.exit(0);
  }catch(error){
   console.error('BROWSER_COMPOSER_POPOVER_FAIL '+error.stack);
   try{fs.writeFileSync(${JSON.stringify(evidence)}+'/failure.png',(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG())}catch(captureError){console.error('Failure capture unavailable: '+captureError.message)}finally{app.exit(1)}
  }
 });await win.loadURL('about:blank');win.webContents.debugger.attach('1.3');
 await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
 await win.loadFile(${JSON.stringify(join(directory, 'test.html'))});
});setTimeout(()=>{console.error('Browser composer fixture timed out');app.exit(1)},45000);
`)
    console.log('Browser composer fixture: launching isolated renderer')
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    const electron = createRequire(import.meta.url)('electron') as string
    const args = [...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : []), join(directory, 'main.cjs')]
    const virtualDisplay = process.platform === 'linux' && process.env.CI && !process.env.DISPLAY
    const child = spawn(virtualDisplay ? 'xvfb-run' : electron, virtualDisplay ? ['--auto-servernum', electron, ...args] : args, { env, stdio: 'inherit', windowsHide: true })
    const code = await new Promise<number>((accept, reject) => { child.once('error', reject); child.once('exit', code => accept(code ?? 1)) })
    if (code !== 0) throw new Error(`Browser composer fixture exited ${code}`)
} finally {
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('zyra-browser-composer-')) throw new Error('Unexpected fixture cleanup path')
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
