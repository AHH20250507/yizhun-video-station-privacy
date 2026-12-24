import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const c = { window: {} };
vm.runInNewContext(fs.readFileSync(new URL('../image-dimensions.js', import.meta.url), 'utf8'), c);
const { measure, plan } = c.window.ImageDimensions;
const mm = (width, height, ppi = 300) => ({ unit: 'mm', width, height, ppi });
const px = (width, height) => ({ unit: 'px', width, height });
const seed = { mode: 'creation', model: 'api-model:main:alias', metadata: { providerModel: 'doubao-seedream-4-5-251128' } };

test('paper uses physical mm and density; rounding happens once per edge', () => {
  for (const [a, b, name, w, h] of [[148,210,'A5',1748,2480], [210,297,'A4',2480,3508], [297,420,'A3',3508,4961]]) {
    assert.equal(measure(mm(a,b)).paper, name);
    assert.equal(measure(mm(a,b)).target, `${w}x${h}`);
    assert.equal(measure(mm(b,a)).target, `${h}x${w}`);
    assert.equal(measure(mm(b,a)).label, `${name} · 横版`);
  }
  assert.equal(measure(mm(148,210,150)).target, '874x1240');
  assert.equal(measure(mm(25.4,50.8)).target, '300x600');
  assert.equal(measure(px(1080,1920)).aspectRatio, '9:16');
});

test('invalid inputs cannot create a size, including when restored from a canvas', () => {
  for (const input of [px(0,3), px(-5,100), px(NaN,20), px(1.5,1024), px(8193,2), px(6000,6000), mm(148,210,0), mm(148,210,1.2), mm(148,210,1201), mm(.001,1), {}]) {
    assert.ok(plan(input, seed).error);
    assert.equal(plan(input, seed).size, undefined);
  }
});

test('exact sizes use the actual group model; unknown gateways do not inherit another model’s limits', () => {
  for (const mode of ['creation','multi-angle','canvas']) {
    assert.equal(plan(mm(148,210), { ...seed, mode }).size, '1748x2480');
    assert.equal(plan(px(1620,2880), { ...seed, mode }).size, '1620x2880');
  }
  assert.equal(plan(px(800,1200), { model: 'generic' }).size, '800x1200');
  assert.equal(plan(px(800,1200), { model: 'seedream-4.0' }).size, '800x1200');
  assert.ok(plan(px(800,1200), { model: 'SEEDREAM-5-0-lite', mode:'creation' }).fitted);
  assert.ok(plan(px(800,1200), { model: 'seed-dream-v4.5', mode:'creation' }).fitted);
  assert.ok(plan(px(50,3000), seed).error);
  assert.ok(plan(px(800,1200), { model: 'seedream-5-0-260128', mode:'creation' }).fitted);
  for (const model of ['dola-seedream-5-0-pro-260628', 'seedream-5.0-flash', 'dola-seedream-5-5']) {
    assert.equal(plan(mm(148,210), { model, mode: 'creation' }).size, '1748x2480');
    assert.ok(plan(mm(210,297), { model, mode: 'creation' }).fitted);
  }
});

test('constrained creation requires explicit fitting, other modes never silently resize', () => {
  for (const input of [px(1080,1920), mm(297,420), px(1024,1024), px(8192,4096)]) {
    const chosen = plan(input, seed);
    assert.ok(chosen.fitted);
    assert.notEqual(chosen.target, chosen.size);
    const [w,h] = chosen.size.split('x').map(Number);
    assert.ok(w*h >= 3686400 && w*h <= 16777216);
    assert.ok(Math.abs(w*chosen.h/(h*chosen.w)-1) < 0.005);
    assert.ok(plan({ ...input, size: chosen.target }, seed).error);
    assert.equal(plan({ ...input, size: chosen.size }, seed).size, chosen.size);
    for (const mode of ['canvas','multi-angle']) assert.ok(plan(input, { ...seed, mode }).error);
  }
  const aligned = plan(mm(148,210), { model: 'gpt-image-2', mode: 'creation' });
  assert.equal(aligned.size, '1744x2480');
  assert.equal(aligned.target, '1748x2480');
  assert.equal(plan(mm(148,210), { model: 'gpt-image-2.6-sunburst', mode: 'creation' }).size, aligned.size);
});

test('incompatible image protocol, animation and editable formats are blocked', () => {
  assert.ok(plan(mm(148,210), { ...seed, metadata: { imageProtocol:'gemini' } }).error);
  for (const format of ['gif','svg','pptx']) assert.ok(plan(mm(148,210), { ...seed, format }).error);
  for (const format of ['png','webp','jpeg']) assert.equal(plan(mm(148,210), { ...seed, format }).size, '1748x2480');
});
