import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { AssistantBrowserWorkspace } from '../../src/renderer/src/pages/assistant/AssistantBrowserWorkspace'

const fixture = window as any
const noop = () => {}
const fallback = (_: unknown, key: PropertyKey) => String(key).startsWith('on') ? () => noop : async () => ({ success: false })
const api = {
    ...fixture.fullscreenTest,
    browserSite: { current: async () => null, onChanged: () => noop },
    agentControl: new Proxy({}, {get:fallback}),
    browserPopup: new Proxy({}, {get:fallback}),
    prepareNativeOverlay: undefined, setNativeOverlayVisible: undefined,
    getBrowserPreviewConfig: async () => ({ success: true, partition: 'fullscreen-test', webPreferences: '', profileScope: 'app', persistent: false, protectedMedia: { ready: true } }),
    getBrowserHistory: async () => ({ success: true, entries: [] }),
    getBrowserBookmarks: async () => ({ success: true, entries: [], bookmarks: [] })
}
fixture.devscope = new Proxy(api, { get: (target, key) => key in target ? target[key] : fallback(target,key) })
function Workspace() {
    const [request, setRequest] = useState<any>({id:1,tabId:'browser:1',url:new URL(location.href).searchParams.get('url'),sessionMode:'normal'})
    const [active, setActive] = useState(true)
    fixture.activate = setActive
    return <div className="flex h-screen flex-col bg-sparkle-bg">
        <div className="flex h-9 shrink-0 items-center px-3 text-xs text-sparkle-text">Zyra Dev Light · Browser</div>
        <AssistantBrowserWorkspace workspaceKey="fullscreen" threadId="accessory:fullscreen" projectPath="C:/fixture"
            active={active} selectedTabId={null} controlState={null} navigationRequest={request} onNavigationRequestHandled={() => setRequest(null)}
            onWorkspaceStateChange={noop} onLocalControlTargetChange={noop} surfaceRequest={null} onSurfaceRequestHandled={noop}
            onTabsChange={noop} onControllerChange={controller => { fixture.controller = controller }} onRequestTabSelection={noop}
            onDeveloperToast={noop} onOpenPreview={async () => {}} chatIntegration={false} persistState={false} />
    </div>
}
createRoot(document.getElementById('root')!).render(<MemoryRouter><Workspace /></MemoryRouter>)
