import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { MemoryRouter, useLocation } from 'react-router-dom'
import testImage from '../../resources/accessories/browser.png'
import { SettingsProvider } from '@/lib/settings'
import { UiPartsRuntime } from '@/components/ui-parts/UiPartsRuntime'
import { BrowserProfileChooser } from '@/pages/accessories/BrowserProfileChooser'
import { DevScopePortfolio } from '@/pages/accessories/DevScopePortfolio'
import AppearanceSettings, { type AppearanceSettingsView } from '@/pages/settings/AppearanceSettings'

const root = createRoot(document.querySelector('#root')!)
const wait = (ms = 65) => new Promise(resolve => setTimeout(resolve, ms))
function check(pass: unknown, label: string) { if (!pass) throw new Error(label) }
function get<T extends HTMLElement = HTMLElement>(selector: string): T {
    const node = document.querySelector<T>(selector)
    if (!node) throw new Error('Missing ' + selector)
    return node
}
async function waitFor(selector: string) {
    for (let i = 0; i < 100; i++) {
        if (document.querySelector(selector)) return
        await wait(40)
    }
    throw Error('Timed out waiting for ' + selector + ' on ' + document.body.innerText.slice(0, 140))
}
function click(label: string) {
    const node = [...document.querySelectorAll<HTMLButtonElement>('button, [role="menuitem"]')].find(button =>
        button.textContent?.trim() === label || button.title === label || button.getAttribute('aria-label') === label)
    if (!node || node.disabled) throw Error('Missing enabled ' + label)
    node.focus()
    node.click()
}
function change(selector: string, value: string) {
    const node = get<HTMLInputElement | HTMLSelectElement>(selector)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}

const names = ['Atlas', 'Calendar', 'Signals', 'Northwind', 'Microphone monitor', 'Pine', 'Skyline', 'Archive reader',
    'Mapping service', 'Field recorder', 'Scripts', 'Dashboard', 'Changelog', 'Studio']
const projects = names.map((name, index) => ({
    name, path: '/code/' + name, type: ['node', 'python', 'rust', 'go'][index % 4],
    frameworks: index % 4 === 0 ? ['typescript', 'react'] : [], lastModified: Date.now() - (index + 1) * 650000,
}))
const profiles: { id: string; name: string; avatar?: string }[] = [{ id: 'home', name: 'Personal' }, { id: 'local', name: 'Local' }, { id: 'profile-work', name: 'Work' }]
const opens: Array<{ sessionMode: string; profileId?: string }> = []
let closeCount = 0
let revision = 0
const settings: Record<string, unknown> = { projectsFolder: '', additionalFolders: [] }
const read = () => ({ success: true, snapshot: { revision, desktopLegacyMigrationComplete: true, settings: structuredClone(settings) } })
const gitBatches: string[][] = []
let editorChecks = 0
Object.assign(window, { devscope: {
    preferences: {
        get: async () => read(), onChanged: () => () => {},
        update: async ({ patch }: {patch: object}) => { Object.assign(settings, patch); revision++; return read() }
    },
    secrets: { migrateLegacyHostedAiKeys: async () => ({ success: false }) },
    accessories: {
        listProfiles: async () => ({ success: true, profiles: structuredClone(profiles) }),
        saveProfile: async ({ id, ...patch }: {id?: string; name?: string; avatar?: string}) => {
            if (profiles.some(p => p.name === patch.name && p.id !== id)) return { success: false, error: 'Duplicate name' }
            const profile = { name: '', ...profiles.find(p => p.id === id), id: id ?? 'profile-new', ...patch }
            if (id) profiles[profiles.findIndex(p => p.id === id)] = profile
            else profiles.push(profile)
            return { success: true, profile }
        },
        open: async (options: typeof opens[number]) => { opens.push(options); return { success: true } },
    },
    window: { close: () => { closeCount++ } },
    listInstalledIdes: async () => { editorChecks++; return { success: true, ides: [{ id: 'code', name: 'Code' }] } },
    getProjectsGitOverview: async (batch: string[]) => {
        gitBatches.push(batch)
        return { success: true, items: batch.map((path, index) => ({ path, isGitRepo: index !== 2,
            branch: index === 0 ? 'feature/sidebar' : 'main', changedCount: index === 0 ? 3 : 0, unpushedCount: index === 0 ? 2 : 0 })) }
    },
} })

