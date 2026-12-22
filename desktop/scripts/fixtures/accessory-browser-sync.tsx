import { act, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessoryWindowHeader } from '../../src/renderer/src/pages/accessories/AccessoryWindowHeader'
import { AccessoryBrowser } from '../../src/renderer/src/pages/accessories/AccessoryBrowser'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const assert = {
    ok(value: unknown, message = 'expected a truthy value') {
        if (!value) throw new Error(message)
    },
    equal(actual: unknown, expected: unknown, message = `expected ${String(actual)} to equal ${String(expected)}`) {
        if (actual !== expected) throw new Error(message)
    },
    deepEqual(actual: unknown, expected: unknown, message = 'values are not deeply equal') {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${message}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`)
    }
}

class TestResizeObserver {
    observe() {}
    disconnect() {}
}
Object.assign(globalThis, { ResizeObserver: TestResizeObserver })

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const tab = (id: string, url = '') => ({ id, sessionMode: 'normal' as const, url, title: url ? id : 'New tab', faviconUrl: null })
const state = (id: string, tabs: ReturnType<typeof tab>[], activeBrowserTabId = tabs[0]?.id || null) => ({
    id,
    kind: 'browser' as const,
    sessionMode: 'normal' as const,
    rootPath: 'C:/synthetic-accessory',
    requests: [],
    browserTabs: tabs,
    activeBrowserTabId
})
const copyState = <T extends ReturnType<typeof state>>(value: T): T => ({
    ...value,
    requests: value.requests.map((request) => ({ ...request })),
    browserTabs: value.browserTabs.map((entry) => ({ ...entry }))
})

type BrowserState = ReturnType<typeof state>
type SyncInput = { workspaceId: string; activeTabId: string | null; tabs: ReturnType<typeof tab>[] }

type SyntheticApi = ReturnType<typeof createSyntheticApi>
function createSyntheticApi(initial: BrowserState, options: { deferredGet?: boolean; echoLimit?: number } = {}) {
    let current = copyState(initial)
    let resolveGet: ((value: { success: true; state: BrowserState }) => void) | null = null
    const listeners = new Set<(value: BrowserState) => void>()
    const syncInputs: SyncInput[] = []
    const getState = options.deferredGet
        ? () => new Promise<{ success: true; state: BrowserState }>((resolve) => { resolveGet = resolve })
        : async () => ({ success: true as const, state: copyState(current) })
    const emitSnapshot = (next: BrowserState) => {
        for (const listener of listeners) listener(copyState(next))
    }
    const emit = (next: BrowserState) => {
        current = copyState(next)
        emitSnapshot(current)
    }
    return {
        syncInputs,
        get current() { return copyState(current) },
        api: {
            getState,
            onChanged(callback: (value: BrowserState) => void) { listeners.add(callback); return () => listeners.delete(callback) },
            async syncBrowserTabs(input: SyncInput) {
                syncInputs.push({ ...input, tabs: input.tabs.map((entry) => ({ ...entry })) })
                current = { ...current, browserTabs: input.tabs.map((entry) => ({ ...entry })), activeBrowserTabId: input.activeTabId }
                if (syncInputs.length <= (options.echoLimit ?? Number.POSITIVE_INFINITY)) emit(current)
                return { success: true as const, state: copyState(current) }
            },
            async registerBrowserDropZone() { return { success: true as const, registered: true as const } },
            async beginBrowserTabTearOff() { return { success: false as const, error: 'unused' } },
            async finishBrowserTabTearOff() { return { success: false as const, error: 'unused' } },
            async cancelBrowserTabTearOff() { return { success: true as const, cancelled: true as const } }
        },
        emit,
        emitStale(next: BrowserState) { emitSnapshot(next) },
        resolveGet(next = initial) {
            assert.ok(resolveGet, 'deferred getState was not started')
            const resolve = resolveGet
            resolveGet = null
            resolve({ success: true, state: copyState(next) })
        }
    }
}

type WorkspaceTab = ReturnType<typeof tab> & { status: 'idle'; error: null; canGoBack: false; canGoForward: false; audible: false; displayAddress: null }
type WorkspaceState = { version: 1; activeTabId: string; splitTabId: null; tabs: WorkspaceTab[] }
const workspaceTab = (id: string, sessionMode = 'normal' as const, url = ''): WorkspaceTab => ({
    ...tab(id, url),
    sessionMode,
    status: 'idle',
    error: null,
    canGoBack: false,
    canGoForward: false,
    audible: false,
    displayAddress: null
})

function samplePage(created: WorkspaceTab) {
    const [title, color, letter] = ({
        'unsplash.com': ['Forest · Unsplash', '#edeff2', 'U'],
        'pexels.com': ['Mountains · Pexels', '#56dbc1', 'P'],
        'youtube.com': ['Rain in the forest', '#fd595d', '▶'],
        'notion.so': ['Design notes', '#f4f4f4', 'N'],
        'dribbble.com': ['Forest illustrations', '#fba7bc', 'D']
    } as Record<string, string[]>)[new URL(created.url).hostname]
    created.title = title
    return Object.assign(created, { faviconUrl: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" rx="3" fill="${color}"/><text x="8" y="12" font-family="Arial" font-size="11" font-weight="bold" text-anchor="middle">${letter}</text></svg>`)}` })
}

export function SyntheticAssistantBrowserWorkspace(props: any) {
    useEffect(() => {
        const colors = ['#3587fa','#08b887','#ba77fc','#fc9237','#e15584','#42aab1']
        const visits = props.tabIdPrefix.endsWith(':browser-pins') || props.tabIdPrefix.endsWith(':art')
        props.onHistoryChange?.(['atlas','grove','trail','camp','nova','studio'].map((domain,index) => ({
            url:`https://${domain}.test/`, title:domain, lastVisitedAt:new Date().toISOString(), visitCount:visits ? 10-index : 0,
            faviconUrl:`data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" rx="6" fill="${colors[index]}"/><text x="12" y="17" font-family="Arial" font-size="14" fill="white" text-anchor="middle">${domain[0].toUpperCase()}</text></svg>`)}`
        })))
    },[props.onHistoryChange,props.tabIdPrefix])
    const sequence = useRef(1)
    const closed = useRef<WorkspaceTab[]>([])
    const [controllerVersion, setControllerVersion] = useState(0)
    const [workspace, setWorkspace] = useState<WorkspaceState>(() => ({
        version: 1,
        activeTabId: props.selectedTabId || `${props.tabIdPrefix}:0`,
        splitTabId: null,
        tabs: [props.tabIdPrefix.endsWith(':art') ? samplePage(workspaceTab('art:0', 'normal', 'https://unsplash.com/')) : workspaceTab(props.selectedTabId || `${props.tabIdPrefix}:0`, props.defaultSessionMode)]
    }))
    const workspaceRef = useRef(workspace)
    workspaceRef.current = workspace
    const commit = useCallback((next: WorkspaceState) => {
        workspaceRef.current = next
        setWorkspace(next)
    }, [])
    const createTab = useCallback((url = '', options: any = {}) => {
        const existing = options.tabId && workspaceRef.current.tabs.find((entry) => entry.id === options.tabId)
        if (existing) {
            if (options.activate !== false && workspaceRef.current.activeTabId !== existing.id) {
                commit({ ...workspaceRef.current, activeTabId: existing.id })
            }
            return existing.id
        }
        const id = options.tabId || `${props.tabIdPrefix}:${sequence.current++}`
        const created = workspaceTab(id, options.sessionMode || props.defaultSessionMode, url)
        if (props.tabIdPrefix.endsWith(':art') && url) samplePage(created)
        const activate = options.activate !== false
        commit({ ...workspaceRef.current, tabs: [...workspaceRef.current.tabs, created], activeTabId: activate ? id : workspaceRef.current.activeTabId })
        return id
    }, [commit, props.defaultSessionMode, props.tabIdPrefix])
    const closeTab = useCallback((id: string, options: any = {}) => {
        ;(globalThis as any).__transferredCloses.push({ id, transferred: options.transferred === true })
        const current = workspaceRef.current
        if (!current.tabs.some((entry) => entry.id === id)) return current
        const closing = current.tabs.find(entry => entry.id === id)!
        if (!options.transferred && closing.url) closed.current.unshift(closing)
        let tabs = current.tabs.filter((entry) => entry.id !== id)
        if (tabs.length === 0) tabs = [workspaceTab(`${props.tabIdPrefix}:${sequence.current++}`, props.defaultSessionMode)]
        const activeTabId = current.activeTabId === id ? tabs[0].id : current.activeTabId
        const next = { ...current, tabs, activeTabId }
        commit(next)
        return next
    }, [commit, props.defaultSessionMode, props.tabIdPrefix])
    const activateTab = useCallback((id: string) => {
        if (workspaceRef.current.activeTabId === id || !workspaceRef.current.tabs.some((entry) => entry.id === id)) return
        commit({ ...workspaceRef.current, activeTabId: id })
    }, [commit])
    const reorderTabs = useCallback((ids: string[]) => {
        const current = workspaceRef.current
        if (current.tabs.every((entry, index) => entry.id === ids[index])) return
        commit({ ...current, tabs: ids.map(id => current.tabs.find(entry => entry.id === id)!) })
    }, [commit])
    const controller = useMemo(() => ({ createTab, closeTab, activateTab, reorderTabs,
        getClosedTabs: () => closed.current,
        reopenTab: (id: string) => createTab(closed.current.splice(closed.current.findIndex(item => item.id === id), 1)[0].url)
    }), [activateTab, closeTab, createTab, reorderTabs, controllerVersion])
    useEffect(() => {
        ;(globalThis as any).__workspaceController = controller
        ;(globalThis as any).__replaceWorkspaceController = () => setControllerVersion((value) => value + 1)
        props.onControllerChange(controller)
        return () => props.onControllerChange(null)
    }, [controller, props.onControllerChange])
    useEffect(() => props.onTabsChange(workspace), [props.onTabsChange, workspace])
    useEffect(() => {
        const audio = (tabId: string, audible: boolean, muted: boolean) => {
            const current = workspaceRef.current
            commit({...current,tabs:current.tabs.map(tab => tab.id === tabId ? {...tab,audible,muted} : tab)})
        }
        ;(window as any).fixtureAudio = audio
        ;(window as any).fixtureNavigate = (id: string, url: string) => {
            const current = workspaceRef.current
            commit({ ...current, tabs: current.tabs.map(tab => tab.id === id ? { ...tab, url } : tab) })
        }
        ;(window as any).devscope.browserView = {command: async (input: any) => {
            assert.equal(input.type, 'set-muted')
            audio(input.tabId, !input.muted, input.muted)
            return {success:true}
        }}
    },[commit])
    return <div data-synthetic-workspace={workspace.activeTabId} />
}

let root: Root | null = null
let host: HTMLDivElement | null = null
let headerSlot: HTMLDivElement | null = null
async function mount(api: SyntheticApi, workspaceId: string) {
    if (root) {
        await act(async () => { root!.unmount(); await tick() })
        host?.remove()
        headerSlot?.remove()
    }
    ;(globalThis as any).__transferredCloses = []
    ;(window as any).devscope = {
        accessories: api.api,
        browserView: { close: async () => ({ success: true }) },
        window: { setFullScreen: () => undefined }
    }
    headerSlot = document.createElement('div')
    headerSlot.id = 'fixture-header-slot'
    headerSlot.style.cssText = 'display:flex;align-items:center;width:900px;height:34px;'
    host = document.createElement('div')
    host.style.cssText = 'display:flex;height:500px;width:850px'
    document.body.append(headerSlot, host)
    root = createRoot(host)
    await act(async () => {
        root!.render(<AccessoryBrowser
            workspaceId={workspaceId}
            sessionMode="normal"
            request={null}
            onRequestHandled={() => undefined}
            onError={(error) => { throw new Error(error) }}
        />)
        await tick()
        await tick()
    })
}
async function settle() {
    await act(async () => { await tick(); await tick(); await tick() })
}
async function emit(api: SyntheticApi, next: BrowserState) {
    await act(async () => { api.emit(next); await tick(); await tick() })
}
function renderedTabs() {
    return [...document.querySelectorAll<HTMLElement>('[data-accessory-browser-tab-id]')].map((element) => element.dataset.accessoryBrowserTabId)
}

async function checkWindowControls() {
    const calls: string[] = []
    ;(window as any).devscope = { window: { minimize: () => calls.push('minimize'), maximize: () => calls.push('maximize') } }
    const container = document.createElement('div')
    container.style.cssText = 'position:relative;width:720px;height:100px'
    document.body.append(container)
    const shell = createRoot(container)
    await act(async () => shell.render(<>
        <AccessoryWindowHeader title="Browser" browser vertical slotRef={null} onClose={() => calls.push('close')} />
        <main className="relative"><div className="accessory-browser-workspace flex"><section className="flex flex-1 flex-col"><form className="relative z-30 flex h-10" /></section></div></main>
    </>))
    const toolbar = container.querySelector('form')!
    const buttons = [...container.querySelectorAll('header button')]
    assert.equal(buttons.length, 3)
    for (const button of buttons) {
        const rect = button.getBoundingClientRect()
        assert.ok(toolbar.getBoundingClientRect().right <= rect.left, `draggable toolbar overlaps ${button.ariaLabel}`)
        const target = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        assert.equal(target?.closest('button'), button)
        button.click()
    }
    assert.deepEqual(calls, ['minimize', 'maximize', 'close'])
    await act(async () => shell.unmount())
    container.remove()
    console.log('Browser titlebar: all three controls clear the drag region and dispatch correctly')
}

async function run() {
    await checkWindowControls()
    const shortcutKey = 'zyra:browser:site-shortcuts:v1'
    const pins = ['atlas','grove','trail','camp','nova','studio'].map(domain => `https://${domain}.test`)
    localStorage.setItem(shortcutKey, JSON.stringify({ pins, expanded:false, dismissed:[] }))
    const captureShortcut = async (name: string) => {
        await act(async () => { await new Promise(resolve => setTimeout(resolve,180)) })
        console.log(`rail-capture:${name}`)
        await act(async () => { await new Promise(resolve => setTimeout(resolve,100)) })
    }
    const pinId = 'browser-pins'
    const pinApi = createSyntheticApi(state(pinId, [tab('pin:blank')]))
    await mount(pinApi, pinId); await settle()
    const openPins = [tab('pin:atlas',pins[0]+'/maps'),tab('pin:grove',pins[1]+'/journal')]
    await emit(pinApi, state(pinId, openPins))
    await settle()
    await act(async () => { (window as any).fixtureSetTabOrientation(true); await tick() })
    assert.deepEqual(renderedTabs(), [], 'open pinned sites occupy only their tiles')
    assert.equal(document.querySelector('.site-grid [aria-current=page]')?.getAttribute('data-site'),pins[0])
    await captureShortcut('pins-only')
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Pin vertical tabs open"]')!.click(); await tick() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
    await captureShortcut('pins-wide')
    const changeShortcuts = async (sites: string[], dismissed: string[] = []) => {
        localStorage.setItem(shortcutKey, JSON.stringify({ pins:sites, expanded:false, dismissed }))
        await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key:shortcutKey })); await tick() })
        await settle()
    }
    const mixed = [tab('blank'),openPins[1]]
    await emit(pinApi,state(pinId,mixed,'pin:grove'))
    await changeShortcuts([pins[0]])
    const suggestion = () => document.querySelector<HTMLButtonElement>('.site-grid [data-pin=false][data-site="https://grove.test"]')
    assert.ok(suggestion(), 'the frequent site fills the second slot')
    assert.deepEqual(renderedTabs(), ['blank'], 'a frequent tile owns one open page just like a pin')
    assert.equal(suggestion()!.getAttribute('aria-current'), 'page')
    await emit(pinApi,state(pinId,[...mixed,tab('second',pins[1]+'/other')],'second'))
    assert.deepEqual(renderedTabs(), ['blank','second'], 'another page at the same site keeps its own row')
    const second = document.querySelector<HTMLElement>('[data-accessory-browser-tab-id="second"]')!
    await act(async () => { second.dispatchEvent(new MouseEvent('contextmenu',{ bubbles:true, cancelable:true })); await tick() })
    const muteSecond = [...document.querySelectorAll<HTMLButtonElement>('.site-context button')].find(button => button.textContent === 'Mute tab')
    assert.ok(muteSecond, 'second page offers mute')
    await act(async () => { muteSecond!.click(); await tick() })
    assert.ok(second.querySelector('[title="Unmute tab"]') && !suggestion()!.querySelector('.site-audio'), 'mute targets the chosen page')
    await act(async () => { suggestion()!.click(); await tick() })
    assert.equal(suggestion()!.getAttribute('aria-current'), 'page', 'tile returns to the represented page')
    await changeShortcuts([pins[0]],[pins[1]])
    assert.deepEqual(renderedTabs(), ['blank','pin:grove','second'], 'dismissal restores the live tab without closing it')
    await changeShortcuts([pins[0]])
    await act(async () => { (window as any).fixtureNavigate('pin:grove','https://elsewhere.test/'); await tick() })
    assert.deepEqual(renderedTabs(), ['blank','pin:grove'], 'navigation away restores the row')
    await act(async () => { (window as any).fixtureNavigate('pin:grove',pins[1]+'/redirected'); await tick() })
    assert.deepEqual(renderedTabs(), ['blank','second'], 'returning to a shortcut leaves exactly one row for the extra page')
    await changeShortcuts(pins)
    await emit(pinApi,state(pinId,openPins))
    await settle()
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Collapse vertical tabs"]')!.click(); await tick() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
    await act(async () => {document.querySelector<HTMLButtonElement>('[data-site="https://grove.test"]')!.click(); await tick()})
    assert.equal(document.querySelector('.site-grid [aria-current=page]')?.getAttribute('data-site'),pins[1])
    await emit(pinApi,state(pinId,[...openPins,tab('pin:extra',pins[0]+'/other')],'pin:extra'))
    assert.deepEqual(renderedTabs(),['pin:extra'],'a deliberately opened second page stays accessible')
    assert.ok(!document.querySelector('.site-grid [aria-current=page]'),'only one item is selected')
    await act(async () => { (window as any).fixtureSetTabOrientation(false); await tick() })
    const loopId = 'browser-normal-loop'
    const loopApi = createSyntheticApi(state(loopId, [tab(`${loopId}:a`), tab(`${loopId}:b`)]), { echoLimit: 16 })
    await mount(loopApi, loopId)
    await settle()
    assert.ok(loopApi.syncInputs.length <= 2, `fresh onChanged arrays caused ${loopApi.syncInputs.length} syncBrowserTabs calls`)
    for (const vertical of [true, false]) {
        if (!vertical) await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Pin vertical tabs open"]')!.click(); await tick() })
        await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Browser menu"]')!.click(); await tick() })
        const layout = [...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find(item => item.textContent?.includes(vertical ? 'Vertical tabs' : 'Horizontal tabs'))
        assert.ok(layout, 'Browser title offers both layouts')
        await act(async () => { layout!.click(); await tick() })
        await emit(loopApi, loopApi.current)
        const strip = document.querySelector('[role="tablist"]')!
        assert.equal(strip.getAttribute('aria-orientation'), vertical ? 'vertical' : 'horizontal')
        assert.equal(headerSlot!.contains(strip), !vertical)
        const backgroundId = `${loopId}:b`
        await act(async () => { (window as any).fixtureAudio(backgroundId,true,false); await tick() })
        for (const label of ['Mute tab','Unmute tab']) {
            const button = strip.querySelector<HTMLButtonElement>(`[data-accessory-browser-tab-id="${backgroundId}"] [title="${label}"]`)
            assert.ok(button, `${label} indicator is live in both layouts`)
            await act(async () => { button!.click(); await tick() })
        }
        await act(async () => { (window as any).fixtureAudio(backgroundId,false,false); await tick() })
        assert.ok(!strip.querySelector('[title="Mute tab"]'))
        assert.deepEqual(renderedTabs(), [`${loopId}:a`, `${loopId}:b`])
        assert.equal(strip.querySelector('[aria-selected="true"]')?.closest('[data-accessory-browser-tab-id]')?.getAttribute('data-accessory-browser-tab-id'), `${loopId}:a`)
    }
    const launcher = document.querySelector<HTMLButtonElement>('.site-launcher')!
    await act(async () => { launcher.click(); await tick() })
    assert.equal(document.querySelectorAll('.site-list-row').length,6,'horizontal list includes all pins')
    await captureShortcut('horizontal-sites')
    await act(async () => { launcher.click(); await tick() })
    await act(async () => { (window as any).fixtureSetTabOrientation(true); await tick() })
    const rail = document.querySelector<HTMLElement>('aside[aria-label="Vertical Browser tabs"]')!
    const collapse = rail.querySelector<HTMLButtonElement>('[aria-label="Collapse vertical tabs"]')!
    const grid = rail.querySelector<HTMLElement>('.site-grid')!
    const assertActionColumns = (surface: HTMLElement) => {
        const shortcuts = surface.querySelectorAll<HTMLElement>('.site-grid > button')
        const actions = surface.querySelectorAll<HTMLElement>('.browser-rail-tools > button')
        assert.equal(actions.length, 2)
        assert.equal(actions[0].offsetWidth, actions[1].offsetWidth, 'rail actions split the available space equally')
        actions.forEach((action, index) => {
            // A lone shortcut deliberately spans both columns.
            if (shortcuts.length >= 2) {
                assert.equal(action.offsetLeft, shortcuts[index].offsetLeft, 'rail action aligns with its shortcut column')
                assert.equal(action.offsetWidth, shortcuts[index].offsetWidth, 'rail action matches its shortcut width')
            }
            assert.ok(action.scrollWidth <= action.clientWidth, 'rail action label fits')
        })
    }
    assertActionColumns(rail)
    const more = rail.querySelector<HTMLButtonElement>('.site-more')!
    for (const expand of [true,false]) {
        assert.equal(grid.offsetHeight, expand ? 100 : 153)
        await act(async () => { more.click(); await tick() })
        const motion = grid.getAnimations().find(item => item instanceof CSSTransition && item.transitionProperty === 'height')!
        assert.ok(motion,'both grid transitions animate height')
        motion.pause(); motion.currentTime = 60
        assert.ok(grid.offsetHeight > 100 && grid.offsetHeight < 153, 'intermediate grid height')
        motion.finish()
        await captureShortcut(expand ? 'expanded-sites' : 'collapsed-sites')
        assert.equal(grid.querySelectorAll('button:not([inert])').length,expand ? 6 : 4)
    }
    await act(async () => { collapse.click(); await tick() })
    const page = document.querySelector<HTMLElement>('[data-synthetic-workspace]')!
    const checkWidthMotion = async () => {
        const transition = rail.parentElement!.getAnimations().find(item => item instanceof CSSTransition && item.transitionProperty === 'flex-basis')!
        assert.ok(transition, 'pin toggle animates the actual page inset')
        transition.pause(); transition.currentTime = 100
        const inset = page.getBoundingClientRect().left
        assert.ok(inset > 54 && inset < 240, `expected an intermediate sidebar width, got ${inset}`)
        await act(async () => { transition.finish(); await tick(); await tick() })
    }
    await checkWidthMotion()
    const compact = page.getBoundingClientRect()
    assert.equal(compact.left, 54)
    const firstTab = rail.querySelector<HTMLElement>('[role="tab"]')!
    assert.equal(firstTab.textContent, '', 'collapsed tabs are icon-only')
    assert.ok(firstTab.getAttribute('aria-label'), 'compact tabs retain accessible names')
    const waitForPaint = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
    await waitForPaint(60)
    const overflow = rail.querySelector<HTMLButtonElement>('.site-overflow')!
    await act(async () => {
        overflow.dispatchEvent(new PointerEvent('pointerover', {bubbles:true,pointerType:'mouse'}))
        await new Promise(resolve => setTimeout(resolve,150))
        overflow.click()
    })
    await captureShortcut('overflow-sites')
    assert.ok(!document.querySelector('[data-rail=open]'),'hovering the chevron keeps the compact rail in place')
    assert.deepEqual([...document.querySelectorAll('.site-list-row button[title^="https"]')].map(node=>node.getAttribute('title')),pins.slice(4))
    await act(async () => { overflow.click(); await tick() })
    assert.ok(!document.querySelector('.site-list'))
    localStorage.removeItem(shortcutKey)
    await act(async () => {window.dispatchEvent(new StorageEvent('storage',{ key:shortcutKey })); await tick()})
    console.log('rail-capture:compact')
    await act(async () => {
        firstTab.dispatchEvent(new PointerEvent('pointerover',{ bubbles:true,pointerType:'mouse' }))
        const row = firstTab.closest<HTMLElement>('[data-accessory-browser-tab-id]')!
        row.setPointerCapture = () => {}
        firstTab.dispatchEvent(new PointerEvent('pointerdown',{ bubbles:true,pointerType:'mouse',button:0,buttons:1 }))
        Reflect.deleteProperty(row,'setPointerCapture')
        await new Promise(resolve => setTimeout(resolve,200))
    })
    assert.ok(!document.querySelector('[data-rail=open]'),'pressing a compact tab must not open a different surface under the pointer')
    await act(async () => {
        firstTab.dispatchEvent(new PointerEvent('pointerup',{ bubbles:true,pointerType:'mouse',button:0 }))
        firstTab.dispatchEvent(new PointerEvent('pointerout',{ bubbles:true,pointerType:'mouse' }))
    })
    await act(async () => {
        rail.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
        await new Promise(resolve => setTimeout(resolve, 140))
    })
    await settle()
    const overlay = document.querySelector<HTMLElement>('[data-rail="open"]')!
    assert.ok(overlay?.querySelector('[role="tab"]')?.textContent, 'hover reveals names')
    assert.equal(overlay.getBoundingClientRect().width, 240)
    assertActionColumns(overlay)
    assert.equal(page.getBoundingClientRect().left, compact.left, 'hover never moves the viewport')
    assert.equal(page.getBoundingClientRect().width, compact.width, 'hover never resizes the page')
    assert.ok(getComputedStyle(overlay).transitionProperty.includes('clip-path'))
    assert.equal(getComputedStyle(overlay).transitionDuration, '0.36s, 0.2s')
    const labels = [...overlay.querySelectorAll<HTMLElement>('.browser-rail-head > :last-child, .browser-rail-action > span, [role=tab] > span.truncate')]
    const positions = labels.map(label => label.getBoundingClientRect().left)
    const opening = overlay.getAnimations({ subtree: true }).filter(animation => animation instanceof CSSTransition)
    for (const animation of opening) { animation.pause(); animation.currentTime = 135 }
    assert.ok(labels.length >= 5 && labels.every(label => {
        const { opacity, transform } = getComputedStyle(label)
        return transform === 'none' && Number(opacity) > 0 && Number(opacity) < 1
    }), 'title, actions and tab names fade together in place')
    await waitForPaint(90)
    console.log('rail-capture:opening')
    await waitForPaint(100)
    for (const animation of opening) animation.play()
    await waitForPaint(500)
    assert.deepEqual(labels.map(label => label.getBoundingClientRect().left), positions, 'labels never slide across the icons')
    console.log('rail-capture:open')
    await waitForPaint(70)
    const clickRail = async (label: string) => act(async () => {
        document.querySelector<HTMLButtonElement>(`[data-rail="open"] [aria-label="${label}"]`)!.click(); await tick()
    })
    await clickRail('Browser menu')
    await waitForPaint(150)
    console.log('rail-capture:menu')
    await waitForPaint(70)
    await clickRail('Browser menu')
    await clickRail('Tab search')
    assert.ok(document.querySelector('input[aria-label="Search open tabs"]'))
    await clickRail('Tab search')
    const hover = (type: 'pointerout' | 'pointerover') => act(async () => {
        overlay.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' })); await tick()
    })
    await hover('pointerout'); await waitForPaint(220)
    assert.equal(overlay.dataset.rail, 'open', 'leaving briefly does not close the rail')
    await hover('pointerover'); await waitForPaint(165)
    assert.equal(overlay.dataset.rail, 'open', 're-entering within the grace period cancels collapse')
    await hover('pointerout'); await waitForPaint(335); await waitForPaint(50)
    assert.equal(overlay.dataset.rail, 'closing', 'leaving animates closed')
    const label = overlay.querySelector<HTMLElement>('.browser-rail-action > span')!
    const opacity = Number(getComputedStyle(label).opacity)
    assert.ok(opacity > 0 && opacity < 1, `label fades during exit (${opacity})`)
    assert.equal(page.getBoundingClientRect().width, compact.width)
    await hover('pointerover'); await waitForPaint(560)
    assert.ok(overlay.isConnected && overlay.dataset.rail === 'open', 're-entry reverses the exit without remounting')
    await hover('pointerout'); await waitForPaint(335); await waitForPaint(590)
    assert.equal(document.querySelectorAll('[data-rail]').length, 1, 'overlay unmounts after the transition')
    assert.equal(page.getBoundingClientRect().width, compact.width)
    await act(async () => { rail.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })); await new Promise(resolve => setTimeout(resolve, 145)) })
    await settle()
    await clickRail('Pin vertical tabs open')
    await checkWidthMotion()
    assert.equal(page.getBoundingClientRect().left, 240, 'pin reserves space')
    assert.equal(getComputedStyle(rail.querySelector('.browser-rail-action > span')!).opacity, '1', 'docking does not replay the text entrance')
    const count = loopApi.current.browserTabs.length
    const pinned = () => document.querySelector<HTMLElement>('[data-rail="pinned"]')!
    const click = async (label: string) => act(async () => {
        const button = document.querySelector<HTMLButtonElement>(`[data-anchored-menu-popover] [aria-label="${label}"], [data-rail="pinned"] [aria-label="${label}"]`)
        if (!button) throw new Error(`Missing button: ${label}`)
        button.click(); await tick()
    })
    const type = async (value: string) => act(async () => {
        const input = document.querySelector<HTMLInputElement>('input')!
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true })); await tick()
    })
    await click('New tab group')
    await type('Reading')
    assert.equal(document.querySelectorAll('.browser-group-choices [aria-pressed=true]').length, 1, 'starts with the current tab')
    const submitGroup = () => act(async () => { document.querySelector<HTMLButtonElement>('[data-anchored-menu-popover] [type="submit"]')!.click(); await tick() })
    await submitGroup()
    assert.equal(renderedTabs().length, count, 'grouping leaves other tabs reachable')
    await click('Reading')
    assert.equal(renderedTabs().length, count - 1, 'only grouped tabs collapse')
    await act(async () => { rail.querySelector<HTMLButtonElement>('[aria-label="New Browser tab"]')!.click(); await tick(); await tick() })
    assert.equal(pinned().querySelector('[aria-selected=true]')?.closest('[data-accessory-browser-tab-id]')?.getAttribute('data-accessory-browser-tab-id'), loopApi.current.browserTabs.at(-1)?.id, 'the newly created tab is visible while the group stays collapsed')
    assert.equal(renderedTabs().length, count, 'only the grouped tab stays hidden')
    await act(async () => { (window as any).fixtureSetTabOrientation(false); await tick() })
    await act(async () => { (window as any).fixtureSetTabOrientation(true); await tick() })
    assert.ok(pinned().textContent?.includes('Reading'), 'named groups survive switching layouts')
    assert.equal(loopApi.current.browserTabs.length, count + 1, 'the vertical plus creates a live tab')
    await act(async () => { (window as any).fixtureSetTabOrientation(false); await tick() })
    const callsAfterSettle = loopApi.syncInputs.length
    await emit(loopApi, loopApi.current)
    await emit(loopApi, loopApi.current)
    assert.equal(loopApi.syncInputs.length, callsAfterSettle, 'equivalent remote events are idempotent')
    await act(async () => { (globalThis as any).__replaceWorkspaceController(); await tick(); await tick() })
    assert.equal(loopApi.syncInputs.length, callsAfterSettle, 'controller identity changes do not republish unchanged tabs')

    const art = createSyntheticApi(state('art', ['unsplash.com', 'pexels.com', 'youtube.com', 'notion.so', 'dribbble.com'].map((host, i) => tab(`art:${i}`, `https://${host}/`))))
    await mount(art, 'art'); await settle()
    await act(async () => { (window as any).fixtureSetTabOrientation(true); await tick() })
    await click('Close Forest illustrations')
    await click('New tab group'); await type('Browser art'); await click('Add Mountains · Pexels')
    const capture = async (name: string) => { await waitForPaint(220); console.log(`rail-capture:${name}`); await waitForPaint(100) }
    const choices = () => [...document.querySelectorAll<HTMLElement>('.browser-group-choices > button')]
    await capture('create')
    assert.equal(choices().filter(row => row.ariaPressed === 'true').length, 2)
    assert.ok(getComputedStyle(choices()[0]).backgroundColor !== getComputedStyle(choices()[2]).backgroundColor, 'selected rows are highlighted across the row')
    const palette = document.querySelector<HTMLElement>('[aria-label="Group color"]')!
    const swatches = palette.querySelectorAll('button')
    assert.equal(swatches.length, 11)
    assert.ok(swatches[10].getBoundingClientRect().right > palette.getBoundingClientRect().right - 12, 'palette uses the entire popup width')
    await click('Tab group custom color picker')
    await act(async () => {
        const field = document.querySelector<HTMLInputElement>('[aria-label="Tab group hex value"]')!
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '#BC7AF1')
        field.dispatchEvent(new Event('input', { bubbles: true })); await tick()
    })
    await capture('custom')
    const editor = document.querySelector<HTMLElement>('[data-anchored-menu-popover]')!
    assert.ok(editor.scrollHeight <= editor.clientHeight + 1, 'custom palette fits the window without outer scrolling')
    await act(async () => {
        editor.querySelector('input[aria-label="Tab group hex value"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        await tick()
    })
    assert.ok(!document.querySelector('[aria-label="Tab group hex value"]') && editor.isConnected, 'Escape closes just the color controls')
    assert.equal(choices().filter(row => row.ariaPressed === 'true').length, 2, 'editing a custom color keeps selected tabs')
    await submitGroup()
    assert.equal(pinned().querySelector<HTMLElement>('[data-group-target]')!.style.getPropertyValue('--group-color').toLowerCase(), '#bc7af1', 'custom color reaches the group')
    await capture('grouped')
    await click('Browser art'); await click('Tab search'); await type('forest')
    assert.equal(document.querySelectorAll('[role=option] mark').length, 3, 'matching open and closed pages are highlighted')
    const press = async (key: string) => act(async () => {
        const input = document.querySelector('input')!
        input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); await tick()
    })
    await press('ArrowDown'); await capture('search')
    await press('Enter'); await settle()
    assert.equal(art.current.activeBrowserTabId, 'art:2', 'Enter activates the chosen tab')
    await click('Tab search'); await type('unsplash'); await press('Enter'); await settle()
    assert.equal(pinned().querySelector('[aria-label="Browser art"]')?.getAttribute('aria-expanded'), 'true', 'search reveals a collapsed result')
    await click('Tab search'); await type('dribbble'); await press('Enter'); await settle()
    assert.equal(art.current.browserTabs.length, 5, 'a recently closed tab reopens')
    await click('Manage Browser art')
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[role^=menuitem]')].find(button => button.textContent?.includes('Edit group'))!.click(); await tick() })
    assert.equal(document.querySelector('[aria-label="Tab group custom color picker"]')?.getAttribute('aria-pressed'), 'true', 'custom color is selected when reopening')
    await type('Inspiration'); await click('Mint')
    await submitGroup()
    assert.ok(pinned().querySelector('[aria-label="Inspiration"]'), 'group can be renamed')
    const source = pinned().querySelector<HTMLElement>('[data-accessory-browser-tab-id="art:3"]')!
    const target = pinned().querySelector<HTMLElement>('[data-group-target]')!
    source.setPointerCapture = () => {}
    const point = (node: HTMLElement) => ({ clientX: 70, clientY: node.getBoundingClientRect().top + 12, bubbles: true, pointerId: 17, buttons: 1 })
    await act(async () => {
        source.dispatchEvent(new PointerEvent('pointerdown', point(source)))
        source.dispatchEvent(new PointerEvent('pointermove', { ...point(target), buttons: 0 }))
        await tick()
    })
    assert.ok(!target.hasAttribute('data-dropping'), 'a stale pointer without a pressed button cannot drag a tab')
    await act(async () => { source.dispatchEvent(new PointerEvent('pointerdown', point(source))); await tick() })
    await act(async () => { source.dispatchEvent(new PointerEvent('pointermove', point(target))); await tick() })
    assert.ok(target.hasAttribute('data-dropping'), 'drag highlights the destination group')
    await act(async () => { source.dispatchEvent(new PointerEvent('pointerup', point(target))); await tick() })
    assert.ok(target.querySelector('[data-accessory-browser-tab-id="art:3"]'), 'drop joins the group')
    await click('Manage Inspiration')
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[role^=menuitem]')].find(button => button.textContent?.includes('Ungroup tabs'))!.click(); await tick() })
    assert.equal(pinned().querySelector('[data-group-target]'), null)
    assert.equal(renderedTabs().length, 5, 'ungrouping preserves pages')

    const recovery = createSyntheticApi(state('recovery', [tab('recovery:a'), tab('recovery:b')]))
    await mount(recovery, 'recovery'); await settle()
    const publish = recovery.api.syncBrowserTabs
    let attempts = 0
    recovery.api.syncBrowserTabs = async input => {
        if (++attempts === 1) throw new Error('Error processing argument at index 1, conversion failure from ')
        return publish(input)
    }
    await act(async () => { (globalThis as any).__workspaceController.activateTab('recovery:b'); await tick(); await tick() })
    assert.equal(attempts, 2, 'conversion failure retries exactly once')
    assert.equal(recovery.current.activeBrowserTabId, 'recovery:b', 'the failed sync recovers without an error banner')
    const localId = 'browser-normal-local'
    const localA = `${localId}:a`
    const localB = `${localId}:b`
    const localInitial = state(localId, [tab(localA), tab(localB)])
    const localApi = createSyntheticApi(localInitial, { echoLimit: 20 })
    await mount(localApi, localId)
    await settle()
    const beforeClose = localApi.syncInputs.length
    await act(async () => { (globalThis as any).__workspaceController.closeTab(localB); await tick(); await tick() })
    await act(async () => { localApi.emitStale(localInitial); await tick(); await tick() })
    assert.ok(localApi.syncInputs.length > beforeClose, 'a local close reaches main even while the prior remote snapshot still contains the tab')
    assert.deepEqual(localApi.current.browserTabs.map((entry) => entry.id), [localA])
    assert.deepEqual(renderedTabs(), [localA], 'a stale remote echo cannot resurrect a locally closed tab')
    let createdId = ''
    await act(async () => { createdId = (globalThis as any).__workspaceController.createTab(''); await tick(); await tick() })
    assert.ok(localApi.current.browserTabs.some((entry) => entry.id === createdId), 'local create synchronizes')
    await act(async () => { (globalThis as any).__workspaceController.activateTab(localA); await tick(); await tick() })
    assert.equal(localApi.current.activeBrowserTabId, localA, 'local activation synchronizes')
    const pills = [...document.querySelectorAll<HTMLElement>('[data-accessory-browser-tab-id]')]
    assert.equal(pills.length, 2)
    assert.equal(pills[0].style.width, pills[1].style.width, 'Browser tabs have uniform widths regardless of title')
    assert.ok(Number.parseInt(pills[0].style.width, 10) > 112, 'wide Browser windows give each tab more than its minimum width')
    await act(async () => { pills[1].click(); await tick(); await tick() })
    assert.equal(localApi.current.activeBrowserTabId, createdId, 'clicking the pill outside its label selects the tab')
    const inactiveClose = document.querySelector<HTMLElement>(`[data-accessory-browser-tab-id="${localA}"] button[aria-label^="Close"]`)
    assert.ok(inactiveClose)
    await act(async () => { inactiveClose!.click(); await tick(); await tick() })
    assert.equal(localApi.current.activeBrowserTabId, createdId, 'closing an inactive tab does not select it through the pill')
    assert.equal(document.querySelectorAll('[data-accessory-browser-tab-id]').length, 1)
    const wideStrip = document.querySelector<HTMLElement>('[role="tablist"][aria-label="Browser tabs"]')!
    const addTabButton = wideStrip.querySelector<HTMLElement>('[aria-label="New Browser tab"]')!
    assert.ok(addTabButton, 'the add-tab button belongs to the scrolling tab rail')
    assert.ok(Math.abs(addTabButton.getBoundingClientRect().left - document.querySelector<HTMLElement>('[data-accessory-browser-tab-id]')!.getBoundingClientRect().right - 4) < 2, 'with spare room, plus sits directly after the last tab')
    await act(async () => {
        for (let index = 0; index < 12; index++) (globalThis as any).__workspaceController.createTab('')
        headerSlot!.style.width = '250px'
        window.dispatchEvent(new Event('resize'))
        await tick()
        await tick()
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 220)) })
    const narrowStrip = document.querySelector<HTMLElement>('[role="tablist"][aria-label="Browser tabs"]')!
    const narrowPills = [...narrowStrip.querySelectorAll<HTMLElement>('[data-accessory-browser-tab-id]')]
    assert.equal(narrowPills.length, 13, 'the Browser strip renders tabs beyond the old eight-tab ceiling')
    assert.equal(localApi.current.browserTabs.length, 13, 'the accessory sync keeps every Browser tab')
    assert.ok(narrowPills.every((pill) => pill.style.width === '112px'), 'crowded Browser tabs share the readable minimum width')
    assert.ok(addTabButton.className.includes('before:pointer-events-none'), 'overflowing tabs fade beneath the pinned plus')
    assert.ok(narrowStrip.scrollWidth > narrowStrip.clientWidth, 'crowded tabs overflow inside the strip')
    narrowStrip.scrollLeft = 0
    const visibleRight = narrowStrip.getBoundingClientRect().left + narrowStrip.clientWidth
    const addBounds = addTabButton.getBoundingClientRect()
    assert.ok(addBounds.right <= visibleRight + 1 && addBounds.right >= visibleRight - 8, 'the plus sticks to the visible rail edge when tabs overflow')
    assert.ok(addBounds.width > 0, 'the add-tab button remains visible during overflow')
    headerSlot!.style.width = '900px'

    const transferId = 'browser-normal-transfer'
    const transferA = `${transferId}:a`
    const transferB = `${transferId}:incoming`
    const transferApi = createSyntheticApi(state(transferId, [tab(transferA)]), { echoLimit: 20 })
    await mount(transferApi, transferId)
    await settle()
    const incomingStart = transferApi.syncInputs.length
    await emit(transferApi, state(transferId, [tab(transferB, 'https://incoming.test/'), tab(transferA)], transferB))
    await settle()
    assert.ok(renderedTabs().includes(transferB), 'an incoming live transfer is added locally')
    assert.deepEqual(renderedTabs(), [transferB, transferA], 'cross-window drop placement reaches the rendered tab order')
    assert.ok(transferApi.syncInputs.slice(incomingStart).every((input) => input.tabs.some((entry) => entry.id === transferB)), 'no post-transfer sync drops the incoming live tab')

    const outgoingStart = transferApi.syncInputs.length
    await emit(transferApi, state(transferId, [tab(transferA)], transferA))
    await settle()
    assert.ok(!renderedTabs().includes(transferB), 'an outgoing transfer is removed locally')
    assert.ok((globalThis as any).__transferredCloses.some((entry: any) => entry.id === transferB && entry.transferred), 'outgoing transfer removal keeps native guest ownership intact')
    assert.ok(transferApi.syncInputs.slice(outgoingStart).every((input) => !input.tabs.some((entry) => entry.id === transferB)), 'outgoing transfer acknowledgement cannot reintroduce the departed tab')

    const lastSourceId = 'browser-normal-last-source'
    const departedLastTab = `${lastSourceId}:a`
    const lastSourceApi = createSyntheticApi(state(lastSourceId, [tab(departedLastTab)]), { echoLimit: 20 })
    await mount(lastSourceApi, lastSourceId)
    await settle()
    await emit(lastSourceApi, state(lastSourceId, [], null))
    await settle()
    assert.ok(!renderedTabs().includes(departedLastTab), 'removing the source window last tab cannot resurrect the transferred guest')
    assert.equal(lastSourceApi.current.browserTabs.length, 1, 'the source window synchronizes its fresh local replacement tab')
    assert.ok((globalThis as any).__transferredCloses.some((entry: any) => entry.id === departedLastTab && entry.transferred), 'last-tab source removal also preserves native guest ownership')

    const raceId = 'browser-normal-race'
    const raceA = `${raceId}:a`
    const raceIncoming = `${raceId}:incoming`
    const stale = state(raceId, [tab(raceA)], raceA)
    const newer = state(raceId, [tab(raceA), tab(raceIncoming, 'https://race.test/')], raceIncoming)
    const raceApi = createSyntheticApi(stale, { deferredGet: true, echoLimit: 20 })
    await mount(raceApi, raceId)
    await emit(raceApi, newer)
    await act(async () => { raceApi.resolveGet(stale); await tick(); await tick() })
    await settle()
    assert.ok(renderedTabs().includes(raceIncoming), 'a late initial getState result cannot overwrite a newer onChanged transfer')
    assert.ok(raceApi.syncInputs.every((input) => input.tabs.some((entry) => entry.id === raceIncoming)), 'bootstrap races never publish a state that drops the incoming tab')

    console.log('Accessory Browser React synchronization: bounded loop, idempotence, local mutations, transfers, and bootstrap race: ok')
}

run().catch((error) => {
    console.error('rail-failed:' + String(error?.stack || error))
})
