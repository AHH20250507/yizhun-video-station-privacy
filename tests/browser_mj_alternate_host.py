"""MJ async POST/poll on an alternate host and prefix; mocks only."""
import os,sys,base64,threading,functools,http.server
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
class Quiet(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(Path(__file__).resolve().parents[1])))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:'+str(server.server_port)+'/'
png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8XcAAAAASUVORK5CYII=')
try:
 with sync_playwright() as pw:
  browser=pw.chromium.launch(executable_path=os.environ.get('YIZHUN_CHROME','C:/Program Files/Google/Chrome/Application/chrome.exe'),headless=True)
  ctx=browser.new_context();page=ctx.new_page();page.set_default_timeout(15000);page.set_default_navigation_timeout(45000)
  calls=[];errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  def handler(r):
   q=r.request;u=urlparse(q.url)
   if u.hostname in ['relay.test','api.ai666.live']:
    calls.append({'url':q.url,'method':q.method,'headers':q.headers,'body':q.post_data_json if q.method=='POST' else None})
    if q.method=='POST' and u.path=='/gateway/v1/image/generations':
     r.fulfill(status=200,headers={'access-control-allow-origin':'*'},json={'code':'success','data':{'task_id':'mj-'+str(len(calls)),'status':'IN_PROGRESS'}})
    elif q.method=='GET' and u.path.startswith('/gateway/v1/image/generations/'):
     r.fulfill(status=200,headers={'access-control-allow-origin':'*'},json={'code':'success','data':{'status':'SUCCESS','result_url':'https://cdn.test/'+u.path.split('/')[-1]+'.png'}})
    else:r.fulfill(status=404,headers={'access-control-allow-origin':'*'},json={'error':{'message':'Invalid URL (POST /v1/images/generations)'}})
   elif u.hostname=='cdn.test':r.fulfill(status=200,content_type='image/png',body=png)
   elif u.netloc==urlparse(url).netloc:r.continue_()
   else:r.abort()
  ctx.route('**/*',handler)
  ctx.add_init_script("""if(window===window.top)localStorage.setItem('vkb_standalone_provider_config_v2',JSON.stringify({image:{model:'midjourney',models:['midjourney'],profiles:[{id:'first',label:'第一组',baseUrl:'https://api.ai666.live/v1',apiKey:'fixture-first',models:['midjourney']},{id:'relay',label:'中转',baseUrl:'https://relay.test/gateway/v1',apiKey:'fixture-selected',models:['midjourney']}]}}));""")
  page.goto(url,wait_until='domcontentloaded');page.wait_for_function('() => typeof BackendClient === "object" && SessionSystem.getActive()?.type === "creation"')
  page.locator('#chatGenerationModeSegment [data-value=image]').click()
  page.locator('#chatImageModelDropdown .pill-trigger').click();page.locator('#chatImageModelDropdown .pill-option').filter(has_text='midjourney（中转）').click()
  page.locator('#aiChatTextarea').fill('MJ alternate host fixture');page.locator('#btnSubmitAiChat').click()
  expect(page.locator('.chat-image-result-grid img')).to_have_count(1)
  assert len(calls)==2 and calls[0]['url']=='https://relay.test/gateway/v1/image/generations' and calls[1]['url'].startswith(calls[0]['url']+'/mj-'),calls
  assert calls[0]['body']['model']=='midjourney' and calls[0]['body']['prompt']=='MJ alternate host fixture'
  page.evaluate("async () => {const task=state.taskHistory.find(t=>t.mediaType==='image');await regenerateGenerationTask(task.taskId);}")
  expect(page.locator('.chat-image-result-grid img')).to_have_count(2)
  page.evaluate("async () => {await submitChatImageGeneration('batch MJ',[],'16:9',SessionSystem.getActive().id,2,syncChatImageResolutionControl(document.getElementById('chatImageModelSelect').value,'16:9'));}")
  expect(page.locator('.chat-image-result-grid img')).to_have_count(4)
  assert len([c for c in calls if c['method']=='POST'])==4 and len([c for c in calls if c['method']=='GET'])==4
  assert all(c['headers'].get('authorization')=='Bearer fixture-selected' for c in calls)
  assert all('/images/generations' not in c['url'] and c['url'].startswith('https://relay.test/gateway/v1/image/generations') for c in calls)
  assert not errors,errors
  print('PASS: real UI MJ alternate host+prefix, selected duplicate-model group/key, async single/replay/batch POST+poll; no OAI synchronous requests. Mock only, no paid calls.')
  browser.close()
finally:server.shutdown();server.server_close()
