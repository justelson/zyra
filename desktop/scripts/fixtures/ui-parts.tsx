import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SettingsRow } from '../../src/renderer/src/pages/settings/settings-layout'
import { UiPartsInspector } from '../../src/renderer/src/components/ui-parts/UiPartsInspector'
import { DETAILS_ROUTE, UiPartsRuntime } from '../../src/renderer/src/components/ui-parts/UiPartsRuntime'
import { AssistantSessionTitleText } from '../../src/renderer/src/pages/assistant/AssistantSessionTitleText'
import { AssistantAttachmentImageCard } from '../../src/renderer/src/pages/assistant/AssistantAttachmentImageCard'
import { UI_PARTS } from '../../src/shared/ui-parts'

let activations = 0
function Surface() {
    const { pathname } = useLocation()
    return <>
        <div data-test-row data-zyra-part="sidebar.chatRow" data-row-layout="standard" data-zyra-state="selected working" onClick={() => activations++}>
            <AssistantSessionTitleText sidebar title="Test chat" />
        </div>
        <SettingsRow title="Example setting" />
        <SettingsRow title="Second setting" />
        <AssistantAttachmentImageCard name="Sketch" presentation="card" removable src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" widthClassName="w-32" heightClassName="h-8" onRemove={() => activations++} />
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
Object.assign(window, { runPerformanceBenchmark: async ({ css }: { css: string }) => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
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
    const value = (id: string) => document.querySelector<HTMLSelectElement>('#ui-edit-' + id)!.value
    const sample = () => document.querySelector<HTMLElement>('[data-interface-sample] [data-hover-actions]')!
    const opacity = () => getComputedStyle(sample()).opacity
    const toggleHover = () => document.querySelector<HTMLInputElement>('[data-ui-inspector] label:has(input[type="checkbox"]) input')!.click()
    check(value('modelHover') === 'fade', 'Cold-start model hover preference')
    select('[aria-label="Row layout"]', 'Two lines')
    await tick()
    toggleHover(); await tick()
    const name = () => document.querySelector<HTMLElement>('[data-interface-sample] [data-model-name]')!
    check(opacity() === '1' && getComputedStyle(name()).maskImage.includes('linear-gradient'), 'Hover preview uses the real model fade')
    document.querySelector<HTMLButtonElement>('[aria-label="Reset Model name on hover"]')!.click()
    await tick()
    check(value('modelHover') === 'truncate' && getComputedStyle(name()).textOverflow === 'ellipsis' && name().clientWidth < name().scrollWidth, 'Reset previews a shortened model name')
    toggleHover(); await tick()
    check(opacity() === '0', 'Chat actions hide at rest by default')
    const remove = document.querySelector<HTMLButtonElement>('[aria-label="Remove Sketch"]')!
    const areas = UI_PARTS.filter(part => part.properties.actionVisibility)
    for (const { id } of areas) {
        select(picker, id); await tick()
        check(sample()?.dataset.hoverActions === id, `${id}: preview belongs to selected area`)
        if (id === 'workspace.fileRow') check(value('actionVisibility') === 'dim' && opacity() === '0.55', 'Cold-start file preference')
        if (id === 'chat.userMessage') check(value('actionVisibility') === 'auto' && opacity() === '1', 'Detailed mode stays visible by default')
        select('#ui-edit-actionVisibility', 'hover'); await tick()
        check(opacity() === '0', `${id}: hidden at rest`)
        toggleHover(); await tick()
        check(opacity() === '1', `${id}: reveal on preview hover`)
        toggleHover(); await tick()
        select('#ui-edit-actionVisibility', 'dim'); await tick()
        check(opacity() === (id === 'sidebar.projectRow' ? '0.7' : '0.55'), `${id}: dimmed at rest`)
        select('#ui-edit-actionVisibility', 'always'); await tick()
        check(opacity() === '1', `${id}: always visible`)
    }
    check(getComputedStyle(remove).opacity === '1' && getComputedStyle(remove).pointerEvents === 'auto', 'Composer override reaches the live attachment')
    button('Show saved appearance')
    await tick()
    check(!compact() && opacity() === '0', 'Saved comparison restores previous rendering')
    button('Show proposed appearance')
    await tick()
    check(compact() && opacity() === '1', 'Draft survives comparison')
    select(picker, 'settings.row')
    await tick()
    button('Pick in chat')
    await tick()
    check(!document.querySelector('[data-ui-inspector]'), 'Chat has no floating inspector')
    ;(document.querySelector('[data-zyra-part="sidebar.chatRow.title"] > span') as HTMLElement).click()
    await tick()
    check(document.querySelector<HTMLSelectElement>(picker)?.value === 'sidebar.chatRow' && !activations, 'Pick resolves to editable parent without activating chat')
    check(compact() && value('modelHover') === 'truncate' && value('actionVisibility') === 'always', 'Independent drafts survive a pick')
    button('Apply'); await tick()
    check(opacity() === '1' && document.querySelector('[data-model-actions="truncate"]'), 'Apply keeps both layout and action choices')
    button('Undo'); await tick()
    check(!compact() && value('modelHover') === 'fade' && value('actionVisibility') === 'hover', 'Undo restores the original')
    select('#ui-edit-density', 'compact'); await tick()
    select('#ui-edit-modelHover', 'hide'); await tick()
    button('Discard'); await tick()
    check(!compact() && value('modelHover') === 'fade', 'Discard restored the original')
    check(getComputedStyle(remove).opacity === '0' && getComputedStyle(remove).pointerEvents === 'none', 'Undo restores attachment visibility and hit testing')
    remove.focus(); await new Promise(resolve => setTimeout(resolve, 220))
    check(getComputedStyle(remove).opacity === '1' && !activations, 'Keyboard focus reveals the real button without removing anything')
    return { pick: true, layout: true, hoverPreviews: areas.length, preview: true, apply: true, undo: true, discard: true }
} })
