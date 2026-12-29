import { Readable } from 'node:stream'
import { completeZstdFrames } from './zstd-frames'
import { createReadStream } from 'node:fs'
import { createZstdDecompress } from 'node:zlib'
import { mkdir, readFile, readdir, stat, writeFile, rename, open } from 'node:fs/promises'
import { dirname, join, basename } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { UsageEntry, UsageHarness, UsageSource } from '../../../shared/assistant/usage-summary'
import { initialParserState, parseHarnessRecord, putUsageRecord, type ParserState } from './harness-parsers'

import type { HarnessRoot } from './harness-roots'
export { harnessRoots, type HarnessRoot } from './harness-roots'

type CachedFile = { harness?: UsageHarness; size: number; mtime: number; offset: number; tail: string; state: ParserState; records: Record<string, UsageEntry> }

async function* files(root: string): AsyncGenerator<string> {
    let entries
    try { entries = await readdir(root, { withFileTypes: true }) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
    for (const item of entries.sort((a,b) => b.name.localeCompare(a.name))) {
        if (item.isSymbolicLink()) continue
        const path = join(root,item.name)
        if (item.isDirectory()) yield* files(path)
        else if (/\.(?:jsonl?|jsonl\.zst)$/.test(item.name)) yield path
    }
}
async function tailHash(path: string, offset: number) {
    const file = await open(path,'r')
    try { const buffer = Buffer.alloc(Math.min(256,offset)); await file.read(buffer,0,buffer.length,offset-buffer.length); return createHash('sha256').update(buffer).digest('hex') } finally { await file.close() }
}
export class HarnessIndex {
    readonly sources = new Map<UsageHarness, UsageSource>()
    private cache: Record<string, CachedFile> = {}
    private cacheDirty = true
    private persistedRevision = ''
    get revision() { return this.persistedRevision }
    get countersChanged() { return this.cacheDirty }
    private loaded = false
    private databaseRecords: Record<string, UsageEntry> = {}
    private databaseStamp = ''
    // A summary may outlive a missing or corrupt detail cache. In that case a
    // targeted pass would silently drop the counters for every skipped source.
    get hasCounters() { return this.loaded && (!this.cacheDirty || this.hasScanned) }
    private hasScanned = false
    constructor(readonly roots: HarnessRoot[], private readonly cachePath: string) { for (const root of roots) this.sources.set(root.id,{id:root.id,state:'indexing',files:0,records:0}) }
    async load() {
        if (this.loaded) return
        this.loaded = true
        try {
            const saved = JSON.parse(await readFile(this.cachePath,'utf8'))
            if (saved.version === 4 && saved.files && typeof saved.files === 'object' && !Array.isArray(saved.files)) {
                this.cache = saved.files
                this.persistedRevision = typeof saved.revision === 'string' ? saved.revision : ''
                if (typeof saved.databaseStamp === 'string' && this.roots.some(root => root.database && saved.databaseStamp.startsWith(root.database + ':'))
                    && saved.databaseRecords && typeof saved.databaseRecords === 'object') {
                    this.databaseStamp = saved.databaseStamp
                    this.databaseRecords = saved.databaseRecords
                }
                this.cacheDirty = false
            }
        } catch { /* A cache is disposable; original logs remain authoritative. */ }
    }
    records(): UsageEntry[] {
        const records: Record<string, UsageEntry> = {}
        for (const file of Object.values(this.cache)) for (const record of Object.values(file.records)) putUsageRecord(records, record)
        for (const record of Object.values(this.databaseRecords)) putUsageRecord(records, record)
        return Object.values(records)
    }
    async scan(onProgress?: () => void) {
        await this.scanSources(onProgress)
        await this.saveCache()
    }
    async scanSources(onProgress?: () => void, selected?: ReadonlySet<UsageHarness>) {
        let reportedAt = Date.now()
        await this.load()
        const seen = new Set<string>()
        for (const root of this.roots) {
            if (selected && !selected.has(root.id)) continue
            const source: UsageSource = { id:root.id, state:'indexing', files:0, records:0 }
            this.sources.set(root.id,source)
            try {
                if (root.database && await stat(root.database).catch(() => null)) {
                    await this.scanDatabase(root.database)
                    source.files = 1; source.records = Object.keys(this.databaseRecords).length
                } else {
                    if (root.database && this.databaseStamp) { this.databaseRecords = {}; this.databaseStamp = ''; this.cacheDirty = true }
                    for (const directory of root.paths) for await (const path of files(directory)) {
                        seen.add(path)
                        try { await this.scanFile(path,root.id) } catch { source.state = 'error'; source.error = 'Some files could not be indexed. Totals may be incomplete.' }
                        source.files++; source.records += Object.keys(this.cache[path]?.records || {}).length
                        if (onProgress && Date.now()-reportedAt > 20_000) { onProgress(); reportedAt = Date.now() }
                    }
                }
                if (source.state !== 'error') source.state = source.files ? 'ready' : 'missing'
                source.updatedAt = new Date().toISOString()
            } catch { source.state = 'error'; source.error = 'Some local history could not be read. Refresh to retry.' }
        }
        // Retain stale counters for a failed source, but remove files actually deleted from a healthy source.
        for (const [path,file] of Object.entries(this.cache)) {
            if (seen.has(path)) continue
            const harness = file.harness ?? Object.values(file.records)[0]?.harness
            if (selected && (!harness || !selected.has(harness))) continue
            if (harness && this.sources.get(harness)?.state === 'error') continue
            delete this.cache[path]
            this.cacheDirty = true
        }
        this.hasScanned = true
    }
    async saveCache() {
        // Refresh source status every scan, but persist only changed transcript counters.
        if (!this.cacheDirty && (await stat(this.cachePath).catch(() => null))?.isFile()) return
        this.cacheDirty = false
        try {
            await mkdir(dirname(this.cachePath),{recursive:true})
            const temporary = this.cachePath + '.tmp'
            const revision = randomUUID()
            await writeFile(temporary,JSON.stringify({version:4,revision,files:this.cache,databaseStamp:this.databaseStamp,databaseRecords:this.databaseRecords}),{mode:0o600})
            await rename(temporary,this.cachePath)
            this.persistedRevision = revision
        } catch (error) {
            this.cacheDirty = true
            throw error
        }
    }
    private async scanFile(path: string, harness: UsageHarness) {
        const info = await stat(path), previous = this.cache[path]
        if (previous?.size === info.size && previous.mtime === info.mtimeMs) return
        const compressed = path.endsWith('.jsonl.zst')
        const append = !compressed && !path.endsWith('.json') && previous && info.size > previous.size && previous.tail === await tailHash(path,previous.offset)
        // Commit only after the complete stream succeeds. A corrupt compressed frame or
        // failed append must not advance the last successful counters/parser state.
        const cached: CachedFile = append ? { ...previous, state: { ...previous.state, total: previous.state.total ? { ...previous.state.total } : undefined }, records: Object.create(previous.records) } : { size:0,mtime:0,offset:0,tail:'',state:initialParserState(basename(path)),records:{} }
        if (path.endsWith('.json')) {
            putUsageRecord(cached.records,parseHarnessRecord(harness,JSON.parse(await readFile(path,'utf8')),cached.state))
            cached.offset = info.size
        } else if (compressed || info.size > cached.offset) {
            let parts: Buffer[] = [], length = 0, discard = false, prefix = ''
            const parseLine = () => {
                if (discard || !length) return
                const line = Buffer.concat(parts,length).toString('utf8')
                if (/"(?:usage|tokens|session_meta|turn_context|token_count|session)"/.test(line)) {
                    putUsageRecord(cached.records,parseHarnessRecord(harness,JSON.parse(line),cached.state))
                }
            }
            const input = createReadStream(path, compressed ? { highWaterMark:256*1024 } : { start:cached.offset,end:info.size-1,highWaterMark:256*1024 })
            // Compressed byte positions are not JSONL offsets. Reparse changed archives
            // from the beginning and stream through the same bounded metadata scanner.
            const stream = compressed ? Readable.from(completeZstdFrames(input), { objectMode: false }).compose(createZstdDecompress({ chunkSize:256*1024 })) : input
            for await (const chunk of stream) {
                const buffer = chunk as Buffer
                let start = 0
                while (start < buffer.length) {
                    const end = buffer.indexOf(10,start)
                    const part = buffer.subarray(start,end < 0 ? buffer.length : end)
                    if (length < 512 && harness === 'codex') {
                        // Codex puts its envelope type before the payload. Ignore huge response/tool
                        // bodies without concatenating them, parsing them, or holding them in memory.
                        prefix += part.subarray(0,512-length).toString('utf8')
                        const type = prefix.match(/"type"\s*:\s*"([^"\\]+)"/)?.[1]
                        discard = !!type && !['session_meta','turn_context','event_msg'].includes(type)
                        if (discard) parts = []
                    }
                    length += part.length
                    if (!discard) parts.push(part)
                    if (end < 0) break
                    cached.offset += length+1
                    parseLine()
                    parts = []; length = 0; discard = false; prefix = ''; start = end+1
                }
                if (!discard && length > 32*1024*1024) throw new Error('Oversized usage record')
            }
            // A successfully decoded archive is complete even without a final newline.
            // Live plain logs still leave that line pending for their next append.
            if (compressed) parseLine()
        }
        if (compressed) cached.offset = info.size
        cached.harness = harness
        cached.size = info.size; cached.mtime = info.mtimeMs; cached.tail = compressed ? '' : await tailHash(path,cached.offset)
        // The append overlay contains only changed counters, with prior records
        // available for deduplication. Publish after all fallible stream/hash reads.
        if (append) cached.records = Object.assign(previous.records, cached.records)
        this.cache[path] = cached
        this.cacheDirty = true
    }
    private async scanDatabase(path: string) {
        const main = await stat(path), wal = await stat(path+'-wal').catch(() => null)
        const stamp = `${path}:${main.size}:${main.mtimeMs}:${wal?.size}:${wal?.mtimeMs}`
        if (stamp === this.databaseStamp) return
        const { DatabaseSync } = await import('node:sqlite')
        const db = new DatabaseSync(path,{readOnly:true})
        const records: Record<string,UsageEntry> = {}
        try {
            db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500;')
            // SQLite extracts counters: large message bodies never enter JavaScript.
            const query = db.prepare(`SELECT id, session_id, time_created, json_extract(data,'$.modelID') model, json_extract(data,'$.providerID') provider, json_extract(data,'$.tokens') tokens, json_extract(data,'$.cost') cost FROM message WHERE json_extract(data,'$.role')='assistant'`)
            for (const row of query.iterate()) {
                const obj = {id:row.id,sessionID:row.session_id,role:'assistant',modelID:row.model,providerID:row.provider,tokens:row.tokens ? JSON.parse(String(row.tokens)) : null,cost:row.cost,time:{created:row.time_created}}
                putUsageRecord(records,parseHarnessRecord('opencode',obj,initialParserState(String(row.session_id))))
            }
            this.databaseRecords = records; this.databaseStamp = stamp
            this.cacheDirty = true
        } finally { db.close() }
    }
}