function SettingsPage() {
    const view = useLocation().pathname.split('/').at(-1) as AppearanceSettingsView
    return <div className="zyra-settings-shell flex h-screen">
        <section className="settings-content-scrollbar min-w-0 flex-1 overflow-y-auto bg-[var(--settings-bg)]">
            <AppearanceSettings view={view} />
        </section>
    </div>
}

async function placeWallpaper() {
    const data = new DataTransfer()
    data.items.add(new File([await (await fetch(testImage)).blob()], 'Example.png', { type: 'image/png' }))
    const picker = get<HTMLInputElement>('input[type="file"]')
    picker.files = data.files
    picker.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor('[data-wallpaper-image]')
    change('input[aria-label="Wallpaper opacity"]', '35')
    await wait()
    check(get('[data-wallpaper-image]').style.opacity === '0.35', 'Preview actual wallpaper opacity')
}

let sequence = 0
async function paint(screen: string) {
    settings.theme = screen.endsWith('-light') ? 'light' : 'dark'
    const tools = ['portfolio', 'cards', 'menu', 'empty'].includes(screen)
    const chooser = screen.startsWith('profile') || screen === 'create'
    if (tools) {
        sessionStorage.clear()
        localStorage.setItem('zyra:devscope:portfolio:v1', JSON.stringify({ added: screen === 'empty' ? [] : projects, roots: [] }))
    }
    const path = '/settings/app/appearance/layout' + (screen === 'layout' ? '' : '/' + (screen === 'arrange' ? 'interface' : screen === 'image' ? 'wallpaper' : screen))
    flushSync(() => root.render(<SettingsProvider key={String(settings.theme)}><MemoryRouter key={++sequence} initialEntries={[path]}>
        <UiPartsRuntime>
            {chooser ? <BrowserProfileChooser /> : tools ? <div className="flex h-screen flex-col"><DevScopePortfolio /></div> : <SettingsPage />}
        </UiPartsRuntime>
    </MemoryRouter></SettingsProvider>))
    await document.fonts.ready
    await wait(120)
    if (screen === 'wallpaper' || screen === 'image') await waitFor('input[type="file"]')
    if (screen === 'interface' || screen === 'arrange') await waitFor('[data-ui-inspector]')
    if (screen.endsWith('-light')) check(document.body.classList.contains('light'), 'Light theme')
    if (screen.startsWith('profile-avatar')) click('Change avatar for Home')
    if (screen === 'profile-edit') click('Rename Studio')
    if (screen === 'create') click('Add profile')
    if (screen === 'image') await placeWallpaper()
    if (screen === 'cards') click('Card view')
    if (screen === 'menu') click('Project actions for Atlas')
    if (screen === 'interface' || screen === 'arrange') {
        change('[aria-label="Area to customize"]', 'sidebar.chatRow')
        await wait()
        change('[aria-label="Row layout"]', 'Focus')
        await wait()
        if (screen === 'arrange') get('summary').click()
    }
    await wait(120)
    check(document.body.innerText.trim().length > 15, 'Empty screen ' + screen)
    check(document.documentElement.scrollWidth <= innerWidth + 1, screen + ' exceeds viewport')
    for (const node of document.querySelectorAll<HTMLElement>('button:not([hidden]),select,[data-ui-inspector],.browser-profile-row')) {
        const box = node.getBoundingClientRect()
        if (box.width && !node.closest('[inert]')) check(box.left >= -1 && box.right <= innerWidth + 1,
            screen + ' clipped ' + (node.getAttribute('aria-label') ?? node.textContent) + ' at ' + box.right)
    }
}

