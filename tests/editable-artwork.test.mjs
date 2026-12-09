import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const modulePath = new URL('../editable-artwork.js', import.meta.url);
let artwork;
const scene = (elements = []) => ({ width: 1600, height: 900, slides: [{ background: '#fff', elements }] });
test('module exists and normalizes fenced JSON to independent plain scene', () => {
  assert.ok(existsSync(modulePath), 'editable-artwork.js must exist');
  artwork = require(modulePath.pathname.replace(/^\/(?=[A-Za-z]:)/, ''));
  const input = scene([{ type: 'rect', x: 10, y: 20, width: 30, height: 40 }]);
  const doc = artwork.normalize('```json\n' + JSON.stringify(input) + '\n```');
  assert.equal(doc.slides[0].background, '#FFFFFF');
  assert.equal(doc.slides[0].elements[0].type, 'rect');
  doc.slides[0].elements[0].x = 99;
  assert.equal(input.slides[0].elements[0].x, 10);
  assert.equal(Object.getPrototypeOf(doc), Object.prototype);
});

test('rejects executable, unsupported, malformed and unbounded scene data', () => {
  artwork = require(modulePath.pathname.replace(/^\/(?=[A-Za-z]:)/, ''));
  const box = { type: 'rect', x: 0, y: 0, width: 100, height: 100 };
  for (const changes of [
    { type: 'image', src: 'https://evil.test/a' }, { type: 'script' },
    { onclick: 'alert(1)' }, { fill: 'url(https://evil.test)' },
    { fill: '#fff\" onload=\"x' }, { fontFamily: 'url(evil)' },
    { x: Infinity }, { y: NaN }, { width: -1 }, { height: 0 },
    { x: 100000 }, { width: 99999 }, { fontSize: 513 }, { fontSize: '24' },
    { opacity: 2 }, { strokeWidth: -1 }, { rotation: 999 }, { bold: 'yes' },
    { align: 'unsafe' }, { text: 'a'.repeat(10001) }, { text: 'bad\u0000xml' },
  ]) assert.throws(() => artwork.normalize(scene([{ ...box, ...changes }])), undefined, JSON.stringify(changes).slice(0, 120));
  for (const input of [null, [], {}, { ...scene(), width: 0 }, { ...scene(), width: 8193 },
    { ...scene(), height: '900' }, { ...scene(), slides: [] },
    { ...scene(), slides: Array.from({length: 21}, () => ({ elements: [] })) },
    scene(Array.from({length: 501}, () => box)),
    { ...scene(), slides: Array.from({length: 5}, () => ({ elements: Array.from({length: 500}, () => box) })) },
    scene(Array.from({length: 11}, () => ({ ...box, type: 'text', text: 'a'.repeat(10000) }))),
    '{"width":1600,"height":900,"slides":[],"__proto__":{}}',
    'x'.repeat(1048577), '```js\nalert(1)\n```', 'prefix ' + JSON.stringify(scene()),
    { ...scene(), run: () => 1 }, { ...scene(), toJSON() { return scene(); } },
  ]) assert.throws(() => artwork.normalize(input));
  let touched = false;
  const getter = { ...scene() };
  Object.defineProperty(getter, 'evil', { enumerable: true, get() { touched = true; return 1; } });
  assert.throws(() => artwork.normalize(getter));
  assert.equal(touched, false, 'must not invoke getters');
  const circular = scene(); circular.slides[0].elements.push(circular);
  assert.throws(() => artwork.normalize(circular));
});

test('rejects custom array prototypes without invoking their methods', () => {
  let invoked = false;
  class HostileArray extends Array { map() { invoked = true; return []; } }
  const doc = scene(); doc.slides = new HostileArray({ elements: [] });
  assert.throws(() => artwork.normalize(doc));
  assert.equal(invoked, false);
  const entries = []; Object.defineProperty(entries, '0', { get() { invoked = true; return {}; }, enumerable: true });
  assert.throws(() => artwork.normalize(scene(entries)));
  assert.equal(invoked, false);
});

