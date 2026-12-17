import { check, createPaneFixture, editor, sleep, typeMessage, wait } from './chat-interactions'

const suggestion = 'wait how long does it take the first time you open a chat'
const variants = [suggestion, 'what was slowing it down', 'show me the before and after', 'what about a new chat', 'can i try it now']
const feedback: unknown[] = []
const requests: string[][] = []
let release: (() => void) | undefined
;(window as any).devscope = { assistant: {
    listPromptResources: async () => ({ success: true, commands: [], skills: [], diagnostics: [] }),
    getVoiceTranscriptionState: async () => ({ success: true, available: false }),
    updateSessionConfiguration: async () => ({ success: true }),
    predictNextPrompt: async (...args: string[]) => {
        if (args[3] !== undefined) { feedback.push(args[3]); return { success: true, suggestions: [] } }
        requests.push(args)
        if (args[2] === 'slow') await new Promise<void>(resolve => { release = resolve })
        return { success: true, suggestions: args[2].startsWith('multi') ? variants : [suggestion] }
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
    const press = async (key: string, shiftKey = false) => {
        const node = editor()!
        node.focus()
        const consumed = !node.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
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
    check(requests.length === 0, 'No spending on history or interruption')
    await finish('one')
    check(requests.length === 1 && requests[0].join('/') === 'attention-chat/thread/one', 'Only the current reply is requested')
    check(!editor()!.textContent && ghost()?.textContent?.includes(suggestion + 'Tab'), 'Ghost is separate from the draft')
    check(!await press('Tab', true) && !!ghost(), 'Shift+Tab remains navigation')
    check(await press('Tab'), 'Plain Tab accepts')
    check(!ghost() && editor()!.textContent === suggestion && !fixture.sends.length, 'Tab inserts the whole suggestion and sends nothing')
    check(document.activeElement === editor() && window.getSelection()?.focusOffset === suggestion.length, 'Caret stays at end')
    document.execCommand('undo')
    await sleep()
    check(!editor()!.textContent && !ghost(), 'One undo clears the full insertion')
    await finish('two')
    check(await press('Escape') && !ghost() && !editor()!.textContent, 'Escape dismisses')
    check(!await press('Tab'), 'Plain Tab navigates when there is no prediction')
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
    await finish('multi')
    check(await press('ArrowLeft'), 'Wrap from first to last')
    check(ghost()?.querySelector('[aria-pressed="true"]')?.textContent === '5', 'Active selection follows preview')
    check(await press('Tab'), 'Multiple choices reserve Tab')
    check(!editor()!.textContent, 'Wait for keyup when a number could follow')
    editor()!.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }))
    await sleep()
    check(editor()!.textContent === variants[4], 'Tab inserts full last suggestion during animation')
    await typeMessage('')
    for (let i = 1; i <= 5; i++) {
        await finish('multi-' + i)
        await press('Tab')
        await press(String(i))
        editor()!.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }))
        await sleep()
        check(editor()!.textContent === variants[i - 1] && !fixture.sends.length, 'Tab + number inserts once without sending')
        check(feedback.at(-1) === i, 'Records the inserted option')
        await typeMessage('')
    }
    await finish('multi-final')
    await wait(() => document.querySelector('[data-prediction-visible]')?.textContent === suggestion, 'Type-on animation finishes')
    check(!!feedback.includes('dismissed') && feedback.includes('shown'), 'Records display and dismissal')
    return ['Prediction lifecycle, full Tab acceptance, caret, undo, dismissal, typing and late results']
}
