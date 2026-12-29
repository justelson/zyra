import { getPricingSnapshot, installPricingSnapshot, type PricingSnapshot } from '../../../../../src/model-pricing/index.mjs'
import { assignUsageOwnership } from '../../../shared/assistant/usage-ownership'
import { parentPort, workerData } from 'node:worker_threads'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import { buildUsageSummary, type UsageSummaryInput, type UsageHarness, type UsageSource } from '../../../shared/assistant/usage-summary'
import { buildUsageRollup, summarizeUsageRollup, type UsageRollup } from '../../../shared/assistant/usage-rollup'
import { HarnessIndex, harnessRoots, type HarnessRoot } from './harness-index'

const home = workerData.home || homedir()
const index = new HarnessIndex(harnessRoots(home),workerData.cachePath)
const snapshotPath = workerData.cachePath + '.summary'
type Snapshot = UsageRollup & { coveredSessionIds: string[]; scope: string }
type Configuration = { timeZone: string; ownedSessionIds: string[]; projects: string[] }
type Request = {
    pricing?: PricingSnapshot
    id: number
    input: UsageSummaryInput
    ownedSessionIds: string[]
    projectPaths?: string[]
    dirty?: UsageHarness[]
    watchedSince?: Partial<Record<UsageHarness, number>>
}
const snapshots = new Map<string, Snapshot>()
const configurations = new Map<string, Configuration & { scope: string }>()
let recordedSessions: Set<string> | null = null
const lastCheck = new Map<UsageHarness, { scope: string; at: number }>()
const pendingChanges = new Set<UsageHarness>()
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
let scanning = false, failedAt = 0
let activeCatalog = '', activeProjects = ''
let snapshotRevision = ''
// Null means there is no completed import yet. A v0.8.5 snapshot can have
// complete totals but no per-source metadata until its first background check.
let publishedSources: UsageSource[] | null = null
const snapshotReady = readFile(snapshotPath,'utf8').then(text => {
    const saved = JSON.parse(text)
    if (saved.version !== 3) return
    snapshotRevision = typeof saved.revision === 'string' ? saved.revision : ''
    if (Array.isArray(saved.recordedSessions)) recordedSessions = new Set(saved.recordedSessions)
    for (const [key,value] of saved.entries) snapshots.set(key,value)
    // Older daily summaries are still useful, but need one source check.
    if (snapshots.size) publishedSources = []
    if (Array.isArray(saved.sources) && saved.sources.length === index.roots.length) {
        publishedSources = saved.sources as UsageSource[]
        for (const source of publishedSources) index.sources.set(source.id,source)
        for (const [id, check] of saved.checks || []) lastCheck.set(id,check)
    }
}).catch(()=>{})

async function saveSnapshots(countersSaved: boolean) {
    const data = {
        version:3, revision:snapshotRevision, entries:[...snapshots], sources:publishedSources,
        checks:countersSaved ? [...lastCheck] : [], recordedSessions:recordedSessions ? [...recordedSessions] : undefined
    }
    await mkdir(dirname(snapshotPath),{recursive:true})
    await writeFile(snapshotPath+'.tmp',JSON.stringify(data),{mode:0o600})
    await rename(snapshotPath+'.tmp',snapshotPath)
}

// New empty chats change the list of Zyra thread IDs but cannot affect
// counters. Key by the owners actually present in this generation of history.
function register(config: Configuration) {
    const {timeZone, projects, ownedSessionIds} = config
    const recorded = recordedSessions
    const owners = recorded ? ownedSessionIds.filter(id => recorded.has(digest(id))) : ownedSessionIds
    const scope = digest([timeZone, owners, projects])
    const key = digest([activeCatalog, timeZone, owners, projects])
    configurations.set(key,{...config,scope})
    while (configurations.size > 4) configurations.delete(configurations.keys().next().value!)
    return { key, scope }
}

function updateRollups(rebuild = true) {
    if (!rebuild && [...configurations.keys()].every(key => snapshots.has(key))) return 0
    const records = index.records()
    // Only fingerprints of external session IDs enter the compact summary.
    const ids = new Set<string>()
    for (const record of records) if (record.sessionId) ids.add(record.sessionId)
    recordedSessions = new Set([...ids].map(digest))
    const requested = [...configurations.values()]
    configurations.clear()
    for (const config of requested) register(config)
    const needed = [...configurations].filter(([key]) => rebuild || !snapshots.has(key))
    for (const [key,config] of needed) {
        const {entries,coveredSessionIds} = assignUsageOwnership(records,config.ownedSessionIds)
        snapshots.set(key,{...buildUsageRollup(entries,config.timeZone),coveredSessionIds,scope:config.scope})
    }
    return needed.length
}

