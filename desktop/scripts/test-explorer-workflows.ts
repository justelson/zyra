import assert from 'node:assert/strict'
import { recentChanges, owningRoot } from '../src/renderer/src/pages/assistant/assistant-files-priorities'
import type { AssistantDiffTurn } from '../src/renderer/src/pages/assistant/assistant-diff-types'
import { initialFolders, updateFolders, toggleFavorite, recordVisit, projectLocations, restoreFolders } from '../src/renderer/src/pages/accessories/general-files-model'
import { readInspectorExplorerPreferences as read, writeInspectorExplorerPreferences as write } from '../src/renderer/src/components/ui/file-preview/inspectorExplorerPreferences'

const root = 'C:/Demo'
const roots = [
    { id:'workspace', kind:'associated-folder', label:'Demo', path:root, access:'read-write' },
    { id:'reference', kind:'associated-folder', label:'Docs', path:root+'/docs', access:'read-only' }
] as const
assert.equal(owningRoot(roots, 'c:\\demo\\docs\\notes.md')?.access,'read-only')
for (const path of ['C:/Demo-other/notes','C:/Demo/../other']) assert.equal(owningRoot(roots,path), undefined)
const turn = (number:number, filePath:string, changeKind='update') => ({number,files:[{target:{filePath,changeKind}}]} as AssistantDiffTurn)
const changes = recentChanges([turn(1,'old.md'),turn(3,'old.md','delete'),turn(2,'C:/other/file'),turn(4,'src/app.ts'),turn(5,'docs/guide.md')],roots,root)
assert.deepEqual([...changes.keys()], ['c:/demo/docs/guide.md','c:/demo/src/app.ts'])
const prefs = new Map<string,string>()
const storage = {getItem:(k:string)=>prefs.get(k)??null,setItem:(k:string,v:string)=>{prefs.set(k,v)}}
write(root,{view:'icons',showHiddenFiles:true,currentFolderPath:root+'/src'},storage)
assert.equal(read(root,storage,':general').currentFolderPath,null)
assert.equal(read(root+'/docs',storage).showHiddenFiles,false)
assert.equal(read(root,storage).view,'icons')
assert.equal(read(root,storage,':general').view,'list')
const first = updateFolders(initialFolders,{type:'open',path:root})
const home = updateFolders(first, {type:'back'})
assert.equal(home.active, null, 'Back returns to Home')
assert.equal(updateFolders(home, {type:'forward'}).active, first.active, 'Forward restores the open folder')
assert.equal(updateFolders(home, {type:'close',id:first.active!}).next.length,0, 'Closed tabs cannot be revisited')
assert.equal(updateFolders(home, {type:'open',path:'C:/Other'}).next.length,0, 'A new destination replaces forward history')
const preview = updateFolders(first,{type:'preview',id:first.active!,open:true})
const second = updateFolders(preview,{type:'open',path:'C:/Downloads'})
assert.equal(second.tabs.length,2)
assert.equal(updateFolders(second,{type:'close',id:first.active!}).tabs.length,2,'an open preview cannot be dropped by closing its folder')
assert.equal(updateFolders(second,{type:'activate',id:null}).tabs.length,2)
assert.equal(updateFolders(second,{type:'open',path:'c:/DEMO'}).active, first.active)
assert.equal(toggleFavorite([root],'c:/demo').length,0)
assert.equal(recordVisit([root],'c:/demo').length,1)
assert.deepEqual(restoreFolders('["C:/Demo","c:/demo","relative"]'),[root])
assert.deepEqual(projectLocations([{name:'Demo',archived:false,homePath:'C:/Home',folders:roots.map(r=>({...r,available:true}))}]).map(p=>p.path), [root])
console.log('Explorer scope, recent changes, root preferences, tabs, favorites and history passed')
