import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
const read=f=>fs.readFileSync(new URL('../'+f,import.meta.url),'utf8');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8XcAAAAASUVORK5CYII=';
async function harness(model,{base='https://ai666.live/v1',count=1,fail=false,block=false,missing=false}={}){
 class Storage{data=new Map();getItem(k){return this.data.get(k)??null;}setItem(k,v){this.data.set(k,String(v));}removeItem(k){this.data.delete(k);}clear(){this.data.clear();}}
 const calls=[],blobs=new Map();let id=0;
 const c={localStorage:new Storage(),navigator:{},document:{addEventListener(){}},console,Blob,FormData,DOMException,AbortController,structuredClone,atob,btoa,crypto:{randomUUID},setTimeout,clearTimeout,
 URL:class extends URL{static createObjectURL(b){const k='blob:fixture-'+(++id);blobs.set(k,b);return k;}static revokeObjectURL(k){blobs.delete(k);}},
 fetch:async(url,opt={})=>{calls.push({url,method:opt.method,body:opt.body?JSON.parse(opt.body):null,headers:opt.headers});let body;
 if(String(url).includes(':generateContent'))body=block?{promptFeedback:{blockReason:'IMAGE_SAFETY'}}:{candidates:[{content:{parts:[{text:'done'},{inlineData:{mimeType:'image/png',data:png}}]},finishReason:'STOP'}]};
 else if(opt.method==='GET')body=missing?{code:'task_not_exist',message:'任务不存在',data:null}:{code:'success',data:{task_id:'mj-task',status:fail?'FAILURE':'SUCCESS',...(fail?{fail_reason:'provider denied'}:{result_url:'https://cdn.invalid/mj.png'})}};
 else if(String(url).endsWith('/v1/image/generations'))body={code:'success',data:{task_id:'mj-task',status:'IN_PROGRESS'}};
 else body={data:[{url:'https://cdn.invalid/oai.png'}]};
 return {ok:true,text:async()=>JSON.stringify(body)};}};
 c.window=c;vm.createContext(c);vm.runInContext(read('task-regeneration.js'),c);vm.runInContext(read('standalone-client.js'),c);await c.privacyReady;
 const client=c.StandaloneBackendClient;client.saveConfig({image:{model,models:[model],profiles:[{id:'selected',label:'target',baseUrl:base,apiKey:'fixture',models:[model]}]}});
 return {client,calls,blobs,ctx:c,png,count};
}
test('Nano Banana uses Gemini native endpoint, config, exact ordered references and native image bytes',async()=>{
 const h=await harness('nano-banana-3');
 const refs=['data:image/png;base64,'+png,'data:image/jpeg;base64,/9j/'];
 const r=await h.client.createGeneration({operation:'image',model:'nano-banana-3',prompt:'图片1与图片2',input:{images:refs,aspect_ratio:'3:4',resolution:'2K',quality:'high'}});
 assert.equal(h.calls.length,1);
 const q=h.calls[0];assert.equal(q.url,'https://ai666.live/v1beta/models/nano-banana-3:generateContent');assert.equal(q.headers['x-goog-api-key'],'fixture');assert.equal(q.headers.Authorization,undefined);
 assert.deepEqual(q.body.generationConfig,{responseModalities:['IMAGE'],imageConfig:{aspectRatio:'3:4',imageSize:'2K'}});
 assert.deepEqual(q.body.contents[0].parts,[{text:'图片1与图片2'},{inlineData:{mimeType:'image/png',data:png}},{inlineData:{mimeType:'image/jpeg',data:'/9j/'}}]);
 assert.equal(q.body.model,undefined);assert.equal(q.body.quality,undefined);assert.equal(r.task.status,'completed');
 const src=r.task.output.data[0].url;assert.equal(h.blobs.get(src).type,'image/png');assert.deepEqual(Buffer.from(await h.blobs.get(src).arrayBuffer()),Buffer.from(png,'base64'));
 assert.equal(JSON.stringify(r.task.output).includes(png),false);
 assert.equal(h.client.getRegenerationSnapshot(r.task.id).request.imageProtocol,'gemini');
});
test('Midjourney submits once to singular async endpoint and polls only with the same API Key',async()=>{
 const h=await harness('midjourney');
 const created=await h.client.createGeneration({operation:'image',model:'midjourney',prompt:'cat',input:{aspect_ratio:'16:9',images:['https://reference.invalid/one.png']}});
 assert.equal(h.calls[0].url,'https://ai666.live/v1/image/generations');assert.equal(created.task.status,'queued');assert.equal(created.task.providerTaskId,'mj-task');
 assert.equal(h.calls[0].body.model,'midjourney');assert.deepEqual(h.calls[0].body.images,['https://reference.invalid/one.png']);
 const result=await h.client.getGeneration(created.task.id);
 assert.equal(h.calls.length,2);assert.equal(h.calls[1].method,'GET');assert.equal(h.calls[1].url,'https://ai666.live/v1/image/generations/mj-task');assert.equal(h.calls[1].headers.Authorization,'Bearer fixture');assert.equal(result.status,'completed');assert.equal(result.output.data.result_url,'https://cdn.invalid/mj.png');
});
test('MJ async failure keeps the real reason and does not resubmit',async()=>{const h=await harness('midjourney',{fail:true});const r=await h.client.createGeneration({operation:'image',model:'midjourney',input:{}});assert.equal(h.calls[0].url,'https://ai666.live/v1/image/generations');const f=await h.client.getGeneration(r.task.id);assert.equal(f.status,'failed');assert.equal(f.errorMessage,'provider denied');assert.equal(h.calls.filter(c=>c.method==='POST').length,1);});
test('unrelated models retain OAI routing on any configured host',async()=>{for(const base of ['https://other.invalid/v1','https://ai666.live/v1']){const h=await harness('gpt-image-2',{base});await h.client.createGeneration({operation:'image',model:'gpt-image-2',input:{}});assert.equal(h.calls[0].url,base+'/images/generations');}});
test('Nano Banana auto protocol is not tied to one supplier hostname',async()=>{
 for(const base of ['https://proxy.invalid/v1','https://api.ai666.live/v1','https://relay.invalid/gateway/v1']){
  const h=await harness('nano-banana-3',{base});
  await h.client.createGeneration({operation:'image',model:'nano-banana-3',prompt:'same prompt',input:{aspect_ratio:'16:9'}});
  assert.equal(h.calls[0].url,base.slice(0,-3)+'/v1beta/models/nano-banana-3:generateContent');assert.equal(h.calls.length,1);
 }
});
test('Midjourney alternate-host single and batch submit and poll use singular async endpoints',async()=>{
 for(const base of ['https://proxy.invalid/v1','https://api.ai666.live/v1','https://relay.invalid/gateway/v1'])for(const count of [1,2]){
  const h=await harness('midjourney',{base});
  const created=await h.client.createGeneration({operation:'image',model:'midjourney',prompt:'MJ prompt',count,input:{n:count,aspect_ratio:'16:9'}});
  assert.equal(created.task.imageProtocol,'async');assert.equal(created.task.status,'queued');
  assert.ok(h.calls.every(c=>c.url===base+'/image/generations'&&c.body.model==='midjourney'&&c.headers.Authorization==='Bearer fixture'));
  const done=await h.client.getGeneration(created.task.id);assert.equal(done.status,'completed');
  assert.equal(h.calls.filter(c=>c.method==='POST').length,count);assert.equal(h.calls.filter(c=>c.method==='GET').length,count);
  assert.ok(h.calls.filter(c=>c.method==='GET').every(c=>c.url===base+'/image/generations/mj-task'&&c.headers.Authorization==='Bearer fixture'));
  assert.equal(h.client.getRegenerationSnapshot(created.task.id).request.imageProtocol,'async');
 }
});
test('explicit group protocol overrides still take precedence over automatic Midjourney routing',async()=>{
 const h=await harness('midjourney',{base:'https://proxy.invalid/v1'}),config=h.client.getConfig().image;
 h.client.saveConfig({image:{...config,profiles:config.profiles.map(p=>({...p,imageProtocol:'oai'}))}});
 await h.client.createGeneration({operation:'image',model:'midjourney',input:{}});
 assert.equal(h.calls[0].url,'https://proxy.invalid/v1/images/generations');
});
test('Gemini supports batch n=1 requests and does not poll or duplicate successful responses',async()=>{
 const h=await harness('nano-banana-3');
 const r=await h.client.createGeneration({operation:'image',model:'nano-banana-3',count:3,input:{n:3}});
 assert.equal(r.task.status,'completed');assert.equal(h.calls.length,3);assert.equal(r.task.providerJobs.length,3);
 for(const q of h.calls){assert.ok(q.url.endsWith('/v1beta/models/nano-banana-3:generateContent'));assert.equal(q.body.n,undefined);}
 await h.client.getGeneration(r.task.id);assert.equal(h.calls.length,3);
});
test('Gemini blocked output fails once and is never automatically retried as OAI',async()=>{
 const h=await harness('nano-banana-3',{block:true});
 await assert.rejects(h.client.createGeneration({operation:'image',model:'nano-banana-3',input:{}}),/IMAGE_SAFETY/);
 assert.equal(h.calls.length,1);assert.ok(h.calls[0].url.endsWith(':generateContent'));
});
test('protocol override persists by API group and Gemini path handles root, v1 and v1beta bases',async()=>{
 for(const base of ['https://other.invalid','https://other.invalid/v1','https://other.invalid/v1beta']){
  const h=await harness('custom-model',{base});const config=h.client.getConfig().image;
  h.client.saveConfig({image:{...config,profiles:config.profiles.map(p=>({...p,imageProtocol:'gemini'}))}});
  assert.equal(h.client.getConfig().image.profiles[0].imageProtocol,'gemini');
  await h.client.createGeneration({operation:'image',model:'custom-model',input:{}});
  assert.equal(h.calls[0].url,'https://other.invalid/v1beta/models/custom-model:generateContent');
 }
});
test('MJ batch keeps async jobs separate and their terminal failure causes',async()=>{
 const h=await harness('midjourney',{fail:true});
 const created=await h.client.createGeneration({operation:'image',model:'midjourney',count:2,input:{n:2}});
 assert.equal(created.task.providerJobs.length,2);assert.equal(h.calls.filter(q=>q.method==='POST').length,2);
 const result=await h.client.getGeneration(created.task.id);
 assert.equal(result.status,'failed');assert.ok(result.providerJobs.every(j=>j.errorMessage==='provider denied'));
 assert.equal(h.calls.filter(q=>q.method==='POST').length,2);
});
test('Gemini rejects pixel sizes before any charged request and UI omits pixel options',async()=>{
 const h=await harness('nano-banana-3');
 await assert.rejects(h.client.createGeneration({operation:'image',model:'nano-banana-3',input:{size:'1024x1792'}}),/Gemini.*尺寸|像素/);
 assert.equal(h.calls.length,0);
 const app=read('app.js').replace(/\r\n/g,'\n'),start=app.indexOf('function getImageResolutionOptions('),rest=app.slice(start);
 const c={getServerModels:()=>[{model:'nano-banana-3',metadata:{imageProtocol:'gemini',sizes:['1024x1792','1024x1024'],resolutions:['1K','2K']}}]};
 vm.createContext(c);vm.runInContext(rest.slice(0,rest.indexOf('\n}')+2),c);
 assert.deepEqual(Array.from(c.getImageResolutionOptions('creation','nano-banana-3','1:1'),o=>o.value),['2K','1K']);
});
test('MJ task_not_exist is terminal for single and batch polling, with no later polling or resubmission',async()=>{
 for(const count of [1,2]){
  const h=await harness('midjourney',{missing:true});const created=await h.client.createGeneration({operation:'image',model:'midjourney',count,input:{n:count}});
  const failed=await h.client.getGeneration(created.task.id);assert.equal(failed.status,'failed');
  if(count===1)assert.equal(failed.errorMessage,'任务不存在');else assert.ok(failed.providerJobs.every(j=>j.status==='failed'&&j.errorMessage==='任务不存在'));
  const before=h.calls.length;await h.client.getGeneration(created.task.id);assert.equal(h.calls.length,before);assert.equal(h.calls.filter(q=>q.method==='POST').length,count);
 }
});
