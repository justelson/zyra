import assert from 'node:assert/strict'
import { checkNativeForkSearch } from './test-assistant-native-fork-search'
import initSqlJs from 'sql.js/dist/sql-asm.js'
import type { Database } from 'sql.js/dist/sql-asm.js'
import type { AssistantDomainEvent, AssistantPendingApproval, AssistantPendingUserInput } from '../src/shared/assistant/contracts'
import { createDefaultAssistantSnapshot, applyAssistantDomainEvent } from '../src/shared/assistant/projector'
import { createAssistantThread } from '../src/main/assistant/service-state'
import { createAssistantSessionRecord } from '../src/main/assistant/service-records'
import { initializeAssistantPersistenceSchema, readAssistantMetaValue } from '../src/main/assistant/persistence-utils'
import { persistAssistantEvent, persistAssistantSnapshotMeta, replaceAssistantSnapshot, upsertAssistantCanonicalTimelineProjection } from '../src/main/assistant/persistence-write'
import { readAssistantPendingUserInput, readAssistantTimelineProjectionRows } from '../src/main/assistant/persistence-read'
import { readAssistantHistoryPage } from '../src/main/assistant/persistence-history'
import { openNativeAssistantDatabase } from '../src/main/assistant/native-sqlite-adapter'

const at = '2026-10-01T19:00:00.000Z'
const question: AssistantPendingUserInput = {
    id: 'durable-question', requestId: 'legacy-request',
    questions: [{ id: 'choice', header: 'Choice', question: 'Which?', type: 'text', options: [], required: true, allowOther: false }],
    status: 'resolved', answers: { choice: 'Small fix' }, responseMessageId: 'answer',
    turnId: 'turn', createdAt: at, resolvedAt: at
}
const approval: AssistantPendingApproval = {
    id: 'durable-approval', requestId: 'legacy-approval-request', requestType: 'command',
    title: 'Allow command', status: 'resolved', decision: 'acceptOnce', turnId: 'turn', createdAt: at, resolvedAt: at
}

function checkMetadataWrites(db: Database, backend: string) {
    const snapshot = createDefaultAssistantSnapshot()
    const thread = createAssistantThread(at)
    const session = createAssistantSessionRecord({ sessionId: 'meta-session', title: 'Initial', projectPath: null, createdAt: at, thread })
    session.titleManuallySet = true
    session.settled = false
    snapshot.sessions = [session]
    snapshot.selectedSessionId = session.id
    snapshot.knownModels = [{ id: 'model', label: 'Before' }]
    replaceAssistantSnapshot(db, snapshot)
    const changes = () => Number(db.exec('SELECT total_changes()')[0]!.values[0]![0])
    const initial = changes()
    persistAssistantSnapshotMeta(db, snapshot)
    assert.equal(changes(), initial, `${backend}: replaying identical metadata writes no rows`)

    session.title = 'Changed'
    thread.state = 'ready'
    snapshot.snapshotSequence = 3
    snapshot.updatedAt = at
    const event: AssistantDomainEvent = {
        eventId: 'update', type: 'thread.updated', sequence: 3, occurredAt: at,
        sessionId: session.id, threadId: thread.id, payload: { patch: { state: thread.state } }
    }
    persistAssistantEvent(db, event, snapshot)
    assert.equal(changes() - initial, 4, `${backend}: one write each for sequence, timestamp, session and thread`)
    assert.equal(readAssistantMetaValue(db, 'snapshotSequence'), '3')
    assert.equal(readAssistantMetaValue(db, 'updatedAt'), at)

    session.title = 'Session without a matching thread'
    session.settled = true
    snapshot.knownModels[0]!.label = 'After'
    snapshot.selectedSessionId = null
    persistAssistantEvent(db, { ...event, threadId: 'missing' }, snapshot)
    assert.equal(db.exec('SELECT title FROM assistant_sessions WHERE id = ?', [session.id])[0]!.values[0]![0], session.title)
    assert.equal(readAssistantMetaValue(db, `canonicalSettlement:${session.id}`), JSON.stringify({ settled: true, settlementManual: false }))
    assert.equal(readAssistantMetaValue(db, 'knownModels'), JSON.stringify(snapshot.knownModels))
    assert.equal(readAssistantMetaValue(db, 'selectedSessionId'), null)
    console.log(`${backend}: metadata replay, changed values and single session writes: ok`)
}

