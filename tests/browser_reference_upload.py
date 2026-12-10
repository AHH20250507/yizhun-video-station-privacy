"""Real DOM + held mock XHR reference uploads; no external/paid calls."""
import functools
import http.server
import os
from pathlib import Path
import threading
import unittest
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

class ReferenceUploadUI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        handler = functools.partial(QuietHandler, directory=str(ROOT))
        cls.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.origin = os.environ.get('YIZHUN_TEST_URL', f'http://127.0.0.1:{cls.server.server_port}').rstrip('/')
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(executable_path=os.environ.get('YIZHUN_CHROME', 'C:/Program Files/Google/Chrome/Application/chrome.exe'), headless=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        self.context = self.browser.new_context(viewport={'width': 1200, 'height': 900})
        self.page = self.context.new_page()
        self.page.set_default_timeout(5000)
        self.page.set_default_navigation_timeout(30000)
        parsed = urlparse(self.origin)
        self.cors_origin = f'{parsed.scheme}://{parsed.netloc}'
        self.errors = []
        self.held = []
        self.page.on('pageerror', lambda e: self.errors.append(str(e)))
        def route(r):
            if r.request.url.startswith(self.origin + '/fixture-upload'):
                self.held.append(r)
            elif urlparse(r.request.url).netloc == urlparse(self.origin).netloc:
                r.continue_()
            else:
                r.abort()
        self.context.route('**/*', route)
        self.context.add_init_script("""if(window===window.top)localStorage.setItem('vkb_standalone_provider_config_v2', JSON.stringify({video:{model:'fixture-video',models:['fixture-video'],profiles:[{id:'video',baseUrl:'https://blocked.test/v1',uploadPath:'/upload',apiKey:'fixture',models:['fixture-video']}],defaultProfileId:'video'}}));""")
        self.page.goto(self.origin, wait_until='domcontentloaded')
        self.page.wait_for_function('() => typeof BackendClient === "object" && SessionSystem.getActive()?.type === "creation"')
        self.page.evaluate('(url) => {window.fixtureUploadURL=url;}', self.origin + '/fixture-upload')
        self.page.evaluate("""() => {
          window.originalReferenceUpload=BackendClient.uploadReferenceMedia;
          window.uploadCalls=[];
          BackendClient.uploadReferenceMedia=(file,progress,options={})=>new Promise((resolve,reject)=>{
            const xhr=new XMLHttpRequest();
            const call={file,options,xhr,progress}; uploadCalls.push(call);
            xhr.open('POST',fixtureUploadURL+'?name='+encodeURIComponent(file.name));
            xhr.upload.onprogress=e=>progress(e.lengthComputable?Math.round(e.loaded/e.total*100):null,{stage:'uploading',loaded:e.loaded,total:e.total,localOnly:false});
            xhr.onload=()=>{if(xhr.status>=400){reject(Error('Mock supplier refused'));return;} progress(100,{stage:'completed',localOnly:!options.operation});resolve({id:file.name,url:URL.createObjectURL(file),reference:'mock:'+file.name});};
            xhr.onerror=()=>reject(Error('Mock connection failed'));
            xhr.onabort=()=>reject(new DOMException('Aborted','AbortError'));
            options.signal?.addEventListener('abort',()=>xhr.abort(),{once:true});
            progress(null,{stage:'preparing',localOnly:!options.operation});
            xhr.send(file);
          });
        }""")

    def tearDown(self):
        for route in self.held:
            try:
                route.abort()
            except Exception:
                pass
        self.page.wait_for_timeout(50)
        self.context.unroute('**/*')
        self.context.close()
        self.assertEqual(self.errors, [])

    def choose(self, *names):
        self.page.locator('#chatMediaInput').set_input_files([{'name': n, 'mimeType': 'video/mp4', 'buffer': b'fixture bytes'} for n in names])
        self.page.wait_for_function('() => uploadCalls.length > 0')

    def finish(self, status=200):
        self.page.wait_for_timeout(50)
        self.assertTrue(self.held, 'XHR request must be held at network boundary')
        self.held.pop(0).fulfill(status=status, body='{}', content_type='application/json')

    def test_pending_card_real_progress_and_completion(self):
        self.choose('reference.mp4')
        card = self.page.locator('.ref-media-upload-card')
        self.assertEqual(card.count(), 1, 'selected file must appear before upload resolves')
        expect(card).to_contain_text('准备中')
        expect(card.locator('progress')).not_to_have_attribute('value')
        expect(self.page.locator('#btnSubmitAiChat')).to_be_disabled()
        self.assertEqual(self.page.evaluate('state.chatRefMediaList.length'), 0)
        self.assertEqual(self.page.evaluate('uploadCalls[0].options.operation'), 'video')
        self.assertEqual(self.page.evaluate('uploadCalls[0].options.model'), 'fixture-video')
        self.page.evaluate("""() => uploadCalls[0].xhr.upload.dispatchEvent(new ProgressEvent('progress',{lengthComputable:true,loaded:37,total:100}))""")
        expect(card.locator('progress')).to_have_attribute('value', '37')
        expect(card).to_contain_text('正在上传 37%')
        self.page.evaluate("""() => uploadCalls[0].progress(null,{stage:'processing',localOnly:false})""")
        expect(card).to_contain_text('供应商处理中')
        expect(card.locator('progress')).not_to_have_attribute('value')
        self.finish()
        self.page.wait_for_function('() => state.chatRefMediaList.length === 1')
        expect(self.page.locator('#aiRefMediaList')).to_contain_text('上传完成')
        expect(self.page.locator('#btnSubmitAiChat')).to_be_enabled()

    def test_switch_cancels_and_hides_pending_material(self):
        self.choose('old-conversation.mp4')
        self.page.evaluate('() => startNewLocalConversation()')
        self.assertEqual(self.page.locator('.ref-media-upload-card').count(), 0, 'old upload must disappear immediately after conversation switch')
        self.assertTrue(self.page.evaluate('uploadCalls[0].options.signal.aborted'))
        expect(self.page.locator('#btnSubmitAiChat')).to_be_enabled()
        self.page.evaluate("() => uploadCalls[0].progress(90,{stage:'uploading'})")
        self.assertEqual(self.page.evaluate('state.chatRefMediaList.length'), 0)

    def test_server_upload_cancel_aborts_xhr(self):
        self.page.evaluate("""() => {
          window.STANDALONE_MODE=false;
          BackendClient.isAuthenticated=()=>true;
          Object.defineProperty(BackendClient,'baseUrl',{value:location.origin,configurable:true});
          BackendClient.getToken=()=> 'fixture';
          const NativeXHR=XMLHttpRequest;
          window.XMLHttpRequest=class extends NativeXHR {open(method,url,...rest){super.open(method,fixtureUploadURL,...rest);window.serverXHR=this;}};
        }""")
        self.choose_server_file()
        self.page.locator('.ref-media-upload-card .btn-del-chip').click()
        self.assertEqual(self.page.evaluate('serverXHR.readyState'), 0, 'cancel must abort server upload, not only remove card')

    def choose_server_file(self):
        self.page.locator('#chatMediaInput').set_input_files({'name':'server.mp4','mimeType':'video/mp4','buffer':b'fixture'})
        self.page.wait_for_function('() => !!window.serverXHR')

    def test_pending_cancel_is_touch_sized_on_mobile(self):
        self.page.set_viewport_size({'width':320,'height':850})
        self.choose('a-very-long-reference-filename-for-layout.mp4')
        cancel = self.page.locator('.ref-media-upload-card .btn-del-chip')
        box = cancel.bounding_box()
        self.assertGreaterEqual(box['width'], 40)
        self.assertGreaterEqual(box['height'], 40)
        self.assertLessEqual(self.page.locator('.ref-media-upload-card').bounding_box()['x'] + self.page.locator('.ref-media-upload-card').bounding_box()['width'], 320)
        cancel.click()
        self.assertTrue(self.page.evaluate('uploadCalls[0].options.signal.aborted'))
        self.assertEqual(self.page.locator('.ref-media-upload-card').count(), 0)

    def test_failure_stays_inline_and_never_becomes_a_reference(self):
        self.choose('rejected.mp4')
        self.finish(503)
        card = self.page.locator('.ref-media-upload-card')
        expect(card).to_contain_text('上传失败：Mock supplier refused')
        self.assertEqual(card.locator('progress').count(), 0)
        self.assertEqual(self.page.evaluate('state.chatRefMediaList.length'), 0)
        expect(self.page.locator('#btnSubmitAiChat')).to_be_enabled()
        self.assertEqual(self.page.locator('.toast').count(), 0)
        card.locator('.btn-del-chip').click()
        expect(self.page.locator('#aiRefMediaBox')).to_be_hidden()

    def test_all_selected_cards_appear_queued_then_clear_cancels_every_file(self):
        self.choose('first.mp4', 'second.mp4')
        self.assertEqual(self.page.locator('.ref-media-upload-card').count(), 2)
        self.assertEqual(self.page.evaluate('uploadCalls.length'), 1)
        self.page.locator('#aiChatTextarea').fill('do not submit yet')
        self.page.evaluate('() => { window.submitCalls=0; BackendClient.submitGeneration=async()=>{submitCalls++;throw Error("must not submit")}; void handleAiChatSubmit(); }')
        self.assertEqual(self.page.evaluate('submitCalls'), 0)
        self.page.locator('#btnClearChatContent').click()
        self.page.evaluate("() => uploadCalls[0].progress(99,{stage:'uploading'})")
        expect(self.page.locator('#aiRefMediaBox')).to_be_hidden()
        self.assertEqual(self.page.evaluate('state.chatRefMediaList.length'), 0)
        self.assertEqual(self.page.evaluate('pendingChatReferenceUploads.size'), 0)
        self.assertTrue(self.page.evaluate('uploadCalls[0].options.signal.aborted'))
        self.assertEqual(self.page.evaluate('uploadCalls.length'), 1)
        self.assertEqual(self.page.locator('#aiChatTextarea').inner_text(), '')
        expect(self.page.locator('#btnSubmitAiChat')).to_be_enabled()

    def test_clear_reference_button_ignores_uncooperative_late_success(self):
        self.page.evaluate("""() => {
          BackendClient.uploadReferenceMedia=(file,progress,options)=>new Promise(resolve=>{
            uploadCalls.push({options,progress});window.lateUpload=()=>resolve({url:'blob:late',id:'late'});
          });
        }""")
        self.choose('late.mp4')
        self.page.locator('#btnClearAllChatMedia').click()
        self.page.evaluate('() => {lateUpload();}')
        self.page.wait_for_function('() => pendingChatReferenceUploads.size===0')
        self.assertEqual(self.page.evaluate('state.chatRefMediaList.length'), 0)
        expect(self.page.locator('#aiRefMediaBox')).to_be_hidden()

    def test_image_mode_cancels_incompatible_pending_video_and_ignores_late_result(self):
        self.page.evaluate("""() => {
          BackendClient.uploadReferenceMedia=(file,progress,options)=>new Promise(resolve=>{
            uploadCalls.push({options,progress});window.lateVideo=()=>resolve({url:'blob:late',id:'late'});
          });
        }""")
        self.choose('pending-video.mp4')
        self.page.locator('#chatGenerationModeSegment [data-value="image"]').click()
        self.assertTrue(self.page.evaluate('uploadCalls[0].options.signal.aborted'))
        self.assertEqual(self.page.locator('.ref-media-upload-card').count(), 0)
        self.page.evaluate("() => {uploadCalls[0].progress(100,{stage:'completed'});lateVideo();}")
        self.page.wait_for_function('() => pendingChatReferenceUploads.size===0')
        self.assertEqual(self.page.evaluate('state.chatRefMediaList.length'), 0)
        expect(self.page.locator('#aiRefMediaBox')).to_be_hidden()
        expect(self.page.locator('#btnSubmitAiChat')).to_be_enabled()

    def test_image_mode_is_local_only_and_shows_loaded(self):
        self.page.evaluate("() => syncChatGenerationMode('image')")
        self.page.locator('#chatMediaInput').set_input_files({'name':'pixel.png','mimeType':'image/png','buffer':bytes.fromhex('89504e470d0a1a0a')})
        self.page.wait_for_function('() => uploadCalls.length===1')
        self.assertTrue(self.page.evaluate('uploadCalls[0].options.operation === undefined'))
        expect(self.page.locator('.ref-media-upload-card progress')).not_to_have_attribute('value')
        self.finish()
        self.page.wait_for_function('() => state.chatRefMediaList.length===1')
        expect(self.page.locator('#aiRefMediaList')).to_contain_text('已载入')
        self.assertEqual(self.page.locator('.ref-media-upload-card').count(), 0)

    def test_session_switch_cancels_old_upload_without_injecting_reference(self):
        self.choose('old-session.mp4')
        self.page.evaluate("async () => {await SessionSystem.createNew('canvas',{force:true});}")
        self.assertTrue(self.page.evaluate('uploadCalls[0].options.signal.aborted'))
        self.assertEqual(self.page.evaluate('pendingChatReferenceUploads.size'), 0)
        self.page.evaluate("async () => {await SessionSystem.createNew('creation',{force:true});}")
        self.assertEqual(self.page.evaluate('state.chatRefMediaList.length'), 0)
        expect(self.page.locator('#btnSubmitAiChat')).to_be_enabled()

    def test_real_standalone_client_supplier_upload_and_binary_reuse(self):
        supplier_requests = []
        def supplier_route(route):
            if route.request.method == 'OPTIONS':
                route.fulfill(status=204, headers={'access-control-allow-origin':self.cors_origin,'access-control-allow-methods':'POST','access-control-allow-headers':'authorization'})
            else:
                supplier_requests.append(route)
        self.context.route('https://blocked.test/**', supplier_route)
        self.page.evaluate("""() => {
          BackendClient.uploadReferenceMedia=originalReferenceUpload;
          const NativeXHR=XMLHttpRequest;
          window.XMLHttpRequest=class extends NativeXHR {constructor(){super();window.supplierXHR=this;}};
        }""")
        payload = b'real binary upload fixture: no charged call'
        self.page.locator('#chatMediaInput').set_input_files({'name':'real-client.mp4','mimeType':'video/mp4','buffer':payload})
        self.page.wait_for_function('() => !!window.supplierXHR')
        expect(self.page.locator('.ref-media-upload-card')).to_be_visible()
        self.page.wait_for_timeout(100)
        self.assertEqual(len(supplier_requests), 1)
        self.assertIn(payload, supplier_requests[0].request.post_data_buffer)
        self.page.evaluate("() => supplierXHR.upload.dispatchEvent(new ProgressEvent('progress',{lengthComputable:true,loaded:17,total:100}))")
        expect(self.page.locator('.ref-media-upload-card progress')).to_have_attribute('value','17')
        self.page.evaluate("() => supplierXHR.upload.dispatchEvent(new ProgressEvent('progress',{lengthComputable:true,loaded:100,total:100}))")
        expect(self.page.locator('.ref-media-upload-card')).to_contain_text('供应商处理中')
        supplier_requests.pop().fulfill(status=200, headers={'access-control-allow-origin':self.cors_origin}, json={'url':'https://cdn.example.test/reference.mp4'})
        self.page.wait_for_function('() => state.chatRefMediaList.length===1')
        expect(self.page.locator('#aiRefMediaList')).to_contain_text('上传完成')
        actual = self.page.evaluate("async () => Array.from(new Uint8Array(await (await BackendClient.fetchMediaBlob(state.chatRefMediaList[0].mediaId)).arrayBuffer()))")
        self.assertEqual(bytes(actual), payload)

    def test_progress_keeps_completed_thumbnail_and_cancel_control_mounted(self):
        self.choose('first.mp4','second.mp4')
        self.finish()
        self.page.wait_for_function('() => uploadCalls.length===2 && state.chatRefMediaList.length===1')
        self.page.evaluate("() => {window.completedCard=document.querySelector('.ref-media-thumb-card[data-tag]');window.cancelControl=document.querySelector('.ref-media-upload-card .btn-del-chip');}")
        self.page.evaluate("() => uploadCalls[1].xhr.upload.dispatchEvent(new ProgressEvent('progress',{lengthComputable:true,loaded:42,total:100}))")
        self.assertTrue(self.page.evaluate("completedCard===document.querySelector('.ref-media-thumb-card[data-tag]')"), 'progress should not rebuild completed thumbnails')
        self.assertTrue(self.page.evaluate("cancelControl===document.querySelector('.ref-media-upload-card .btn-del-chip')"), 'cancel must stay clickable through byte events')
        expect(self.page.locator('.ref-media-upload-card')).to_contain_text('正在上传 42%')

if __name__ == '__main__':
    unittest.main(verbosity=2)
