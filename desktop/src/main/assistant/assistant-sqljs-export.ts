import type { Database as SqlDatabase } from 'sql.js/dist/sql-asm.js'

// SQL.js closes and reopens its SQLite connection on export. Both assistant
// stores enable foreign keys at startup and keep using that same handle.
export function exportAssistantDatabase(db: SqlDatabase): Uint8Array {
    try {
        return db.export()
    } finally {
        db.run('PRAGMA foreign_keys = ON;')
    }
}