function checkStreamingReplay(db: Database, backend: string) {
    const thread = createAssistantThread(at)
    const snapshot = createDefaultAssistantSnapshot()
    const session = createAssistantSessionRecord({ sessionId: 'replay-session', title: 'Replay', projectPath: null, createdAt: at, thread })
    snapshot.sessions = [session]
    const incoming = { id: 'assistant-message-zyra-message:assistant:123', role: 'assistant' as const,
        text: 'same', turnId: 'turn', streaming: true, createdAt: at, updatedAt: at }
    thread.messages = [
        { ...incoming, id: 'assistant-message-pi-message:assistant:123', text: 'old alias' },
        { ...incoming, id: 'assistant-message-local' },
        { ...incoming, id: 'assistant-message-earlier', createdAt: '2026-10-01T18:00:00.000Z' },
        { ...incoming, id: 'assistant-message-other', text: 'different' },
        { ...incoming, id: 'assistant-message-user', role: 'user' }
    ]
    replaceAssistantSnapshot(db, snapshot)
    thread.messages.push(incoming)
    const exec = db.exec.bind(db)
    const replayReads: string[][] = []
    let idGuards = 0
    let countReads = 0
    db.exec = (...args: Parameters<typeof exec>) => {
        const result = exec(...args)
        if (/FROM assistant_messages\b/i.test(args[0])) {
            if (/^\s*SELECT COUNT\(\*\) AS actual_count/i.test(args[0])) countReads++
            else if (/^\s*SELECT 1 FROM assistant_messages\b/i.test(args[0])) {
                assert.deepEqual(args[1], [thread.id])
                assert.deepEqual(result, [], 'the validation scan should find no unsafe ID')
                idGuards++
            } else replayReads.push(result[0]?.columns ?? [])
        }
        return result
    }
    try {
        persistAssistantEvent(db, {
            eventId: 'delta', type: 'thread.message.assistant.delta', sequence: 1, occurredAt: at,
            sessionId: session.id, threadId: thread.id, payload: { messageId: incoming.id }
        }, snapshot)
    } finally { db.exec = exec }
    assert.deepEqual(exec('SELECT id FROM assistant_messages ORDER BY id')[0]!.values, [
        ['assistant-message-earlier'], ['assistant-message-other'], ['assistant-message-user'], [incoming.id]
    ], backend + ': only the historic alias and matching local replay are removed')
    const replayColumns = ['id', 'role', 'text', 'created_at', 'turn_id', 'streaming', 'phase']
    assert.deepEqual(replayReads, [replayColumns, replayColumns],
        backend + ': confirm the proposed replay removal against byte-exact identity and boundary fields')
    assert.equal(idGuards, 1, backend + ': verify stored IDs once before removing a confirmed duplicate')
    assert.equal(countReads, 1, backend + ': recount the thread once after replay removal')
}

function checkReplayBoundaries(db: Database, backend: string) {
    const thread = createAssistantThread(at)
    const snapshot = createDefaultAssistantSnapshot()
    snapshot.sessions = [createAssistantSessionRecord({ sessionId: 'boundary', title: 'Boundary', projectPath: null, createdAt: at, thread })]
    const local = { id: 'assistant-message-local', role: 'assistant' as const, text: 'Done', turnId: 'turn-a',
        streaming: false, createdAt: at, updatedAt: at }
    const midway = new Date(Date.parse(at) + 100).toISOString()
    const reply = { ...local, id: 'assistant-message-zyra-message:assistant:123', createdAt: new Date(Date.parse(at) + 200).toISOString() }
    const prompt = { ...local, role: 'user' as const, id: 'prompt', text: 'Again', createdAt: midway }
    const verify = (label: string, rows: typeof thread.messages, expected = rows.map(row => row.id)) => {
        thread.messages = rows
        replaceAssistantSnapshot(db, snapshot)
        for (let i = 0; i < 2; i++) {
            upsertAssistantCanonicalTimelineProjection(db, { threadId: thread.id, messages: [], activities: [] })
            assert.deepEqual(db.exec('SELECT id FROM assistant_messages ORDER BY rowid')[0]?.values,
                expected.map(id => [id]), backend + ': ' + label)
        }
        assert.deepEqual(readAssistantTimelineProjectionRows(db, thread.id).messages.map(row => row.id).sort(),
            [...expected].sort(), backend + ': ' + label + ' after hydration')
    }
    verify('different assigned turns', [local, { ...reply, turnId: 'turn-b' }])
    for (const turnId of ['turn-a\u0000different', '\uFEFFturn-a']) {
        verify('different assigned turns survive the driver decoder', [local, { ...reply, turnId }])
        const rows = readAssistantTimelineProjectionRows(db, thread.id).messages
        assert.deepEqual(rows.map(row => row.turnId), [local.turnId, turnId], backend + ': exact turn identities')
    }
    for (const raw of ["CAST(x'7475726e2d61ff' AS TEXT)", "x'7475726e2d61'"]) {
        thread.messages = [local, reply]
        replaceAssistantSnapshot(db, snapshot)
        db.run('UPDATE assistant_messages SET turn_id = ' + raw + ' WHERE id = ?', [reply.id])
        const original = db.exec('SELECT id, hex(turn_id) FROM assistant_messages ORDER BY id')
        assert.throws(() => readAssistantTimelineProjectionRows(db, thread.id), /non-text|not valid UTF-8/)
        upsertAssistantCanonicalTimelineProjection(db, { threadId: thread.id, messages: [], activities: [] })
        assert.deepEqual(db.exec('SELECT id, hex(turn_id) FROM assistant_messages ORDER BY id'), original,
            backend + ': an undecodable turn cannot authorize deletion')
    }
    verify('different phases', [{ ...local, phase: 'commentary' }, { ...reply, phase: 'final_answer' }])
    verify('user separates answers', [local, prompt, reply])
    verify('invalid timestamp cannot be skipped', [local, { ...prompt, createdAt: 'broken' }, reply])
    verify('same-turn replay', [local, reply], [reply.id])
    verify('local and projected identities', [{ ...local, turnId: 'assistant-turn-uuid' },
        { ...reply, turnId: 'shared-turn:fixture:source' }], [reply.id])
    const send = { ...local, role: 'user' as const, turnId: null }
    const ack = { ...reply, id: 'assistant-message-user-zyra-message:user:123', role: 'user' as const }
    const intervening = { ...local, id: 'answer', createdAt: midway, text: 'Okay' }
    verify('answer separates prompts', [send, intervening, ack])
    verify('commentary is not a finished answer', [send, { ...intervening, phase: 'commentary' }, ack], [intervening.id, ack.id])
    verify('streaming is not a finished answer', [send, { ...intervening, streaming: true }, ack], [intervening.id, ack.id])
    verify('a valid system message is not an answer', [send, { ...intervening, role: 'system' }, ack], [intervening.id, ack.id])

    // Damage only the persisted metadata. An unrelated partial save must
    // neither trust the stale in-memory copy nor remove either side of a pair.
    const damage = (field: 'role' | 'streaming' | 'phase', expression: string) => {
        thread.messages = field === 'role' ? [send, intervening, ack]
            : [local, field === 'streaming' ? { ...reply, streaming: true } : { ...reply, phase: 'commentary' }]
        replaceAssistantSnapshot(db, snapshot)
        db.run('UPDATE assistant_messages SET ' + field + ' = ' + expression + ' WHERE id = ?',
            [field === 'role' ? intervening.id : reply.id])
        const evidence = () => db.exec("SELECT id, hex(role), typeof(streaming), hex(streaming), hex(phase) FROM assistant_messages WHERE id <> 'later' ORDER BY id")
        const original = evidence()
        const later = { ...intervening, id: 'later', text: 'an unrelated update',
            createdAt: new Date(Date.parse(at) + 600_000).toISOString() }
        for (let i = 0; i < 2; i++) {
            upsertAssistantCanonicalTimelineProjection(db, { threadId: thread.id, messages: [later], activities: [] })
            assert.deepEqual(evidence(), original, backend + ': damaged ' + field + ' ' + expression + ' cannot authorize deletion')
            assert.deepEqual(db.exec("SELECT text FROM assistant_messages WHERE id = 'later'")[0]?.values, [[later.text]])
        }
        assert.throws(() => readAssistantTimelineProjectionRows(db, thread.id), /invalid message metadata/)
        assert.throws(() => readAssistantHistoryPage(db, { threadId: thread.id }), /invalid message metadata/)
    }
    for (const raw of ["'unknown'", "char(65279) || 'assistant'", "'assistant' || char(0) || 'suffix'",
        "CAST(x'FF' AS TEXT)", "CAST('assistant' AS BLOB)"]) damage('role', raw)
    for (const raw of ['2', '0.5', '9223372036854775807', "CAST(x'FF' AS TEXT)", "x'30'"]) damage('streaming', raw)
    for (const raw of ["'unknown'", "char(65279) || 'commentary'", "'final_answer' || char(0) || 'suffix'",
        "CAST(x'FF' AS TEXT)", "CAST('commentary' AS BLOB)"]) damage('phase', raw)
}

