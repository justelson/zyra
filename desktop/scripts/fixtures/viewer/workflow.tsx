import {useRef} from 'react'
import {createRoot} from 'react-dom/client'
import FilePreviewModal, {useFilePreview} from '@/components/ui/FilePreviewModal'
import {PreviewFileIconGrid} from '@/components/ui/file-preview/PreviewFileIconGrid'
import {subscribeCodeContext} from '@/pages/assistant/assistant-code-context'
import {subscribeAssistantComposerFocus} from '@/pages/assistant/assistant-composer-focus'
import './workflow.css'

const entries = ['Readme.md','Notes.md'].map(name=>({name,path:`/sample/${name}`,type:'file' as const,isHidden:false}))
if (new URLSearchParams(location.search).has('office')) {
    for (const ext of ['docx','xlsx','pptx']) entries.push({name:'sample.'+ext,path:'/sample/sample.'+ext,type:'file',isHidden:false})
}
const read = async (path:string) => {
    if(!entries.some(n=>n.path===path)) throw Error('Unexpected read')
    const content=`# ${path.endsWith('Notes.md')?'Field notes':'Project overview'}\n\nKeep the **original** photographs in the assets folder.\n\n## Delivery\n\nCheck the mobile layout before publishing.\n\n## References\n\nUse the full resolution files for print.\n\n[Field notes](./Notes.md#L3) and [Documentation](https://example.org/docs)\n\n\`./Notes.md\` · \`@milkdown/kit\` · src/main.ts\n\n[Sample frame](./frame.png)\n\n[Audio sample](./take.wav)\n\n[Movie](./take.mp4)\n\n- Distinguish:\n  1. Implemented and verified.\n  2. Technically supported but unfinished.\n  3. Blocked by a demonstrated external limitation.\n  Never describe category 2 as category 3.`
    return {success:true,content,size:content.length,modifiedAt:1,truncated:false}
}
let saved=''
Object.assign(window,{devscope:{getPathInfo:async(path:string)=>({success:true,path,exists:entries.some(n=>n.path===path),type:'file'}),writeTextFile:async(_path:string, value:string)=>{saved=value;return {success:true,modifiedAt:2}},readFileContent:read,readTextFileFull:read,getFileTree:async()=>({success:true,tree:entries}),getWorkingDiff:async()=>({success:true,diff:''})}})
const received:string[]=[]
subscribeCodeContext('fixture',file=>received.push(file.path))
subscribeAssistantComposerFocus(()=>{q('#draft')?.focus();return true},'fixture')
let api: ReturnType<typeof useFilePreview>
function Fixture(){
    const anchor=useRef<HTMLElement>(null)
    const p=useFilePreview()
    api=p
    return <><textarea aria-label="Draft" id="draft" defaultValue="Existing draft"/><section id="files" ref={anchor}>
        <PreviewFileIconGrid nodes={entries} onOpenFile={node=>void p.openPreview(node,'md')} onOpenDirectory={()=>{}} getNodeActions={()=>[]}/>
        {p.previewFile && <FilePreviewModal file={p.previewFile} content={p.previewContent} loading={p.loadingPreview} truncated={p.previewTruncated}
            projectPath="/sample" askSessionId="fixture" workspaceAnchor={anchor} chromeContext="workspace" onClose={p.closePreview}
            previewTabs={p.previewTabs} activePreviewTabId={p.activePreviewTabId} onSelectPreviewTab={p.setActivePreviewTab} onClosePreviewTab={p.closePreviewTab}
            onOpenLinkedPreview={p.openPreview} onOpenLinkedPreviewInNewTab={p.openPreviewInNewTab}/>}
    </section></>
}
const q=(s:string)=>document.querySelector<HTMLElement>(s)
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
const check=(condition:unknown,message:string)=>{if(!condition)throw Error(message);console.log('VIEWER '+message)}
async function until(fn:()=>unknown,label:string){
    const start=performance.now()
    while(!fn()){
        if(performance.now()-start>12000)throw Error(`Timed out: ${label}. Rendered: ${document.body.innerText.slice(0,180)}`)
        await sleep(25)
    }
    console.log('VIEWER '+label+' '+Math.round(performance.now()-start)+'ms')
}
async function click(label:string){
    const find=()=>q(`button[aria-label="${label}"],button[title="${label}"]`)
    await until(find,label)
    const node=find()!
    await until(()=>{
        const r=node.getBoundingClientRect()
        return r.width&&node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
    },'hit target '+label).catch(()=>{
        const r=node.getBoundingClientRect()
        throw Error(`Covered ${label}: ${JSON.stringify(r)} by ${document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.outerHTML.slice(0,170)}, aside: ${JSON.stringify(q('aside')?.getBoundingClientRect())}`)
    })
    node.focus();node.click();await sleep(65)
}
function key(value:string){document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true}))}
function checkCanvas(node:HTMLElement, label:string){
    let painted=node
    while(painted.parentElement && getComputedStyle(painted).backgroundColor==='rgba(0, 0, 0, 0)') painted=painted.parentElement
    const color=getComputedStyle(painted).backgroundColor
    check(color===getComputedStyle(document.body).backgroundColor,`${label} matches conversation canvas (${color})`)
}
let card:HTMLElement, heading:HTMLElement
createRoot(q('#root')!).render(<Fixture/>)
let cleanupTrees: (()=>void) | undefined
Object.assign(window,{viewerTest:{
    async office(samples: Record<string,string>){
        await until(()=>api,'viewer ready')
        Object.assign(window.devscope, {readBinaryFile: async (path:string) => {
            const data = Uint8Array.from(atob(samples[path.split('.').pop()!]!), c=>c.charCodeAt(0)).buffer
            return {success:true, data, size:data.byteLength, modifiedAt:1}
        }})
    },
    async peekOffice(ext:string) {
        const card = q('[data-explorer-path="/sample/sample.'+ext+'"]')!
        card.focus();card.click();key(' ')
        await until(()=>q('dialog canvas') && !q('dialog [role="status"]'), 'Quick Look '+ext)
        check(!q('.viewer-frame') && !q('dialog .office-controls'),'Quick Look is read-only and separate from the full viewer')
        key('Escape')
        await until(()=>!q('dialog'), 'close Quick Look '+ext)
    },
    async warmOffice(ext:'docx'|'xlsx'|'pptx') {
        await (await import('@/components/ui/file-preview/officeWarmup')).warmOfficeRenderer(ext)
    },
    openOffice(ext:string){
        const name=`Quarterly forecast.${ext}`
        void api.openPreview({name,path:`/sample/${name}`},ext)
    },
    async closeOffice(){api.closePreview();await until(()=>!q('.viewer-frame'),'close Office')},
    async trees(){ cleanupTrees=await (await import('./trees')).trees() },
    cleanupTrees(){ cleanupTrees?.() },
    async peek(){
        await until(()=>q('[data-explorer-path]'),'cards ready')
        card=q('[data-explorer-path]')!;card.focus();card.click();key(' ')
        await until(()=>q('dialog pre')?.innerText.includes('Project overview'),'Quick Look')
        key('ArrowRight');await until(()=>q('dialog pre')?.innerText.includes('Field notes'),'next file')
        key('Escape');await until(()=>!q('dialog')&&document.activeElement===card,'focus restored to selected card')
        key(' ');await until(()=>q('dialog pre'),'reopen Quick Look')
    },
    async dock(){
        let intermediate=false
        const observer=new MutationObserver(()=>{if(q('[data-viewer-docked] h1:not(.ProseMirror h1)')) intermediate=true})
        observer.observe(document.body,{childList:true,subtree:true})
        key('Enter');await until(()=>q('[data-viewer-docked] .ProseMirror h1'),'Markdown docked')
        observer.disconnect();check(!intermediate,'first document is already editable')
        heading=q('[data-viewer-docked] h1')!
        check(heading.innerText.includes('Project overview'),'correct document')
        checkCanvas(heading,'Markdown')
        const softBreak = q('.ProseMirror ol li:last-child [data-is-inline="true"]')!
        const textTop = (node: Node) => { const r = document.createRange(); r.selectNodeContents(node); return r.getBoundingClientRect().top }
        check(softBreak?.nextSibling?.textContent?.startsWith('Never describe') && textTop(softBreak.nextSibling) > textTop(softBreak.previousSibling!), 'Markdown shows list continuation on a separate line')
        check(q('.ProseMirror a.markdown-inline-file-tag[href="./Notes.md#L3"]'),'editor renders linked file pills')
        check(q('.ProseMirror code[data-devscope-file-reference="./Notes.md"]') && q('.ProseMirror code[data-devscope-file-reference="src/main.ts"]'),'inline code and bare paths use the same file policy')
        check(q('.ProseMirror [data-markdown-package-link="@milkdown/kit"]'),'package pill')
        await until(()=>q('.ProseMirror a[href="https://example.org/docs"] .markdown-inline-site-icon'),'web link icon')
        await until(()=>q('.ProseMirror .markdown-audio-frame') && q('.ProseMirror .markdown-video-frame') && q('.ProseMirror [data-markdown-image-target="./frame.png"]'),'inline media previews')
        check(q('[data-viewer-docked]')!.getBoundingClientRect().left===q('#files')!.getBoundingClientRect().left,'anchored alongside draft')
        check(document.elementFromPoint(60,720)===q('#draft'),'adjacent chat accepts pointer input')
        check(!card.matches(':focus')&&card.closest('[inert]'),'background grid cannot intercept keys')
        await click('Show file navigator');await until(()=>q('[aria-label="Pin current file"]'),'file navigator')
        await sleep(250);await click('Pin current file');await until(()=>q('[aria-label="Unpin current file"]'),'pin')
        const footer=q('[data-viewer-navigator-footer]')!
        check(Math.abs(footer.getBoundingClientRect().bottom-q('.viewer-navigator')!.getBoundingClientRect().bottom)<3,'navigator footer at bottom')
        await click('Outline');await until(()=>q('[aria-label="Document outline"] [data-viewer-navigator-footer]'),'shared outline footer')
        check(document.querySelectorAll('[data-viewer-navigator-footer]').length===1,'one footer')
        await click('Files');await click('Hide file navigator');await sleep(260)
    },
    async focus(){
        const toggle=q('[aria-label="Enter focus mode"]')!, x=toggle.getBoundingClientRect().x
        await click('Enter focus mode');await until(()=>q('[data-preview-expanded=true]'),'focus mode')
        check(toggle===q('[aria-label="Exit focus mode"]'),'same focus button DOM')
        await sleep(300); check(Math.abs(toggle.getBoundingClientRect().x-x)<2,'focus button stays anchored')
        check(heading.isConnected,'focus preserves document DOM');await sleep(400)
        checkCanvas(heading,'Focus mode')
        const sidebar = q('.viewer-navigator')!
        await until(()=>q('[aria-label="Hide file navigator"]') && sidebar.getBoundingClientRect().width > 100 && q('.viewer-frame')!.getBoundingClientRect().left===0,'focus opens navigator')
        check(heading.getBoundingClientRect().width <= 900,'wide Markdown retains readable line length')
    },
    async exitFocus(){
        key('Escape');await until(()=>q('[data-viewer-docked]'),'Escape docks')
        check(heading.isConnected,'return preserves document DOM')
        check(q('[aria-label="Show file navigator"]'),'return restores collapsed dock')
    },
    async edit(){
        await until(()=>q('p strong')?.isContentEditable,'formatted Markdown ready')
        const doc = q('.milkdown .ProseMirror')!
        check(doc?.isContentEditable && doc.contains(heading) && !doc.querySelector('[contenteditable=true]'), 'one continuous Markdown editing surface')
        doc.focus()
        const multi = document.createRange(), current=document.getSelection()!
        multi.setStart(heading.firstChild!,0);multi.setEnd(q('p strong')!.firstChild!,8)
        current.removeAllRanges();current.addRange(multi);await sleep(120)
        check(current.toString().includes('Project overview') && current.toString().includes('Keep the original'),'selection spans heading and paragraph')
        await until(()=>q('[aria-label="Italic"]'),'selection formatting toolbar')
        q('[aria-label="Italic"]')!.click()
        await until(()=>doc.querySelector('h1 em') && doc.querySelector('p em'),'formatting spans heading and paragraph')
        doc.dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',ctrlKey:true,bubbles:true,cancelable:true}))
        await until(()=>!q('[aria-label="Save changes"]') && !doc.querySelector('h1 em'),'undo formatting')
        const replace = document.createRange()
        replace.setStart(doc.querySelector('h1')!.firstChild!,0);replace.setEnd(q('p strong')!.firstChild!,8)
        current.removeAllRanges();current.addRange(replace);await sleep(90)
        check(document.execCommand('insertText',false,'Replacement'),'replace multi-block selection')
        await until(()=>q('[aria-label="Save changes"]') && doc.textContent?.includes('Replacement'),'multi-block edit')
        doc.dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',ctrlKey:true,bubbles:true,cancelable:true}))
        await until(()=>q('h1')?.innerText.includes('Project overview') && q('p strong')?.textContent==='original' && !q('[aria-label="Save changes"]'),'undo restores both blocks and clean source')
        const bold=q('p strong')!
        doc.focus()
        const range=document.createRange();range.selectNodeContents(bold);range.collapse(false)
        const selection=document.getSelection()!;selection.removeAllRanges();selection.addRange(range)
        check(document.execCommand('insertText',false,'s'),'type directly in formatted text')
        await until(()=>q('[aria-label="Save changes"]'),'inline dirty state')
        check(doc.isConnected&&q('p strong')?.textContent==='originals'&&!q('[data-viewer-docked] textarea'),'edited bold text stays formatted')
        check(q('[aria-label="Code"]')?.textContent==='' && !q('[aria-label="Document"]'),'one icon-only switch to Code')
        const badge=q('[aria-label="Unsaved changes"]')!
        check(badge.textContent==='M' && !q('[aria-label="Discard changes"]') && getComputedStyle(badge).backgroundColor!=='rgba(0, 0, 0, 0)' && badge.clientWidth===badge.clientHeight,'compact colored modified status')
        await click('Code');await until(()=>q('.monaco-editor'),'Monaco editor ready')
        check(q('[aria-label="Document"]')?.textContent==='' && !q('[aria-label="Code"]'),'one icon-only switch to Document')
        await sleep(320)
        checkCanvas(q('.monaco-editor-background')!,'Editor')
        checkCanvas(q('.monaco-editor .margin')!,'Editor gutter')
        const {monaco}=await import('@/lib/monaco/runtime')
        const editor=monaco.editor.getEditors().find(e=>e.getDomNode()?.isConnected)!
        const original=editor.getValue();editor.focus()
        editor.pushUndoStop();editor.trigger('keyboard','type',{text:'Test'});editor.pushUndoStop()
        const typed=editor.getValue();check(typed!==original,'Monaco accepts typing')
        const keydown=(key:string)=>document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{
            key,code:`Key${key.toUpperCase()}`,keyCode:key.toUpperCase().charCodeAt(0),ctrlKey:true,bubbles:true,cancelable:true
        }))
        keydown('z');await until(()=>editor.getValue()===original,'Ctrl+Z undoes Code edit')
        keydown('y');await until(()=>editor.getValue()===typed,'Ctrl+Y redoes Code edit')
        keydown('z');await until(()=>editor.getValue()===original,'Code returns to document checkpoint')
    },
    async returnToChat(){
        await click('Document');await until(()=>q('[data-viewer-docked] .ProseMirror h1'),'return to reading')
        check(q('p strong')?.textContent==='originals','dirty text survives source round trip')
        function chord(letter:string,shiftKey=false){
            const target=q('.ProseMirror')!;target.focus()
            target.dispatchEvent(new KeyboardEvent('keydown',{key:letter,code:`Key${letter.toUpperCase()}`,ctrlKey:true,shiftKey,bubbles:true,cancelable:true}))
        }
        chord('z');await until(()=>q('p strong')?.textContent==='original'&&!q('[aria-label="Save changes"]'),'Ctrl+Z after switching modes')
        chord('z',true);await until(()=>q('p strong')?.textContent==='originals'&&q('[aria-label="Save changes"]'),'Ctrl+Shift+Z after switching modes')
        await click('Save changes');await until(()=>!q('[aria-label="Save changes"]'),'save formatted text')
        const before=(await read(entries[0].path)).content
        check(saved===before.replace('**original**','**originals**'),'save changes only the edited text, untouched blocks remain identical')
        await click('Ask Zyra');await until(()=>document.activeElement===q('#draft'),'draft focused')
        check(received.length===1&&received[0]===entries[0].path,'exact file attached once')
        check((q('#draft') as HTMLTextAreaElement).value==='Existing draft','draft preserved')
        key('Escape');await sleep(60);check(q('[data-viewer-docked]'),'chat keys leave file open')
    },
    async narrow(){
        q('#files')!.style.width='374px';await sleep(440)
        check(q('[aria-label="Show file navigator"]'),'narrow layout hides navigator')
        checkCanvas(q('[data-viewer-docked] h1')!,'Narrow preview')
        for(const label of ['Code','Ask Zyra','Back to files','Enter focus mode']){
            const b=q(`[aria-label="${label}"]`)!,rect=b.getBoundingClientRect()
            check(rect.width>0 && b.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)),label+' reachable')
        }
    },
    async close(){
        await click('Back to files');await until(()=>!q('[data-viewer-docked]')&&document.activeElement===card,'close restores Explorer focus')
        check(!card.closest('[inert]'),'Explorer interactive again')
    },
    cardCenter(){
        const {left,top,width,height}=card.getBoundingClientRect()
        return {x:Math.round(left+width/2),y:Math.round(top+height/2)}
    },
    async doubleClick(){
        await until(()=>q('[data-viewer-docked] .ProseMirror h1'),'double-click opens the docked viewer')
        const pill = q('.ProseMirror a.markdown-inline-file-tag[href="./Notes.md#L3"]')!
        document.getSelection()?.removeAllRanges()
        pill.click()
        await until(()=>q('.ProseMirror h1')?.textContent==='Field notes','file pill opens linked file inside this viewer')
        await click('Back to files')
        await until(()=>document.activeElement===card,'return from double-click')
    }
}})
