import assert from 'node:assert/strict'
import initSqlJs from 'sql.js/dist/sql-asm.js'
import { openNativeAssistantDatabase } from '../src/main/assistant/native-sqlite-adapter'
import { readAssistantHistoryPage, readAssistantReviewIndex, readAssistantTurnDetail } from '../src/main/assistant/persistence-history'
import { initializeAssistantPersistenceSchema } from '../src/main/assistant/persistence-utils'

const at = (ms: number) => new Date(1760000000000 + ms).toISOString()
const local = 'assistant-message-1234'
const remote = 'assistant-message-user-zyra-message:user:1760000000100'
const firstTurn = 'assistant-turn-4321'
const nextTurn = 'shared-turn:key:zyra-message:user:1760000000100'
const localAnswer = 'assistant-message-5678'
const remoteAnswer = 'assistant-message-zyra-message:assistant:1760000000150'
const SQL = await initSqlJs()
for (const open of [() => new SQL.Database(), () => openNativeAssistantDatabase(':memory:')]) {
    const db = await open()
    try {
        initializeAssistantPersistenceSchema(db)
        db.run(`INSERT INTO assistant_sessions (id, title, archived, created_at, updated_at)
                VALUES ('s', 'Review', 0, ?, ?)`, [at(0), at(0)])
        db.run(`INSERT INTO assistant_threads (id, session_id, model, message_count, runtime_mode, interaction_mode, state, created_at, updated_at)
                VALUES ('t', 's', 'test', 0, 'agent', 'work', 'idle', ?, ?)`, [at(0), at(0)])
        const add = (id: string, role: string, text: string, turn: string | null, ms: number) => db.run(`
            INSERT INTO assistant_messages (id, thread_id, role, text, turn_id, streaming, created_at, updated_at)
            VALUES (?, 't', ?, ?, ?, 0, ?, ?)
        `, [id, role, text, turn, at(ms), at(ms)])
        const review = () => readAssistantReviewIndex(db, 't').turns.reverse()
        const prompts = () => review().map(turn => turn.prompt?.id).filter(Boolean)
        add(local, 'user', 'again', firstTurn, 0)
        add(remote, 'user', 'again', nextTurn, 100)
        assert.deepEqual(prompts(), [remote], 'a projection without an answer is still an acknowledgement')
        add(localAnswer, 'assistant', 'done', firstTurn, 50)
        assert.deepEqual(prompts(), [local, remote], 'a completed answer protects the earlier send in Review')
        add(remoteAnswer, 'assistant', 'done', nextTurn, 150)
        const timeline = readAssistantHistoryPage(db, { threadId: 't' }).messages.map(message => message.id)
        assert.deepEqual(timeline, [local, localAnswer, remote, remoteAnswer])
        assert.deepEqual(review().flatMap(turn => [turn.prompt?.id, turn.response?.id]), timeline,
            'an identical second answer must not remove the first answer')

        // Turn detail must recover the same first prompt when the ledger and
        // transcript use different IDs. The second send bounds this detail.
        db.run(`INSERT INTO assistant_turns (id, thread_id, model, state, requested_at, updated_at)
                VALUES ('ledger', 't', 'test', 'completed', ?, ?)`, [at(0), at(50)])
        assert.deepEqual(readAssistantTurnDetail(db, 't', 'ledger').messages.map(message => message.id), [local, localAnswer])
        db.run('DELETE FROM assistant_turns')
        db.run('DELETE FROM assistant_messages WHERE id = ?', [remoteAnswer])
        db.run("UPDATE assistant_messages SET phase = 'commentary' WHERE id = ?", [localAnswer])
        assert.deepEqual(prompts(), [remote], 'commentary is not a completed answer')
        db.run('UPDATE assistant_messages SET phase = NULL, streaming = 1 WHERE id = ?', [localAnswer])
        assert.deepEqual(prompts(), [remote], 'an unfinished stream is not a completed answer')
        db.run('UPDATE assistant_messages SET streaming = 0, turn_id = ?', [firstTurn])
        assert.deepEqual(prompts(), [remote], 'a delayed same-turn acknowledgement stays singular')
        for (const other of [null, '\uFEFF' + firstTurn, firstTurn + '\0suffix']) {
            db.run('UPDATE assistant_messages SET turn_id = ? WHERE id = ?', [other, localAnswer])
            assert.deepEqual(prompts(), [local], 'an answer without the exact same turn protects the original prompt')
        }

        db.run('DELETE FROM assistant_messages')
        add(local, 'user', 'again', firstTurn, 0)
        add(remote, 'user', 'again\0suffix', nextTurn, 100)
        add('\uFEFFanswer\0tail', 'assistant', '\uFEFFdone\0tail', nextTurn, 150)
        assert.deepEqual(prompts(), [local, remote], 'an embedded NUL cannot make distinct prompts equal')
        assert.equal(review()[1]?.response?.id, '\uFEFFanswer\0tail')
        assert.equal(review()[1]?.response?.text, '\uFEFFdone\0tail')
        assert.equal(readAssistantTurnDetail(db, 't', nextTurn).messages[0]?.text, 'again\0suffix')

        db.run("UPDATE assistant_messages SET text = 'again' WHERE id = ?", [remote])
        db.run("UPDATE assistant_messages SET id = 'healthy' WHERE role = 'assistant'")
        assert.deepEqual(prompts(), [remote], 'the later answer alone leaves just the acknowledgement')
        add('damaged', 'assistant', 'earlier', nextTurn, 50)
        // A subsequent healthy answer for this turn keeps the damaged row
        // out of the summaries. It may still separate the two prompts.
        for (const raw of ["role = char(65279) || 'assistant'", "role = CAST(x'FF' AS TEXT)",
            "role = 'unknown'", 'streaming = 9223372036854775807', "phase = CAST('commentary' AS BLOB)"]) {
            db.run("UPDATE assistant_messages SET " + raw + " WHERE id = 'damaged'")
            assert.deepEqual(prompts(), [local, remote], 'uncertain metadata cannot hide a Review prompt: ' + raw)
            db.run("UPDATE assistant_messages SET role = 'assistant', streaming = 0, phase = NULL WHERE id = 'damaged'")
        }
        db.run("UPDATE assistant_messages SET id = CAST(x'FF' AS TEXT) WHERE id = 'damaged'")
        assert.deepEqual(prompts(), [local, remote], 'a damaged hidden answer cannot break Review or suppress a prompt')
    } finally {
        db.close()
    }
}

console.log('Review prompts and answer boundaries: ok')
