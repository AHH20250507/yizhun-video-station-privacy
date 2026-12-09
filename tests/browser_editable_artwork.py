import sys,os,json,zipfile
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
from pptx import Presentation
url=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8795/'
out=Path(os.environ.get('LOCALAPPDATA','C:/Users/EDY/AppData/Local'))/'hermes/cache/scratch/editable-qa';out.mkdir(parents=True,exist_ok=True)
scene={'width':1600,'height':900,'slides':[{'background':'#FFFFFF','elements':[{'type':'rect','x':50,'y':60,'width':500,'height':200,'fill':'#2266CC'},{'type':'text','x':80,'y':100,'width':400,'height':100,'text':'Editable 测试','fontSize':40,'fill':'#FFFFFF'},{'type':'ellipse','x':700,'y':100,'width':200,'height':200,'fill':'#F29944'}]}]}
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path=os.environ.get('YIZHUN_CHROME','C:/Program Files/Google/Chrome/Application/chrome.exe'),headless=True)
 ctx=browser.new_context(viewport={'width':1200,'height':900},permissions=['clipboard-read','clipboard-write']);page=ctx.new_page();page.set_default_timeout(10000);page.set_default_navigation_timeout(30000)
 errors=[];requests=[];pending=[];mode={'hold':False,'bad':False}
 page.on('pageerror',lambda e:errors.append(str(e)))
 def reply(route):route.fulfill(status=200,headers={'access-control-allow-origin':'*'},json={'choices':[{'message':{'content':json.dumps(scene if not mode['bad'] else {'width':1600,'height':900,'slides':[{'elements':[{'type':'script','text':'bad'}]}]},ensure_ascii=False)}}]})
 def handler(route):
  req=route.request;parsed=urlparse(req.url)
  if parsed.hostname=='language.test' and req.method=='POST':
   requests.append(req.post_data_json)
   if mode['hold']:pending.append(route)
   else:reply(route)
  elif parsed.netloc==urlparse(url).netloc:route.continue_()
  else:route.abort()
 ctx.route('**/*',handler)
 ctx.add_init_script('''(() => {if(window!==window.top)return;const provider=(model,baseUrl)=>({model,models:[model],baseUrl,apiKey:'fixture-key'});localStorage.setItem('vkb_standalone_provider_config_v2',JSON.stringify({image:provider('image-fixture','https://image.test/v1'),llm:provider('language-fixture','https://language.test/v1')}));})();''')
 page.goto(url,wait_until='domcontentloaded');page.wait_for_function('() => SessionSystem.getActive()?.type === "creation" && typeof EditableArtwork === "object"')
 page.locator('#chatGenerationModeSegment [data-value=image]').click()
 def submit(fmt,prompt='设计一张可编辑的简洁信息卡'):
  page.locator('#chatImageFormatSelect').select_option(fmt)
  expect(page.locator('#chatEditableModelGroup')).to_be_visible()
  expect(page.locator('#chatImageResolutionSelect')).to_be_disabled()
  page.locator('#aiChatTextarea').fill(prompt);page.locator('#btnSubmitAiChat').click()
 submit('svg')
 card=page.locator('.editable-artwork-card').last;expect(card.locator('[data-editable-status]')).to_have_text('已完成',timeout=20000)
 expect(card.locator('img')).to_have_count(1)
 card.locator('[data-editable-action=copy]').click();expect(card.locator('[data-editable-action=copy]')).to_have_text('SVG 代码已复制')
 copied=page.evaluate('() => navigator.clipboard.readText()');assert '<svg' in copied and 'Editable 测试' in copied and '<image' not in copied
 with page.expect_download() as info:card.locator('[data-editable-action=download]').click()
 dl=info.value;assert dl.suggested_filename.endswith('.svg');dl.save_as(str(out/'editable.svg'))
 assert (out/'editable.svg').read_text(encoding='utf8')==copied.replace('\r\n','\n')
 card.locator('img').dblclick();expect(page.locator('#generatedImagePreview[open]')).to_be_visible();page.keyboard.press('Escape')
 submit('pptx')
 card=page.locator('.editable-artwork-card').last;expect(card.locator('[data-editable-status]')).to_have_text('已完成',timeout=20000)
 with page.expect_download() as info:card.locator('[data-editable-action=download]').click()
 dl=info.value;assert dl.suggested_filename.endswith('.pptx');dl.save_as(str(out/'editable.pptx'))
 prs=Presentation(str(out/'editable.pptx'));assert len(prs.slides)==1 and len(prs.slides[0].shapes)>=3
 assert any(s.has_text_frame and 'Editable 测试' in s.text for s in prs.slides[0].shapes)
 with zipfile.ZipFile(out/'editable.pptx') as z:assert not any(n.startswith('ppt/media/') and not n.endswith('/') for n in z.namelist()),'must be native shapes, not raster slide'
 assert all(r['model']=='language-fixture' for r in requests) and len(requests)==2
 assert 'output_format' not in requests[0] and requests[0]['messages'][0]['role']=='system'
 # Cancellation prevents a late response from producing an artifact.
 mode['hold']=True
 submit('svg','取消测试');card=page.locator('.editable-artwork-card').last
 for _ in range(60):
  if pending:break
  page.wait_for_timeout(30)
 assert pending
 card.locator('[data-editable-action=cancel]').click();expect(card.locator('[data-editable-status]')).to_have_text('已取消')
 try:reply(pending.pop())
 except Exception:pass
 expect(card.locator('img')).to_have_count(0)
 # Model content is not trusted executable markup.
 mode['hold']=False;mode['bad']=True
 submit('svg','不安全数据测试');card=page.locator('.editable-artwork-card').last
 expect(card.locator('[data-editable-status]')).to_have_text('部分失败',timeout=15000);expect(card.locator('img')).to_have_count(0)
 mode['bad']=False
 # A batch finishes in its owning conversation, not whichever one is currently open.
 page.locator('#chatImageCountInput').fill('3')
 mode['hold']=True
 submit('svg','批量与切换对话测试')
 batch_id=page.locator('.editable-artwork-card').last.get_attribute('data-editable-id')
 original_conversation=page.evaluate('activeLocalConversation.id')
 for _ in range(100):
  if len(pending)>=2:break
  page.wait_for_timeout(30)
 assert len(pending)==2
 reply(pending.pop(1))
 expect(page.locator('[data-editable-id="'+batch_id+'"] img')).to_have_count(1)
 page.evaluate('startNewLocalConversation()')
 expect(page.locator('[data-editable-id="'+batch_id+'"]')).to_have_count(0)
 mode['hold']=False
 while pending:reply(pending.pop())
 page.wait_for_function('() => document.querySelectorAll(".editable-artwork-card").length === 0')
 page.wait_for_timeout(250)
 page.evaluate('(id) => openLocalConversation(id)',original_conversation)
 batch=page.locator('[data-editable-id="'+batch_id+'"]')
 expect(batch.locator('[data-editable-status]')).to_have_text('已完成',timeout=15000)
 expect(batch.locator('img')).to_have_count(3)
 before=len(requests)
 batch.locator('[data-editable-action=regenerate]').click()
 latest=page.locator('.editable-artwork-card').last
 expect(latest.locator('[data-editable-status]')).to_have_text('已完成',timeout=15000)
 expect(latest.locator('img')).to_have_count(3)
 assert len(requests)==before+3
 assert all('批量与切换对话测试' in str(req['messages']) for req in requests[-3:])
 for w in [390,320]:
  page.set_viewport_size({'width':w,'height':844});assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
 assert not errors,errors
 stored=page.evaluate('JSON.stringify(Object.fromEntries(Object.keys(localStorage).filter(k=>k!=="vkb_standalone_provider_config_v2").map(k=>[k,localStorage.getItem(k)])))')
 assert '<svg' not in stored and 'Editable 测试' not in stored
 print('PASS SVG source copied/downloaded matches (clipboard line endings normalized), real PPTX opened with python-pptx (3 native shapes), only LLM calls, cancel and unsafe scene blocked, 320/390px, no artifact persistence.')
 print('ARTIFACTS',out)
 ctx.close();browser.close()
