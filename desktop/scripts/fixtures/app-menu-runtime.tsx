import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import TitleBar from '../../src/renderer/src/components/layout/TitleBar'
import { notifyPluginsEnabled } from '../../src/renderer/src/pages/plugins/usePluginsEnabled'
import { AssistantTitleBarProvider } from '../../src/renderer/src/lib/assistant/assistant-title-bar'
import { resolveThemeTokens } from '../../src/renderer/src/lib/settings-theme-semantics'
import { getThemeDefinition } from '../../src/renderer/src/lib/settings-theme-catalog'
import type { RuntimeActivationStatus } from '../../src/shared/runtime-activation'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const root = createRoot(document.getElementById('root')!)
const listeners = new Set<(state: RuntimeActivationStatus) => void>()
let state: RuntimeActivationStatus
const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message) }
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })
const trigger = () => document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!
const label = () => trigger().querySelector('span')!
const firstItem = () => document.querySelector<HTMLButtonElement>('[role="menu"] [role="menuitem"]')!
let refreshes = 0
const initial = (): RuntimeActivationStatus => ({ phase: 'ready', connection: 'connected', lastConfirmedAt: new Date().toISOString(), installation: { kind: 'installed', label: 'Installed' } })
;(window as any).devscope = {
    runtimeActivation: {
        getState: async () => state,
        onStateChange: (listener: (next: RuntimeActivationStatus) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
        refresh: async () => { refreshes++; state = initial(); listeners.forEach(listener => listener(state)); return state }
    },
    assistant: { getPluginCatalog: async () => ({ success:true, catalog:{ pluginsEnabled:true, pluginsOptedIn:true } }) },
    get agentControl() { throw new Error('The title bar must not observe computer use') },
    window: { minimize: () => {}, maximize: () => {}, close: () => {} }
}
const theme = (light = false) => {
    for (const [key, value] of Object.entries(resolveThemeTokens(getThemeDefinition(light ? 'paper-light' : 'vercel').tokens))) {
        document.documentElement.style.setProperty('--color-' + key.replace(/[A-Z]/g, char => '-' + char.toLowerCase()), value)
    }
    document.documentElement.className = light ? 'light' : 'dark'
    document.body.className = light ? 'light' : ''
    document.documentElement.style.colorScheme = light ? 'light' : 'dark'
}
function Location() { return <output hidden id="location">{useLocation().pathname}</output> }
const click = async (node: HTMLElement | null) => { check(node, 'click target exists'); await act(async () => node!.click()); await flush() }
const update = async (patch: Partial<RuntimeActivationStatus>) => { state = { ...state, ...patch }; await act(async () => listeners.forEach(listener => listener(state))); await flush() }
const open = async () => { if (trigger().getAttribute('aria-expanded') !== 'true') await click(trigger()) }
;(window as any).appMenuReview = {
    preview: async (view = 'connected') => {
        ;(window as any).testPlatform = view === 'mac' ? 'darwin' : view === 'linux' ? 'linux' : 'win32'
        theme(view === 'light'); state = initial()
        await act(async () => root.render(<MemoryRouter key={Math.random()} initialEntries={['/assistant']}><AssistantTitleBarProvider><TitleBar /><Location /></AssistantTitleBarProvider></MemoryRouter>))
        await flush(); await update({}); await open()
        if (view === 'accessories') await click(document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-haspopup="menu"]'))
        if (view === 'disconnected') await update({ phase: 'failed', connection: 'disconnected' })
        if (view === 'connecting') await update({ phase: 'checking', connection: 'connecting' })
        if (view === 'update') await update({ updatePending: true })
    },
    run: async () => {
        await (window as any).appMenuReview.preview()
        check(firstItem().textContent?.includes('New chat'), 'healthy menu opens directly on New chat')
        check(trigger().title.includes('Installed · Connected'), 'installation detail stays in the tooltip')
        check(label().style.color.includes('status-success') && label().textContent === 'Zyra', 'healthy connection colors the name')
        check(!document.querySelector('[role="menu"]')?.textContent?.includes('Connected'), 'no dedicated connected row')
        for (const label of ['New chat', 'Search', 'Accessories', 'Plugins', 'Settings', 'View']) check([...document.querySelectorAll('[role="menuitem"]')].some(node => node.textContent?.includes(label)), 'existing menu action remains: ' + label)
        await update({ updatePending: true })
        check(firstItem().textContent?.includes('New chat') && label().style.color.includes('status-success'), 'a deferred update does not change connection health or add a row')
        check(trigger().getAttribute('aria-label')?.includes('agent update deferred'), 'update state is available to assistive technology')
        await update({ updatePending: false, phase: 'checking', connection: 'connecting' })
        check(firstItem().textContent?.includes('New chat') && label().style.color.includes('status-warning'), 'connecting changes only the name color')
        await update({ phase: 'failed', connection: 'disconnected' })
        check(firstItem().textContent?.includes('Reconnect') && label().style.color.includes('status-danger'), 'disconnect offers recovery')
        await click(firstItem())
        check(refreshes === 1 && firstItem().textContent?.includes('New chat'), 'reconnect refreshes once and removes the action')
        await update({ phase: 'ready', connection: 'connected', lastConfirmedAt: new Date(Date.now() - 90_000).toISOString() })
        check(firstItem().textContent?.includes('Status stale'), 'stale state is not presented as connected')
        await click(firstItem()); check(document.getElementById('location')?.textContent === '/settings/about', 'status opens the real About page route')
        check(!document.querySelector('[role="menu"]'), 'selection closes the app menu')
        await (window as any).appMenuReview.preview(); await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); await flush()
        check(!document.querySelector('[role="menu"]'), 'Escape still dismisses the menu')
        const item = (name:string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node=>node.textContent?.trim()===name)
        await act(async()=>notifyPluginsEnabled(false))
        await open()
        check(!item('Plugins'),'Opted-out plugins stay hidden')
        await act(async()=>notifyPluginsEnabled(true))
        check(item('Plugins'),'Opted-in plugins are reachable')
        const host=window as any
        for(const browser of [false,true]) for(const consent of [false,true]) {
            host.testBrowser=browser
            host.voiceEnabled=consent
            await host.appMenuReview.preview()
            if (!browser) {
                await click(item('Accessories') ?? null)
                for(const label of ['Browser','Terminal','File Explorer','DevScope']) check(item(label),'Accessory remains available: '+label)
                check(!item('Incognito Browser'), 'Incognito belongs to the Browser chooser')
            }
            check(!item('Voice Lab'),'Voice Lab stays out of the app menu even after opt-in on '+(browser?'web':'desktop'))
        }
        host.testBrowser=false
        for (const platform of ['mac', 'linux', 'windows']) {
            await host.appMenuReview.preview(platform)
            const buttons = document.querySelectorAll<HTMLElement>('[data-shortcut-command="app.sidebar"]')
            const toggle = buttons[0].getBoundingClientRect()
            const app = trigger().getBoundingClientRect()
            check(buttons.length === 1, 'One sidebar toggle')
            check(platform === 'mac' ? app.left >= 76 && toggle.left >= app.right : toggle.right <= app.left, 'Sidebar position for ' + platform)
            check(platform === 'mac' ? Boolean(trigger().compareDocumentPosition(buttons[0]) & Node.DOCUMENT_POSITION_FOLLOWING)
                : Boolean(buttons[0].compareDocumentPosition(trigger()) & Node.DOCUMENT_POSITION_FOLLOWING), 'Keyboard order for ' + platform)
        }
        host.voiceEnabled=false
        console.log('PASS: desktop and browser menu preferences, no control subscription')
        console.log('PASS: real TitleBar menu, live connection states, pending update, metadata, existing actions, status navigation and Escape')
    },
    bounds: () => {
        const row = firstItem(), rect = row.getBoundingClientRect()
        check(trigger().children.length === 2 && label().textContent && trigger().lastElementChild?.tagName === 'svg', 'only the name and chevron are displayed')
        check(row.scrollWidth <= row.clientWidth, 'first menu row does not overflow')
        for (const node of row.querySelectorAll<HTMLElement>('span,svg')) {
            const box = node.getBoundingClientRect()
            check(box.left >= rect.left && box.right <= rect.right + 1, 'status contents fit the menu row')
        }
    }
}