async function run() {
    await paint('profiles')
    click('Rename Local'); await wait()
    check(document.activeElement === get('#profile-name') && document.querySelectorAll('.browser-profile-row').length === 3, 'Inline edit')
    change('#profile-name', 'Work'); await wait(); click('Save'); await wait()
    check(get('[role="alert"]').textContent === 'Duplicate name', 'Duplicate')
    change('#profile-name', 'Home'); await wait(); click('Save'); await wait()
    click('Change avatar for Home'); await wait(); click('Moon'); await wait()
    check(profiles[1].avatar === 'moon', 'Manual selection')
    click('Change avatar for Home'); await wait()
    const upload = get<HTMLInputElement>('.profile-options input')
    for (const blob of [new Blob([]), await (await fetch(testImage)).blob()]) {
        const files = new DataTransfer()
        files.items.add(new File([blob], 'avatar.png', { type: 'image/png' }))
        upload.files = files.files
        upload.dispatchEvent(new Event('change', { bubbles: true }))
        await waitFor(blob.size ? '.browser-profile-avatar canvas' : '[role="alert"]')
    }
    check(profiles[1].avatar?.length === 27653, 'Bounded pixels')
    click('Change avatar for Home'); await wait(); click('Automatic'); await wait()
    check(profiles[1].avatar === 'automatic', 'Automatic selection')
    click('Rename Personal'); await wait()
    change('#profile-name', 'Discard'); await wait()
    get('#profile-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait()
    check(get('[aria-label="Rename Personal"]'), 'Escape')
    click('Rename Work'); await wait()
    change('#profile-name', 'Studio'); await wait(); click('Save'); await wait()
    check(!opens.length && get('[aria-label="Rename Studio"]'), 'Rename must not launch')
    click('Add profile'); await wait()
    change('#profile-name', 'Weekend'); await wait(); click('Create and open'); await wait()
    check(opens[0]?.profileId === 'profile-new' && closeCount === 1, 'Open after creation')
    click('Incognito'); await wait()
    click('Home'); await wait()
    check(opens[2]?.profileId === 'local', 'One-click Local')
    check(opens[1]?.sessionMode === 'incognito' && !opens[1].profileId && closeCount === 3, 'Incognito handoff')
    await paint('portfolio')
    check(!editorChecks, 'Do not enumerate editors before the menu opens')
    check(gitBatches.flat().length === 12 && gitBatches.every(batch => batch.length <= 4), 'Git should check one visible page in small batches')
    click('Project actions for Calendar'); await wait()
    check(editorChecks === 1, 'Load editor choices only on demand')
    click('Pin to top'); await wait()
    check(get('[aria-label="Unpin Calendar"]') && document.body.innerText.indexOf('Calendar') < document.body.innerText.indexOf('Atlas'), 'Pinned order')
    change('[aria-label="Search projects"]', 'react'); await wait()
    check(!document.body.innerText.includes('/code/Calendar') && document.body.innerText.includes('/code/Atlas'), 'Technology search')
    change('[aria-label="Search projects"]', 'does-not-exist'); await wait()
    check(document.body.innerText.includes('No matching projects'), 'Empty search')
    await paint('layout')
    get('a[href$="/layout/interface"]').click(); await wait(130)
    await waitFor('[data-ui-inspector]')
    await paint('interface')
    click('Apply'); await wait(120)
    check((settings.appearanceUiParts as any)?.sidebarRowLayout?.top, 'Layout must go through the preferences owner')
    click('Undo'); await wait()
    await paint('image')
    check(!settings.appearanceChatWallpaper, 'Image preview must be local until applied')
    click('Apply wallpaper'); await wait()
    check((settings.appearanceChatWallpaper as any).opacity === 35, 'Saved opacity')
    await paint('wallpaper')
    check(get('[data-wallpaper-image]').style.opacity === '0.35', 'Reload wallpaper')
    click('Remove image'); await wait(); click('Discard'); await wait()
    check(get('[data-wallpaper-image]'), 'Discard removal')
    click('Remove image'); await wait(); click('Apply removal'); await wait()
    check(!(settings.appearanceChatWallpaper as any).asset, 'Apply removal')
    console.log('PASS: profile handoff, portfolio, layout navigation and preferences')
}

Object.assign(window, { surfaces: { paint, run } })
