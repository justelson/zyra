import assert from 'node:assert/strict';
import { bridgeTextEncoder, bridgeTextDecoder } from '../src/agent-server/bridge-text-stream.mjs';
import { AgentBridgeWorker } from '../src/agent-server/bridge-worker.mjs';
import { writeAgentServerMessage } from '../src/agent-server/protocol.mjs';
const update=(id,text,delta)=>{const message={role:'assistant',id,content:[{type:'text',text}]};return {type:'event',event:{type:'message_update',message,assistantMessageEvent:{type:'text_delta',delta,partial:{...message,extra:'metadata'}}}}};
function lane(){ const encode=bridgeTextEncoder(), worker=new AgentBridgeWorker({root:process.cwd()});worker.decodePacket=bridgeTextDecoder();let seen;worker.on('event',event=>{seen=event});return packet=>{seen=undefined;const wire=JSON.stringify(encode(packet));worker.handleLine(wire);if(packet.type==='event')assert.deepEqual(seen,packet.event);return Buffer.byteLength(wire)+1;}; }
for (const lanes of [1,4,10]) {const feeds=Array.from({length:lanes},lane); let baseline=0,wire=0,text=''; const delta='stream 🪁 "line"\n'; for(let i=0;i<512;i++){ text+=delta;for(let j=0;j<lanes;j++){const packet=update('session'+j,text,delta);baseline+=Buffer.byteLength(JSON.stringify(packet))+1;wire+=feeds[j](packet);}}assert.ok(wire<baseline/10);console.log({lanes,baseline,wire,reductionPercent:+((1-wire/baseline)*100).toFixed(1)});}
const feed=lane();for(const packet of [update('a','hello','hello'),update('a','hello!','!'),update('a','edits!','!'),{type:'event',event:{type:'message_end'}},update('a','again','again'),update('b','again!','!'),update('b','x'.repeat(140000),'xx')])feed(packet);
const rich=update('r','more','e');rich.event.assistantMessageEvent.partial.content=[{type:'thinking',thinking:'keep'}];feed(rich);feed(update('r','more!','!'));
let serializations=0;const obj={toJSON(){serializations++;return '✅'}};let line;assert.equal(writeAgentServerMessage({writable:true,write:s=>(line=s,false)},obj),false);assert.equal(line,'"✅"\n');assert.equal(serializations,1);
console.log('Transparent roundtrip, stream interruption, edited/rich/large snapshots, Unicode and backpressure passed.');
