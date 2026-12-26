import assert from 'node:assert/strict'
import initSqlJs from 'sql.js/dist/sql-asm.js'
import { openNativeAssistantDatabase } from '../src/main/assistant/native-sqlite-adapter'
import { readAssistantPersistenceRecord } from '../src/main/assistant/persistence-read'
import { initializeAssistantPersistenceSchema } from '../src/main/assistant/persistence-utils'

const SQL = await initSqlJs()
const at = '2026-01-02T03:04:05.000Z'
for (const open of [() => new SQL.Database(), () => openNativeAssistantDatabase(':memory:')]) {
    const db = await open()
    try {
        initializeAssistantPersistenceSchema(db)
        const session = (id: string, title = 'New Chat', threads = [id]) => {
            db.run("INSERT INTO assistant_sessions (id, title, archived, created_at, updated_at) VALUES (?, ?, 0, ?, ?)", [id, title, at, at])
            for (const thread of threads) {
                db.run("INSERT INTO assistant_threads (id, session_id, model, message_count, runtime_mode, interaction_mode, state, created_at, updated_at) VALUES (?, ?, 'test', 0, 'agent', 'work', 'idle', ?, ?)",
                    [thread, id, at, at])
            }
        }
        const add = (thread: string, id: string, text: string, date = at, role = 'user') => {
            db.run('INSERT INTO assistant_messages (id, thread_id, role, text, streaming, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
                [id, thread, role, text, date, date])
        }
        const whitespace = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
        session('blank')
        add('blank', 'blank-1', '')
        add('blank', 'blank-2', whitespace)
        session('named', 'A saved title')
        add('named', 'named-1', 'Ignore this prompt.')
        session('mixed', 'New Session', ['a', 'b', 'c'])
        add('a', 'earlier-assistant', 'A reply', '2025', 'assistant')
        add('a', 'empty', whitespace, '2025')
        add('a', 'second', 'Later in ID order')
        add('b', 'first', '\ufeff  Early \t text \n\n<browser-context>{"source":"Zyra Chrome sidebar","targetId":"control-target:chrome-tab:a"}</browser-context>')
        add('c', 'aaa', 'Later in time', '2027')
        session('file')
        add('file', 'files', 'Attached files (1):\n1. notes.txt [TEXT]\npath: clipboard://example')
        add('file', 'text', 'A later prompt')
        session('format')
        add('format', 'zero-width', '\u200b')
        session('fallback')
        add('fallback', 'browser', '<browser-context>{"source":"Zyra Chrome sidebar","targetId":"control-target:chrome-tab:b"}</browser-context>')
        add('fallback', 'unrelated', 'A later message should not replace the first prompt')

        const exec = db.exec.bind(db)
        const picked: string[] = []
        db.exec = (...args: Parameters<typeof exec>) => {
            const result = exec(...args)
            if (/assistant_messages\.text/i.test(args[0])) {
                for (const row of result[0]?.values || []) picked.push(String(row[0]))
            }
            return result
        }
        const titles = () => new Map(readAssistantPersistenceRecord(db).snapshot.sessions.map(row => [row.id, row.title]))
        const initial = titles()
        assert.equal(initial.get('blank'), 'New Session')
        assert.equal(initial.get('named'), 'A saved title')
        assert.equal(initial.get('mixed'), 'Early text')
        assert.equal(initial.get('file'), 'Pasted text')
        assert.equal(initial.get('format'), '\u200b')
        assert.equal(initial.get('fallback'), 'New Session')
        assert.deepEqual(picked.sort(), ['fallback', 'file', 'format', 'mixed'], 'only winning prompts cross the driver boundary')

        // Sorting even one large body among many small ones exhausted the
        // SQL.js heap. Exercise both positions without enlarging that heap.
        session('large')
        add('large', 'head', 'Opening prompt ' + 'x'.repeat(2 * 1024 * 1024))
        for (let index = 0; index < 1300; index++) add('large', 'later-' + index, ('x' + index).repeat(80))
        assert.equal(titles().get('large'), ('Opening prompt ' + 'x'.repeat(60)).slice(0, 60))
        add('large', 'first-short', 'Short title', '2025')
        assert.equal(titles().get('large'), 'Short title')
        assert.equal(picked.filter(id => id === 'large').length, 2)
    } finally {
        db.close()
    }
}
console.log('Session title recovery, nonblank ordering, attachments and large prompts: ok')
