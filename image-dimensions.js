// Physical sizes are client-side intent. Only the negotiated pixel pair is sent.
window.ImageDimensions = (() => {
  'use strict';
  const papers = { A5: [148, 210], A4: [210, 297], A3: [297, 420] };
  const display = size => size.replace('x', ' × ');
  const ratio = (w, h) => {
    let a = w, b = h;
    while (b) [a, b] = [b, a % b];
    return `${w / a}:${h / a}`;
  };

  function measure({ width, height, unit, ppi }) {
    const mm = unit === 'mm';
    if (![width, height].every(n => Number.isFinite(n) && n > 0)) return { error: '请填写大于 0 的宽度和高度。' };
    if (mm && (!Number.isInteger(ppi) || ppi < 1 || ppi > 1200)) return { error: '印刷精度请输入 1–1200 之间的整数。' };
    if (!mm && (unit !== 'px' || ![width, height].every(Number.isInteger))) return { error: '像素宽高必须是正整数。' };
    const [w, h] = [width, height].map(n => mm ? Math.round(n * ppi / 25.4) : n);
    if (Math.min(w, h) < 1 || Math.max(w, h) > 8192 || w * h > 33554432) {
      return { error: '本页支持单边 1–8192 像素，最多约 3355 万像素。请调整宽高或印刷精度。' };
    }
    const paper = mm && Object.keys(papers).find(name => {
      const [short, long] = papers[name];
      return Math.min(width, height) === short && Math.max(width, height) === long;
    });
    const orientation = w === h ? '方形' : w < h ? '竖版' : '横版';
    const name = paper || '自定义';
    return { w, h, paper, label: `${name} · ${orientation}`, target: `${w}x${h}`, aspectRatio: ratio(w, h) };
  }

  // Match the actual provider ID, not a local group key. Unknown gateways receive
  // the exact size; they may have additional limits that cannot be inferred here.
  function modelLimits(model) {
    if (/^gpt-image-2(?:\.[56]-(?:flare|sunburst))?(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) {
      return { min: 655360, max: 8294400, step: 16, edge: 3840, ratio: 3 };
    }
    const version = /(?:^|[^a-z])(?:seedream|seed[-_ ]?dream)[-_ ]?v?(4[-_. ]?[05]|5[-_. ]?0[-_ ]?(?:lite|pro|flash|260128)|5[-_. ]?5)(?![a-z0-9])/i.exec(model)?.[1].replace(/[-_. ]/g, '').toLowerCase();
    if (version) {
      // BytePlus ModelArk, image-generation-tutorial: explicit W×H, not tier names.
      const min = ['45', '50lite', '50260128'].includes(version) ? 3686400 : 921600;
      const max = { '50pro': 4624220, '50flash': 4624220, '55': 8294400 }[version] || 16777216;
      return { min, max, step: 1, edge: 16384, ratio: 16 };
    }
  }

  function plan(value, { model, metadata = {}, format, mode }) {
    const result = measure(value);
    if (result.error) return result;
    if (metadata.imageProtocol === 'gemini') return { ...result, error: 'Gemini 原生接口只支持预设比例，请切换模型或选用常规比例。' };
    if (['gif', 'pptx', 'svg'].includes(format)) return { ...result, error: '此格式不支持自定义尺寸，请改用自动或静态图片格式，或选择常规比例。' };
    const limits = modelLimits(metadata.providerModel || model);
    const { w, h, target } = result;
    if (!limits) return { ...result, size: target };
    const { min, max, step, edge, ratio } = limits;
    if (Math.max(w, h) > Math.min(w, h) * ratio) return { ...result, error: `当前模型的长短边比例不能超过 ${ratio}:1。` };
    const valid = (x, y) => x * y >= min && x * y <= max && Math.max(x, y) <= edge &&
      Math.max(x, y) <= Math.min(x, y) * ratio && !(x % step || y % step);
    if (valid(w, h)) return { ...result, size: target };
    // Only creation cards can export a fitted copy. Show the actual request and
    // require user agreement in the dialog before using a different raster.
    const scale = Math.min(edge / Math.max(w, h), Math.sqrt(max / (w * h)), Math.max(1, Math.sqrt(min / (w * h))));
    const nearest = n => Math.round(n * scale / step) * step;
    let best = Infinity, size;
    for (let x = nearest(w) - 2 * step; x <= nearest(w) + 2 * step; x += step) {
      for (let y = nearest(h) - 2 * step; y <= nearest(h) + 2 * step; y += step) {
        const diff = (x / w / scale - 1) ** 2 + (y / h / scale - 1) ** 2;
        if (valid(x, y) && diff < best) { size = `${x}x${y}`; best = diff; }
      }
    }
    if (!size || mode !== 'creation') return { ...result, error: `当前模型不支持此尺寸。${size ? `可改用 ${display(size)} 像素，或在创作页适配导出。` : '请调整宽高或印刷精度。'}` };
    if (value.size && size !== value.size) return { ...result, error: '模型尺寸限制已变化，请重新确认自定义尺寸。' };
    return { ...result, size, fitted: true };
  }

  function open(current, context, apply) {
    const dialog = document.getElementById('imageSizeDialog');
    if (dialog.open) return;
    const form = dialog.querySelector('form');
    const { width, height, unit, ppi } = form.elements;
    const preview = form.querySelector('.size-sheet');
    const confirm = form.querySelector('[type=submit]');
    const presets = form.querySelectorAll('[data-paper]');
    const read = () => ({ width: width.valueAsNumber, height: height.valueAsNumber, ppi: ppi.valueAsNumber, unit: unit.value });
    let previousUnit, millimeters;
    function render() {
      const mm = unit.value === 'mm';
      const item = plan(read(), context);
      previousUnit = unit.value;
      ppi.closest('label').hidden = !mm;
      width.inputMode = height.inputMode = mm ? 'decimal' : 'numeric';
      presets.forEach(btn => btn.setAttribute('aria-pressed', String(item.paper === btn.dataset.paper)));
      preview.hidden = !item.target;
      if (item.target) {
        preview.style.width = `${Math.min(1, item.w / item.h) * 100}%`;
        preview.style.height = `${Math.min(1, item.h / item.w) * 100}%`;
        preview.textContent = item.paper || '';
      }
      form.querySelector('.size-summary').textContent = item.target ? `${display(item.target)} px` : '—';
      form.querySelector('.size-detail').textContent = item.target ? `${item.label} · ${(item.w * item.h / 1e6).toFixed(2)} MP` : '输入宽高后预览';
      const status = form.querySelector('.size-status');
      status.classList.toggle('is-error', Boolean(item.error));
      status.textContent = item.error || (item.fitted
        ? `当前模型需按 ${display(item.size)} px 生成。完成后可另存为目标尺寸 PNG，等比缩放，必要时补白。放大不会增加细节。`
        : '按以上像素提交，实际出图尺寸以模型返回为准。');
      confirm.disabled = Boolean(item.error);
      confirm.textContent = item.fitted ? '同意适配并应用' : '应用尺寸';
      return item;
    }
    function fill(data) {
      width.value = data.width;
      height.value = data.height;
      unit.value = data.unit;
      ppi.value = data.ppi || 300;
      render();
    }
    fill(current || { width: 148, height: 210, unit: 'mm', ppi: 300 });
    for (const btn of presets) btn.onclick = () => {
      const [a, b] = papers[btn.dataset.paper];
      const landscape = width.valueAsNumber > height.valueAsNumber;
      fill({ width: landscape ? b : a, height: landscape ? a : b, unit: 'mm', ppi: ppi.valueAsNumber });
    };
    form.querySelector('.size-swap').onclick = () => {
      [width.value, height.value] = [height.value, width.value];
      render();
    };
    form.oninput = event => {
      if (event.target === unit && previousUnit !== unit.value) {
        const density = ppi.valueAsNumber > 0 && ppi.valueAsNumber <= 1200 && Number.isInteger(ppi.valueAsNumber) ? ppi.valueAsNumber : 300;
        ppi.value = density;
        if (unit.value === 'px') millimeters = new Map();
        for (const field of [width, height]) {
          if (!field.value) continue;
          const n = field.valueAsNumber;
          if (unit.value === 'px') {
            field.value = Math.round(n * density / 25.4);
            millimeters.set(field.valueAsNumber, n);
          } else {
            field.value = millimeters?.get(n) ?? Number((n * 25.4 / density).toFixed(3));
          }
        }
      }
      render();
    };
    form.onsubmit = event => {
      event.preventDefault();
      const item = render();
      if (item.error) return;
      dialog.close();
      apply({ ...read(), size: item.size });
    };
    form.querySelectorAll('[data-dismiss]').forEach(button => { button.onclick = () => dialog.close(); });
    dialog.onkeydown = event => event.stopPropagation();
    dialog.showModal();
  }

  // Canvas encoders may insert 96 ppi. Replace (or add) the PNG pHYs chunk
  // without re-encoding pixels again or retaining duplicate density metadata.
  async function withPrintDensity(blob, ppi) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const chunk = new Uint8Array(21);
    const fields = new DataView(chunk.buffer);
    fields.setUint32(0, 9);
    fields.setUint32(4, 0x70485973); // pHYs
    fields.setUint32(8, Math.round(ppi / 0.0254));
    fields.setUint32(12, fields.getUint32(8));
    chunk[16] = 1;
    let crc = -1;
    for (const byte of chunk.subarray(4, 17)) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    fields.setUint32(17, ~crc);
    const parts = [bytes.subarray(0, 8)];
    for (let offset = 8; offset < bytes.length;) {
      const type = view.getUint32(offset + 4);
      const end = offset + view.getUint32(offset) + 12;
      if (type !== 0x70485973) parts.push(bytes.subarray(offset, end));
      if (type === 0x49484452) parts.push(chunk); // after IHDR
      offset = end;
    }
    return new Blob(parts, { type: 'image/png' });
  }

  async function exportPng(image, value) {
    const { w, h, error } = measure(value);
    if (error) throw new Error(error);
    let source = image;
    if (new URL(image.src).origin !== location.origin && !image.src.startsWith('data:')) {
      source = new Image();
      source.crossOrigin = 'anonymous';
      source.src = image.src;
      await source.decode();
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const scale = Math.min(w / source.naturalWidth, h / source.naturalHeight);
    const width = Math.max(1, Math.round(source.naturalWidth * scale));
    const height = Math.max(1, Math.round(source.naturalHeight * scale));
    if (width < w || height < h) {
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, Math.floor((w - width) / 2), Math.floor((h - height) / 2), width, height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    canvas.width = canvas.height = 0;
    if (!blob) throw new Error('PNG 编码失败');
    return value.unit === 'mm' ? withPrintDensity(blob, value.ppi) : blob;
  }

  return Object.freeze({ measure, plan, open, exportPng });
})();
