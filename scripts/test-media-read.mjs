import assert from 'node:assert/strict';
import {mediaCapabilities} from '../src/media-capabilities.mjs';
import {createMediaAwareRead, analyzeMedia, sampledRead} from '../src/media-read.mjs';
const tool=createMediaAwareRead(process.cwd(),()=>({model:{provider:'opencode-harness'}}));
assert.match((await tool.execute('test',{path:'package.json'})).content[0].text,/zyra/);
const future = mediaCapabilities({provider:'another',harness:{inputModes:['text','image','audio'],outputModes:['audio','text']}});
assert.deepEqual(future.output,['text','audio']);
assert.equal(future.video,'sampled-frames');
const fallback = await sampledRead({video:true,metadata:{duration_seconds:2,width:100,height:100,has_audio:true},segment:async()=>({frames:[{timestamp_seconds:0,image_url:'data:image/jpeg;base64,AA=='}]}),transcript:async()=>'hello'},future);
assert.equal(fallback.content[2].type,'image');
assert.match(fallback.content.at(-1).text,/hello/);
const response = (...output)=>new Response(`data: ${JSON.stringify({type:'response.completed',response:{output}})}\n\n`);
const message={type:'message',content:[{type:'output_text',text:'Answer'}]};
const base={model:{id:'gpt-6.3-astra',provider:'openai'},signal:AbortSignal.timeout(5000),auth:{ok:true}};
const media={video:true,metadata:{duration_seconds:4},segment:async call=>({frames:[{timestamp_seconds:call.start_seconds}]})};
const fetches=[];
const answer=await analyzeMedia({...base,media,send:async (url,req)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');
  const {input,tools}=JSON.parse(req.body);
  fetches.push(input.length);
  assert.deepEqual(tools,[{type:'video_read',execution:'client'}]);
  const call={execution:'client',video_id:'recording'};
  if (input.length===1) return response({...call,type:'video_metadata_call',call_id:'meta'});
  if (input.length===3) {
    assert.deepEqual(input.at(-1).output,media.metadata);
    return response({...call,call_id:'read',type:'video_read_call',start_seconds:2});
  }
  assert.equal(input.at(-1).output.frames[0].timestamp_seconds,2);
  return response(message);
}});
assert.equal(answer,'Answer');
assert.deepEqual(fetches,[1,3,5]);
await analyzeMedia({...base,media:{video:false,audioUrl:async ()=>'data:audio/mpeg;base64,AA=='},send:async (_,req)=>{
  assert.equal(JSON.parse(req.body).input[0].content[0].type,'input_audio');return response(message);
}});
await assert.rejects(analyzeMedia({...base,media,send:async()=>response({type:'video_read_call',video_id:'other'})}),/Unexpected/);
await assert.rejects(analyzeMedia({...base,media,send:async()=>new Response('',{status:400})}),/HTTP 400/);
console.log('Local media read and bounded stateless Responses exchange OK');
