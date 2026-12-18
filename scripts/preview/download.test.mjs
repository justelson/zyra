import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { transferZip } from './download.mjs'

const contents = Buffer.alloc(5 * 1024 * 1024, 42)
const location = 'https://storage.blob.core.windows.net/archive?example=private'
const redirect = (url = location) => new Response(null, { status: 302, headers: { location: url } })

async function fixture(t, serve, locate = redirect) {
    const directory = await mkdtemp(path.join(tmpdir(), 'transfer-test-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const progress = [], calls = []
    const artifact = { id: 42, size_in_bytes: contents.length, digest: `sha256:${createHash('sha256').update(contents).digest('hex')}` }
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        calls.push({ url: String(url), ...options })
        if (String(url).startsWith('https://api.github.com/')) return locate()
        return serve(options.headers.Range)
    })
    const transfer = () => transferZip({ directory, helper: 'example/builds', artifact, kind: 'windows', onProgress: e => progress.push(e) },
        async () => 'dummy', async () => {})
    return { transfer, progress, calls, directory }
}

function partial(range, bytes = contents) {
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).map(Number)
    return new Response(bytes.subarray(start, end + 1), { status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/${contents.length}` } })
}

test('parallel ranges, bounded retries, then resume only missing bytes with credential isolation', async t => {
    let interrupted = true, active = 0, peak = 0
    const { transfer, progress, calls, directory } = await fixture(t, async range => {
        peak = Math.max(peak, ++active)
        await new Promise(resolve => setImmediate(resolve))
        active--
        if (interrupted && !range.startsWith('bytes=0-')) {
            // Let the other range finish before simulating lost connectivity.
            for (let i = 0; i < 100 && !progress.some(e => e.done > 0); i++) {
                await new Promise(resolve => setTimeout(resolve, 10))
            }
            throw new Error(location)
        }
        return partial(range)
    })
    await assert.rejects(transfer(), error => error.message === 'Preview artifact connection failed or timed out' && !error.cause)
    assert.equal(peak, 2)
    assert.equal(calls.filter(c => c.headers.Range && !c.headers.Range.startsWith('bytes=0-')).length, 4)
    assert.equal((await readdir(directory)).filter(f => f.endsWith('.part')).length, 1)
    interrupted = false
    const before = calls.length
    assert.ok((await readFile(await transfer())).equals(contents))
    assert.equal(calls.slice(before).filter(c => c.headers.Range).length, 1)
    assert.deepEqual(progress.at(-1), { kind: 'windows', done: contents.length, total: contents.length })
    assert.deepEqual(await readdir(directory), ['42.zip'])
    for (const call of calls) {
        assert.equal(call.redirect, 'manual')
        assert.equal(call.headers.Authorization, call.url === location ? undefined : 'Bearer dummy')
    }
})

test('shared expired URL is refreshed, ignored ranges restart as one whole download', async t => {
    let locations = 0
    const { transfer, calls } = await fixture(t, range => {
        if (locations === 1) return new Response(null, { status: 403 })
        return new Response(range ? null : contents)
    }, () => { locations++; return redirect() })
    assert.ok((await readFile(await transfer())).equals(contents))
    assert.equal(locations, 2)
    assert.equal(calls.filter(c => c.url === location && !c.headers.Range).length, 1)
})

test('untrusted redirect never receives a request and its URL is not disclosed', async t => {
    const { transfer, calls } = await fixture(t, partial, () => redirect('https://blob.core.windows.net.invalid/?secret'))
    await assert.rejects(transfer(), { message: 'Unexpected GitHub artifact redirect' })
    assert.equal(calls.length, 1)
})

test('wrong Content-Range or whole-file digest cannot produce a cache hit', async t => {
    let invalidRange = true
    const { transfer, directory } = await fixture(t, range => invalidRange
        ? new Response(null, { status: 206, headers: { 'Content-Range': 'bytes 0-9/10' } })
        : partial(range, Buffer.alloc(contents.length)))
    await assert.rejects(transfer(), /Content-Range/)
    invalidRange = false
    await assert.rejects(transfer(), /failed GitHub size or SHA-256/)
    assert.deepEqual(await readdir(directory), [])
})
