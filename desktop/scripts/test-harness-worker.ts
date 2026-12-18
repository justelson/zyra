import { getPricingSnapshot } from '../../src/model-pricing/index.mjs'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const root = await mkdtemp(join(tmpdir(),'zyra-usage-worker-'))
const project = join(root,'project'), timestamp = new Date().toISOString()
const env = {...process.env,CODEX_HOME:join(root,'.codex'),CLAUDE_CONFIG_DIR:join(root,'.claude'),ZYRA_CODING_AGENT_DIR:join(root,'.pi','agent'),XDG_DATA_HOME:join(root,'.local','share')}
let worker: Worker | undefined, sequence = 0
async function request(harness='all', pricing?: ReturnType<typeof getPricingSnapshot>) {
    const id = ++sequence
    return new Promise<any>((resolve,reject) => {
        const timer = setTimeout(()=>{worker!.off('message',receive);reject(new Error('Usage worker fixture timed out'))},5000)
        const receive = (message:any) => {if(message.id===id){clearTimeout(timer);worker!.off('message',receive);message.error?reject(new Error(message.error)):resolve(message)}}
        worker!.on('message',receive)
        worker!.postMessage({id,pricing,input:{days:'all',timeZone:'UTC',harness},ownedSessionIds:['canonical'],projectPaths:[project]})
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
    await worker.terminate();worker=create()
    assert.equal((await request()).summary.totals.tokens,70,'warm start immediately serves the persisted daily index')
    const catalog = structuredClone(getPricingSnapshot())
    catalog.models['gpt-test-new-release'] = catalog.models['gpt-6.1-sol']
    const priced = new Promise<void>(resolve => worker!.on('message', message => { if (message.type==='indexed') resolve() }))
    const pending = await request('all', catalog)
    assert.ok(pending.summary.sources.some((s: {state:string}) => s.state==='indexing'))
    await priced
    const refreshed = await request('all',catalog)
    assert.equal(refreshed.summary.totals.pricedTurns,2,'a new rate reprices the warm per-request index')
    assert.equal(refreshed.summary.totals.tokens,70)
    console.log('Usage worker: source filters, canonical ownership, project roots, background indexing and warm snapshot passed.')
} finally {if(worker)await worker.terminate();await rm(root,{recursive:true,force:true})}