test('canonicalizes optional styles, keeps text inert, permits non-negative lines', () => {
  const doc = artwork.normalize(scene([
    { type: 'text', x: 0, y: 0, width: 500, height: 80, text: '<script>alert(1)</script>', fill: 'black', fontFamily: 'Microsoft YaHei', bold: true },
    { type: 'line', x: 20, y: 20, width: 0, height: 50, fill: 'none', stroke: '#abc' },
  ]));
  assert.equal(doc.slides[0].elements[0].text, '<script>alert(1)</script>');
  assert.equal(doc.slides[0].elements[0].fill, '#000000');
  assert.equal(doc.slides[0].elements[1].stroke, '#AABBCC');
  assert.equal(doc.slides[0].elements[1].width, 0);
  assert.throws(() => artwork.normalize(scene([{ type: 'line', x: 0, y: 0, width: -1, height: 3 }])));
  assert.equal(artwork.normalize(scene([{ type: 'text', x: 0, y: 0, width: 10, height: 20, text: '你好 😀' }])).slides[0].elements[0].fontFamily, 'Arial');
});

test('serializes all primitive SVG types and escapes text with no executable markup', () => {
  const elements = ['rect', 'roundRect', 'ellipse', 'line', 'triangle', 'text'].map((type, i) => ({
    type, x: 10 + i * 100, y: 20, width: 90, height: 100, fill: '#abc', stroke: '#123456',
    strokeWidth: 2, opacity: 0.5, rotation: 30,
    ...(type === 'text' ? { text: '<script>&"\'你好\nsecond line', bold: true, align: 'center' } : {}),
  }));
  const svg = artwork.toSvg(scene(elements));
  assert.match(svg, /^<svg[^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(svg, /viewBox="0 0 1600 900"/);
  for (const tag of ['rect', 'ellipse', 'line', 'polygon', 'text', 'tspan']) assert.match(svg, new RegExp('<' + tag + '[ >]'));
  assert.match(svg, /rx="/);
  assert.match(svg, /&lt;script&gt;&amp;&quot;&apos;你好/);
  assert.match(svg, /second line/);
  assert.match(svg, /text-anchor="middle"/);
  assert.match(svg, /font-weight="700"/);
  assert.match(svg, /rotate\(30 /);
  assert.doesNotMatch(svg, /<(?:script|image|foreignObject|style|use)\b|(?:href|onload|onclick)=/i);
  assert.equal(svg, artwork.toSvg(artwork.normalize(scene(elements))));
  for (const index of [-1, 1, 0.5, NaN, '0']) assert.throws(() => artwork.toSvg(scene(), index));
  assert.throws(() => artwork.toSvg(scene([{ type: 'image' }])));
  const doc = scene(); doc.slides.push({ background: '#123', elements: [] });
  assert.match(artwork.toSvg(doc, 1), /fill="#112233"/);
});

function browserApi(withVendor = true) {
  const sandbox = { Blob, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, setTimeout, clearTimeout, console };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  if (withVendor) vm.runInContext(readFileSync(new URL('../assets/vendor/pptxgen.bundle.js', import.meta.url), 'utf8'), context);
  vm.runInContext(readFileSync(modulePath, 'utf8'), context);
  return sandbox.EditableArtwork;
}

// Read real ZIP central-directory entries without installing any test dependencies.
function unzip(bytes) {
  const zip = Buffer.from(bytes), files = new Map();
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'PPTX must have ZIP end directory');
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(offset), 0x02014b50);
    const method = zip.readUInt16LE(offset + 10), size = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28), extraLength = zip.readUInt16LE(offset + 30), commentLength = zip.readUInt16LE(offset + 32);
    const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString();
    const local = zip.readUInt32LE(offset + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const compressed = zip.subarray(start, start + size);
    assert.ok(method === 0 || method === 8);
    files.set(name, method === 8 ? inflateRawSync(compressed) : compressed);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

test('exports real PPTX ZIP with native editable text and every supported shape offline', async () => {
  const api = browserApi();
  const elements = ['rect', 'roundRect', 'ellipse', 'line', 'triangle', 'text'].map((type, i) => ({
    type, x: 30 + 200 * i, y: 100, width: type === 'line' ? 0 : 150, height: 150,
    fill: '#abcdef', stroke: '#123456', opacity: 0.5, rotation: -30,
    ...(type === 'text' ? { text: 'Edit me 你好 <script>&\nsecond', fontSize: 48, fontFamily: 'Arial', bold: true, align: 'center' } : {}),
  }));
  const input = scene(elements);
  input.slides.push({ background: '#123', elements: [{ type: 'text', text: 'Slide two', x: 20, y: 20, width: 500, height: 100 }] });
  const original = JSON.stringify(input);
  const blob = await api.toPptx(original);
  assert.ok(blob instanceof Blob);
  assert.equal(blob.type, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  assert.equal(JSON.stringify(input), original);
  const files = unzip(await blob.arrayBuffer());
  const xml = files.get('ppt/slides/slide1.xml').toString();
  assert.equal((xml.match(/<p:sp>/g) || []).length, 6, 'each scene element is a native shape');
  for (const type of ['rect', 'roundRect', 'ellipse', 'line', 'triangle']) assert.match(xml, new RegExp('prst="' + type + '"'));
  assert.match(xml, /<a:t>Edit me 你好 &lt;script&gt;&amp;<\/a:t>/);
  assert.match(xml, /<a:t>second<\/a:t>/);
  assert.match(xml, /<a:alpha val="50000"/);
  assert.match(xml, /sz="3600"/); // 48px * 72/96 = 36pt.
  assert.match(xml, /rot="19800000"/); // -30deg -> 330deg.
  assert.match(files.get('ppt/slides/slide2.xml').toString(), /Slide two/);
  assert.match(files.get('ppt/slides/slide2.xml').toString(), /112233/);
  const presentation = files.get('ppt/presentation.xml').toString();
  const [, cx, cy] = presentation.match(/<p:sldSz cx="(\d+)" cy="(\d+)"/);
  assert.equal(Number(cx) / Number(cy), 1600 / 900);
  assert.equal([...files.keys()].some(name => name.startsWith('ppt/media/') && !name.endsWith('/')), false, 'no raster or SVG picture payload');
  for (const [name, bytes] of files) if (name.endsWith('.rels')) assert.doesNotMatch(bytes.toString(), /TargetMode="External"/);
});

test('canvas scaling preserves portrait aspect, transparency, no-fill, and immutable native output', async () => {
  const api = browserApi();
  for (const [width, height] of [[900, 1600], [4096, 8192]]) {
    const doc = { width, height, slides: [{ elements: [
      { type: 'rect', x: 20, y: 30, width: 100, height: 100, fill: 'none', stroke: 'none' },
      { type: 'text', x: 50, y: 50, width: 300, height: 80, text: 'Hidden text', fill: 'none', opacity: 0 },
      { type: 'line', x: 100, y: 100, width: 500, height: 0, stroke: '#000', strokeWidth: 0 },
    ] }] };
    const frozen = JSON.stringify(doc);
    const zip = unzip(await (await api.toPptx(frozen)).arrayBuffer());
    const xml = zip.get('ppt/slides/slide1.xml').toString();
    const shapes = xml.match(/<p:sp>[\s\S]*?<\/p:sp>/g);
    assert.equal(shapes.length, 3);
    for (const shape of shapes) assert.match(shape, /<a:alpha val="0"/, 'none and zero stroke must remain invisible');
    assert.match(xml, /<a:alpha val="0"/);
    assert.doesNotMatch(xml, /<p:pic>|<a:blip/);
    const [, cx, cy] = zip.get('ppt/presentation.xml').toString().match(/<p:sldSz cx="(\d+)" cy="(\d+)"/);
    assert.equal(Number(cx) / Number(cy), width / height);
    assert.ok(Math.max(Number(cx), Number(cy)) <= 20 * 914400);
    assert.equal(JSON.stringify(doc), frozen);
  }
  const normalized = artwork.normalize(scene());
  normalized.slides[0].elements.push({ type: 'image', src: 'https://evil.test' });
  assert.throws(() => artwork.toSvg(normalized));
  await assert.rejects(() => api.toPptx(JSON.stringify(normalized)));
});

test('missing local PPTX dependency fails clearly and invalid data never exports', async () => {
  const api = browserApi(false);
  await assert.rejects(() => api.toPptx(JSON.stringify(scene())), /PptxGenJS|pptxgen/i);
  await assert.rejects(() => api.toPptx('{"width":0}'), /Invalid editable artwork/);
});
