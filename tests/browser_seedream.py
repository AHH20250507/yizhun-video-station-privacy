"""Offline browser regression: Seedream settings, aspect, actual pixels and replay."""
import base64
import functools
import http.server
import os
from pathlib import Path
import struct
import threading
from urllib.parse import urlparse
import zlib

from playwright.sync_api import expect, sync_playwright


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def png(width, height):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    header = struct.pack('>IIBBBBB', width, height, 8, 0, 0, 0, 0)
    pixels = (b'\0' + width * b'\x7f') * height
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) +
            chunk(b'IDAT', zlib.compress(pixels)) + chunk(b'IEND', b''))


def run(pw, root):
    model = 'doubao-seedream-4-5-251128'
    calls, errors = [], []
    portrait = base64.b64encode(png(1440, 2560)).decode()
    landscape = base64.b64encode(png(2560, 1440)).decode()

    def mock(route):
        request = route.request
        url = urlparse(request.url)
        if url.netloc == urlparse(root).netloc:
            return route.continue_()
        if url.hostname != 'fixture.invalid':
            return route.abort()
        headers = {'access-control-allow-origin': '*'}
        if url.path == '/v1/models':
            return route.fulfill(headers=headers, json={'data': [{'id': model}]})
        if url.path == '/v1/images/generations':
            calls.append(request.post_data_json)
            # Deliberately return the wrong orientation on replay.
            data = landscape if len(calls) in (2, 3) else portrait
            return route.fulfill(headers=headers, json={'data': [{'b64_json': data}]})
        return route.fulfill(status=404, headers=headers, json={})

    browser = pw.chromium.launch(headless=True, executable_path=os.getenv('YIZHUN_CHROME') or pw.chromium.executable_path)
    ctx = browser.new_context(viewport={'width': 1440, 'height': 920})
    ctx.route('**/*', mock)
    page = ctx.new_page()
    page.set_default_timeout(10000)
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(root)
    page.wait_for_function("() => window.SessionSystem?.getActive()?.type === 'creation'")
    page.locator('#chatGenerationModeSegment [data-value=image]').click()
    prompt = page.locator('#aiChatTextarea')
    expect(page.locator('#xyqChatWrapper [data-idea]')).to_have_count(0)
    prompt.fill('竖幅海报')
    prompt.dispatch_event('keydown', {'key': 'Enter', 'isComposing': True})
    expect(page.locator('#apiConfigModal')).to_be_hidden()
    send = page.locator('#btnSubmitAiChat')
    send.click()
    expect(page.locator('#apiConfigModal')).to_be_visible()
    expect(prompt).to_have_text('竖幅海报')
    assert not calls
    form = page.locator('#apiProfilesImage')
    form.locator('[data-api-base-url]').fill('https://fixture.invalid/v1')
    form.locator('[data-api-key]').fill('fixture')
    form.locator('[data-api-fetch-models]').click()
    expect(form.locator('.api-key-test-status')).to_contain_text('已拉取 1 个模型')
    page.locator('#btnSaveApiConfig').click()
    expect(page.locator('#apiConfigModal')).to_be_hidden()
    expect(prompt).to_have_text('竖幅海报')
    page.locator('#chatImageAspectSegment [data-value="9:16"]').click()
    expect(page.locator('#chatImageResolutionSelect option:checked')).to_contain_text('1440×2560')
    page.locator('#chatImageCountInput').press('Enter')
    expect(prompt).to_have_text('竖幅海报')
    send.click()
    labels = page.locator('.chat-image-result-number')
    expect(labels.first).to_contain_text('1440 × 2560')
    page.locator('#chatImageAspectSegment [data-value="16:9"]').click()
    page.locator('.chat-image-generation-card [data-regenerate-task]').first.click()
    expect(page.locator('.chat-image-result-number.ratio-mismatch')).to_contain_text('返回比例与所选 9:16 不符')
    prompt.fill('横幅海报')
    send.click()
    expect(labels).to_have_count(3)
    assert len(calls) == 3
    assert calls[0]['prompt'] == calls[1]['prompt'] == '竖幅海报'
    assert calls[2]['prompt'] == '横幅海报'
    page.locator('#navCanvasMode').click()
    page.wait_for_function("() => SessionSystem.getActive()?.type === 'canvas'")
    page.locator('#btnCanvasAddAssetNode').click()
    composer = page.locator('.canvas-node-composer')
    composer.locator('select[aria-label=图片比例]').select_option('9:16')
    composer.locator('.canvas-node-prompt-editor').fill('竖幅画布')
    with page.expect_response('https://fixture.invalid/v1/images/generations'):
        composer.locator('.canvas-composer-send').click()
    assert len(calls) == 4
    page.locator('#navMultiAngle').click()
    page.locator('#multiAngleFileInput').set_input_files({'name': 'source.png', 'mimeType': 'image/png', 'buffer': png(360, 640)})
    page.locator('#multiAngleAspect').select_option('9:16')
    with page.expect_response('https://fixture.invalid/v1/images/generations'):
        page.locator('#btnMultiAngleGenerate').click()
    expect(page.locator('#btnMultiAngleGenerate')).to_be_enabled()
    assert len(calls) >= 5 and all(body.get('images') for body in calls[4:])
    for i, body in enumerate(calls):
        expected = ('16:9', '2560x1440') if i == 2 else ('9:16', '1440x2560')
        assert (body['aspect_ratio'], body['size']) == expected, (i, body.get('size'))
        assert body['model'] == model
    # The private working state is transient; text history is intentionally local.
    page.reload()
    expect(page.locator('#localConversationHistory')).to_contain_text('竖幅海报')
    expect(page.locator('#aiChatStream .chat-image-generation-card')).to_have_count(0)
    assert not errors, errors
    print(f'PASS: {len(calls)} mock Seedream requests; draft, pixel size, mismatch warning, replay, landscape, canvas and multi-angle.')
    browser.close()


if __name__ == '__main__':
    handler = functools.partial(QuietHandler, directory=str(Path(__file__).resolve().parents[1]))
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as playwright:
                run(playwright, f'http://127.0.0.1:{server.server_port}/')
        finally:
            server.shutdown()
