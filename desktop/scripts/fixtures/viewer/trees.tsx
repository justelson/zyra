import { createRoot } from 'react-dom/client'
import { PreviewNavigationSidebar } from '@/components/ui/file-preview/PreviewNavigationSidebar'
import type { DevScopeFileTreeNode } from '@shared/contracts/devscope-project-contracts'

const projectPath = '/Design Studio'
const files = (parent: string, folders: string[], names: string[]): DevScopeFileTreeNode[] =>
    [...folders, ...names].map(name => ({ name, path: `${parent}/${name}`, isHidden:false, type: folders.includes(name) ? 'directory' : 'file' }))
const listing = files(projectPath,['Artwork','Build tools','Concepts','Deliverables','Fonts','Guides','Library','Projects','Resources','Templates'],['Brief.md','Design notes.md','Launch checklist.md','README.md'])
const nested = files(`${projectPath}/Artwork`,['Icons','Logos'],['Brand guide.md'])
const frame = () => new Promise<void>(resolve => requestAnimationFrame(()=>resolve()))
const check = (ok: unknown, msg:string) => { if (!ok) throw Error(msg) }

export async function trees() {
    const host = document.createElement('div')
    host.style.cssText='position:fixed;inset:0;display:flex;background:var(--color-bg);z-index:200'
    document.body.append(host)
    let calls = 0, names = 0, opened = '', detailsReturned = false
    const root = createRoot(host)
    const selector = (name:string) => `[data-preview-tree-row="${projectPath}/${name}"]`
    const find = (name:string) => host.querySelector<HTMLElement>(selector(name))
    const read = window.devscope.getFileTree
    window.devscope.getFileTree = async (_, options) => {
        calls++
        const rich = options?.includeFileSize || options?.includeDirectoryChildHint || options?.includeGitStatus
        if (rich) {
            await new Promise(resolve=>setTimeout(resolve,200))
            detailsReturned = true
        } else names++
        const rows = options?.rootPath === projectPath ? listing : nested
        return { success:true,tree:rows.map(node=>rich ? {...node,hasDirectoryChildren:node.name==='Artwork',size:123,modifiedAt:123456} : node) }
    }
    const measure = async (label:string, action:()=>void, ready:()=>unknown) => {
        const start=performance.now()
        await new Promise<void>((resolve,reject)=>{
            const timer=setTimeout(()=>{ observer.disconnect();reject(Error('No tree: '+label)) },4000)
            const observer=new MutationObserver(()=>{ if (ready()) { clearTimeout(timer);observer.disconnect();resolve() } })
            observer.observe(host,{childList:true,subtree:true});action()
        })
        console.log(`VIEWER tree ${label} ${Math.round(performance.now()-start)}ms, ${calls} directory requests`)
    }
    const render = (variant:'workspace'|'sidebar') => root.render(<section key={variant} className="flex h-full min-h-0" style={{width:variant==='workspace'?'100%':256}}>
        <PreviewNavigationSidebar variant={variant} projectPath={projectPath} file={variant==='workspace'?{path:projectPath,name:'Design Studio',type:'directory'}:{path:projectPath+'/Brief.md',name:'Brief.md',type:'md'}} onOpenLinkedPreview={async file=>{opened=file.path}}/>
    </section>)
    await measure('Explorer',()=>render('workspace'),()=>find('Artwork'))
    check(!detailsReturned && names===1,'Explorer names must not wait for metadata')
    const tree = find('Artwork')!.closest('.files-tree')!
    check(getComputedStyle(tree).scrollbarWidth === 'auto' && getComputedStyle(tree,'::-webkit-scrollbar-button').display === 'none' && getComputedStyle(tree,'::-webkit-scrollbar-thumb').borderRadius === '0px','square tree scrollbars without end arrows')
    const rowHeight = find('Artwork')!.clientHeight
    await measure('expand',()=>find('Artwork')!.querySelector('button')!.click(),()=>find('Artwork/Icons'))
    await new Promise(resolve=>setTimeout(resolve,280))
    check(find('Artwork/Icons'),'late details lost expansion')
    const before=calls
    host.querySelector<HTMLButtonElement>('[aria-label="Collapse Design Studio"]')!.click()
    await frame();check(!find('Artwork')?.getClientRects().length,'collapse tree')
    host.querySelector<HTMLButtonElement>('[aria-label="Expand Design Studio"]')!.click()
    await frame();check(find('Artwork/Icons')?.getClientRects().length,'restore expanded tree without fetching')
    await measure('preview',()=>render('sidebar'),()=>find('Brief.md'))
    const row=find('Brief.md')!
    check(names===2 && rowHeight===32 && rowHeight===row.clientHeight && getComputedStyle(row).borderRadius==='8px','Shared names, row size and selection shape')
    console.log(`VIEWER tree row ${row.clientHeight}px, switch triggered ${calls-before} additional reads`)
    row.focus();row.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))
    await frame();check(find('Design notes.md')?.getAttribute('aria-selected')==='true' && document.activeElement===find('Design notes.md'),'keyboard selection')
    find('Design notes.md')!.click();check(opened===`${projectPath}/Design notes.md`,'open selected file')
    await measure('warm',()=>render('workspace'),()=>find('Artwork'))
    await frame(); window.devscope.getFileTree=read
    return () => {root.unmount();host.remove()}
}
