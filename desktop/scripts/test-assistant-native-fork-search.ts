import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDefaultAssistantSnapshot } from '../src/shared/assistant/projector'
import { createAssistantThread } from '../src/main/assistant/service-state'
import { createAssistantSessionRecord, createRunningLatestTurn } from '../src/main/assistant/service-records'
import { initializeAssistantPersistenceSchema } from '../src/main/assistant/persistence-utils'
import { replaceAssistantSnapshot, upsertAssistantCanonicalTimelineProjection } from '../src/main/assistant/persistence-write'
import { openNativeAssistantDatabase } from '../src/main/assistant/native-sqlite-adapter'
import { initializeAssistantSearchIndex } from '../src/main/assistant/assistant-search-index'
import { AssistantSearchWorkerClient } from '../src/main/assistant/assistant-search-worker-client'
import { readAssistantHistoryAroundMessage } from '../src/main/assistant/persistence-history'

const at = '2026-10-03T19:00:00.000Z'
const prompt = 'assistant-message-zyra-message:user:123'
const answer = 'assistant-message-zyra-message:assistant:456'
function session(owner: string) {
    const thread = createAssistantThread(at)
    thread.id = 'thread-' + owner
    thread.providerThreadId = owner
    const turnId = 'turn-' + owner
    thread.latestTurn = { ...createRunningLatestTurn(turnId, at), state: 'completed', completedAt: at, assistantMessageId: answer }
    thread.messages = [
        { id: prompt, role: 'user', text: 'Shared question ' + owner, turnId, streaming: false, createdAt: at, updatedAt: at },
        { id: answer, role: 'assistant', text: 'Shared response ' + owner, turnId, streaming: false, createdAt: at, updatedAt: at }
    ]
    thread.messageCount = 2
    return createAssistantSessionRecord({ sessionId: 'session-' + owner, projectPath: null, title: owner, thread, createdAt: at })
}

export async function checkNativeForkSearch(): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'zyra-fork-fts-'))
    const path = join(dir, 'assistant.sqlite')
    const worker = new AssistantSearchWorkerClient()
    try {
        const db = await openNativeAssistantDatabase(path)
        try {
            initializeAssistantPersistenceSchema(db)
            assert.ok(initializeAssistantSearchIndex(db))
            for (const order of [['original', 'fork'], ['fork', 'original']]) {
                const sessions = order.map(session)
                replaceAssistantSnapshot(db, { ...createDefaultAssistantSnapshot(), sessions, selectedSessionId: sessions[0]!.id })
                const check = async () => {
                    for (const [query, expected] of [['Shared response', answer], ['Shared question', prompt]] as const) {
                        const result = await worker.search(path, { query })
                        assert.equal(result.searchBackend, 'fts5')
                        assert.equal(result.matches.length, 2)
                        for (const { messageId, threadId, sessionId } of result.matches) {
                            assert.equal(messageId, expected)
                            const jump = readAssistantHistoryAroundMessage(db, { threadId, messageId })
                            const owner = sessionId.slice('session-'.length)
                            assert.equal(threadId, 'thread-' + owner)
                            assert.equal(jump.page.messages.find(row => row.id === messageId)?.text, query + ' ' + owner)
                        }
                    }
                }
                await check()
                await worker.backfill(path)
                await check()
                const thread = sessions[1]!.threads[0]!
                upsertAssistantCanonicalTimelineProjection(db, { threadId: thread.id, messages: thread.messages, activities: [] })
                await check()
            }
        } finally {
            await worker.dispose()
            db.close()
        }
    } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
    console.log('Native fork search, backfill, replay and jump to both answers and prompts: ok')
}
