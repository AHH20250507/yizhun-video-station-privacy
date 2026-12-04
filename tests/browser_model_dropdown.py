import sys,os,json
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
url=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8795/'
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path=os.environ.get('YIZHUN_CHROME','C:/Program Files/Google/Chrome/Application/chrome.exe'),headless=True)
 ctx=browser.new_context(viewport={'width':1100,'height':850})
 ctx.route('**/*',lambda r:r.continue_() if urlparse(r.request.url).netloc==urlparse(url).netloc else r.abort())
 ctx.add_init_script('''(() => {if(window!==window.top)return; const models=Array.from({length:45},(_,i)=>'model-'+String(i).padStart(2,'0'));const provider={baseUrl:'https://fixture.invalid/v1',apiKey:'local-fixture',model:models[0],models,profiles:[{id:'first',label:'主一',baseUrl:'https://fixture.invalid/v1',apiKey:'local-fixture',models}]};localStorage.setItem('vkb_standalone_provider_config_v2',JSON.stringify({image:provider,video:provider}));})();''')
 page=ctx.new_page();page.set_default_timeout(7000);page.set_default_navigation_timeout(30000)
 errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
 page.goto(url,wait_until='domcontentloaded');page.wait_for_function('() => typeof syncChatGenerationMode === "function" && SessionSystem.getActive()?.type === "creation"')
 for width,height in [(1100,850),(390,844),(320,700),(288,748),(1100,400)]:
  page.set_viewport_size({'width':width,'height':height})
  for kind in ['image','video']:
   page.locator('#chatGenerationModeSegment [data-value='+kind+']').click()
   root='#chatImageModelDropdown' if kind=='image' else '#chatModelDropdown'
   page.locator(root+' .pill-trigger').click()
   menu=page.locator(root+' .pill-menu');expect(menu).to_be_visible()
   data=menu.evaluate('''e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e),item=e.querySelector('.pill-option').getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,h:r.height,scroll:e.scrollHeight,client:e.clientHeight,overflow:s.overflowY,firstH:item.height,thumb:getComputedStyle(e,'::-webkit-scrollbar-thumb').backgroundColor};}''')
   assert data['h']<=280,f'menu must show only a few fixed-size rows, not the whole catalog: {width} {kind} {data}'
   assert data['scroll']>data['client'] and data['overflow'] in ['auto','scroll'],data
   assert data['y']>=7 and data['bottom']<=height-7 and data['x']>=7 and data['right']<=width-7,data
   assert data['firstH']>=40,data
   menu.evaluate('e=>{e.scrollTop=e.scrollHeight;}')
   page.locator(root+' .pill-option').last.click()
   expect(page.locator(root+' input[type=hidden]')).to_have_value('model-44')
   page.locator(root+' .pill-trigger').click()
   selected=page.locator(root+' .pill-option.active')
   assert selected.evaluate('e=>{const r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();return r.top>=p.top&&r.bottom<=p.bottom;}'),'selected model must be visible on reopening'
   menu.evaluate('e=>{e.scrollTop=0;}')
   page.locator(root+' .pill-option').first.click()
   expect(page.locator(root+' input[type=hidden]')).to_have_value('model-00')
   expect(menu).to_be_hidden()
   page.locator(root+' .pill-trigger').click()
   expect(menu).to_be_visible()
   page.locator(root+' .pill-trigger').click()
   expect(menu).to_be_hidden()
   page.locator(root+' .pill-trigger').click()
   page.keyboard.press('Escape')
   expect(menu).to_be_hidden()
   print('PASS',width,height,kind,round(data['h']),data['overflow'],flush=True)
 assert not errors,errors
 print('PASS: 45 image/video models, bounded scroll menus, first/last selection, selected visibility, desktop/mobile/short-window bounds; external calls blocked')
 ctx.close();browser.close()
