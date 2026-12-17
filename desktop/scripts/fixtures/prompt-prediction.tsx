import { check, createPaneFixture, editor, sleep, typeMessage, wait } from './chat-interactions'

const suggestion = 'wait how long does it take the first time you open a chat'
const requests: string[][] = []
let release: (() => void) | undefined
;(window as any).devscope = { assistant: {
    listPromptResources: async () => ({ success: true, commands: [], skills: [], diagnostics: [] }),
    getVoiceTranscriptionState: async () => ({ success: true, available: false }),
    updateSessionConfiguration: async () => ({ success: true }),
    predictNextPrompt: async (...args: string[]) => {
        requests.push(args)
        if (args[2] === 'slow') await new Promise<void>(resolve => { release = resolve })
        return { success: true, suggestion }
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
    check(!editor()!.textContent && ghost()?.textContent === suggestion + 'Tab', 'Ghost is separate from the draft')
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
    await finish('four')
    return ['Prediction lifecycle, full Tab acceptance, caret, undo, dismissal, typing and late results']
}
