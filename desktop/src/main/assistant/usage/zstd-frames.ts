// Some native decoders emit a valid prefix and finish quietly on a partial
// trailing frame. Check framing (RFC 8878 section 3.1) while streaming. The
// native decoder still handles payloads, dictionaries and checksum validation.
export async function* completeZstdFrames(input: AsyncIterable<Buffer>) {
    let header: 'magic' | 'skip' | 'descriptor' | 'block' = 'magic'
    const bytes = Buffer.alloc(4)
    let needed = 4, filled = 0, skip = 0, checksum = 0, frames = 0
    for await (const chunk of input) {
        let pos = 0
        while (pos < chunk.length) {
            if (skip) {
                const count = Math.min(skip, chunk.length - pos)
                skip -= count
                pos += count
                continue
            }
            const count = Math.min(needed - filled, chunk.length - pos)
            chunk.copy(bytes, filled, pos, pos + count)
            filled += count
            pos += count
            if (filled < needed) continue
            filled = 0
            if (header === 'magic') {
                const magic = bytes.readUInt32LE()
                if (magic === 0xfd2fb528) {
                    header = 'descriptor'
                    needed = 1
                } else if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) {
                    header = 'skip'
                } else throw new Error('Invalid Zstandard frame')
            } else if (header === 'skip') {
                skip = bytes.readUInt32LE()
                header = 'magic'
                frames++
            } else if (header === 'descriptor') {
                const flags = bytes[0]
                const single = Boolean(flags & 32)
                const dictionaryBytes = [0, 1, 2, 4][flags & 3]
                const contentSizeBytes = [single ? 1 : 0, 2, 4, 8][flags >>> 6]
                skip = (single ? 0 : 1) + dictionaryBytes + contentSizeBytes
                checksum = flags & 4
                header = 'block'
                needed = 3
            } else {
                const block = bytes.readUIntLE(0, 3)
                const type = (block >>> 1) & 3
                if (type === 3) throw new Error('Invalid Zstandard block')
                skip = type === 1 ? 1 : block >>> 3 // RLE stores just one byte.
                if (block & 1) {
                    skip += checksum
                    header = 'magic'
                    needed = 4
                    frames++
                }
            }
        }
        yield chunk
    }
    if (!frames || header !== 'magic' || skip || filled) throw new Error('Incomplete Zstandard frame')
}
