/// <reference types="electron-vite/node" />
import createWorker from './harness-worker?nodeWorker'
import { getPricingSnapshot } from '../../../../../src/model-pricing/index.mjs'
import { refreshModelPricing } from '../../../../../src/model-pricing/refresh.mjs'
import { app } from 'electron'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { HarnessChanges } from './harness-changes'
import { harnessRoots } from './harness-roots'
import type { Worker } from 'node:worker_threads'
import type { UsageSummary, UsageSummaryInput } from '../../../shared/assistant/usage-summary'

export type HarnessUsageResult = { summary:UsageSummary; coveredSessionIds:string[] }
let worker: Worker | null = null, sequence = 0
let lastRequestAt = 0, indexing = false
let idleTimer: ReturnType<typeof setTimeout> | null = null
const changes = new HarnessChanges()
const cachePath = () => join(app.getPath('userData'),'assistant','harness-usage-v2.json')
const pricingDirectory = () => join(app.getPath('userData'),'model-catalog')
let closing = false
let pricingCheck: Promise<void> | null = null
let pricingCheckedAt = 0

function checkPricing() {
    if (pricingCheck || Date.now() - pricingCheckedAt < 60_000) return
    pricingCheck = refreshModelPricing({directory: pricingDirectory()})
        .then(() => undefined, () => undefined)
        .finally(() => { pricingCheck = null; pricingCheckedAt = Date.now() })
}
function scheduleIdleRelease() {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
        if (!worker) return
        if (indexing || pending.size || Date.now()-lastRequestAt < 120_000) { scheduleIdleRelease(); return }
        const idleWorker = worker; worker = null
        void idleWorker.terminate()
    },30_000)
    idleTimer.unref()
}
app.once('before-quit',() => { closing = true; changes.close(); if (idleTimer) clearTimeout(idleTimer); if (worker) void worker.terminate() })
const pending = new Map<number,{ resolve:(result:HarnessUsageResult)=>void; reject:(error:Error)=>void; timer:ReturnType<typeof setTimeout> }>()
function fail() {
    worker = null; indexing = false
    changes.close()
    if (idleTimer) clearTimeout(idleTimer)
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('Local usage indexing stopped. Refresh to retry.')) }
    pending.clear()
}
// Once per launch, after startup, and only for an existing usage cache. Never
// discover a new user's external histories or contact a pricing service at boot.
export async function warmHarnessUsage(readScope: () => Promise<[string[],string[]]>) {
    if (closing || lastRequestAt || !(await stat(cachePath()+'.summary').catch(()=>null))?.isFile()) return
    const [owned,projects] = await readScope()
    await refreshModelPricing({ directory: pricingDirectory(), cacheOnly: true })
    if (closing || lastRequestAt) return
    await readHarnessUsage({days:7,harness:'all',timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone},owned,projects,true)
}

export async function readHarnessUsage(input: UsageSummaryInput, ownedSessionIds: string[], projectPaths: string[] = [], localOnly = false): Promise<HarnessUsageResult> {
    lastRequestAt = Date.now()
    if (!worker) {
        // A fresh daily summary can satisfy the request without ever sending
        // an "indexed" event. Only protect the worker while it has work.
        indexing = false
        const next = createWorker({ workerData:{ cachePath:cachePath() } })
        worker = next
        next.on('message',message => {
            if (worker !== next) return
            if (message.type === 'indexing') { indexing = true; return }
            if (message.type === 'indexed') { indexing = false; scheduleIdleRelease(); return }
            const request = pending.get(message.id)
            if (!request) return
            pending.delete(message.id); clearTimeout(request.timer)
            if (message.summary?.refreshing) indexing = true
            if (message.error) request.reject(new Error(message.error)); else request.resolve({summary:message.summary,coveredSessionIds:message.coveredSessionIds || []})
        })
        next.on('error',() => { if (worker === next) fail() })
        next.on('exit',() => { if (worker === next) fail() })
        next.unref()
        scheduleIdleRelease()
    }
    // Reply with local data immediately. The visible Usage page already polls
    // during indexing, so a new catalog can be applied without blocking a read.
    const pricing = getPricingSnapshot()
    if (!localOnly) checkPricing()
    const id = ++sequence, current = worker
    return new Promise((resolve,reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Local history is still indexing. Try refreshing.')) },15_000)
        timer.unref()
        pending.set(id,{resolve(result) {
            if (pricingCheck || pricing !== getPricingSnapshot()) result.summary.pricingPending = true
            resolve(result)
        },reject,timer})
        try {
            const hints = changes.take(harnessRoots(homedir(),process.env,projectPaths))
            current.postMessage({id,input,ownedSessionIds,projectPaths,pricing,...hints})
        } catch { clearTimeout(timer); pending.delete(id); reject(new Error('Could not request local usage.')) }
    })
}