function checkTimelineBatches(db: Database, backend: string) {
    const thread = createAssistantThread(at)
    const snapshot = createDefaultAssistantSnapshot()
    snapshot.sessions = [createAssistantSessionRecord({ sessionId: 'batch', title: 'Batch', projectPath: null, createdAt: at, thread })]
    replaceAssistantSnapshot(db, snapshot)
    const threadId = thread.id
    const message = { id: 'm1', role: 'assistant' as const, text: 'first', turnId: null, streaming: false, createdAt: at, updatedAt: at }
    const activity = { id: 'a1', kind: 'tool', tone: 'tool' as const, summary: 'first', turnId: null, createdAt: at }
    const payload = { toolCallId: 'tool-1', result: [1, false, null, { nested: 'value' }] }
    const prepare = db.prepare.bind(db)
    const prepared: string[] = []
    const freed: string[] = []
    db.prepare = (sql, values) => {
        const statement = prepare(sql, values)
        // SQL.js also prepares internally for db.run(sql, values).
        const table = !values && /INSERT INTO assistant_(messages|activities)\b/.exec(sql)?.[1]
        if (table) {
            prepared.push(table)
            const free = statement.free.bind(statement)
            statement.free = () => { free(); freed.push(table) }
        }
        return statement
    }
    try {
        upsertAssistantCanonicalTimelineProjection(db, { threadId, messages: [], activities: [] })
        upsertAssistantCanonicalTimelineProjection(db, {
            threadId, messages: [{ ...message, providerItemId: 'provider', modality: 'voice', phase: 'final_answer' }], activities: [activity]
        })
        assert.deepEqual(prepared, [], backend + ': empty and singleton writes use the direct path')
        assert.deepEqual(db.exec('SELECT id, summary, payload_json FROM assistant_activities')[0]?.values,
            [['a1', 'first', 'null']], backend + ': direct activity writes persist before any batch')
        upsertAssistantCanonicalTimelineProjection(db, {
            threadId, messages: [{ ...message, text: 'updated' }, { ...message, id: 'm2' }],
            activities: [{ ...activity, payload, turnTerminalOutcome: 'failed' }, { ...activity, id: 'a2' }]
        })
        assert.deepEqual(prepared, ['messages', 'activities'], backend + ': prepare once per collection')
        assert.deepEqual(freed, prepared)
        assert.deepEqual(db.exec('SELECT id, text, provider_item_id, modality, phase FROM assistant_messages ORDER BY id')[0]!.values,
            [['m1', 'updated', 'provider', 'voice', 'final_answer'], ['m2', 'first', null, null, null]])
        assert.deepEqual(db.exec('SELECT id, payload_json, turn_terminal_outcome FROM assistant_activities ORDER BY id')[0]!.values,
            [['a1', JSON.stringify(payload), 'failed'], ['a2', 'null', 'nonterminal']])
        const circular: Record<string, unknown> = {}
        circular.self = circular
        assert.throws(() => upsertAssistantCanonicalTimelineProjection(db, {
            threadId, messages: [message, { ...message, id: 'm3' }],
            activities: [{ ...activity, id: 'a3' }, { ...activity, payload: circular }]
        }), /circular/i)
        assert.deepEqual(freed, ['messages', 'activities', 'messages', 'activities'], backend + ': free on rollback')
        assert.deepEqual(db.exec('SELECT id, text FROM assistant_messages ORDER BY id')[0]!.values, [['m1', 'updated'], ['m2', 'first']])
        assert.deepEqual(db.exec('SELECT id FROM assistant_activities ORDER BY id')[0]!.values, [['a1'], ['a2']])
    } finally { db.prepare = prepare }

    // Count actual table updates. prepare/run calls do not distinguish a
    // skipped conflict from an identical write that dirties the FTS queue.
    db.run(`
        CREATE TEMP TABLE replay_writes (kind TEXT);
        CREATE TEMP TRIGGER count_replayed_messages AFTER UPDATE ON assistant_messages
            BEGIN INSERT INTO replay_writes VALUES ('message'); END;
        CREATE TEMP TRIGGER count_replayed_activities AFTER UPDATE ON assistant_activities
            BEGIN INSERT INTO replay_writes VALUES ('activity'); END;
    `)
    try {
        const same = { ...message, text: 'updated' }
        const sameActivity = { ...activity, payload, turnTerminalOutcome: 'failed' as const }
        const save = (row: typeof message, item: typeof sameActivity) =>
            upsertAssistantCanonicalTimelineProjection(db, { threadId, messages: [row], activities: [item] })
        const total = () => Number(db.exec('SELECT total_changes()')[0]!.values[0]![0])
        const before = total()
        save(same, sameActivity)
        assert.equal(total(), before, backend + ': a partial unchanged projection does not rewrite the thread count')
        db.run('UPDATE assistant_threads SET message_count = 0 WHERE id = ?', [threadId])
        const stale = total()
        save(same, sameActivity)
        assert.equal(total(), stale + 1, backend + ': an otherwise identical projection repairs a stale count')
        assert.equal(db.exec('SELECT message_count FROM assistant_threads WHERE id = ?', [threadId])[0]?.values[0]?.[0], 2)
        assert.equal(db.exec('SELECT COUNT(*) FROM replay_writes')[0]?.values[0]?.[0], 0, backend + ': unchanged rows skip UPDATE')
        const changed = { ...same, timelineSequence: 7 }
        const changedActivity = { ...sameActivity, payload: { ...payload, detail: 'new' } }
        save(changed, changedActivity)
        save(changed, changedActivity)
        save(same, sameActivity)
        assert.deepEqual(db.exec('SELECT kind, COUNT(*) FROM replay_writes GROUP BY kind ORDER BY kind')[0]?.values,
            [['activity', 2], ['message', 2]], backend + ': changes and resets to null each apply exactly once')
        assert.deepEqual(db.exec("SELECT provider_item_id, modality, phase FROM assistant_messages WHERE id = 'm1'")[0]?.values,
            [['provider', 'voice', 'final_answer']])
        upsertAssistantCanonicalTimelineProjection(db, { threadId, messages: [], activities: [], removedMessageIds: ['m1', 'm2'] })
        assert.equal(db.exec('SELECT message_count FROM assistant_threads WHERE id = ?', [threadId])[0]?.values[0]?.[0], 0,
            backend + ': deleting the last rows repairs the count to zero')
    } finally {
        db.run('DROP TRIGGER count_replayed_messages; DROP TRIGGER count_replayed_activities; DROP TABLE temp.replay_writes')
    }
}

