import type { SqlValue } from 'sql.js/dist/sql-asm.js'

// TEXT readers can drop a leading BOM, truncate at NUL or substitute U+FFFD.
// A projected value may become a future upsert key or authorize replay removal.
const messageDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function messageBytesSql(column: 'id' | 'text'): string {
    // Do not let an actual BLOB key impersonate a distinct TEXT primary key.
    return `CASE WHEN typeof(${column}) = 'text' THEN CAST(${column} AS BLOB) END AS ${column}`
}

export function decodeMessageBytes(value: SqlValue): string {
    if (!(value instanceof Uint8Array)) throw new Error('Assistant history contains a non-text message field.')
    try {
        return messageDecoder.decode(value)
    } catch {
        throw new Error('Assistant history contains a message that is not valid UTF-8.')
    }
}
