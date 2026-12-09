/*
 * EditableArtwork: data-only editable scene serializers. No raw SVG input.
 * normalize(object | JSON | one markdown JSON fence) -> independent plain scene.
 * toSvg(doc, slideIndex=0) -> standalone editable SVG string.
 * toPptx(doc) -> Promise<Blob>; browser must load local pptxgen.bundle.js first.
 * Units: pixels. Defaults: background=white; text='', fontSize=32, fontFamily=Arial,
 * bold=false, align=left, fill=black(text)/#E5E7EB(shapes)/none(line), stroke=none,
 * strokeWidth=1, opacity=1, rotation=0. Shape text is unused; use a text element.
 * Colors: #RGB/#RRGGBB, common named colors, none/transparent (not background).
 * Bounds: 1..8192 canvas, 1..20 slides, <=500 elements/slide and <=2000 total,
 * <=10000 chars/text and <=100000 total, <=1MiB JSON UTF-8 including defaults.
 * Coordinates [-canvas,2*canvas], sizes >0 and <=2*canvas (lines allow zero),
 * fontSize 1..512px, strokeWidth 0..100px, opacity 0..1, rotation -360..360deg.
 * Text preserves explicit newlines; no implicit wrapping or font embedding.
 * No arbitrary properties, images, links, executable code, getters, or toJSON.
 * PPTX uses 96px/in; canvases over 1920px scale uniformly to a 20in longest side.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.EditableArtwork = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const MAX_JSON = 1048576;
  const TYPES = new Set(['text', 'rect', 'ellipse', 'line', 'triangle', 'roundRect']);
  const ELEMENT_KEYS = ['type', 'x', 'y', 'width', 'height', 'text', 'fontSize', 'fontFamily', 'bold', 'align', 'fill', 'stroke', 'strokeWidth', 'opacity', 'rotation'];
  const COLORS = Object.freeze({ white: '#FFFFFF', black: '#000000', red: '#FF0000', green: '#008000', blue: '#0000FF', yellow: '#FFFF00', gray: '#808080', grey: '#808080', orange: '#FFA500', purple: '#800080', pink: '#FFC0CB', navy: '#000080', teal: '#008080', cyan: '#00FFFF', magenta: '#FF00FF', silver: '#C0C0C0', maroon: '#800000', lime: '#00FF00', olive: '#808000' });
  function fail(message) { throw new TypeError('Invalid editable artwork: ' + message); }
  function number(value, min, max, label) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(label + ' out of range');
    return Object.is(value, -0) ? 0 : value;
  }
  function color(value, transparent = true) {
    if (typeof value !== 'string') fail('color must be a string');
    value = value.trim().toLowerCase();
    if (transparent && (value === 'none' || value === 'transparent')) return 'none';
    if (Object.hasOwn(COLORS, value)) return COLORS[value];
    if (/^#[0-9a-f]{3}$/.test(value)) value = '#' + [...value.slice(1)].map(c => c + c).join('');
    if (!/^#[0-9a-f]{6}$/.test(value)) fail('unsupported color');
    return value.toUpperCase();
  }
  // Inspect descriptors first: never invoke getters or toJSON on object input.
  function plain(value, keys, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(label + ' must be a plain object');
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) fail(label + ' must be a plain object');
    const names = Reflect.ownKeys(value);
    if (names.length > keys.length) fail(label + ' has unsupported properties');
    for (const key of names) {
      if (!keys.includes(key)) fail(label + ' has unsupported property');
      const prop = Object.getOwnPropertyDescriptor(value, key);
      if (!prop || !Object.hasOwn(prop, 'value') || !prop.enumerable) fail(label + ' accessors are forbidden');
    }
    return value;
  }
  function array(value, max, label, min = 0) {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length < min || value.length > max) fail(label + ' count or prototype out of range');
    if (Reflect.ownKeys(value).length !== value.length + 1) fail(label + ' must be dense plain data');
    for (let i = 0; i < value.length; i++) {
      const p = Object.getOwnPropertyDescriptor(value, String(i));
      if (!p || !Object.hasOwn(p, 'value')) fail(label + ' accessors are forbidden');
    }
    return value;
  }
  function text(value, max, label) {
    if (typeof value !== 'string' || value.length > max) fail(label + ' too long or not a string');
    for (const char of value) {
      const c = char.codePointAt(0);
      if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || (c >= 0xD800 && c <= 0xDFFF) || c === 0xFFFE || c === 0xFFFF) fail(label + ' contains invalid XML characters');
    }
    return value;
  }
  function normalize(input) {
    if (typeof input === 'string') {
      if (input.length > MAX_JSON || new TextEncoder().encode(input).length > MAX_JSON) fail('JSON too large');
      input = input.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1');
      input = JSON.parse(input);
    }
    const source = plain(input, ['width', 'height', 'slides'], 'document');
    const width = number(source.width, 1, 8192, 'width');
    const height = number(source.height, 1, 8192, 'height');
    let count = 0, chars = 0;
    const slides = array(source.slides, 20, 'slides', 1).map(sourceSlide => {
      plain(sourceSlide, ['background', 'elements'], 'slide');
      const background = color(sourceSlide.background === undefined ? '#FFFFFF' : sourceSlide.background, false);
      const elements = array(sourceSlide.elements, 500, 'elements').map(sourceElement => {
        if (++count > 2000) fail('too many total elements');
        const e = plain(sourceElement, ELEMENT_KEYS, 'element');
        if (!TYPES.has(e.type)) fail('unsupported element type');
        const line = e.type === 'line';
        const item = {
          type: e.type,
          x: number(e.x, -width, 2 * width, 'x'),
          y: number(e.y, -height, 2 * height, 'y'),
          width: number(e.width, line ? 0 : Number.MIN_VALUE, 2 * width, 'element width'),
          height: number(e.height, line ? 0 : Number.MIN_VALUE, 2 * height, 'element height'),
          text: text(e.text === undefined ? '' : e.text, 10000, 'text'),
          fontSize: number(e.fontSize === undefined ? 32 : e.fontSize, 1, 512, 'fontSize'),
          fontFamily: text(e.fontFamily === undefined ? 'Arial' : e.fontFamily, 64, 'fontFamily'),
          bold: e.bold === undefined ? false : e.bold,
          align: e.align === undefined ? 'left' : e.align,
          fill: color(e.fill === undefined ? (e.type === 'text' ? '#000000' : line ? 'none' : '#E5E7EB') : e.fill),
          stroke: color(e.stroke === undefined ? 'none' : e.stroke),
          strokeWidth: number(e.strokeWidth === undefined ? 1 : e.strokeWidth, 0, 100, 'strokeWidth'),
          opacity: number(e.opacity === undefined ? 1 : e.opacity, 0, 1, 'opacity'),
          rotation: number(e.rotation === undefined ? 0 : e.rotation, -360, 360, 'rotation'),
        };
        if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,63}$/u.test(item.fontFamily)) fail('unsupported fontFamily');
        if (typeof item.bold !== 'boolean') fail('bold must be boolean');
        if (!['left', 'center', 'right'].includes(item.align)) fail('unsupported alignment');
        chars += item.text.length;
        if (chars > 100000) fail('too much total text');
        return item;
      });
      return { background, elements };
    });
    const doc = { width, height, slides };
    if (new TextEncoder().encode(JSON.stringify(doc)).length > MAX_JSON) fail('JSON too large');
    return doc;
  }
  function escapeXml(value) {
    return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
  }
  function toSvg(input, slideIndex = 0) {
    const doc = normalize(input);
    if (!Number.isInteger(slideIndex) || slideIndex < 0 || slideIndex >= doc.slides.length) fail('slideIndex out of range');
    const slide = doc.slides[slideIndex];
    const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${doc.width}" height="${doc.height}" viewBox="0 0 ${doc.width} ${doc.height}">`, `<rect x="0" y="0" width="${doc.width}" height="${doc.height}" fill="${slide.background}"/>`];
    for (const e of slide.elements) {
      const cx = e.x + e.width / 2, cy = e.y + e.height / 2;
      const style = `fill="${e.fill}" stroke="${e.stroke}" stroke-width="${e.strokeWidth}" opacity="${e.opacity}" transform="rotate(${e.rotation} ${cx} ${cy})"`;
      const box = `x="${e.x}" y="${e.y}" width="${e.width}" height="${e.height}"`;
      switch (e.type) {
        case 'rect': parts.push(`<rect ${box} ${style}/>`); break;
        case 'roundRect': parts.push(`<rect ${box} rx="${Math.min(e.width, e.height) / 6}" ${style}/>`); break;
        case 'ellipse': parts.push(`<ellipse cx="${cx}" cy="${cy}" rx="${e.width / 2}" ry="${e.height / 2}" ${style}/>`); break;
        case 'line': parts.push(`<line x1="${e.x}" y1="${e.y}" x2="${e.x + e.width}" y2="${e.y + e.height}" ${style}/>`); break;
        case 'triangle': parts.push(`<polygon points="${cx},${e.y} ${e.x + e.width},${e.y + e.height} ${e.x},${e.y + e.height}" ${style}/>`); break;
        case 'text': {
          const anchor = { left: 'start', center: 'middle', right: 'end' }[e.align];
          const x = e.align === 'left' ? e.x : e.align === 'center' ? cx : e.x + e.width;
          const lines = e.text.replace(/\r\n?/g, '\n').split('\n').map((line, i) => `<tspan x="${x}" y="${e.y + e.fontSize + i * e.fontSize * 1.2}">${escapeXml(line)}</tspan>`).join('');
          parts.push(`<text ${style} font-family="${escapeXml(e.fontFamily)}" font-size="${e.fontSize}" font-weight="${e.bold ? 700 : 400}" text-anchor="${anchor}" xml:space="preserve">${lines}</text>`);
          break;
        }
      }
    }
    parts.push('</svg>');
    return parts.join('\n');
  }
  return Object.freeze({ normalize, toSvg, toPptx });
  async function toPptx(input) {
    const doc = normalize(input);
    const Pptx = typeof window !== 'undefined' ? window.PptxGenJS : globalThis.PptxGenJS;
    if (typeof Pptx !== 'function') throw new Error('PptxGenJS unavailable: load assets/vendor/pptxgen.bundle.js first');
    const pptx = new Pptx();
    // 96px/in unless the longest side would exceed 20in. Same scale for both axes.
    const pixelsPerInch = Math.max(96, Math.max(doc.width, doc.height) / 20);
    const inches = value => value / pixelsPerInch;
    const points = value => inches(value) * 72;
    // Explicit transparent solids avoid inherited theme paints. PptxGenJS omits
    // type:'none' paints entirely and replaces zero line widths with 1pt.
    const paint = (value, opacity) => value === 'none'
      ? { type: 'solid', color: '000000', transparency: 100 }
      : { type: 'solid', color: value.slice(1), transparency: (1 - opacity) * 100 };
    pptx.defineLayout({ name: 'EDITABLE_SCENE', width: inches(doc.width), height: inches(doc.height) });
    pptx.layout = 'EDITABLE_SCENE';
    pptx.author = 'Editable Artwork';
    pptx.subject = 'Editable scene text and native shapes';
    pptx.title = 'Editable Artwork';
    pptx.company = '';
    pptx.lang = 'zh-CN';
    for (const source of doc.slides) {
      const slide = pptx.addSlide();
      slide.background = { color: source.background.slice(1) };
      for (const e of source.elements) {
        const options = {
          x: inches(e.x), y: inches(e.y), w: inches(e.width), h: inches(e.height),
          rotate: ((e.rotation % 360) + 360) % 360,
          line: { ...paint(e.strokeWidth === 0 ? 'none' : e.stroke, e.opacity), width: points(e.strokeWidth), beginArrowType: 'none', endArrowType: 'none' },
          fill: paint(e.fill, e.opacity),
        };
        if (e.type === 'text') {
          slide.addText(e.text.replace(/\r\n?/g, '\n'), {
            ...options,
            fill: paint('none', 0),
            color: e.fill === 'none' ? '000000' : e.fill.slice(1),
            transparency: e.fill === 'none' ? 100 : (1 - e.opacity) * 100,
            fontSize: points(e.fontSize), fontFace: e.fontFamily, bold: e.bold,
            align: e.align, valign: 'top', margin: 0, breakLine: false,
            fit: 'none', wrap: false, paraSpaceAfter: 0, paraSpaceBefore: 0,
            lineSpacingMultiple: 1.2,
          });
        } else {
          slide.addShape(pptx.ShapeType[e.type], options);
        }
      }
    }
    const data = await pptx.write({ outputType: 'arraybuffer', compression: true });
    return new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
  }
});