function checkLosslessMessageUpdates(db: Database, backend: string) {
    const thread = createAssistantThread(at)
    const snapshot = createDefaultAssistantSnapshot()
    const session = createAssistantSessionRecord({ sessionId: 'lossless', title: 'Lossless', projectPath: null, createdAt: at, thread })
    snapshot.sessions = [session]
    const row = (id: string, text: string) => ({ id, text, role: 'user' as const, turnId: null,
        streaming: false, createdAt: at, updatedAt: at })
    const original = [
        row('key', 'original'),
        row('\uFEFFkey', '\uFEFFbegins with BOM'),
        row('key\u0000more', 'before\u0000after'),
        row('normal-🔬', 'e\u0301'),
        row('replacement-\uFFFD', 'replacement')
    ]
    thread.messages = original
    replaceAssistantSnapshot(db, snapshot)
    const stored = () => db.exec("SELECT hex(id), hex(text) FROM assistant_messages WHERE id <> 'additional' ORDER BY id")[0]?.values
    const before = stored()
    thread.messages = readAssistantTimelineProjectionRows(db, thread.id).messages
    const body = new Map(thread.messages.map(m => [m.id, m.text]))
    for (const { id, text } of original) assert.equal(body.get(id), text, backend + ': decode the complete ID and body')
    // This older view must not write back other rows that changed since hydration.
    thread.messages.find(m => m.id === 'normal-🔬')!.text = 'stale'
    const additional = row('additional', 'new')
    const event: AssistantDomainEvent = { type: 'thread.updated', eventId: 'one-message', threadId: thread.id,
        sessionId: session.id, sequence: 1, occurredAt: at, payload: { threadId: thread.id, patch: { messages: [additional] } } }
    const updated = applyAssistantDomainEvent(snapshot, event)
    persistAssistantEvent(db, event, updated)
    assert.deepEqual(stored(), before, backend + ': persist only the touched message on an unrelated update')
    assert.deepEqual(db.exec("SELECT text FROM assistant_messages WHERE id = 'additional'")[0]?.values, [['new']])
    thread.messages = [row('duplicate', 'first'), row('duplicate', 'second')]
    assert.throws(() => replaceAssistantSnapshot(db, snapshot), /duplicate message ID/)
    assert.deepEqual(stored(), before, backend + ': ambiguous replacement cannot clear the original rows')

    for (const [field, expression] of [['id', "CAST(x'C181' AS TEXT)"], ['text', "CAST(x'C181' AS TEXT)"],
        ['id', "x'4142'"], ['text', "x'4142'"]]) {
        thread.messages = [row('victim', 'original'), row('broken', 'damaged')]
        replaceAssistantSnapshot(db, snapshot)
        db.run("UPDATE assistant_messages SET " + field + " = " + expression + " WHERE id = 'broken'")
        const saved = stored()
        assert.throws(() => readAssistantTimelineProjectionRows(db, thread.id), /non-text|not valid UTF-8/)
        upsertAssistantCanonicalTimelineProjection(db, { threadId: thread.id, messages: [additional], activities: [] })
        assert.deepEqual(stored(), saved, backend + ': damaged rows are never rewritten through a lossy projection')
    }

    for (const prefix of ['same\u0000different', '\uFEFFsame']) {
        thread.messages = [row('assistant-message-pending', 'same'), row('zyra-message:user:900', prefix)]
        replaceAssistantSnapshot(db, snapshot)
        const saved = stored()
        upsertAssistantCanonicalTimelineProjection(db, { threadId: thread.id, messages: [], activities: [] })
        assert.deepEqual(stored(), saved, backend + ': different bodies cannot authorize a replay deletion')
    }
}

