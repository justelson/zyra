import type { SqlValue } from 'sql.js/dist/sql-asm.js'

// TEXT readers can drop a leading BOM, truncate at NUL or substitute U+FFFD.
// A projected value may become a future upsert key or authorize replay removal.
const messageDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function messageBytesSql(column: 'id' | 'text' | 'turn_id' | 'assistant_message_id' | 'created_at' | 'role' | 'phase'): string {
    // Non-text values must not impersonate an actual TEXT key or a nullable
    // turn. A numeric sentinel fails decoding, while SQL NULL stays NULL.
    return `CASE typeof(${column}) WHEN 'text' THEN CAST(${column} AS BLOB) WHEN 'null' THEN NULL ELSE 0 END AS ${column}`
}

export function decodeMessageBytes(value: SqlValue): string {
    if (!(value instanceof Uint8Array)) throw new Error('Assistant history contains a non-text message field.')
    try {
        return messageDecoder.decode(value)
    } catch {
        throw new Error('Assistant history contains a message that is not valid UTF-8.')
    }
}
