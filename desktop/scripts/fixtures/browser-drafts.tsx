import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { AssistantBrowserWorkspace } from '../../src/renderer/src/pages/assistant/AssistantBrowserWorkspace'

const fixture = window as any
const noop = () => {}
const navigations: { tabId: string; url: string }[] = []
const destinations = new Map<string, string>()
let revision = 0
const page = (tabId: string) => ({
    version: 1, revision: ++revision, tabId, sessionMode: fixture.modeByTab.get(tabId), guestWebContentsId: 33,
    url: destinations.get(tabId) || '', displayAddress: null, title: destinations.has(tabId) ? 'Destination' : 'New tab',
    status: destinations.has(tabId) ? 'ready' : 'idle', error: null, canGoBack: false, canGoForward: false,
    faviconUrl: null, audible: false, fullscreen: false
})
fixture.modeByTab = new Map()
const fallback = (_: unknown, key: PropertyKey) => String(key).startsWith('on') ? () => noop : async () => ({ success: false })
const api = {
    browserView: new Proxy({
        ensure: async ({tabId,sessionMode}: {tabId:string; sessionMode:string}) => {
            fixture.modeByTab.set(tabId, sessionMode)
            return { success: true, created: true, state: page(tabId) }
        },
        command: async ({tabId,type,url}: {tabId:string; type:string; url:string}) => {
            if (type === 'navigate') {
                navigations.push({ tabId, url })
                destinations.set(tabId, url)
            }
            return { success: true, state: page(tabId) }
        },
        release: (tabId: string) => { destinations.delete(tabId) },
        onDraftMove: (read: Function, receive: Function) => {
            fixture.readDraft = read
            fixture.receiveDraft = receive
            return () => { fixture.readDraft = fixture.receiveDraft = undefined }
        }
    }, { get: (target, key) => key in target ? Reflect.get(target, key) : String(key).startsWith('on') ? () => noop : async () => new Promise(()=>{}) }),
    browserSite: { current: async () => null, onChanged: () => noop },
    agentControl: new Proxy({}, {get:fallback}),
    browserPopup: new Proxy({}, {get:fallback}),
    prepareNativeOverlay: undefined, setNativeOverlayVisible: undefined,
    getBrowserPreviewConfig: async () => ({ success: true, partition: 'fullscreen-test', webPreferences: '', profileScope: 'app', persistent: false, protectedMedia: { ready: true } }),
    getBrowserHistory: async () => ({ success: true, entries: [] }),
    getBrowserBookmarks: async () => ({ success: true, entries: [], bookmarks: [] })
}
fixture.devscope = new Proxy(api, { get: (target, key) => key in target ? target[key] : fallback(target,key) })
let chat=false
function Workspace() {
    const [request, setRequest] = useState<any>(null)
    const [active, setActive] = useState(true)
    fixture.activate = setActive
    return <div className="flex h-screen flex-col bg-sparkle-bg">
        <div className="flex h-9 shrink-0 items-center px-3 text-xs text-sparkle-text">Zyra Dev Light · Browser</div>
        <AssistantBrowserWorkspace workspaceKey="fullscreen" threadId="accessory:fullscreen" projectPath="C:/fixture"
            active={active} selectedTabId={null} controlState={null} navigationRequest={request} onNavigationRequestHandled={() => setRequest(null)}
            onWorkspaceStateChange={state => fixture.state=state} onLocalControlTargetChange={noop} surfaceRequest={null} onSurfaceRequestHandled={noop}
            onTabsChange={noop} onControllerChange={controller => { fixture.controller = controller }} onRequestTabSelection={noop}
            onDeveloperToast={noop} onOpenPreview={async () => {}} chatIntegration={chat} persistState={true} />
    </div>
}
const root=createRoot(document.getElementById('root')!)
const wait=()=>new Promise(resolve=>setTimeout(resolve,100))
const fields=()=>['Browser address','New tab search'].map(label=>document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!)
async function type(...values:string[]) {
    for(const [index,input] of fields().entries()) {
        if(!input) throw Error(JSON.stringify({chat,index,state:fixture.state,text:document.body.innerText.slice(0,120)}))
        input.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,values[index])
        input.dispatchEvent(new Event('input',{bubbles:true}))
        input.blur()
        await wait()
    }
}
function check(...values:string[]) {
    const actual=fields().map(input=>input.value)
    if(JSON.stringify(actual)!==JSON.stringify(values)) throw Error(JSON.stringify({chat,actual,values}))
}
async function run(){
    for(chat of [false,true]) {
        root.render(<MemoryRouter key={String(chat)}><Workspace /></MemoryRouter>)
        await wait();await wait()
        navigations.length = 0
        const left = fixture.controller.createTab()
        await wait()
        await type('weekend train times', 'weekend train times')
        const right = fixture.controller.createTab()
        await wait()
        await type('https://example.test/routing', 'tickets for tomorrow')
        for (let repeat = 0; repeat < 3; repeat++) {
            fixture.controller.activateTab(left)
            await wait()
            check('weekend train times', 'weekend train times')
            fixture.controller.activateTab(right)
            await wait()
            check('https://example.test/routing', 'tickets for tomorrow')
        }
        if (navigations.length || fixture.state.tabs.some((tab: any) => [left, right].includes(tab.tabId) && tab.url)) throw Error('Switching submitted a draft')
        fields()[0].form!.requestSubmit()
        await wait()
        if (!fixture.state.tabs.some((tab: any) => tab.tabId === right && tab.url?.includes('example.test/routing'))) throw Error('Address form did not navigate')
        fixture.controller.activateTab(left)
        await wait()
        check('weekend train times', 'weekend train times')
        const third = fixture.controller.createTab()
        await wait()
        await type('https://example.test/wrong', 'https://example.test/right')
        fields()[1].form!.requestSubmit()
        await wait()
        if (navigations.length !== 2 || navigations[1].tabId !== third || !navigations[1].url.includes('example.test/right')) throw Error('New Tab did not navigate in the correct tab')
        if (!fields()[0].value.includes('example.test/right')) throw Error('A stale address draft masks the submitted New Tab destination')
        fixture.controller.activateTab(left)
        await wait()
        check('weekend train times', 'weekend train times')
        for (const id of [third, right, left]) fixture.controller.closeTab(id)
        await wait()
        const a=fixture.controller.createTab();await wait()
        await type('draft-a',' draft-one ')
        const b=fixture.controller.createTab('',{sessionMode:'incognito'});await wait()
        check('','')
        await type('draft-b','draft-two')
        fixture.controller.activateTab(a);await wait();check('draft-a',' draft-one ')
        fixture.controller.activateTab(b);await wait();check('draft-b','draft-two')
        if(JSON.stringify([fixture.state,localStorage]).includes('draft-')) throw Error('live draft persisted')
        fixture.controller.closeTab(b);await wait()
        fixture.controller.createTab('',{tabId:b});await wait();check('','')
        fixture.controller.activateTab(a);await wait()
        await type('', 'draft-blank')
        fixture.controller.activateTab(b);await wait()
        fixture.controller.activateTab(a);await wait();check('', 'draft-blank')
        await type('draft-escape','draft-escape')
        for(const input of fields()) input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
        await wait();check('','')
        await type('draft-transfer','  draft-transfer  ')
        const target = { tabId:a, threadId:'accessory:fullscreen', sessionMode:'normal' }
        if (fixture.readDraft({...target, threadId:'wrong'}) !== undefined || fixture.readDraft({...target,sessionMode:'incognito'}) !== undefined) throw Error('Wrong draft owner')
        const moved = fixture.readDraft(target)
        const snapshot=fixture.controller.closeTab(a,{transferred:true});await wait()
        if(JSON.stringify([snapshot,fixture.state,localStorage]).includes('draft-')) throw Error('draft persisted')
        fixture.receiveDraft(target, moved); await wait()
        fixture.controller.createTab('',{tabId:a});await wait();check('','')
        fixture.receiveDraft({...target,threadId:'wrong'},moved); await wait(); check('','')
        fixture.receiveDraft(target,moved); await wait(); check('draft-transfer','  draft-transfer  ')
        if (JSON.stringify([fixture.state,localStorage]).includes('draft-')) throw Error('moved text escaped the destination editor')
    }
}
run().then(()=>console.log('BROWSER_DRAFTS_PASS'),error=>console.error('BROWSER_DRAFTS_FAIL',error.stack))
