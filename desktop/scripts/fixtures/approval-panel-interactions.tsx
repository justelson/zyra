import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { AssistantPendingApprovalPanel } from '../../src/renderer/src/pages/assistant/AssistantPendingApprovalPanel'
import type { AssistantApprovalDecision, AssistantPendingApproval } from '../../src/shared/assistant/contracts'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(window as any).devscope = {}
const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message) }
const tick = () => new Promise(resolve => setTimeout(resolve, 35))
const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
const calls: Array<{ id: string; decision: AssistantApprovalDecision }> = []
const request: AssistantPendingApproval = {
    id: 'fixture', requestId: 'request-one', requestType: 'file-change', title: 'Edit needs approval',
    paths: ['C:/fixture/release/runtime-contract.mjs'], detail: 'C:/fixture/release/runtime-contract.mjs',
    grantLabel: 'Allow file changes for this chat', status: 'pending', decision: null,
    createdAt: '2026-09-17T00:00:00Z', resolvedAt: null, turnId: 'turn-fixture'
}
const onRespond = async (id: string, decision: AssistantApprovalDecision) => { calls.push({ id, decision }) }
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent?.trim() === text)
const render = async (requests: AssistantPendingApproval[] = [request], responding = false) => {
    await act(async () => { root.render(<AssistantPendingApprovalPanel pendingApprovals={requests} responding={responding} onRespond={onRespond} />); await tick() })
}
const click = async (element: HTMLElement | undefined | null) => {
    assert(element, 'expected an actionable control')
    await act(async () => { element!.click(); await tick(); await tick() })
}
const resetCalls = () => { calls.length = 0 }

async function run() {
    const longDetail = 'C:/fixture/repository\nRun the requested operation in this folder.\nThe next lines explain the exact permission scope.\nAllow once covers only the next matching call.\nFolder access lasts until this chat reconnects.\nExisting read-only restrictions still apply.'
    await render([{ ...request, requestId: 'long-request', detail: longDetail }])
    const submit = () => button('Submit answer')!
    const option = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(row => row.textContent?.includes(label))!
    assert(host.textContent?.includes(longDetail), 'scrollable details retain the full text')
    assert(submit().disabled, 'a decision is required')
    await render()
    await click(option('Allow once'))
    assert(calls.length === 0 && !submit().disabled, 'choosing a scope does not grant permission')
    await render([request], true)
    assert(option('Allow once').getAttribute('aria-checked') === 'true', 'responding preserves the selection')
    assert(submit().disabled, 'responding disables Submit even with a valid selection')
    await click(submit())
    assert(!calls.length, 'busy Submit cannot send the selected decision')
    await render()
    assert(!submit().disabled, 'the same selection can be submitted when responding ends')
    await click(submit())
    assert(calls.length === 1 && calls[0].id === request.requestId && calls[0].decision === 'acceptOnce', 'one-shot decision')
    resetCalls()
    await click(option('Deny'))
    await click(submit())
    assert(calls.length === 1 && calls[0].decision === 'decline', 'explicit denial')
    resetCalls()
    const reconnect = { ...request, requestId: 'folder-request', grantLabel: 'Allow folder until chat reconnects' }
    for (const scope of [reconnect, request]) {
        await render([scope])
        const grant = option('Allow for this chat')
        assert(grant.textContent?.includes(scope.grantLabel!), 'full grant duration is visible')
        assert(submit().disabled, 'new question starts without a decision')
        await act(async () => {
            grant.focus()
            grant.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
            await tick()
        })
        assert(grant.getAttribute('aria-checked') === 'true' && !calls.length, 'keyboard selects without approving')
        await click(submit())
        assert(calls.length === 1 && calls[0].id === scope.requestId && calls[0].decision === 'acceptForSession', 'explicit chat scope')
        resetCalls()
    }
    await render([request], true)
    assert(submit().disabled && option('Deny').getAttribute('aria-disabled') === 'true', 'answer locked while saving')
    await click(option('Deny'))
    await click(submit())
    assert(!calls.length && option('Allow for this chat').getAttribute('aria-checked') === 'true', 'busy responses cannot change or submit')
    const next = { ...request, id: 'next', requestId: 'request-two', title: 'Next edit needs approval' }
    await render([{ ...request, status: 'resolved' }, next])
    assert(submit().disabled && !host.querySelector('[aria-checked="true"]'), 'queue advancement clears prior scope')
    await click(option('Allow once'))
    await click(submit())
    assert(calls.length === 1 && calls[0].id === next.requestId, 'response goes to the new request')
    resetCalls()
    const command = 'Write-Output "<exact>"\nGet-ChildItem "C:/fixture path"'
    await render([{ ...request, requestId: 'command-request', requestType: 'command', command, detail: command }])
    assert(host.textContent?.includes(command) && !host.querySelector('exact'), 'command text is exact and escaped, not executed')
    await render([{ ...request, status: 'resolved' }])
    assert(host.textContent === '', 'resolved requests remove the panel')
    assert(calls.length === 0, 'rendering and queue changes never approve')
    await act(async () => { root.unmount(); await tick() })
    console.log('Approval panel interactions: exact decisions, explicit chat scope, keyboard, busy lock and queue lifecycle: ok')
}
void run().catch(error => { (globalThis as any).__testFailed = String(error); console.error(error) })