async function refresh(selected: Set<UsageHarness>, roots: HarnessRoot[]) {
    scanning = true
    failedAt = 0
    const started = Date.now()
    let rollupsBuilt = 0
    try {
        await index.load()
        // The two cache files are replaced independently. An interrupted
        // checkpoint must not pair an old summary with newer detail counters.
        const outOfSync = !index.hasCounters || index.revision !== snapshotRevision || !recordedSessions
        if (outOfSync) for (const root of roots) selected.add(root.id)
        parentPort!.postMessage({type:'indexing', sources:[...selected]})
        if (selected.size) {
            index.roots.splice(0,index.roots.length,...roots)
            // Keep the previous complete rollup on screen while checking for
            // changes. Only a true first import needs growing partial totals.
            await index.scanSources(publishedSources ? undefined : updateRollups,selected)
            for (const root of roots) if (selected.has(root.id)) {
                lastCheck.set(root.id,{scope:digest(root),at:started})
            }
            publishedSources = [...index.sources.values()]
        }
        // Filesystem notifications can be duplicates. Keep all valid summaries
        // and skip deduplication and bucketing when no counters changed.
        if (outOfSync || index.countersChanged) snapshots.clear()
        rollupsBuilt = updateRollups(false)
        while (snapshots.size > 4) snapshots.delete(snapshots.keys().next().value!)
        const countersSaved = await index.saveCache().then(()=>true,()=>false)
        snapshotRevision = index.revision
        await saveSnapshots(countersSaved).catch(()=>{})
    } catch { failedAt = Date.now() }
    finally { scanning = false; parentPort!.postMessage({type:'indexed',rollupsBuilt}) }
}

parentPort!.on('message',async ({id,input,ownedSessionIds,projectPaths=[],pricing,dirty=[],watchedSince={}}: Request) => {
    try {
        await snapshotReady
        if (pricing) installPricingSnapshot(pricing)
        const catalog = digest(getPricingSnapshot().models)
        const sortedProjects = [...projectPaths].sort()
        const projects = digest(sortedProjects)
        if (catalog !== activeCatalog || projects !== activeProjects) {
            configurations.clear()
            activeCatalog = catalog
            activeProjects = projects
        }
        const timeZone = input.timeZone || 'UTC'
        const { key, scope } = register({timeZone,ownedSessionIds:[...ownedSessionIds].sort(),projects:sortedProjects})
        const saved = snapshots.get(key)
        const now = Date.now()
        const roots = harnessRoots(home,process.env,projectPaths)
        for (const source of dirty) pendingChanges.add(source)
        const selected = new Set<UsageHarness>()
        for (const root of roots) {
            const check = lastCheck.get(root.id)
            const watched = watchedSince[root.id]
            const monitored = check && watched !== undefined && watched <= check.at
            const state = index.sources.get(root.id)?.state
            const healthy = state === 'ready' || state === 'missing'
            // Notifications are a hint. Reconcile periodically, even on native
            // watchers, and use the original one-minute cadence as fallback.
            const maxAge = monitored && healthy ? 15 * 60_000 : 60_000
            if (input.refresh === true || pendingChanges.has(root.id) || !check || check.scope !== digest(root)
                || check.at > now || now - check.at >= maxAge) selected.add(root.id)
        }
        const retry = !failedAt || now - failedAt >= 60_000 || input.refresh === true
        const needsRefresh = !scanning && retry && (selected.size > 0 || !saved)
        // During repricing keep the previous figures only for the exact same
        // session ownership, projects and time zone.
        const visible = saved ?? [...snapshots.values()].reverse().find(value => value.scope === scope)
        const summary = visible ? summarizeUsageRollup(visible,input) : buildUsageSummary([],input)
        if (scanning || needsRefresh) summary.refreshing = true
        summary.sources = publishedSources ?? [...index.sources.values()]
        if (failedAt && !needsRefresh) summary.sources = summary.sources.map(source=>({
            ...source, state:'error', error:'Local history could not finish indexing. Refresh to retry. Cached counters are shown.'
        }))
        // Never block the reply on opening the much larger per-request index.
        parentPort!.postMessage({id,summary,coveredSessionIds:visible?.coveredSessionIds || []})
        if (needsRefresh) {
            pendingChanges.clear()
            void refresh(selected,roots)
        }
    } catch { parentPort!.postMessage({id,error:'Local history could not be indexed. Refresh to retry.'}) }
})
