import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
const source=name=>fs.readFileSync(new URL('../'+name,import.meta.url),'utf8');
async function harness({badUrl=false}={}){
 const storage=new Map(),requests=[],media=new Map(),generations=[];let id=0;
 class XHR{
  upload={};headers={};status=0;responseText='';
  open(method,url){this.method=method;this.url=url;}setRequestHeader(k,v){this.headers[k]=v;}
  send(body){this.body=body;requests.push(this);}abort(){this.onabort?.();}
  finish(status=200){this.status=status;this.responseText=JSON.stringify(status===200?{data:{url:badUrl?'javascript:alert(1)':'https://cdn.invalid/reference.mp4'}}:{error:{message:'upload denied'}});this.onload();}
 }
 class Storage{getItem(k){return storage.get(k)??null;}setItem(k,v){storage.set(k,String(v));}removeItem(k){storage.delete(k);}clear(){storage.clear();}}
 const c={console,navigator:{},document:{addEventListener(){}},localStorage:new Storage(),Blob,FormData,DOMException,AbortController,structuredClone,atob,btoa,crypto:{randomUUID},setTimeout,clearTimeout,XMLHttpRequest:XHR,URL:class extends URL{static createObjectURL(b){const url='blob:upload-'+(++id);media.set(url,b);return url;}static revokeObjectURL(url){media.delete(url);}},fetch:async()=>{throw Error('unexpected fetch; upload must expose real byte progress');}};
 c.window=c;vm.createContext(c);for(const f of ['task-regeneration.js','standalone-client.js'])vm.runInContext(source(f),c);await c.privacyReady;
 const client=c.StandaloneBackendClient;client.saveConfig({video:{model:'custom-video',models:['custom-video'],profiles:[{id:'target',baseUrl:'https://video.invalid/v1',apiKey:'fixture-only',models:['custom-video']}]}});
 const file=new Blob(['real reference bytes'],{type:'video/mp4'});Object.defineProperty(file,'name',{value:'reference.mp4'});
 c.fetch=async(url,options)=>{generations.push(JSON.parse(options.body));return {ok:true,text:async()=>JSON.stringify({id:'upstream-task',status:'queued'})};};
 return {client,file,requests,media,generations};
}
async function waitForRequest(h){for(let i=0;i<20&&!h.requests.length;i++)await new Promise(r=>setTimeout(r,0));assert.equal(h.requests.length,1);return h.requests[0];}
test('video upload exposes real byte progress and completes only after accepted supplier URL',async()=>{
 const h=await harness(),events=[];let finished=false;
 const result=h.client.uploadReferenceMedia(h.file,(p,detail)=>events.push({p,...detail}),{operation:'video',model:'custom-video'}).then(r=>{finished=true;return r;});
 const q=await waitForRequest(h);assert.equal(q.url,'https://video.invalid/v1/media/uploads');assert.equal(q.headers.Authorization,'Bearer fixture-only');
 assert.equal(await q.body.get('file').text(),'real reference bytes');assert.equal(finished,false);
 q.upload.onprogress({lengthComputable:true,loaded:4,total:16});assert.equal(events.at(-1).p,25);assert.equal(events.at(-1).stage,'uploading');
 q.upload.onprogress({lengthComputable:true,loaded:16,total:16});assert.equal(finished,false);assert.equal(events.at(-1).stage,'processing');
 q.finish();const r=await result;assert.equal(events.at(-1).p,100);assert.equal(events.at(-1).stage,'completed');assert.equal(events.at(-1).localOnly,false);assert.ok(r.reference.startsWith('media://'));assert.equal(r.uploadStatus,'completed');
 // A later generation reference resolves to the cached URL without uploading again.
 await h.client.createGeneration({operation:'video',model:'custom-video',prompt:'original',input:{videos:[r.reference]}});
 assert.deepEqual(h.generations[0].videos,['https://cdn.invalid/reference.mp4']);
 assert.equal(h.requests.length,1);
});
test('local import reports indeterminate preparation rather than invented 5/70 percent',async()=>{
 const h=await harness(),events=[];const r=await h.client.uploadReferenceMedia(h.file,(p,d)=>events.push({p,...d}));
 assert.equal(h.requests.length,0);assert.deepEqual(events.map(e=>e.p),[null,100]);assert.equal(events[0].stage,'preparing');assert.equal(events.at(-1).localOnly,true);assert.equal(r.uploadStatus,'local');
});
test('canceling an in-flight upload aborts its request and releases local preview',async()=>{
 const h=await harness(),controller=new AbortController();const upload=h.client.uploadReferenceMedia(h.file,()=>{},{operation:'video',model:'custom-video',signal:controller.signal});
 await waitForRequest(h);controller.abort();await assert.rejects(upload,e=>e.name==='AbortError');assert.equal(h.media.size,0);
});
test('supplier upload errors and unsafe returned URLs never become completed',async()=>{
 for(const badUrl of [false,true]){const h=await harness({badUrl}),events=[];const upload=h.client.uploadReferenceMedia(h.file,(p,d)=>events.push({p,...d}),{operation:'video',model:'custom-video'});const q=await waitForRequest(h);q.finish(badUrl?200:400);await assert.rejects(upload,/upload denied|HTTPS|有效|地址/);assert.equal(events.some(e=>e.stage==='completed'),false);assert.equal(h.media.size,0);}
});
