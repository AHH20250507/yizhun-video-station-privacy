import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
const read=name=>fs.readFileSync(new URL('../'+name,import.meta.url),'utf8');
async function setup() {
  class Storage {values=new Map();getItem(k){return this.values.get(k)??null;}setItem(k,v){this.values.set(k,String(v));}removeItem(k){this.values.delete(k);}clear(){this.values.clear();}}
  const requests=[];
  const ctx={localStorage:new Storage(),navigator:{},document:{addEventListener(){}},console,URL,Blob,FormData,DOMException,AbortController,structuredClone,crypto:{randomUUID},setTimeout,clearTimeout,
    fetch:async(url,options)=>{requests.push({url,body:JSON.parse(options.body||'{}'),authorization:options.headers.Authorization});return {ok:true,text:async()=>JSON.stringify(options.method==='GET'?{status:'completed',data:[{url:'https://result.invalid/image.png'}]}:{id:'provider-task',status:'queued'})};}};
  ctx.window=ctx;vm.createContext(ctx);
  vm.runInContext(read('task-regeneration.js'),ctx);vm.runInContext(read('standalone-client.js'),ctx);await ctx.privacyReady;
  const client=ctx.StandaloneBackendClient;
  const profile=(id,tier)=>({id,label:id,baseUrl:'https://'+id+'.invalid/v1',apiKey:'fixture-'+id,models:['gpt-image-2.5-flare'],modelMetadata:{'gpt-image-2.5-flare':{resolutions:[tier]}}});
  for(const name of ['image','video','llm'])client.saveConfig({[name]:{model:'gpt-image-2.5-flare',models:['gpt-image-2.5-flare'],profiles:[profile('first','1K'),profile('second','4K')]}});
  return {client,requests,ctx};
}
test('same model is independently selectable for each API profile and routes raw provider IDs',async()=>{
 const {client,requests}=await setup();
 for(const operation of ['image','video','llm']){
  const rows=(await client.getModels()).filter(r=>r.mode==='creation'&&r.operation===operation);
  assert.equal(rows.length,2,'both API groups must remain selectable');
  assert.notEqual(rows[0].model,rows[1].model);
  for(const row of rows){
   const result=await client.createGeneration({operation,model:row.model,prompt:'fixture',input:{}});
   const request=requests.at(-1);
   assert.equal(new URL(request.url).hostname,row.metadata.apiGroupId+'.invalid');
   assert.equal(request.body.model,'gpt-image-2.5-flare');
   assert.equal(request.authorization,'Bearer fixture-'+row.metadata.apiGroupId);
   assert.equal(row.metadata.resolutions[0],row.metadata.apiGroupId==='first'?'1K':'4K');
   if(operation!=='llm')assert.equal(client.getRegenerationSnapshot(result.task.id).request.apiProfileId,row.metadata.apiGroupId);
  }
 }
});
test('poll and replay keep original profile after config reordering; deleted profile fails instead of switching keys',async()=>{
 const {client,requests,ctx}=await setup();
 const row=(await client.getModels()).find(r=>r.mode==='creation'&&r.operation==='image'&&r.metadata.apiGroupId==='second');
 assert.ok(row,'second API group must exist');
 const created=await client.createGeneration({operation:'image',model:row.model,prompt:'fixture',input:{}});
 const snapshot=client.getRegenerationSnapshot(created.task.id);
 const original=client.getConfig().image;
 client.saveConfig({image:{...original,model:row.model}});
 assert.equal(client.getConfig().image.model,row.model,'selected group survives configuration normalization');
 client.saveConfig({image:{...original,profiles:[...original.profiles].reverse()}});
 await client.getGeneration(created.task.id);
 assert.equal(new URL(requests.at(-1).url).hostname,'second.invalid');
 await client.createGeneration(ctx.TaskRegeneration.toRequest(snapshot));
 assert.equal(new URL(requests.at(-1).url).hostname,'second.invalid');
 client.saveConfig({image:{...original,profiles:[original.profiles[0]]}});
 const before=requests.length;
 await assert.rejects(client.createGeneration(ctx.TaskRegeneration.toRequest(snapshot)),/API.*组|分组/);
 assert.equal(requests.length,before,'must never fall back to a different Key');
});
test('omitted model resolves the saved second-group default to its raw model and Key',async()=>{
 const {client,requests}=await setup();
 for(const operation of ['image','video','llm']){
  const row=(await client.getModels()).find(r=>r.mode==='creation'&&r.operation===operation&&r.metadata.apiGroupId==='second');
  client.saveConfig({[operation]:{model:row.model}});
  await client.createGeneration({operation,prompt:'fixture',input:{}});
  assert.equal(new URL(requests.at(-1).url).hostname,'second.invalid');
  assert.equal(requests.at(-1).body.model,'gpt-image-2.5-flare');
  assert.equal(requests.at(-1).authorization,'Bearer fixture-second');
 }
});
test('a task submitted before a duplicate group is added replays through its original API group',async()=>{
 const {client,requests,ctx}=await setup();
 const original=client.getConfig().image;
 client.saveConfig({image:{...original,profiles:[original.profiles[1]]}});
 const created=await client.createGeneration({operation:'image',model:'gpt-image-2.5-flare',prompt:'fixture',input:{}});
 const snapshot=client.getRegenerationSnapshot(created.task.id);
 client.saveConfig({image:original});
 await client.createGeneration(ctx.TaskRegeneration.toRequest(snapshot));
 assert.equal(new URL(requests.at(-1).url).hostname,'second.invalid');
});
