import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { AssistantPendingApprovalPanel } from '../src/renderer/src/pages/assistant/AssistantPendingApprovalPanel'
import { AssistantAsyncQuestionCard } from '../src/renderer/src/pages/assistant/AssistantAsyncQuestionCard'
import type { AssistantPendingApproval, AssistantPendingUserInput } from '../src/shared/assistant/contracts'

const approval: AssistantPendingApproval = {
    id: 'fixture', requestId: 'exact-request', requestType: 'command', title: 'Command approval', command: 'Write-Output "review first"',
    grantLabel: 'Allow shell commands for this chat', status: 'pending', decision: null, turnId: 'turn', createdAt: '2026-09-17T00:00:00Z', resolvedAt: null,
}
const neverRespond = () => { throw new Error('Rendering must not decide a request') }
const render = (pendingApprovals: AssistantPendingApproval[], responding = false) => renderToStaticMarkup(<AssistantPendingApprovalPanel pendingApprovals={pendingApprovals} responding={responding} onRespond={neverRespond} />)
const html = render([approval])
assert.match(html, /data-assistant-attention-shelf="true"/)
assert.match(html, /data-composer-drawer="true"/)
assert.match(html, /data-zyra-part="permission.approval"/)
assert.match(html, /Leave this action unexecuted/)
assert.match(html, /Allow once/)
assert.match(html, /Deny/)
assert.match(html, /Allow for this chat/)
assert.doesNotMatch(html, /rounded-xl[^>]*bg-sparkle-card/, 'Permission has no independent house-card shell')
assert.equal(render([]), '')
assert.equal(render([{ ...approval, status: 'resolved' }]), '')
for (const markup of [html, render([approval], true)]) {
    const disabled: boolean[] = []
    let label = ''
    new HTMLRewriter().on('button', {
        element(button) { disabled.push(button.hasAttribute('disabled')) },
        text(chunk) { label += chunk.text }
    }).transform(markup)
    assert.deepEqual(disabled, [true], 'Expect one disabled button before a decision')
    assert.match(label, /Submit\s+answer/)
}
assert.doesNotMatch(html, /aria-checked="true"/)
const next = { ...approval, requestId: 'next', command: 'echo next' }
assert.doesNotMatch(render([approval, next]), /echo next/)
assert.match(render([{ ...approval, status: 'resolved' }, next]), /echo next/)
assert.equal(approval.decision, null)
const request = { id: 'question', requestId: 'question', mode: 'async', status: 'pending', questions: [{ id: 'q', header: 'Target', question: 'Which target?', type: 'text', options: [], required: true, allowOther: false }], answers: null, turnId: 'turn', createdAt: approval.createdAt, resolvedAt: null, responseMessageId: null } as AssistantPendingUserInput
const collapsed = renderToStaticMarkup(<AssistantAsyncQuestionCard pendingUserInputs={[request]} responding={false} onRespond={neverRespond} sessionId="chat" assistantAvailable assistantConnected selectedProjectPath={null} availableModels={[]} activeModel={undefined} modelsLoading={false} runtimeMode="full-access" interactionMode="default" activeProfile="yolo-fast" activeStatusLabel="Working" agentWorking />)
assert.match(collapsed, /data-composer-drawer="true"/)
assert.match(collapsed, /Which target\?/)
assert.match(collapsed, /Answer agent question/)
assert.doesNotMatch(collapsed, /textarea|data-question-composer|autofocus/i, 'Async arrival cannot mount/focus a second composer')
console.log('Permission drawer and non-focusing async arrival SSR: passed')