function checkDenseReplay(db: Database, backend: string) {
    const thread = createAssistantThread(at)
    const snapshot = createDefaultAssistantSnapshot()
    snapshot.sessions = [createAssistantSessionRecord({ sessionId: 'dense', title: 'Dense', projectPath: null, createdAt: at, thread })]
    const local = { id: 'assistant-message-local', role: 'assistant' as const, text: 'a new streamed answer',
        turnId: 'one', streaming: true, createdAt: at, updatedAt: at }
    const canonical = Array.from({ length: 510 }, (_, index) => ({
        ...local, id: 'assistant-message-zyra-message:assistant:' + index, text: 'old ' + index
    }))
    thread.messages = [...canonical, local]
    replaceAssistantSnapshot(db, snapshot)
    const exec = db.exec.bind(db)
    let bodiesRead = 0
    db.exec = (...args: Parameters<typeof exec>) => {
        const result = exec(...args)
        if (/FROM assistant_messages\b/i.test(args[0]) && result[0]?.columns.includes('text')) bodiesRead += result[0].values.length
        return result
    }
    const save = (messages: typeof thread.messages) => upsertAssistantCanonicalTimelineProjection(db, { threadId: thread.id, messages, activities: [] })
    const count = () => exec('SELECT count(*) FROM assistant_messages')[0]!.values[0]![0]
    try {
        save([local])
        assert.equal(count(), 511)
        assert.ok(bodiesRead <= 1, backend + ': a burst with a unique local answer does not load the whole transcript')
        const burst = [local, { ...local, id: 'assistant-message-2', text: 'second' }, { ...local, id: 'assistant-message-3', text: 'third' }]
        bodiesRead = 0
        save([...canonical.slice(-9), ...burst])
        assert.equal(count(), 513)
        assert.ok(bodiesRead <= 3, backend + ': three recent local IDs still probe only the sparse side')
        save([...canonical.slice(-9), ...burst, { ...canonical[3]!, text: 'third' }])
        assert.ok(!exec("SELECT 1 FROM assistant_messages WHERE id = 'assistant-message-3'").length,
            backend + ': a real match on the sparse side still goes through full verification')
        replaceAssistantSnapshot(db, snapshot)
        const legacyReply = { ...canonical[3]!, id: 'assistant-message-pi-message:assistant:opaque', text: 'second' }
        save([...canonical.slice(-9), ...burst, legacyReply])
        assert.ok(!exec("SELECT 1 FROM assistant_messages WHERE id = 'assistant-message-2'").length,
            backend + ': an unusual canonical ID can acknowledge a local message in the same probe')
        assert.ok(exec('SELECT 1 FROM assistant_messages WHERE id = ?', [legacyReply.id]).length)
        replaceAssistantSnapshot(db, snapshot)
        save([{ ...canonical[0]!, text: local.text }])
        assert.equal(count(), 510, backend + ': confirm a real replay before deleting')
        const attachment = (path: string) => 'picture\n\nAttached files (1):\n1. a.png [IMAGE]\npath: ' + path + '\nmime: image/png\nsize: 22'
        save([{ ...local, text: attachment('original') }, { ...canonical[1]!, text: attachment('projected') }])
        assert.equal(count(), 510, backend + ': a serialized attachment still uses normalized replay comparison')
        save([local, { ...canonical[0]!, text: 'changed' }, { ...canonical[2]!, id: 'zyra-message:assistant:2', text: 'old alias' }])
        assert.equal(count(), 511, backend + ': a bare canonical alias with another body must not bypass matching')

        // An earlier "again" is conversational history. A later matching
        // acknowledgement is allowed to replace the pending send exactly once.
        const prompt = { ...local, id: 'assistant-message-user-local', role: 'user' as const, text: 'again', streaming: false }
        const older = { ...prompt, id: 'assistant-message-user-zyra-message:user:12',
            createdAt: new Date(Date.parse(at) - 1000).toISOString() }
        const ack = { ...older, id: 'assistant-message-user-zyra-message:user:13',
            createdAt: new Date(Date.parse(at) + 1000).toISOString() }
        thread.messages = [older, ...canonical, prompt]
        replaceAssistantSnapshot(db, snapshot)
        bodiesRead = 0
        save([prompt])
        assert.equal(count(), 512)
        assert.ok(bodiesRead <= 1, backend + ': repeating an old prompt does not fetch every stored answer')
        save([ack])
        assert.equal(count(), 512)
        assert.deepEqual(exec("SELECT id FROM assistant_messages WHERE role = 'user' ORDER BY id")[0]?.values,
            [[older.id], [ack.id]], backend + ': a real later acknowledgement still matches')

        const legacy = canonical.map((message, index) => ({ ...message,
            id: 'assistant-message-old-ISO-' + index, createdAt: new Date(Date.parse(at) - 20_000 + index).toISOString() }))
        thread.messages = legacy
        replaceAssistantSnapshot(db, snapshot)
        bodiesRead = 0
        save(legacy.slice(-12))
        assert.equal(count(), 510)
        assert.equal(bodiesRead, 0, backend + ': old entry IDs alone cannot include a projected match')
        const reply = { ...canonical[0]!, text: 'one new canonical reply' }
        save([reply])
        bodiesRead = 0
        save(legacy.slice(-12))
        assert.equal(count(), 511)
        assert.ok(bodiesRead <= 1, backend + ': one unique canonical reply does not materialize the legacy history')
        save([{ ...legacy[0]!, text: reply.text }, ...legacy.slice(-12)])
        assert.equal(count(), 510)
        assert.ok(!exec('SELECT 1 FROM assistant_messages WHERE id = ?', [legacy[0]!.id]).length)
        assert.ok(exec('SELECT 1 FROM assistant_messages WHERE id = ?', [reply.id]).length)

        // A fresh prompt and streamed reply can join three locally cached
        // rows before any of them has been projected.
        const five = [...burst, { ...prompt, text: 'new prompt' },
            { ...local, id: 'assistant-message-stream', text: 'partial' }]
        thread.messages = [...canonical, ...five]
        replaceAssistantSnapshot(db, snapshot)
        bodiesRead = 0
        save(thread.messages.slice(-50))
        assert.equal(count(), 515)
        assert.ok(bodiesRead <= 5, backend + ': five cached IDs do not force a dense transcript read')

        // Neither side fits the small probe. Only messages near the change
        // from old entry IDs to projected IDs can possibly form a replay.
        const mixed = canonical.map((row, i) => ({
            ...(i < 255 ? legacy[i]! : row), createdAt: new Date(Date.parse(at) + i * 60_000).toISOString()
        }))
        thread.messages = mixed
        replaceAssistantSnapshot(db, snapshot)
        bodiesRead = 0
        save(mixed.slice(-50))
        assert.equal(count(), 510)
        assert.ok(bodiesRead <= 40, backend + ': mixed IDs read only overlapping replay windows')
        const echo = { ...mixed[255]!, text: mixed[254]!.text }
        db.run("UPDATE assistant_messages SET phase = 'damaged' WHERE id = ?", [mixed[0]!.id])
        save([echo])
        assert.equal(count(), 510, backend + ': damaged metadata outside the overlapping windows prevents removal')
        db.run('UPDATE assistant_messages SET phase = NULL WHERE id = ?', [mixed[0]!.id])
        save([echo])
        assert.equal(count(), 509, backend + ': a confirmed replay at the transition still merges')
        assert.ok(!exec('SELECT 1 FROM assistant_messages WHERE id = ?', [mixed[254]!.id]).length)
        assert.ok(exec('SELECT 1 FROM assistant_messages WHERE id = ?', [echo.id]).length)
    } finally { db.exec = exec }
}

