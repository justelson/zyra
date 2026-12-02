import type { AssistantMessage, AssistantPendingUserInput, AssistantThreadShell, AssistantUserInputAnswer, AssistantUserInputQuestion } from './contracts'

export const ASSISTANT_USER_INPUT_CONTEXT_HEADING = 'Supporting files for these answers:'

export function resolveAssistantQuestionExecution(
    thread: Pick<AssistantThreadShell, 'model' | 'thinking' | 'latestTurn'> | null | undefined,
    question: Pick<AssistantPendingUserInput, 'turnId'> | null | undefined
) {
    const turn = question?.turnId && thread?.latestTurn?.id === question.turnId ? thread.latestTurn : null
    const tier = turn?.serviceTier
    return {
        model: thread?.model || undefined,
        effort: turn?.effort ?? thread?.thinking ?? undefined,
        serviceTier: tier === 'fast' || tier === 'ultrafast' ? tier : undefined
    }
}

const USER_INPUT_RESPONSE_REPLAY_WINDOW_MS = 5 * 60_000

function normalizeResponseText(text: string): string {
    return text.replace(/\r\n/g, '\n').trim()
}

function formatAnswer(question: AssistantUserInputQuestion, answer: AssistantUserInputAnswer | undefined): string {
    if (Array.isArray(answer)) {
        if (answer.length === 0) return 'Skipped'
        return question.type === 'ranking' ? answer.join(' → ') : answer.join(', ')
    }
    return String(answer || '').trim() || 'Skipped'
}

export function formatAssistantUserInputContinuationPrompt(
    questions: ReadonlyArray<AssistantUserInputQuestion>,
    answers: Record<string, AssistantUserInputAnswer>
): string {
    const lines = questions.map((question) => `- ${question.header}: ${formatAnswer(question, answers[question.id])}`)
    return ['Here are my answers:', '', ...lines].join('\n')
}

export function assistantUserInputContinuationVariants(questions: ReadonlyArray<AssistantUserInputQuestion>, answers: Record<string, AssistantUserInputAnswer>): string[] {
    const legacyLines = questions.map(question => `${question.header}: ${formatAnswer(question, answers[question.id])}`)
        .join('\n').split('\n').filter(Boolean).map(line => `- ${line}`)
    return [formatAssistantUserInputContinuationPrompt(questions, answers), ['Here are my answers:', '', ...legacyLines].join('\n')]
}

export function reconcileAssistantUserInputResponseMessageIds(
    inputs: ReadonlyArray<AssistantPendingUserInput>,
    existingMessages: ReadonlyArray<AssistantMessage>,
    canonicalMessages: ReadonlyArray<AssistantMessage>
): AssistantPendingUserInput[] {
    const existingById = new Map(existingMessages.map((message) => [message.id, message]))
    const canonicalIds = new Set(canonicalMessages.map((message) => message.id))
    const claimedCanonicalIds = new Set(inputs.flatMap((input) => (
        input.responseMessageId && canonicalIds.has(input.responseMessageId) ? [input.responseMessageId] : []
    )))

    return inputs.map((input) => {
        if (input.questions.length === 0) return input
        const responseMessageId = input.responseMessageId
        if ((responseMessageId && canonicalIds.has(responseMessageId)) || input.status !== 'resolved') return input
        const optimisticMessage = responseMessageId ? existingById.get(responseMessageId) : undefined
        const expectedText = optimisticMessage?.text
            || (input.answers ? formatAssistantUserInputContinuationPrompt(input.questions, input.answers) : '')
        const expectedVariants = new Set([expectedText, ...(input.answers ? assistantUserInputContinuationVariants(input.questions, input.answers) : [])].map(normalizeResponseText))
        const anchorTime = Date.parse(optimisticMessage?.createdAt || input.resolvedAt || input.createdAt)
        if (!expectedText || !Number.isFinite(anchorTime)) return input

        const canonical = canonicalMessages
            .filter((message) => {
                const text = normalizeResponseText(message.text)
                const matches = expectedVariants.has(text) || [...expectedVariants].some(variant => text.startsWith(`${variant}\n\n${ASSISTANT_USER_INPUT_CONTEXT_HEADING}\n\nAttached files (`))
                if (message.role !== 'user' || !matches || claimedCanonicalIds.has(message.id)) return false
                const createdAt = Date.parse(message.createdAt)
                return Number.isFinite(createdAt) && Math.abs(createdAt - anchorTime) <= USER_INPUT_RESPONSE_REPLAY_WINDOW_MS
            })
            .sort((left, right) => (
                Math.abs(Date.parse(left.createdAt) - anchorTime) - Math.abs(Date.parse(right.createdAt) - anchorTime)
                || left.createdAt.localeCompare(right.createdAt)
                || left.id.localeCompare(right.id)
            ))[0]
        if (!canonical) return input
        claimedCanonicalIds.add(canonical.id)
        return { ...input, responseMessageId: canonical.id }
    })
}
