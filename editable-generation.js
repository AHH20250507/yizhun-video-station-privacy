/* Editable SVG / PPTX generation. Artifacts and request snapshots live only in page memory. */
(() => {
  'use strict';
  const records = new Map();
  const formats = new Set(['svg', 'pptx']);
  function syncControls(format) {
    const editable = formats.has(format) && getChatGenerationMode() === 'image';
    const group = document.getElementById('chatEditableModelGroup');
    const select = document.getElementById('chatEditableModelSelect');
    const note = document.getElementById('chatEditableFormatNote');
    group?.classList.toggle('hidden', !editable);
    if (!select) return '';
    const models = getServerModels('creation', 'llm');
    const selected = getPreferredServerModel('creation', 'llm', select.value || state.apiConfig.llmModelName);
    select.replaceChildren(...models.map(item => {
      const option = document.createElement('option');
      option.value = item.model;
      option.textContent = getModelDisplayName(item);
      return option;
    }));
    select.value = selected;
    select.disabled = !models.length;
    if (note) {
      note.classList.toggle('hidden', !editable || !!selected);
      note.textContent = editable && !selected ? '请先在 API 设置的语言分组配置模型。SVG／PPTX 使用语言模型生成可编辑元素。' : '';
    }
    const label = document.getElementById('chatImageModelGroup')?.querySelector('.apple-param-label');
    if (label) label.textContent = editable ? '生图模型（此格式不使用）' : '模型';
    for (const id of ['chatImageResolutionSelect', 'chatImageQualitySelect']) {
      const control = document.getElementById(id);
      if (control) control.disabled = editable || (id === 'chatImageResolutionSelect' && format === 'gif');
    }
    return selected;
  }
  function promptFor(request) {
    const ratios = { '16:9':[1600,900], '9:16':[900,1600], '1:1':[1200,1200], '4:3':[1200,900], '3:4':[900,1200] };
    const [width,height] = ratios[request.aspectRatio] || ratios['16:9'];
    return {
      width, height,
      system: `你是矢量插画和演示设计师。只返回严格 JSON，不要 Markdown、解释、HTML、SVG 源码或代码。根据用户需求创作一页精美且可编辑的设计。每个文字、形状必须是独立元素，绝不能用整张图片或 base64 包装。固定画布 width=${width}, height=${height}。JSON 格式：{"width":${width},"height":${height},"slides":[{"background":"#FFFFFF","elements":[{"type":"rect","x":0,"y":0,"width":100,"height":100,"fill":"#3366CC","stroke":"#3366CC","strokeWidth":0,"opacity":1,"rotation":0},{"type":"text","x":100,"y":80,"width":800,"height":100,"text":"标题","fontSize":48,"fontFamily":"Arial","bold":true,"align":"left","fill":"#112233"}]}]}。只允许 type=text/rect/roundRect/ellipse/line/triangle；图形由这些元素组合，不能返回 path/image/script。所有尺寸、坐标、字号、线宽、透明度、旋转均为有限数值；x、y 非负且元素不得超出画布；width、height非负，普通图形宽高大于0；line用x/y为起点，width/height为向右向下的位移。颜色为#RRGGBB，禁止 URL/CSS。字号12至120，元素总数不超过200。文字保留为text字符串，换行用\\n，中文需自行控制长度、字号和排版防止溢出。只生成一页；布局根据参考图和提示词合理设计，风格清晰、留白充足。输出文件=${request.format.toUpperCase()}。`
    };
  }
  async function referenceContent(refs, signal) {
    if (refs.length > 6) throw new Error('可编辑格式最多支持 6 张参考图，请减少参考图后重试。');
    const parts = [];
    let total = 0;
    for (let index = 0; index < refs.length; index++) {
      signal.throwIfAborted();
      const ref = refs[index];
      if (ref.type !== 'image') throw new Error('可编辑格式仅支持参考图片。');
      const value = ref.reference || ref.url;
      if (!value) throw new Error(`参考图 ${index + 1} 已失效，请重新上传。`);
      const source = await BackendClient.getReferencePreview(value);
      signal.throwIfAborted();
      let url = safeMediaUrl(source, { allowDataImage:true });
      if (!url) throw new Error(`参考图 ${index + 1} 的地址不可用。`);
      if (url.startsWith('blob:')) {
        const response = await fetch(url, { signal });
        if (!response.ok) throw new Error(`参考图 ${index + 1} 已失效。`);
        const blob = await response.blob();
        total += blob.size;
        if (!/^image\/(png|jpeg|webp|gif)$/.test(blob.type) || blob.size > 10 * 1024 * 1024 || total > 20 * 1024 * 1024) throw new Error('参考图需为 PNG/JPEG/WebP/GIF，单张不超过10MiB、合计不超过20MiB。');
        url = await new Promise((resolve,reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('读取参考图片失败。'));
          reader.readAsDataURL(blob);
        });
      } else if (url.startsWith('data:')) {
        total += url.length * .75;
        if (url.length > 14 * 1024 * 1024 || total > 20 * 1024 * 1024) throw new Error('参考图片过大，请压缩后重试。');
      }
      parts.push({ type:'text', text:`参考图片 ${index + 1}，原标签 ${ref.tag || '@图' + (index+1)}。请参考其布局、风格、主体，但用可编辑文字和图形重建。` }, { type:'image_url', image_url:{ url } });
    }
    return parts;
  }
  function render(record, root = document) {
    const card = root.querySelector(`[data-editable-id="${record.id}"]`);
    if (!card) return;
    const target = card.querySelector('.editable-artwork-results');
    const status = card.querySelector('[data-editable-status]');
    if (status) status.textContent = record.status === 'running' ? '生成中' : record.status === 'canceled' ? '已取消' : record.errors.length ? '部分失败' : '已完成';
    const cancel = card.querySelector('[data-editable-action="cancel"]');
    if (cancel) cancel.hidden = record.status !== 'running';
    const signature = JSON.stringify([record.status, record.artifacts.map(item => item?.preview || ''), record.errors]);
    if (target.dataset.signature === signature) return;
    target.dataset.signature = signature;
    target.replaceChildren();
    for (let i=0;i<record.count;i++) {
      const item = document.createElement('div'); item.className = 'editable-artwork-item';
      const artifact = record.artifacts[i];
      const heading = document.createElement('strong'); heading.textContent = `第 ${i+1} 份 · ${record.format.toUpperCase()}`; item.append(heading);
      if (artifact) {
        const preview = document.createElement('div'); preview.className='editable-artwork-preview';
        const img=document.createElement('img'); img.src=artifact.preview; img.alt=`可编辑作品 ${i+1}`; img.title='双击放大预览';preview.append(img);item.append(preview);
        const actions=document.createElement('div'); actions.className='editable-artwork-actions';
        for (const [action,text] of [['download',`下载 ${record.format.toUpperCase()}`],...(record.format==='svg'?[['copy','复制全部 SVG 代码']]:[])]) {
          const button=document.createElement('button'); button.type='button';button.className='btn btn-secondary btn-sm';button.dataset.editableAction=action;button.dataset.editableIndex=String(i);button.textContent=text;actions.append(button);
        }
        item.append(actions);
      } else {
        const text=document.createElement('p');text.textContent=record.errors[i] || (record.status==='canceled'?'已取消':'生成中');item.append(text);
      }
      target.append(item);
    }
  }
  async function generateOne(record,index) {
    const request=record.request;
    const tags = new Set(request.refs.map(ref => ref.tag));
    for (const tag of request.prompt.match(/@图\d+/g) || []) if (!tags.has(tag)) throw new Error(`${tag} 的参考图缺失，请重新上传。`);
    const content=await referenceContent(request.refs, record.controller.signal);
    const spec=promptFor(request);
    const messages=[{role:'system',content:spec.system},{role:'user',content:content.length?[{type:'text',text:request.prompt},...content]:request.prompt}];
    const created=await BackendClient.createGeneration({mode:'creation',operation:'llm',model:request.model,apiProfileId:request.apiProfileId,prompt:request.prompt,input:{messages,temperature:.5},signal:record.controller.signal});
    const done=await BackendClient.waitForGeneration(created.task,{signal:record.controller.signal,timeoutMs:600000});
    record.controller.signal.throwIfAborted();
    const text=extractGenerationText(done);
    const doc=window.EditableArtwork.normalize(text);
    if (doc.slides.length!==1 || doc.width!==spec.width || doc.height!==spec.height) throw new Error('模型返回的页数或画布比例不符合本次要求，请再次生成。');
    const svg=window.EditableArtwork.toSvg(doc);
    const blob=request.format==='svg'?new Blob([svg],{type:'image/svg+xml;charset=utf-8'}):await window.EditableArtwork.toPptx(doc);
    record.controller.signal.throwIfAborted();
    const preview=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml;charset=utf-8'}));
    record.artifacts[index]={svg,blob,preview};
  }
  async function run(record) {
    let next=0;
    const worker=async()=>{while(next<record.count&&!record.controller.signal.aborted){const index=next++;try{await generateOne(record,index);}catch(error){if(record.controller.signal.aborted)break;record.errors[index]=error.message||'生成失败';}render(record);}};
    try { await Promise.all(Array.from({length:Math.min(2,record.count)},worker)); }
    finally {
      record.status=record.controller.signal.aborted?'canceled':'completed';
      SessionSystem.unregisterPendingRequest(record.request.sessionId,record.controller);
      render(record);
      SessionSystem.scheduleSave();
    }
  }
  function submit({prompt,refs=[],aspectRatio='16:9',sessionId,count=1,format,model}) {
    if(!formats.has(format)||!model)throw new Error('请选择可编辑输出格式和语言模型。');
    const id='editable_'+crypto.randomUUID();
    const apiProfileId=getServerModels('creation','llm').find(item=>item.model===model)?.metadata?.apiGroupId || '';
    const record={id,count:clampImageCount(count),format,status:'running',artifacts:[],errors:[],controller:new AbortController(),request:{prompt,refs:clone(refs),aspectRatio,sessionId,format,model,apiProfileId},conversationId:activeLocalConversation?.id||''};
    records.set(id,record);
    const box=appendAiAssistantBubble('');
    const card=document.createElement('section');card.className='editable-artwork-card';card.dataset.editableId=id;
    const heading=document.createElement('strong');heading.textContent=`${format.toUpperCase()} 可编辑作品`;
    const status=document.createElement('span');status.dataset.editableStatus='';
    const modelLine=document.createElement('small');modelLine.textContent=`语言模型：${getServerModelLabel('creation','llm',model)} · 文字与基础图形可分别编辑`;
    const actions=document.createElement('div');actions.className='editable-artwork-actions';
    for(const [action,text]of[['cancel','取消'],['regenerate','再次生成']]){const button=document.createElement('button');button.type='button';button.className='btn btn-secondary btn-sm';button.dataset.editableAction=action;button.textContent=text;actions.append(button);}
    const target=document.createElement('div');target.className='editable-artwork-results';
    card.append(heading,status,modelLine,actions,target);box.append(card);render(record);
    SessionSystem.registerPendingRequest(sessionId,record.controller);
    void run(record).catch(error=>console.error('Editable generation failed:',error));
    return id;
  }
  function refresh(root) { for(const record of records.values())render(record,root); }
  function removeConversation(id) {
    for(const [key,record]of records)if(record.conversationId===id){record.controller.abort();for(const artifact of record.artifacts)if(artifact)URL.revokeObjectURL(artifact.preview);records.delete(key);}
  }
  document.addEventListener('click',async event=>{
    const button=event.target.closest('[data-editable-action]');if(!button)return;
    const record=records.get(button.closest('[data-editable-id]')?.dataset.editableId);if(!record)return;
    event.preventDefault();event.stopPropagation();
    const action=button.dataset.editableAction;
    if(action==='cancel'){record.controller.abort();record.status='canceled';render(record);return;}
    if(action==='regenerate'){
      const models=getServerModels('creation','llm');
      const previous=record.request;
      let raw=previous.model;
      if(raw.startsWith('api-model:')){try{raw=decodeURIComponent(raw.split(':')[2]);}catch{raw='';}}
      const model=models.find(item=>(previous.apiProfileId?item.metadata?.apiGroupId===previous.apiProfileId:true)&&(item.metadata?.providerModel||item.model)===raw);
      if(!model){button.textContent='原语言模型或 API 组已移除';return;}
      submit({...clone(previous),model:model.model,count:record.count});return;
    }
    const artifact=record.artifacts[Number(button.dataset.editableIndex)];if(!artifact)return;
    try{
      if(action==='copy'){
        await navigator.clipboard.writeText(artifact.svg);button.textContent='SVG 代码已复制';
      } else if(action==='download'){
        const url=URL.createObjectURL(artifact.blob);
        triggerBrowserDownload(url,`${record.id}_${Number(button.dataset.editableIndex)+1}.${record.format}`);
        window.setTimeout(()=>URL.revokeObjectURL(url),60000);
      }
    }catch(error){button.textContent=action==='copy'?'复制失败，请下载 SVG':'下载失败，请重试';}
  },true);
  window.EditableGeneration=Object.freeze({submit,syncControls,refresh,removeConversation});
})();
