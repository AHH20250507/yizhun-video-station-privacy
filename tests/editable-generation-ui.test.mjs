import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const app=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const fn=name=>{const start=app.indexOf('function '+name+'(');const rest=app.slice(start);return rest.slice(0,rest.indexOf('\n}')+2);};
test('editable formats are local exports, not invented provider output formats',()=>{
 const format={value:'',dataset:{}};
 const ctx={document:{getElementById:id=>id==='chatImageFormatSelect'?format:null},el:{},getServerModels:()=>[],getImageResolutionOptions:()=>[],getImageQualityOptions:()=>[],getImageFormatOptions:()=>[],escapeHTML:String};
 vm.createContext(ctx);vm.runInContext(fn('syncChatImageResolutionControl'),ctx);
 ctx.syncChatImageResolutionControl('unknown','16:9');
 assert.match(format.innerHTML,/value="svg"/);assert.match(format.innerHTML,/value="pptx"/);assert.doesNotMatch(format.innerHTML,/value="ai"/);
 format.value='svg';format.onchange();
 assert.equal(ctx.syncChatImageResolutionControl('unknown','16:9').output_format,'svg');
});
test('editable generation branches before the image model API and captures selected language model before async submit',()=>{
 const start=app.indexOf('async function submitChatImageGeneration(');const rest=app.slice(start);const submit=rest.slice(0,rest.indexOf('\n}')+2);
 assert.ok(submit.indexOf('EditableGeneration.submit')>=0);
 assert.ok(submit.indexOf('EditableGeneration.submit')<submit.indexOf('apiGenerateCanvasImage'));
 assert.match(fn('syncChatImageResolutionControl'),/editableModel/);
});
