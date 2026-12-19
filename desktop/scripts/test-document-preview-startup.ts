import assert from 'node:assert/strict'
import { mock } from 'bun:test'

let reads = 0, parses = 0, destroys = 0, revision = 1
const fixture = new Uint8Array([80, 75, 3, 4])
Object.assign(globalThis, { window: { devscope: {
    async readBinaryFile() {
        reads++
        return { success: true, data: fixture.slice().buffer, size: fixture.length, modifiedAt: revision }
    }
} } })
mock.module('@silurus/ooxml/docx', () => ({
    DocxDocument: {
        async load(bytes: ArrayBuffer, options: unknown) {
            assert.deepEqual(options, { mode: 'worker', useGoogleFonts: false })
            assert.deepEqual(new Uint8Array(bytes), fixture)
            parses++
            return { destroy() { destroys++ } }
        }
    }
}))
const { startDocumentPreview, acquireOfficeDocument, takePdfFrame } = await import('../src/renderer/src/components/ui/file-preview/documentPreviewStartup')
const path = 'test.docx'
startDocumentPreview('docx', path)
assert.equal(reads, 1, 'read begins at click, before mount')
await Bun.sleep(1)
assert.equal(parses, 1, 'parser does not need a DOM target')
const first = await acquireOfficeDocument('docx', path)
assert.equal(reads, 1, 'mount claims click work exactly once')
first.release()
const second = await acquireOfficeDocument('docx', path)
assert.equal(reads, 2, 'reopening checks the current file')
assert.equal(parses, 1, 'unchanged document keeps its worker model')
second.release()
revision++
const third = await acquireOfficeDocument('docx', path)
assert.equal(parses, 2)
assert.equal(destroys, 1)
third.release(false)
assert.equal(destroys, 2)

// Switching between three distinct documents must not evict the first one.
for (const name of ['a','b','c','a','b','c']) (await acquireOfficeDocument('docx', name)).release()
assert.equal(parses, 5)
for (const name of ['a','b','c']) (await acquireOfficeDocument('docx', name)).release(false)
assert.equal(destroys, 5)

const frames: any[] = []
Object.assign(globalThis, { document: {
    body: { moveBefore() {}, append(frame: unknown) { frames.push(frame) } },
    createElement() { return { style: {}, remove() { this.removed = true }, removed: false } }
} })
startDocumentPreview('pdf', 'a.pdf')
assert.equal(frames.length, 1)
assert.match(frames[0].src, /a.pdf$/)
startDocumentPreview('pdf', 'b.pdf')
assert.equal(frames[0].removed, true)
assert.equal(takePdfFrame('a.pdf'), null)
assert.equal(takePdfFrame('b.pdf'), frames[1])
assert.equal(takePdfFrame('b.pdf'), null)
console.log('Document startup: early read, worker reuse, invalidation and iframe handoff ok')