function checkLargeReplay(db: Database, backend: string) {
    const thread = createAssistantThread(at)
    const snapshot = createDefaultAssistantSnapshot()
    snapshot.sessions = [createAssistantSessionRecord({ sessionId: 'large-replay', title: 'Replay', projectPath: null, createdAt: at, thread })]
    // Only the last local and first projected message overlap. Insert in
    // reverse order so the physical keys differ from transcript order.
    const rows = Array.from({ length: 68 }, (_, i) => ({
        id: 'assistant-message-' + (i < 34 ? 'old-' : 'zyra-message:assistant:') + i,
        role: 'assistant' as const, text: 'body ' + i, turnId: 'one', streaming: false,
        createdAt: new Date(Date.parse(at) + (i < 34 ? i : i - 1) * 3_600_000 + (i === 34 ? 1000 : 0)).toISOString(),
        updatedAt: at
    }))
    thread.messages = [...rows].reverse()
    replaceAssistantSnapshot(db, snapshot)
    const large = (i: number) => db.run("UPDATE assistant_messages SET text = printf('%.*c', ?, 'x') WHERE id = ?", [2 * 1024 * 1024, rows[i]!.id])
    const save = (text: string) => upsertAssistantCanonicalTimelineProjection(db, {
        threadId: thread.id, messages: [{ ...rows[67]!, text }], activities: []
    })
    const exec = db.exec.bind(db)
    const sizes: number[] = []
    db.exec = (...args: Parameters<typeof exec>) => {
        const result = exec(...args)
        if (/FROM assistant_messages\b/i.test(args[0]) && result[0]?.columns.includes('text')) {
            const plan = exec('EXPLAIN QUERY PLAN ' + args[0], args[1])[0]!.values.map(row => row[3]).join(' ')
            assert.doesNotMatch(plan, /TEMP B-TREE/i, backend + ': never sort the message bodies in temporary storage')
            sizes.push(result[0].values.length)
        }
        return result
    }
    try {
        large(33)
        save('unrelated edit')
        assert.deepEqual(sizes, [2], backend + ': read only two candidates with a 2 MiB body')
        large(34)
        save('another edit')
        assert.deepEqual(sizes, [2, 2, 68], backend + ': verify the match against the complete thread')
        assert.deepEqual(exec('SELECT id, OCTET_LENGTH(text) FROM assistant_messages WHERE id IN (?, ?)', [rows[33]!.id, rows[34]!.id])[0]!.values,
            [[rows[34]!.id, 2 * 1024 * 1024]], backend + ': preserve the complete projected answer')
        assert.equal(exec('SELECT text FROM assistant_messages WHERE id = ?', [rows[67]!.id])[0]?.values[0]?.[0], 'another edit')
    } finally { db.exec = exec }
}

