import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const app = read('app.js'), client = read('standalone-client.js');
function source(text, name, indent = '') {
  const start = text.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name);
  const rest = text.slice(start);
  return rest.slice(0, rest.indexOf('\n' + indent + '}') + indent.length + 2);
}
test('API draft collection preserves custom group names and falls back for blank names', () => {
  const profiles = [{id:'a', label:'原名', models:['model']}, {id:'b', label:'旧名', models:['other']}];
  const cards = ['  主一  ', '   '].map((label, index) => ({
    dataset:{profileId:profiles[index].id},
    querySelector: selector => ({value: selector === '[data-api-profile-label]' ? label : 'fixture'}),
    querySelectorAll: () => [{value:profiles[index].models[0]}]
  }));
  const ctx = {apiProviderDraft:{image:{profiles}}, API_PROVIDER_UI_META:{image:{label:'图片',listId:'image'}},
    document:{getElementById:()=>({querySelectorAll:()=>cards})}, uniqueApiModels:values=>[...new Set(values)]};
  vm.createContext(ctx);
  vm.runInContext(source(app,'collectApiProviderDraftFromDom'),ctx);
  const saved = ctx.collectApiProviderDraftFromDom().image.profiles;
  assert.equal(saved[0].label,'主一');
  assert.equal(saved[1].label,'图片 Key 2');
  assert.equal(saved[0].id,'a');
});
test('model source labels match actual request routing including duplicate models and fallback', () => {
  const first={id:'first',label:'主一',models:['shared'],baseUrl:'https://one.invalid',apiKey:'fixture'};
  const second={id:'second',label:'API2',models:['shared','second'],baseUrl:'https://two.invalid',apiKey:'fixture'};
  const image={model:'shared',models:['shared','second'],profiles:[first,second]};
  const video={model:'video',models:['video'],profiles:[{...second,models:['video'],label:'视频组'}]};
  const ctx={readConfig:()=>({image,video,llm:{models:[]}}),uniqueModels:values=>[...new Set(values)],withOfficialImageSpecifications:(_model,meta)=>meta};
  vm.createContext(ctx);
  for(const name of ['providerFor','configuredProvider','modelRows']) vm.runInContext(source(client,name,'  '),ctx);
  for(const row of ctx.modelRows().filter(item=>item.operation==='image'&&item.mode==='creation')) {
    const provider=ctx.configuredProvider('image',row.model);
    assert.equal(row.metadata.apiGroupName,provider.label);
    assert.equal(row.metadata.apiGroupId,provider.profileId);
  }
  assert.equal(ctx.modelRows().find(item=>item.operation==='video').metadata.apiGroupName,'视频组');
  first.models=[];
  const fallback=ctx.modelRows().find(item=>item.model==='second');
  assert.equal(fallback.metadata.apiGroupName,'API2');
  assert.equal(JSON.stringify(ctx.modelRows()).includes('apiKey'),false);
});
test('model display appends group in parentheses without changing provider model identifier', () => {
  const ctx={}; vm.createContext(ctx); vm.runInContext(source(app,'getModelDisplayName'),ctx);
  const row={model:'image-2.5',display_name:'一米 2.5',operation:'image',metadata:{apiGroupName:'API1'}};
  assert.equal(ctx.getModelDisplayName(row),'一米 2.5（API1）');
  assert.equal(row.model,'image-2.5');
  assert.equal(ctx.getModelDisplayName({...row,operation:'video'}),'一米 2.5（API1）');
  assert.equal(ctx.getModelDisplayName({...row,operation:'llm'}),'一米 2.5（API1）');
  assert.equal(ctx.getModelDisplayName({...row,operation:'long-script'}),'一米 2.5（API1）');
  assert.equal(ctx.getModelDisplayName({model:'legacy'}),'legacy');
});
