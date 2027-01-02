import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter, Link, Navigate, useLocation } from 'react-router-dom'
import { ArrowLeft, AudioLines, ChevronDown, ChevronRight, GitBranch, KeyRound, Moon, Palette, PanelLeft, RotateCcw, Search, SlidersHorizontal, Sun, X } from 'lucide-react'
import { SettingsPageTabs } from '../../pages/settings/SettingsPageTabs'
import { SettingsButton, SettingsPageContainer } from '../../pages/settings/settings-layout'
import { SETTINGS_PAGE_VIEWS } from '../../pages/settings/settings-page-views'
import { Workspace, useReview } from './context'
import { scenes, type Scene } from './samples'
import { Connections } from './Connections'
import { Limits, Usage } from './Activity'
import { Models } from './Models'
import { Appearance, ChatDefaults, Draft, Voice, Writing } from './Related'
import { Mark } from './Row'

const base = '/settings/providers'
const destinations = [
    { label: 'Appearance', path: '/settings/app/appearance', group: 'App', icon: Palette, tags: 'theme light dark motion' },
    { label: 'Chats', path: '/settings/assistant/chat-defaults', group: 'Assistant', icon: SlidersHorizontal, tags: 'title defaults messages' },
    { label: 'Providers', path: base, group: 'Assistant', icon: KeyRound, tags: 'connect accounts keys' },
    { label: 'Voice', path: '/settings/assistant/voice', group: 'Assistant', icon: AudioLines, tags: 'dictation' },
    { label: 'Git writing', path: '/settings/providers/writing', group: 'Workspace', icon: GitBranch, tags: 'commit messages pull requests services' }
]
const scenarios = Object.keys(scenes) as Scene[]
const views = SETTINGS_PAGE_VIEWS.providers

function Body({ scene }: { scene: Scene }) {
    const { phase, refresh } = useReview()
    const { pathname } = useLocation()
    if (phase === 'loading') return <div role="status" className="pv-loading">Checking connections…{[1,2,3].map(k => <div key={k} />)}</div>
    if (phase === 'error') return <div role="alert" className="pv-warning"><span>Couldn’t load the sample connections. Your settings haven’t changed.</span><SettingsButton onClick={refresh}>Retry</SettingsButton></div>
    switch (pathname) {
        case base: return <Connections />
        case base + '/models': return <Models />
        case base + '/limits': return <Limits />
        case base + '/usage': return <Usage empty={scene === 'empty'} />
        default: return <Navigate replace to={base} />
    }
}

function Sidebar({ close, active }: { close: () => void; active: string }) {
    const [search, setSearch] = useState('')
    const query = search.trim().toLowerCase()
    const links = query ? [...destinations, ...views.map(view => ({ path: view.to, label: view.label, group: 'Providers', icon: ChevronRight, tags: view.id }))].filter(row =>
        (row.label + ' ' + row.tags).toLowerCase().includes(query)) : destinations
    return <aside className="zyra-sidebar-surface pv-sidebar" aria-label="Settings" onKeyDown={event => {
        if (event.key === 'Escape') { if (search) setSearch(''); else close() }
    }}>
        <label className="pv-search"><Search size={14} />
            <input value={search} onChange={e => setSearch(e.target.value)} aria-label="Find settings" placeholder="Find settings"
                onKeyDown={event => { if (event.key === 'Enter' && query) event.currentTarget.closest('aside')?.querySelector('a')?.click() }} />
            {search && <button aria-label="Clear search" onClick={() => setSearch('')}><X size={13} /></button>}
        </label>
        <nav aria-label="Settings sections" className="pv-nav">
            {links.map(({ label, group, icon: Icon, path }, i) => <div key={label}>
                {links[i-1]?.group !== group && <h3>{group}</h3>}
                <Link to={path} aria-current={active === path && (path !== base || label === 'Providers') ? 'page' : undefined}
                    onClick={() => { setSearch(''); if (matchMedia('(max-width: 840px)').matches) close() }}>
                    <Icon size={15} strokeWidth={1.7} />{label}
                </Link>
            </div>)}
            {!links.length && <p>No matching settings</p>}
        </nav>
        <Link className="pv-return" to="/draft" onClick={() => { if (matchMedia('(max-width: 840px)').matches) close() }}><ArrowLeft size={15} />Back to chats</Link>
    </aside>
}

