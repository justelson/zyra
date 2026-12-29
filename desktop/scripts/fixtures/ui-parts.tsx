import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SettingsRow } from '../../src/renderer/src/pages/settings/settings-layout'
import { UiPartsInspector } from '../../src/renderer/src/components/ui-parts/UiPartsInspector'
import { DETAILS_ROUTE, UiPartsRuntime } from '../../src/renderer/src/components/ui-parts/UiPartsRuntime'
import { AssistantSessionTitleText } from '../../src/renderer/src/pages/assistant/AssistantSessionTitleText'

let activations = 0
function Surface() {
    const { pathname } = useLocation()
    return <>
        <div data-test-row data-zyra-part="sidebar.chatRow" data-row-layout="standard" data-zyra-state="selected working" onClick={() => activations++}>
            <AssistantSessionTitleText sidebar title="Test chat" />
        </div>
        <SettingsRow title="Example setting" />
        <SettingsRow title="Second setting" />
        {pathname === DETAILS_ROUTE && <UiPartsInspector />}
    </>
}
createRoot(document.getElementById('root')!).render(<MemoryRouter initialEntries={[DETAILS_ROUTE]}>
    <UiPartsRuntime><Surface /></UiPartsRuntime>
</MemoryRouter>)

const tick = () => new Promise(resolve => setTimeout(resolve, 60))
const button = (name: string) => {
    const b = Array.from(document.querySelectorAll('button')).find(b => b.textContent === name)
    if (!b || b.disabled) throw Error(`Missing enabled button ${name}`)
    b.click()
}
const check = (value: unknown, msg: string) => { if (!value) throw Error(msg) }
const select = (selector: string, value: string) => {
    const field = document.querySelector<HTMLSelectElement>(selector)!
    field.value = value
    field.dispatchEvent(new Event('change', { bubbles: true }))
}
Object.assign(window, { runPerformanceBenchmark: async () => {
    await tick()
    const settingsRow = document.querySelector('[data-zyra-part="settings.row"]')!
    check(getComputedStyle(settingsRow).backgroundColor === 'rgb(24, 56, 72)' && getComputedStyle(settingsRow).borderRadius === '12px', 'Cold-start agent override')
    const row = document.querySelector<HTMLElement>('[data-test-row]')!
    const compact = () => Math.abs(parseFloat(getComputedStyle(row).height) - 26.4) < 1
    const picker = '[aria-label="Area to customize"]'
    select('#ui-edit-density', 'compact')
    await tick()
    check(compact(), 'Density preview')
    select('[aria-label="Row layout"]', 'Title first')
    await tick()
    check(document.querySelector('[data-row-line="top"] [data-row-item="title"]'), 'Custom layout reaches the preview')
    button('Show saved appearance')
    await tick()
    check(!compact(), 'Saved comparison restores previous rendering')
    button('Show proposed appearance')
    await tick()
    check(compact(), 'Draft survives comparison')
    select(picker, 'settings.row')
    await tick()
    button('Pick in chat')
    await tick()
    check(!document.querySelector('[data-ui-inspector]'), 'Chat has no floating inspector')
    ;(document.querySelector('[data-zyra-part="sidebar.chatRow.title"] > span') as HTMLElement).click()
    await tick()
    check(document.querySelector<HTMLSelectElement>(picker)?.value === 'sidebar.chatRow' && !activations, 'Pick resolves to editable parent without activating chat')
    check(compact(), 'Unapplied changes survive a pick')
    button('Apply')
    await tick()
    button('Undo')
    await tick()
    check(!compact(), 'Undo restores the original')
    select('#ui-edit-density', 'compact')
    await tick()
    button('Discard')
    await tick()
    check(!compact(), 'Discard restored the original')
    return { pick: true, layout: true, preview: true, apply: true, undo: true, discard: true }
} })
