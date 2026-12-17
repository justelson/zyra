import { check, createPaneFixture, editor, sleep, typeMessage, wait } from './chat-interactions'

const suggestion = 'wait how long does it take the first time you open a chat'
const variants = [suggestion, 'what was slowing it down', 'show me the before and after', 'what about a new chat', 'can i try it now']
const feedback: unknown[] = []
const requests: string[][] = []
const saved = new Map<string, { index: number; dismissed: boolean }>()
let release: (() => void) | undefined
;(window as any).devscope = { assistant: {
    listPromptResources: async () => ({ success: true, commands: [], skills: [], diagnostics: [] }),
    getVoiceTranscriptionState: async () => ({ success: true, available: false }),
    updateSessionConfiguration: async () => ({ success: true }),
    predictNextPrompt: async (...args: string[]) => {
        const id = args[2]
        const state = saved.get(id) || { index: 0, dismissed: false }
        const action: any = args[3]
        if (action !== undefined) {
            feedback.push(action)
            if (action === 'dismissed') state.dismissed = true
            if (action === 'restored') state.dismissed = false
            if (typeof action === 'object') { state.index = action.preview; state.dismissed = false }
            saved.set(id, state)
            return { success: true, suggestions: [] }
        }
        requests.push(args)
        if (args[2] === 'slow') await new Promise<void>(resolve => { release = resolve })
        return { success: true, ...state, suggestions: id === 'history' ? [] : id.startsWith('multi') ? variants : [suggestion] }
    }
} }
;(window as any).attentionDockCheck = async () => {
    const fixture = createPaneFixture()
    const render = async (id: string, state: string) => {
        fixture.render({ configurationThreadId: 'thread', thinking: state === 'running',
            questionThread: { id: 'thread', model: 'fixture/model', latestTurn: { id, state } } as any })
        await sleep()
    }
    const ghost = () => document.querySelector('[data-prompt-prediction]')
    const press = async (key: string, shiftKey = false, hold = false) => {
        const node = editor()!
        node.focus()
        const consumed = !node.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
        if (!hold) node.dispatchEvent(new KeyboardEvent('keyup', { key, shiftKey, bubbles: true }))
        await sleep()
        return consumed
    }
    const finish = async (id: string) => {
        await render(id, 'running')
        await render(id, 'completed')
        await wait(() => Boolean(ghost()), 'A completed reply offers a suggestion')
    }
    await render('history', 'completed')
    await render('stopped', 'running')
    await render('stopped', 'interrupted')
    await new Promise(resolve => setTimeout(resolve, 240))
    check(requests.length === 1 && requests[0][2] === 'history', 'Only completed turns read local previews')
    check(!await press('Tab'), 'Normal focus navigation without saved previews')
    requests.length = 0
    await finish('one')
    check(requests.length === 1 && requests[0].join('/') === 'attention-chat/thread/one', 'Only the current reply is requested')
    check(!editor()!.textContent && ghost()?.textContent?.includes(suggestion + 'Tab'), 'Ghost is separate from the draft')
    check(!await press('Tab', true) && !!ghost(), 'Shift+Tab remains navigation')
    check(await press('Tab'), 'Plain Tab accepts')
    check(!ghost() && editor()!.textContent === suggestion && !fixture.sends.length, 'Tab inserts the whole suggestion and sends nothing')
    check(document.activeElement === editor() && window.getSelection()?.focusOffset === suggestion.length, 'Caret stays at end')
    document.execCommand('undo')
    await sleep()
    check(!editor()!.textContent && !!ghost(), 'Undo restores the preview and clears the full insertion')
    await finish('two')
    check(await press('Escape') && !ghost() && !editor()!.textContent, 'Escape dismisses')
    await render('history', 'completed')
    await render('two', 'completed')
    check(!ghost() && !!editor()!.dataset.placeholder, 'Esc survives reopening the chat')
    check(await press('Tab') && !!ghost() && !editor()!.textContent, 'Tab restores without inserting')
    await press('Tab', false, true)
    await press('4')
    editor()!.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }))
    check(!editor()!.textContent && !!ghost(), 'A missing option does not accept a single suggestion')
    await render('slow', 'running')
    await render('slow', 'completed')
    await wait(() => Boolean(release), 'Slow request started')
    await typeMessage('my own draft')
    release!()
    await sleep()
    check(!ghost() && editor()!.textContent === 'my own draft', 'Late suggestions cannot overwrite a draft')
    await typeMessage('')
    await finish('three')
    await typeMessage('different')
    check(!ghost() && editor()!.textContent === 'different', 'Typing clears the suggestion')
    await typeMessage('')
    check(!!ghost(), 'Clearing the draft restores the hint')
    await finish('multi')
    check(await press('ArrowLeft'), 'Wrap from first to last')
    check(ghost()?.querySelector('[aria-pressed="true"]')?.textContent === '5', 'Active selection follows preview')
    check(await press('Tab', false, true), 'Multiple choices reserve Tab')
    check(!editor()!.textContent, 'Wait for keyup when a number could follow')
    editor()!.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }))
    await sleep()
    check(editor()!.textContent === variants[4], 'Tab inserts full last suggestion during animation')
    await typeMessage('')
    for (let i = 1; i <= 5; i++) {
        await finish('multi-' + i)
        await press('Tab', false, true)
        await press(String(i))
        editor()!.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }))
        await sleep()
        check(!editor()!.textContent && !fixture.sends.length, 'Tab + number only previews')
        check(ghost()?.querySelector('[aria-pressed="true"]')?.textContent === String(i), 'Number selects requested preview')
        if (i === 4) {
            await render('history', 'completed')
            await render('multi-4', 'completed')
            check(ghost()?.querySelector('[aria-pressed="true"]')?.textContent === '4', 'Selection survives navigation')
        }
        await press('Tab')
        check(editor()!.textContent === variants[i - 1] && !fixture.sends.length, 'Separate Tab inserts once without sending')
        check(feedback.at(-1) === i, 'Records the inserted option')
        await typeMessage('')
    }
    await finish('multi-final')
    await wait(() => document.querySelector('[data-prediction-visible]')?.textContent === suggestion, 'Type-on animation finishes')
    check(!!feedback.includes('dismissed') && feedback.includes('shown'), 'Records display and dismissal')
    return ['Prediction lifecycle, full Tab acceptance, caret, undo, dismissal, typing and late results']
}