function Review() {
    const { pathname } = useLocation()
    const [light, setLight] = useState(false)
    const [motion, setMotion] = useState(false)
    const [show, setShow] = useState(() => !matchMedia('(max-width: 840px)').matches)
    const [scene, setScene] = useState<Scene>('standard')
    const [reset, setReset] = useState(0)
    const content = useRef<HTMLElement>(null)
    const nav = useRef<HTMLButtonElement>(null)
    const providerPage = views.some(v => v.to === pathname)
    const current = destinations.find(item => item.path === (providerPage ? base : pathname))
    const composer = pathname === '/draft'
    const chooseScene = (next: Scene) => {
        setScene(next); setReset(n => n + 1)
    }
    useEffect(() => {
        const mobile = matchMedia('(max-width: 840px)')
        const change = () => setShow(!mobile.matches)
        mobile.addEventListener('change', change)
        return () => mobile.removeEventListener('change', change)
    }, [])
    useEffect(() => {
        document.documentElement.classList.toggle('light', light)
        document.documentElement.classList.toggle('dark', !light)
    }, [light])
    useEffect(() => { document.body.classList.toggle('zyra-reduce-motion', motion) }, [motion])
    useEffect(() => { content.current?.scrollTo(0, 0) }, [pathname, scene, reset])
    const close = () => { setShow(false); nav.current?.focus() }
    if (!current && !composer) return <Navigate replace to={base} />
    const toggleTheme = () => setLight(previous => !previous)
    return <div className="zyra-settings-shell pv-app">
        <header className="pv-header">
            {!composer && <button className="pv-icon" ref={nav} aria-label="Toggle sidebar" aria-expanded={show} onClick={() => setShow(!show)}><PanelLeft size={15} /></button>}
            <Link className="pv-brand" to={base}><Mark id="zyra" size={18} />Zyra</Link>
            <span className="pv-crumb">/</span><span className="pv-header-title">{composer ? 'New chat' : 'Settings'}</span>
            <div className="pv-preview">
                <label className="pv-scenes" title="Choose a sample scenario">
                    <span>Preview</span><span className="pv-scene-name">{scenes[scene]}</span><ChevronDown size={13} />
                    <select value={scene} onChange={e => chooseScene(e.target.value as Scene)} aria-label="Preview scenario">
                        {scenarios.map(key => <option key={key} value={key}>{scenes[key]}</option>)}
                    </select>
                </label>
                <button className="pv-icon" aria-label="Reset preview" title="Reset sample data" onClick={() => chooseScene('standard')}><RotateCcw size={14} /></button>
                <button className="pv-icon" aria-label={light ? 'Dark theme' : 'Light theme'} title="Switch theme" onClick={toggleTheme}>{light ? <Moon size={15} /> : <Sun size={15} />}</button>
            </div>
        </header>
        <Workspace key={reset} scene={scene}>
            <div className="pv-body">
                {!composer && show && <>
                    <button className="pv-scrim" aria-label="Close sidebar" onClick={close} />
                    <Sidebar active={current?.path ?? ''} close={close} />
                </>}
                <main ref={content} className="settings-content-scrollbar">
                    {composer ? <Draft /> :
                        <SettingsPageContainer title={current?.label} navigation={providerPage ? <SettingsPageTabs family="providers" /> : <></>}>
                            {providerPage ? <Body scene={scene} /> : current?.label === 'Chats' ? <ChatDefaults />
                                : current?.label === 'Voice' ? <Voice /> : current?.label === 'Git writing' ? <Writing />
                                    : <Appearance light={light} onTheme={toggleTheme} motion={motion} onMotion={() => setMotion(old => !old)} />}
                        </SettingsPageContainer>}
                </main>
            </div>
        </Workspace>
    </div>
}

createRoot(document.getElementById('root')!).render(<HashRouter><Review /></HashRouter>)
