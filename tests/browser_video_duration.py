import os,sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
url=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8795/'
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path=os.environ.get('YIZHUN_CHROME','C:/Program Files/Google/Chrome/Application/chrome.exe'),headless=True)
 ctx=browser.new_context(viewport={'width':1200,'height':900});page=ctx.new_page();page.set_default_timeout(10000)
 calls=[];errors=[]
 page.on('pageerror',lambda e:errors.append(str(e)))
 def route(r):
  q=r.request;u=urlparse(q.url)
  if u.hostname=='video.test':
   if q.method=='POST':calls.append(q.post_data_json)
   r.fulfill(status=200,headers={'access-control-allow-origin':'*'},json={'id':'fixture-'+str(len(calls)),'status':'failed','error':{'message':'Mock terminal response; no charged generation'}})
  elif u.netloc==urlparse(url).netloc:r.continue_()
  else:r.abort()
 ctx.route('**/*',route)
 ctx.add_init_script('''if(window===window.top)localStorage.setItem('vkb_standalone_provider_config_v2',JSON.stringify({video:{model:'custom-video',models:['custom-video','second-video'],profiles:[{id:'video',baseUrl:'https://video.test/v1',apiKey:'fixture',models:['custom-video','second-video']}]}}));''')
 page.goto(url,wait_until='domcontentloaded');page.wait_for_function('() => typeof BackendClient === "object" && SessionSystem.getActive()?.type === "creation"')
 control=page.locator('#chatCustomDurationInput')
 for seconds in [1,2,31,120,3600]:
  control.fill(str(seconds));expect(control).to_have_value(str(seconds));control.press('Tab');expect(control).to_have_value(str(seconds))
  assert page.locator('#chatDurationSelect').input_value()==str(seconds)
  page.locator('#aiChatTextarea').fill('duration fixture '+str(seconds));page.locator('#btnSubmitAiChat').click()

  page.wait_for_function('() => !isAiChatSubmitting')
  assert calls[-1]['duration']==seconds,calls
 control.fill('');expect(control).to_have_value('');control.fill('120');control.press('Tab')
 page.locator('#chatModelDropdown .pill-trigger').click();page.locator('#chatModelDropdown .pill-option').filter(has_text='second-video').click();expect(control).to_have_value('120')
 # Exact replay remains at the original seconds after changing the current editor.
 page.evaluate('''async () => {const task=state.taskHistory.find(t=>t.duration===3600)||state.activeTasks.find(t=>t.duration===3600);if(!task)throw Error('missing task');await regenerateGenerationTask(task.taskId);}''')
 assert calls[-1]['duration']==3600
 # Build a real canvas video node, edit its actual DOM control and submit through the node flow.
 page.evaluate('''async () => {await SessionSystem.createNew('canvas',{force:true});addCanvasVideoNode();window.qaNode=canvasState.nodes.find(n=>n.type==='video').id;canvasState.nodes.find(n=>n.id===qaNode).prompt='canvas duration fixture';renderCanvasNodesAndLines();}''')
 for seconds in [1,120,3600]:
  c=page.locator('[id="'+page.evaluate('qaNode')+'"] input[aria-label="视频时长秒数"]').first
  c.fill(str(seconds));expect(c).to_have_value(str(seconds));c.press('Tab')
  assert page.evaluate('canvasState.nodes.find(n=>n.id===qaNode).duration')==seconds
  page.evaluate('async () => {await runCanvasVideoGeneration(qaNode);}')
  assert calls[-1]['duration']==seconds,calls
  page.wait_for_function('() => canvasState.nodes.find(n=>n.id===qaNode).status === "failed"',timeout=30000)
 assert page.locator('#multiAngleAzimuth').get_attribute('type')=='range'
 assert not errors,errors
 print('PASS: real creation/canvas duration edits 1/2/31/120/3600; temporary empty; model switch; exact replay and upstream duration unchanged. Mock only, no paid calls.')
 ctx.close();browser.close()
