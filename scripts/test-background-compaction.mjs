import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { BackgroundCompaction } from '../src/runtime/engine/source/core/compaction/background.ts';
const prefix = [{ id:'a', type:'message' },{ id:'b', type:'message' }];
const extended = [...prefix,{id:'c',type:'message'}];
const result = { summary:'Saved decisions', firstKeptEntryId:'b', tokensBefore:650 };
const cache = new BackgroundCompaction();
let calls=0;
const start=(generate=async()=>result, tokens=650)=>cache.prepare('session:model',prefix,tokens,1000,s=>{calls++;return generate(s)});
start(); await tick(); assert.equal(calls,0);
cache.setEnabled(true); start(undefined,649); await tick(); assert.equal(calls,0);
start(); start(); await tick(); assert.equal(calls,1);
assert.deepEqual(cache.take('session:model',extended,1001,800),{...result,tokensBefore:1001});
assert.equal(cache.take('session:model',extended,1001,800),undefined);
for(const [key,entries,budget] of [['switched',extended,800],['session:model',extended.slice(1),800],['session:model',[...prefix,{id:'d',type:'compaction'}],800],['session:model',extended,20]]){
 const c=new BackgroundCompaction(); c.setEnabled(true); c.prepare('session:model',prefix,700,1000,async()=>result);await tick();assert.equal(c.take(key,entries,1001,budget),undefined);
}
for (const disable of [true,false]) {
 const c=new BackgroundCompaction(); c.setEnabled(true);let finish,signal;
 c.prepare('s',prefix,650,1000,s=>{signal=s;return new Promise(r=>finish=r)});await tick();
 if(disable)c.setEnabled(false);else assert.equal(c.take('s',extended,1001,800),undefined);
 assert.equal(signal.aborted,true);finish(result);await tick();assert.equal(c.take('s',extended,1001,800),undefined);
}
cache.prepare('s',extended,710,1000,async()=>{throw Error('offline')});await tick();assert.equal(cache.take('s',extended,1000,800),undefined);
console.log('Background compaction: default off, threshold, dedup, tail, stale branch, switch, limit, cancellation, foreground fallback passed');
