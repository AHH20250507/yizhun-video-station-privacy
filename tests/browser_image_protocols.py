import sys,os,json,base64
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
url=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8795/'
png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8XcAAAAASUVORK5CYII='
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path=os.environ.get('YIZHUN_CHROME','C:/Program Files/Google/Chrome/Application/chrome.exe'),headless=True)
 ctx=browser.new_context(viewport={'width':1200,'height':900});page=ctx.new_page();page.set_default_timeout(10000);page.set_default_navigation_timeout(30000)
 calls=[];errors=[];pending=[];hold={'value':False};job=0
 page.on('pageerror',lambda e:errors.append(str(e)))
 def native_reply(route):route.fulfill(status=200,headers={'access-control-allow-origin':'*'},json={'candidates':[{'finishReason':'STOP','content':{'parts':[{'inlineData':{'mimeType':'image/png','data':png}}]}}]})
 def handler(route):
  global job
  req=route.request;parsed=urlparse(req.url)
  if parsed.hostname=='ai666.live':
   calls.append({'path':parsed.path,'method':req.method,'body':req.post_data_json if req.method=='POST' else None,'headers':req.headers})
   if req.method=='POST' and ':generateContent' in parsed.path:
    if hold['value']:pending.append(route)
    else:native_reply(route)
   elif req.method=='POST' and parsed.path=='/v1/image/generations':
    job+=1;route.fulfill(status=200,headers={'access-control-allow-origin':'*'},json={'code':'success','data':{'task_id':'mj-'+str(job),'status':'IN_PROGRESS'}})
   elif req.method=='GET' and parsed.path.startswith('/v1/image/generations/'):
    route.fulfill(status=200,headers={'access-control-allow-origin':'*'},json={'code':'success','data':{'task_id':parsed.path.split('/')[-1],'status':'SUCCESS','result_url':'https://cdn.test/'+parsed.path.split('/')[-1]+'.png'}})
   else:route.fulfill(status=400,json={'error':{'message':'Wrong protocol; no OAI synchronous image endpoint for this model'}})
  elif parsed.hostname=='cdn.test':route.fulfill(status=200,content_type='image/png',body=base64.b64decode(png))
  elif parsed.netloc==urlparse(url).netloc:route.continue_()
  else:route.abort()
 ctx.route('**/*',handler)
 ctx.add_init_script('''(() => {if(window!==window.top)return;const models=['nano-banana-3','midjourney'];localStorage.setItem('vkb_standalone_provider_config_v2',JSON.stringify({image:{model:models[0],models,profiles:[{id:'main',label:'主一',baseUrl:'https://ai666.live/v1',apiKey:'fixture-main',models},{id:'backup',label:'备用',baseUrl:'https://ai666.live/v1',apiKey:'fixture-backup',models}]}}));})();''')
 page.goto(url,wait_until='domcontentloaded');page.wait_for_function('() => typeof BackendClient === "object" && SessionSystem.getActive()?.type === "creation"')
 page.locator('#chatGenerationModeSegment [data-value=image]').click()
 def choose(name):
  page.locator('#chatImageModelDropdown .pill-trigger').click()
  page.locator('#chatImageModelDropdown .pill-option').filter(has_text=name).click()
 choose('nano-banana-3（备用）')
 refs=page.evaluate('''async (data) => {const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));const ref=await BackendClient.uploadReferenceMedia(new File([bytes],'reference.png',{type:'image/png'}));window.qaRefs=[{...ref,type:'image',tag:'@图1'},{...ref,type:'image',tag:'@图2'}];return window.qaRefs.map(r=>r.reference);}''',png)
 page.evaluate('''() => {window.qaState='pending';const selection=syncChatImageResolutionControl(document.getElementById('chatImageModelSelect').value,'3:4');submitChatImageGeneration('@图2 与 @图1',window.qaRefs,'3:4',SessionSystem.getActive().id,2,selection).then(()=>{window.qaState='ok';});}''')
 page.wait_for_function('() => window.qaState === "ok"');expect(page.locator('.chat-image-result-grid img')).to_have_count(2)
 native=[c for c in calls if ':generateContent' in c['path']]
 assert len(native)==2 and all(c['headers'].get('x-goog-api-key')=='fixture-backup' and 'authorization' not in c['headers'] for c in native)
 assert all(c['body']['contents'][0]['parts'][1]['inlineData']['data']==png and c['body']['contents'][0]['parts'][2]['inlineData']['data']==png for c in native)
 assert native[0]['body']['generationConfig']['imageConfig']['aspectRatio']=='3:4'
 page.locator('.chat-image-result-grid img').first.dblclick();expect(page.locator('#generatedImagePreview[open]')).to_be_visible();page.keyboard.press('Escape')
 # MJ submission and polling must remain on the selected API group.
 choose('midjourney（备用）')
 page.evaluate('''() => {window.qaState='pending';submitChatImageGeneration('MJ fixture',[],'16:9',SessionSystem.getActive().id,2,syncChatImageResolutionControl(document.getElementById('chatImageModelSelect').value,'16:9')).then(()=>{window.qaState='ok';});}''')
 page.wait_for_function('() => window.qaState === "ok"');expect(page.locator('.chat-image-result-grid img')).to_have_count(4)
 posts=[c for c in calls if c['path']=='/v1/image/generations' and c['method']=='POST'];polls=[c for c in calls if c['method']=='GET']
 assert len(posts)==2 and len(polls)==2 and all(c['body']['model']=='midjourney' for c in posts)
 assert all(c['headers'].get('authorization')=='Bearer fixture-backup' for c in posts+polls)
 # Replay must keep the same native protocol even if the API group's setting is changed.
 page.evaluate('''() => {const task=state.taskHistory.find(t=>String(t.model).includes('nano-banana-3'));window.qaOriginal=task.taskId;const config=BackendClient.getConfig().image;config.profiles=config.profiles.map(p=>({...p,imageProtocol:'oai'}));BackendClient.saveConfig({image:config});window.qaState='pending';regenerateGenerationTask(task.taskId).then(()=>{window.qaState='ok';});}''')
 page.wait_for_function('() => window.qaState === "ok"');expect(page.locator('.chat-image-result-grid img')).to_have_count(6)
 assert len([c for c in calls if ':generateContent' in c['path']])==4
 # Per-group protocol control persists through save/reload without touching credentials.
 page.locator('#btnStandaloneSettings').click();page.locator('#apiProfilesImage [data-profile-id=backup] [data-api-image-protocol]').select_option('gemini');page.locator('#btnSaveApiConfig').click();expect(page.locator('#apiConfigModal')).to_be_hidden()
 assert page.evaluate('BackendClient.getConfig().image.profiles.find(p=>p.id==="backup").imageProtocol')=='gemini'
 assert all(c['path']!='/v1/images/generations' for c in calls),calls
 assert not errors,errors
 print('PASS: native Nano Banana reference bytes/batch/preview; MJ asynchronous POST+poll only; selected Key preserved; exact replay protocol pinned; manual protocol group setting persisted. Mock network only, no paid calls.')
 ctx.close();browser.close()
