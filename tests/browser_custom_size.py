"""Offline UI → provider, replay and print-ready PNG checks (no paid calls)."""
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
from browser_seedream import png, QuietHandler


def verify_png(path, expected, density=None):
    data = path.read_bytes()
    assert data[:8] == b'\x89PNG\r\n\x1a\n'
    assert struct.unpack('>II', data[16:24]) == expected
    offset, densities = 8, []
    while offset < len(data):
        length, kind = struct.unpack('>I4s', data[offset:offset + 8])
        end = offset + 8 + length
        assert zlib.crc32(data[offset + 4:end]) == struct.unpack('>I', data[end:end + 4])[0]
        if kind == b'pHYs':
            densities.append(struct.unpack('>IIB', data[offset + 8:end]))
        offset = end + 4
    if density:
        assert densities == [(density, density, 1)], densities


def run(pw, root):
    browser = pw.chromium.launch(executable_path=os.getenv('YIZHUN_CHROME') or pw.chromium.executable_path)
    ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
    page = ctx.new_page()
    page.set_default_timeout(6000)
    calls, errors = [], []
    page.on('pageerror', lambda exc: errors.append(str(exc)))

    def route_request(route):
        url = urlparse(route.request.url)
        if url.netloc == urlparse(root).netloc:
            return route.continue_()
        if url.hostname != 'fixture.invalid':
            return route.abort()
        headers = {'access-control-allow-origin': '*'}
        if url.path == '/v1/images/generations':
            body = route.request.post_data_json
            calls.append(body)
            # Same ratio at half size on replay; deliberately wide photo on request 3.
            w, h = {1: (1748,2480), 2: (874,1240), 3: (640,360)}.get(len(calls), (360,640))
            return route.fulfill(headers=headers, json={'data': [{'b64_json': base64.b64encode(png(w,h)).decode()}]})
        return route.fulfill(headers=headers, json={})

    ctx.route('**/*', route_request)
    page.goto(root)
    page.evaluate('''() => {
      const models=['doubao-seedream-4-5-251128','nano-banana-3','gpt-image-2'];
      BackendClient.saveConfig({image:{model:models[0],models,profiles:[{id:'a',label:'Test',baseUrl:'https://fixture.invalid/v1',apiKey:'fixture',models}]}});
    }''')
    page.reload()
    page.wait_for_function("() => window.SessionSystem?.getActive()?.type === 'creation'")
    page.locator('#chatGenerationModeSegment [data-value=image]').click()
    page.locator('#chatImageModelDropdown .pill-trigger').click()
    page.locator('#chatImageModelDropdown .pill-option').filter(has_text='seedream').click()
    edit = page.locator('#chatCustomSize')
    pixels = page.locator('#chatCustomPixels')
    dialog = page.locator('#imageSizeDialog')
    apply = dialog.locator('[type=submit]')
    unit = dialog.locator('[name=unit]')
    width = dialog.locator('[name=width]')
    height = dialog.locator('[name=height]')
    summary = dialog.locator('.size-summary')
    prompt = page.locator('#aiChatTextarea')
    send = page.locator('#btnSubmitAiChat')
    labels = page.locator('.chat-image-result-number')
    standard = page.locator('#chatImageAspectSegment [data-value="9:16"]')
    standard.click()
    edit.click()
    expect(summary).to_have_text('1748 × 2480 px')
    unit.select_option('px')
    expect(width).to_have_value('1748')
    width.fill('0')
    expect(apply).to_be_disabled()
    width.fill('3.5')
    expect(apply).to_be_disabled()
    page.keyboard.press('Escape')
    expect(dialog).to_be_hidden()
    expect(standard).to_have_class('segment-btn active')
    expect(page.locator('#chatImageResolutionSelect option:checked')).to_contain_text('1440×2560')
    edit.click()
    unit.select_option('px')
    unit.select_option('mm')
    expect(width).to_have_value('148')
    dialog.locator('[name=ppi]').fill('0')
    expect(apply).to_be_disabled()
    dialog.locator('[name=ppi]').fill('300')
    for viewport in [(320,640),(390,844),(740,375),(1440,900)]:
        page.set_viewport_size(dict(zip(['width','height'],viewport)))
        assert dialog.evaluate('(d)=>d.scrollWidth<=d.clientWidth+1 && d.getBoundingClientRect().right<=innerWidth'), viewport
    apply.click()
    expect(edit).to_have_text('A5 · 竖版')
    expect(pixels).to_have_text('1748 × 2480')
    expect(page.locator('#chatImageResolutionSelect')).to_be_hidden()
    expect(page.locator('#chatImageAspectSegment .active')).to_have_count(0)
    prompt.fill('海报，标题“周年纪念”')
    send.click()
    expect(labels.first).to_contain_text('1748 × 2480')
    expect(page.locator('.ratio-mismatch')).to_have_count(0)
    with page.expect_download() as download:
        page.locator('.btn-sized-png').first.click()
    verify_png(download.value.path(), (1748,2480), 11811)
    standard.click()
    expect(pixels).to_be_hidden()
    page.locator('.chat-image-generation-card [data-regenerate-task]').first.click()
    expect(page.locator('.chat-image-result-number.ratio-mismatch')).to_contain_text('与请求尺寸 1748 × 2480 不符')
    assert calls[0]['prompt'] == calls[1]['prompt'] == '海报，标题“周年纪念”'
    assert calls[0]['size'] == calls[1]['size'] == '1748x2480'
    edit.click()
    dialog.locator('.size-swap').click()
    expect(summary).to_have_text('2480 × 1748 px')
    apply.click()
    prompt.fill('横版')
    send.click()
    expect(labels).to_have_count(3)
    assert calls[2]['size'] == '2480x1748'
    with page.expect_download() as download:
        page.locator('.btn-sized-png').nth(2).click()
    verify_png(download.value.path(), (2480,1748), 11811)
    pixels.click()
    unit.select_option('px')
    width.fill('1080')
    height.fill('1920')
    expect(apply).to_contain_text('适配')
    expect(dialog.locator('.size-status')).to_contain_text('1440 × 2560')
    apply.click()
    prompt.fill('目标小图')
    send.click()
    expect(labels).to_have_count(4)
    assert calls[3]['size'] == '1440x2560'
    with page.expect_download() as download:
        page.locator('.btn-sized-png').nth(3).click()
    verify_png(download.value.path(), (1080,1920))
    pixels.click()
    width.fill('1620')
    height.fill('2880')
    apply.click()
    page.locator('#btnChatImageCountUp').click()
    prompt.fill('精确像素')
    send.click()
    expect(labels).to_have_count(6)
    assert calls[4]['size'] == calls[5]['size'] == '1620x2880'
    prompt.fill('保留草稿')
    page.locator('#chatImageFormatSelect').select_option('svg')
    expect(page.locator('#chatSizeNotice')).to_contain_text('格式不支持')
    send.click()
    expect(prompt).to_have_text('保留草稿')
    page.locator('#chatImageFormatSelect').select_option('')
    page.locator('#chatImageModelDropdown .pill-trigger').click()
    page.locator('#chatImageModelDropdown .pill-option').filter(has_text='nano-banana').click()
    expect(page.locator('#chatSizeNotice')).to_contain_text('Gemini')
    send.click()
    expect(prompt).to_have_text('保留草稿')
    assert len(calls) == 6
    page.locator('#chatImageModelDropdown .pill-trigger').click()
    page.locator('#chatImageModelDropdown .pill-option').filter(has_text='seedream').click()
    expect(pixels).to_have_text('1620 × 2880')
    page.locator('#btnNewLocalConversation').click()
    expect(pixels).to_be_hidden()
    expect(page.locator('#chatImageAspectSegment .active')).to_have_text('16:9')
    page.locator('#navCanvasMode').click()
    page.wait_for_function("() => SessionSystem.getActive()?.type === 'canvas'")
    page.locator('#btnCanvasAddAssetNode').click()
    composer = page.locator('.canvas-node-composer')
    ratio = composer.locator('select[aria-label=图片比例]')
    ratio.select_option('edit')
    dialog.locator('[data-paper=A3]').click()
    expect(apply).to_be_disabled()
    dialog.locator('[data-paper=A5]').click()
    apply.click()
    expect(composer.locator('.size-edit')).to_have_text('1748 × 2480')
    composer.locator('.canvas-node-prompt-editor').fill('竖幅画布')
    with page.expect_response('https://fixture.invalid/v1/images/generations'):
        composer.locator('.canvas-composer-send').click()
    assert calls[6]['size'] == '1748x2480'
    page.locator('#navMultiAngle').click()
    page.locator('#multiAngleFileInput').set_input_files({'name': 'reference.png', 'mimeType': 'image/png', 'buffer': png(360,640)})
    page.locator('#multiAngleModel').select_option(index=page.locator('#multiAngleModel').evaluate("s=>[...s.options].findIndex(o=>o.text.includes('seedream'))"))
    ratio = page.locator('#multiAngleAspect')
    ratio.select_option('9:16')
    ratio.select_option('edit')
    page.keyboard.press('Escape')
    expect(ratio).to_have_value('9:16')
    ratio.select_option('edit')
    dialog.locator('[data-paper=A4]').click()
    dialog.locator('.size-swap').click()
    apply.click()
    expect(ratio).to_have_value('custom')
    with page.expect_response('https://fixture.invalid/v1/images/generations'):
        page.locator('#btnMultiAngleGenerate').click()
    expect(page.locator('#btnMultiAngleGenerate')).to_be_enabled()
    assert calls[7]['size'] == '3508x2480' and calls[7]['images']
    for body in calls:
        assert not {'resolution','aspect_ratio','customSize','ppi','unit','sizeError'}.intersection(body)
    assert not errors, errors
    print(f'PASS: {len(calls)} mock requests, exact size, print PNG metadata, replay, adaptation, batch, incompatible models, canvas and angles.')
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