function checkPersistence(db: Database, backend: string) {
    initializeAssistantPersistenceSchema(db)
    checkTimelineBatches(db, backend)
    checkStreamingReplay(db, backend)
    checkReplayBoundaries(db, backend)
    checkDenseReplay(db, backend)
    checkLargeReplay(db, backend)
    checkLosslessMessageUpdates(db, backend)
    checkMetadataWrites(db, backend)
    const thread = createAssistantThread(at)
    thread.id = 'request-thread'
    thread.state = 'ready'
    thread.pendingUserInputs = [question]
    thread.pendingApprovals = [approval]
    const snapshot = createDefaultAssistantSnapshot()
    snapshot.sessions = [createAssistantSessionRecord({ sessionId: 'request-session', title: 'Requests', projectPath: null, createdAt: at, thread })]
    replaceAssistantSnapshot(db, snapshot)
    let sequence = 0
    const write = (type: 'thread.user-input.updated' | 'thread.approval.updated', value: AssistantPendingUserInput | AssistantPendingApproval) => {
        if (type === 'thread.user-input.updated') thread.pendingUserInputs = [value as AssistantPendingUserInput]
        else thread.pendingApprovals = [value as AssistantPendingApproval]
        const event: AssistantDomainEvent = {
            eventId: `event-${++sequence}`, type, sequence, occurredAt: at, sessionId: 'request-session', threadId: thread.id,
            payload: { threadId: thread.id, [type === 'thread.user-input.updated' ? 'userInput' : 'approval']: value }
        }
        persistAssistantEvent(db, event, snapshot)
        return event
    }

    // Recovery preserves the durable row ID while enriching its request identity.
    const recovered = { ...question, requestId: 'canonical-request' }
    const event = write('thread.user-input.updated', recovered)
    persistAssistantEvent(db, event, snapshot)
    assert.deepEqual(readAssistantTimelineProjectionRows(db, thread.id).pendingUserInputs, [{ ...recovered, mode: 'blocking' }], `${backend}: legacy input defaults to blocking after recovery and replay`)
    write('thread.user-input.updated', { ...recovered, id: 'new-projection-id' })
    assert.equal(readAssistantTimelineProjectionRows(db, thread.id).pendingUserInputs.length, 1, `${backend}: request identity still reconciles changed projection IDs`)
    write('thread.approval.updated', { ...approval, requestId: 'canonical-approval-request' })
    assert.equal(db.exec('SELECT request_id FROM assistant_pending_approvals WHERE id = ?', [approval.id])[0]!.values[0]![0], 'canonical-approval-request', `${backend}: approvals accept stable row ID updates`)
    assert.equal(readAssistantPendingUserInput(db, recovered.requestId), null, `${backend}: resolved records never restore a pending form`)
    const pending = { ...question, id: 'cold-pending', requestId: 'cold-request', status: 'pending' as const, answers: null, resolvedAt: null, responseMessageId: null }
    write('thread.user-input.updated', pending)
    assert.deepEqual(readAssistantPendingUserInput(db, pending.requestId), { threadId: thread.id, userInput: { ...pending, mode: 'blocking' } }, `${backend}: exact indexed lookup restores saved request ownership and schema`)
    assert.equal(readAssistantPendingUserInput(db, 'missing-request'), null)
    assert.equal(readAssistantPendingUserInput(db, "' OR 1=1 --"), null, `${backend}: request identity is bound, not interpreted as SQL`)
    console.log(`${backend}: stable IDs, request IDs, replay, and approval writes: ok`)

    for (const [type, original, table] of [
        ['thread.user-input.updated', question, 'assistant_pending_user_inputs'],
        ['thread.approval.updated', approval, 'assistant_pending_approvals']
    ] as const) {
        const left = { ...original, id: `${table}-left`, requestId: `${table}-legacy` }
        const right = { ...original, id: `${table}-right`, requestId: `${table}-canonical` }
        const unrelated = { ...original, id: `${table}-unrelated`, requestId: `${table}-unrelated-request`, status: 'pending' as const }
        write(type, left); write(type, right); write(type, unrelated)
        const merged = { ...left, requestId: right.requestId }
        const replay = write(type, merged)
        for (let retry = 0; retry < 3; retry++) persistAssistantEvent(db, replay, snapshot)
        assert.deepEqual(db.exec(`SELECT id, request_id FROM ${table} WHERE id IN (?, ?) ORDER BY id`, [left.id, right.id])[0]!.values, [[left.id, right.requestId]], `${backend}: both stored aliases converge without another unique-constraint failure`)
        assert.equal(db.exec(`SELECT status FROM ${table} WHERE id = ?`, [unrelated.id])[0]!.values[0]![0], 'pending', 'Unrelated pending requests survive alias reconciliation')

        const projectedAliases = structuredClone(snapshot)
        const target = projectedAliases.sessions[0]!.threads[0]!
        if (type === 'thread.user-input.updated') target.pendingUserInputs = [left, right, unrelated] as AssistantPendingUserInput[]
        else target.pendingApprovals = [left, right, unrelated] as AssistantPendingApproval[]
        const projected = applyAssistantDomainEvent(projectedAliases, replay).sessions[0]!.threads[0]!
        const values = type === 'thread.user-input.updated' ? projected.pendingUserInputs : projected.pendingApprovals
        assert.deepEqual(values.map(value => value.id), [merged.id, unrelated.id], 'Projection collapses both aliases while keeping unrelated requests')
        assert.equal((type === 'thread.user-input.updated' ? target.pendingUserInputs : target.pendingApprovals).length, 3, 'Projection preserves its previous snapshot')

        // A colliding provider ID from another chat must never steal this row.
        const foreignThread = createAssistantThread(at)
        foreignThread.id = `${table}-foreign-thread`
        snapshot.sessions[0]!.threads.push(foreignThread)
        snapshot.sessions[0]!.threadIds.push(foreignThread.id)
        persistAssistantEvent(db, { ...replay, type: 'thread.created', threadId: foreignThread.id }, snapshot)
        const foreign = { ...merged, requestId: `${table}-foreign-request` }
        if (type === 'thread.user-input.updated') foreignThread.pendingUserInputs = [foreign as AssistantPendingUserInput]
        else foreignThread.pendingApprovals = [foreign as AssistantPendingApproval]
        const failedSnapshot = { ...snapshot, snapshotSequence: 99, updatedAt: at, selectedSessionId: 'failed' }
        assert.throws(() => persistAssistantEvent(db, { ...replay, threadId: foreignThread.id, payload: { [type === 'thread.user-input.updated' ? 'userInput' : 'approval']: foreign } }, failedSnapshot), /collision across threads/, 'Cross-thread collision rolls back instead of overwriting a different question')
        assert.equal(readAssistantMetaValue(db, 'snapshotSequence'), String(snapshot.snapshotSequence))
        assert.equal(readAssistantMetaValue(db, 'updatedAt'), snapshot.updatedAt)
        assert.equal(readAssistantMetaValue(db, 'selectedSessionId'), snapshot.selectedSessionId)
        assert.deepEqual(db.exec(`SELECT thread_id, request_id FROM ${table} WHERE id = ?`, [merged.id])[0]!.values, [[thread.id, merged.requestId]])
    }
    console.log(`${backend}: existing aliases, replay retries, projection deduplication, unrelated requests, and cross-thread rollback: ok`)

    // A failed batch must not prevent subsequent, unrelated writes once replayed.
    thread.messages = [{ id: 'later-answer', role: 'assistant', text: 'Saved after the recovered question', turnId: 'turn', streaming: false, createdAt: at, updatedAt: at }]
    persistAssistantEvent(db, { ...event, eventId: 'later-event', sequence: ++sequence, type: 'thread.message.assistant.completed', payload: { messageId: 'later-answer' } }, snapshot)
    assert.equal(readAssistantTimelineProjectionRows(db, thread.id).messages[0]!.id, 'later-answer')

    const projected = applyAssistantDomainEvent(snapshot, { ...event, payload: { userInput: { ...thread.pendingUserInputs[0]!, requestId: 'latest-request' }, threadId: thread.id } })
    assert.equal(projected.sessions[0]!.threads[0]!.pendingUserInputs.length, 1, 'Question projection updates a stable ID instead of appending a duplicate')
}

const SQL = await initSqlJs()
for (const [backend, db] of [['sql.js', new SQL.Database()], ['native SQLite', await openNativeAssistantDatabase(':memory:')]] as const) {
    try { checkPersistence(db, backend) } finally { db.close() }
}
await checkNativeForkSearch()
