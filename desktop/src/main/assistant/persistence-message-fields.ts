import type { SqlValue } from 'sql.js/dist/sql-asm.js'
import type { AssistantMessage } from '../../shared/assistant/contracts'

// Compare the stored values before a driver can strip a BOM, truncate at
// NUL or throw on a 64-bit integer. NULL phase is valid for older messages.
export const validMessageMetadataSql = `(role COLLATE BINARY IN ('user', 'assistant', 'system')
    AND typeof(streaming) = 'integer' AND streaming IN (0, 1)
    AND (phase IS NULL OR phase COLLATE BINARY IN ('commentary', 'final_answer')))`

// Streaming is non-nullable. Reserve NULL for an uncertain replay boundary.
export const messageStreamingSql = `CASE WHEN ${validMessageMetadataSql} THEN streaming END AS streaming`

export function decodeMessageMetadata(role: SqlValue, streaming: SqlValue, phase: SqlValue):
    Pick<AssistantMessage, 'role' | 'streaming' | 'phase'> {
    if ((streaming !== 0 && streaming !== 1) || (role !== 'user' && role !== 'assistant' && role !== 'system')
        || (phase !== null && phase !== 'commentary' && phase !== 'final_answer')) {
        throw new Error('Assistant history contains invalid message metadata.')
    }
    return { role, streaming: streaming === 1, phase: phase ?? undefined }
}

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
