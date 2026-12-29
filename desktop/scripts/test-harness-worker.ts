import { getPricingSnapshot } from '../../src/model-pricing/index.mjs'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { HarnessChanges } from '../src/main/assistant/usage/harness-changes'
import { harnessRoots } from '../src/main/assistant/usage/harness-roots'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtemp, mkdir, writeFile, rm, readFile, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const root = await mkdtemp(join(tmpdir(),'zyra-usage-worker-'))
const project = join(root,'project'), timestamp = new Date().toISOString()
const env = {...process.env,CODEX_HOME:join(root,'.codex'),CLAUDE_CONFIG_DIR:join(root,'.claude'),ZYRA_CODING_AGENT_DIR:join(root,'.pi','agent'),XDG_DATA_HOME:join(root,'.local','share')}
let worker: Worker | undefined, sequence = 0
const changes = new HarnessChanges()
const roots = harnessRoots(root,env,[project])
const native = process.platform === 'win32' || process.platform === 'darwin'
const tracking = changes.take(roots)
async function request(harness='all', pricing?: ReturnType<typeof getPricingSnapshot>, dirty: string[] = [], refresh = false, ownedSessionIds = ['canonical']) {
    const id = ++sequence
    return new Promise<any>((resolve,reject) => {
        const timer = setTimeout(()=>{worker!.off('message',receive);reject(new Error('Usage worker fixture timed out'))},5000)
        const receive = (message:any) => {if(message.id===id){clearTimeout(timer);worker!.off('message',receive);message.error?reject(new Error(message.error)):resolve(message)}}
        worker!.on('message',receive)
        worker!.postMessage({id,pricing,dirty,watchedSince:tracking.watchedSince,input:{days:'all',timeZone:'UTC',harness,refresh},ownedSessionIds,projectPaths:[project]})
    })
}
try {
    for(const [folder,session] of [[join(root,'.pi','agent','sessions'),'canonical'],[join(project,'.zyra','sessions'),'cli']]) {
        await mkdir(folder,{recursive:true})
        await writeFile(join(folder,'test.jsonl'),JSON.stringify({type:'session',id:session,timestamp})+'\n'+JSON.stringify({type:'message',id:session+'-msg',timestamp,message:{role:'assistant',provider:'openai',model:'gpt-test-new-release',responseId:session+'-response',usage:{input:20,output:5,cacheRead:10}}})+'\n')
    }
    const create = () => new Worker(process.argv[2],{env,workerData:{home:root,cachePath:join(root,'cache.json')}})
    worker = create()
    const ready = new Promise<void>((resolve,reject)=>{worker!.on('error',reject);worker!.on('message',message=>{if(message.type==='indexed')resolve()})})
    await request();await ready
    const all=await request()
    assert.equal(all.summary.totals.tokens,70)
    assert.deepEqual(all.coveredSessionIds,['canonical'])
    assert.equal((await request('zyra')).summary.totals.tokens,35,'owned canonical requests are counted as Zyra')
    assert.equal((await request('pi')).summary.totals.tokens,0,'owned requests do not reappear under Pi')
    assert.equal((await request('zyra-cli')).summary.totals.tokens,35,'known project CLI history is included')
    await worker.terminate()
    const dailyPath = join(root,'cache.json.summary')
    const daily = JSON.parse(await readFile(dailyPath,'utf8'))
    if (native) {
        // Model the two-minute idle release without actually sleeping.
        changes.take(roots)
        // Most people have only some of the supported tools installed.
        // Empty roots must not keep the worker busy on every reopen either.
        for (const [source,check] of daily.checks) {
            check.at -= 130_000
            tracking.watchedSince![source] = check.at - 1
        }
        await writeFile(dailyPath,JSON.stringify(daily))
    }
    worker=create()
    const reopened = await request()
    assert.equal(reopened.summary.totals.tokens,70,'warm start immediately serves the persisted daily index')
    assert.equal(reopened.summary.sources.find((source:any)=>source.id==='pi').state,'ready','restarting the idle worker must not reset a healthy source to indexing')
    assert.equal(reopened.summary.refreshing,undefined,'a fresh daily snapshot needs no source walk')
    assert.equal(reopened.summary.sources.some((source:any)=>source.state==='indexing'),false)
    const newChat = await request('all', undefined, [], false, ['canonical','draft-without-records'])
    assert.equal(newChat.summary.totals.tokens,70,'an unrelated new chat must not blank every agent total')
    assert.equal(newChat.summary.refreshing,undefined,'a new owner without usage must not rebuild the daily cache')
    const passes:string[][] = []
    const rebuilds:number[] = []
    worker.on('message', message=>{ if (message.type==='indexing') passes.push(message.sources) })
    worker.on('message', message=>{ if (message.type==='indexed') rebuilds.push(message.rollupsBuilt) })
    const scanDone = () => new Promise<void>(resolve=>{
        const receive=(message:any)=>{ if(message.type==='indexed'){ worker!.off('message',receive); resolve() } }
        worker!.on('message',receive)
    })
    const catalog = structuredClone(getPricingSnapshot())
    catalog.models['gpt-test-new-release'] = catalog.models['gpt-6.1-sol']
    const priced = scanDone()
    const pending = await request('all', catalog)
    assert.ok(pending.summary.refreshing || pending.summary.sources.some((s: {state:string}) => s.state==='indexing'))
    await priced
    const refreshed = await request('all',catalog)
    assert.equal(refreshed.summary.totals.pricedTurns,2,'a new rate reprices the warm per-request index')
    assert.equal(refreshed.summary.totals.tokens,70)
    assert.deepEqual(passes,[[]],'repricing reuses saved counters without walking any history folders')
    assert.equal(pending.summary.totals.tokens,70,'a pricing change must not replace all existing token totals with zero')
    const noisySignal = scanDone()
    await request('all',catalog,['pi'])
    await noisySignal
    assert.deepEqual(rebuilds,[1,0],'an unchanged source does not rebuild the full daily rollup')
    // Moving the second source out of view proves a targeted scan neither reads nor prunes it.
    const piPath=join(root,'.pi','agent','sessions','test.jsonl')
    await writeFile(piPath,(await readFile(piPath,'utf8')).replace('"input":20','"input":200'))
    let dirty = native ? changes.take(roots).dirty : ['pi']
    for (let retry=0; !dirty?.length && retry<50; retry++) {
        await delay(20)
        dirty=changes.take(roots).dirty
    }
    assert.deepEqual(dirty,['pi'],'native notifications isolate a change to its source')
    changes.close()
    await rename(join(project,'.zyra'),join(project,'hold'))
    const changed = scanDone()
    const stale = await request('all',catalog,dirty)
    assert.equal(stale.summary.totals.tokens,70)
    assert.equal(stale.summary.refreshing,true)
    assert.equal(stale.summary.sources.some((s:any)=>s.state==='indexing'),false,'cached figures stay available during refresh')
    await changed
    assert.deepEqual(passes,[[],['pi'],['pi']])
    assert.equal((await request('all',catalog)).summary.totals.tokens,250,'other source survives targeted refresh')
    const forced = scanDone()
    await request('all',catalog,[],true)
    await forced
    assert.equal((await request('all',catalog)).summary.totals.tokens,215,'explicit refresh checks for removed histories too')
    const reassign = scanDone()
    const withoutOwner = await request('all',catalog,[],false,[])
    assert.equal(withoutOwner.summary.refreshing,true,'changing the owner of recorded usage must reclassify it')
    assert.deepEqual(withoutOwner.coveredSessionIds,[])
    await reassign
    assert.equal((await request('pi',catalog,[],false,[])).summary.totals.tokens,215)
    assert.deepEqual(passes.at(-1),[],'changing ownership needs counters, not file reads')
    // Upgrade from the v0.8.5 cache shape. Keep the complete day totals
    // during the one-time source status check even without stored metadata.
    await worker.terminate()
    const upgraded = JSON.parse(await readFile(dailyPath,'utf8'))
    const entries = upgraded.entries.map(([key,{scope,...rollup}]: [string,any]) => [key,rollup])
    await writeFile(dailyPath,JSON.stringify({version:3,entries}))
    worker = create()
    const migrated = scanDone()
    const original = await request('all',catalog,[],false,[])
    assert.equal(original.summary.totals.tokens,215)
    assert.equal(original.summary.refreshing,true)
    assert.ok(!original.summary.sources.some((s:any)=>s.state==='indexing'),'an existing 0.8.5 daily summary is not a first import')
    await migrated
    assert.equal((await request('all',catalog,[],false,[])).summary.refreshing,undefined)
    await worker.terminate()
    const changedRevision = JSON.parse(await readFile(dailyPath,'utf8'))
    changedRevision.revision = 'older-detail-file'
    await writeFile(dailyPath,JSON.stringify(changedRevision))
    worker = create()
    const recovered = scanDone()
    worker.on('message', message=>{ if(message.type==='indexing') passes.push(message.sources) })
    await request('all',catalog,['pi'],false,[])
    await recovered
    assert.deepEqual(new Set(passes.at(-1)),new Set(roots.map(root=>root.id)),'a mismatched cache pair requires a consistent snapshot')
    assert.equal((await request('all',catalog,[],false,[])).summary.totals.tokens,215)
    console.log('Usage worker: source filters, canonical ownership, project roots, background indexing and warm snapshot passed.')
} finally {changes.close();if(worker)await worker.terminate();await rm(root,{recursive:true,force:true})}
