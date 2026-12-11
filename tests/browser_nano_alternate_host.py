"""Verify Nano native routing on configured reseller hosts; no paid calls."""
import os,sys,base64,threading,functools,http.server
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
class Quiet(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(Path(__file__).resolve().parents[1])))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:'+str(server.server_port)+'/'
png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8XcAAAAASUVORK5CYII='
try:
 with sync_playwright() as pw:
  browser=pw.chromium.launch(executable_path=os.environ.get('YIZHUN_CHROME','C:/Program Files/Google/Chrome/Application/chrome.exe'),headless=True)
  ctx=browser.new_context();page=ctx.new_page();page.set_default_timeout(10000);page.set_default_navigation_timeout(45000)
  calls=[];errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  def handler(r):
   q=r.request;u=urlparse(q.url)
   if u.hostname in ['relay.test','api.ai666.live']:
    calls.append({'url':q.url,'headers':q.headers,'body':q.post_data_json})
    if u.path.endswith(':generateContent'):r.fulfill(status=200,headers={'access-control-allow-origin':'*'},json={'candidates':[{'content':{'parts':[{'inlineData':{'mimeType':'image/png','data':png}}]}}]})
    else:r.fulfill(status=400,headers={'access-control-allow-origin':'*'},json={'error':{'message':'模型 nano-banana-3 不支持 POST /v1/images/generations，请使用 /v1beta/models/{model}:generateContent'}})
   elif u.netloc==urlparse(url).netloc:r.continue_()
   else:r.abort()
  ctx.route('**/*',handler)
  ctx.add_init_script("""if(window===window.top)localStorage.setItem('vkb_standalone_provider_config_v2',JSON.stringify({image:{model:'nano-banana-3',models:['nano-banana-3'],profiles:[{id:'first',label:'第一组',baseUrl:'https://api.ai666.live/v1',apiKey:'fixture-first',models:['nano-banana-3']},{id:'relay',label:'中转',baseUrl:'https://relay.test/gateway/v1',apiKey:'fixture-selected',models:['nano-banana-3']}]}}));""")
  page.goto(url,wait_until='domcontentloaded');page.wait_for_function('() => typeof BackendClient === "object" && SessionSystem.getActive()?.type === "creation"')
  page.locator('#chatGenerationModeSegment [data-value=image]').click()
  page.locator('#chatImageModelDropdown .pill-trigger').click();page.locator('#chatImageModelDropdown .pill-option').filter(has_text='nano-banana-3（中转）').click()
  page.locator('#aiChatTextarea').fill('alternate host routing fixture');page.locator('#btnSubmitAiChat').click()
  expect(page.locator('.chat-image-result-grid img')).to_have_count(1)
  assert len(calls)==1 and calls[0]['url']=='https://relay.test/gateway/v1beta/models/nano-banana-3:generateContent',calls
  assert calls[0]['headers'].get('x-goog-api-key')=='fixture-selected' and 'authorization' not in calls[0]['headers']
  assert calls[0]['body']['contents'][0]['parts'][0]['text']=='alternate host routing fixture'
  assert calls[0]['body']['generationConfig']['imageConfig']['aspectRatio']=='16:9'
  page.evaluate("async () => {const task=state.taskHistory.find(t=>t.mediaType==='image');await regenerateGenerationTask(task.taskId);}")
  expect(page.locator('.chat-image-result-grid img')).to_have_count(2)
  assert len(calls)==2 and all(q['url']=='https://relay.test/gateway/v1beta/models/nano-banana-3:generateContent' for q in calls)
  assert not errors,errors
  print('PASS: real UI alternate host + gateway prefix, selected duplicate-model API group/key, original prompt/aspect, native response and exact replay. Mock network only; no paid calls.')
  browser.close()
finally:server.shutdown();server.server_close()
