/*
 * Standalone browser data/API layer.
 * Privacy mode keeps only the user's provider configuration in localStorage.
 * Tasks, sessions, uploads and generated media remain in memory and disappear
 * when the page is refreshed or closed.
 */
(() => {
  'use strict';

  window.STANDALONE_MODE = true;
  window.PRIVACY_EPHEMERAL_MODE = true;

  const CONFIG_KEY = 'vkb_standalone_provider_config_v2';
  const LEGACY_CONFIG_KEY = 'vkb_standalone_provider_config_v1';
  const ALLOWED_LOCAL_STORAGE_KEYS = new Set([CONFIG_KEY, 'vkb_local_conversations_v1']);
  const volatileLocalStorage = new Map();
  const storagePrototype = Object.getPrototypeOf(window.localStorage);
  const storageGetItem = storagePrototype.getItem;
  const storageSetItem = storagePrototype.setItem;
  const storageRemoveItem = storagePrototype.removeItem;
  const storageClear = storagePrototype.clear;
  const legacyProviderConfigRaw = storageGetItem.call(window.localStorage, LEGACY_CONFIG_KEY);
  const LEGACY_APP_STORAGE_KEYS = [
    LEGACY_CONFIG_KEY,
    'api_apiKey', 'api_llmKey', 'api_imageApiKey', 'api_baseUrl', 'api_llmBaseUrl', 'api_imageBaseUrl',
    'api_model', 'api_duration', 'api_llmModelName', 'api_imageModel', 'api_imageModels',
    'api_task_history', 'api_latest_status', 'vkb_script_history', 'vkb_current_script',
    'vkb_canvas_state', 'vkb_canvas_library', 'video_prompt_kb_long_script_state',
    'vkb_active_session_id', 'vkb_sessions_migrated_v1', 'vkb_creation_history_view',
    'vkb_lens_prompts', 'vkb_assets', 'vkb_prompt_templates', 'vkb_uploaded_resources',
    'vkb_multi_angle_results', 'vkb_multi_angle_cleared_at', 'vkb_admin_model_mode',
    'chat_generation_mode', 'chat_image_aspect', 'chat_image_count', 'sidebar_collapsed',
    'vkb_backend_url', 'vkb_access_token', 'vkb_auth_user', 'vkb_logged_user'
  ];

  LEGACY_APP_STORAGE_KEYS.forEach(key => storageRemoveItem.call(window.localStorage, key));

  storagePrototype.getItem = function privacyGetItem(key) {
    if (this !== window.localStorage) return storageGetItem.call(this, key);
    const normalizedKey = String(key);
    return ALLOWED_LOCAL_STORAGE_KEYS.has(normalizedKey)
      ? storageGetItem.call(this, normalizedKey)
      : (volatileLocalStorage.has(normalizedKey) ? volatileLocalStorage.get(normalizedKey) : null);
  };
  storagePrototype.setItem = function privacySetItem(key, value) {
    if (this !== window.localStorage) return storageSetItem.call(this, key, value);
    const normalizedKey = String(key);
    const normalizedValue = String(value);
    if (ALLOWED_LOCAL_STORAGE_KEYS.has(normalizedKey)) storageSetItem.call(this, normalizedKey, normalizedValue);
    else volatileLocalStorage.set(normalizedKey, normalizedValue);
  };
  storagePrototype.removeItem = function privacyRemoveItem(key) {
    if (this !== window.localStorage) return storageRemoveItem.call(this, key);
    const normalizedKey = String(key);
    if (ALLOWED_LOCAL_STORAGE_KEYS.has(normalizedKey)) storageRemoveItem.call(this, normalizedKey);
    volatileLocalStorage.delete(normalizedKey);
  };
  storagePrototype.clear = function privacyClear() {
    if (this !== window.localStorage) return storageClear.call(this);
    storageClear.call(this);
    volatileLocalStorage.clear();
  };

  const DB_NAME = 'vkbStandaloneData';
  const DB_VERSION = 1;
  const volatileStores = new Map(['tasks', 'media', 'prompts', 'assets'].map(name => [name, new Map()]));
  const terminal = new Set(['completed', 'failed', 'refunded', 'canceled']);
  const liveTasks = new Map();
  const liveMedia = new Map();
  const regenerationSnapshots = new Map();
  const referencePreviewUrls = new Map();
  const DEFAULT_IMAGE_MODELS = [
    'gpt-image-2',
    'gpt-image-2.5-flare',
    'gpt-image-2.5-sunburst',
    'nano-banana-2'
  ];

  const DEFAULTS = {
    video: { baseUrl: '', apiKey: '', model: 'sora-v3-2.5-720p-per-second', models: ['sora-v3-2.5-720p-per-second'], profiles: [], createPath: '/v1/videos', pollPath: '/v1/videos/{id}', uploadPath: '/v1/media/uploads' },
    image: { baseUrl: '', apiKey: '', model: DEFAULT_IMAGE_MODELS[0], models: DEFAULT_IMAGE_MODELS, profiles: [], createPath: '/v1/images/generations', pollPath: '/v1/image/generations/{id}', uploadPath: '/v1/media/uploads' },
    llm: { baseUrl: '', apiKey: '', model: 'gpt-5.6-sol', models: ['gpt-5.6-sol'], profiles: [], createPath: '/v1/chat/completions' }
  };
  const PROVIDER_LABELS = { image: '图片', llm: '语言', video: '视频' };

  const localUser = { id: 'local-user', username: '本地模式', role: 'admin', isActive: true };
  const localWallet = { balance: 0, reserved: 0, available: 0 };

  function deleteLegacyDatabase(name) {
    return new Promise(resolve => {
      if (!window.indexedDB) return resolve({ name, status: 'unsupported' });
      let settled = false;
      const finish = status => {
        if (settled) return;
        settled = true;
        resolve({ name, status });
      };
      try {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => finish('deleted');
        request.onerror = () => finish('error');
        request.onblocked = () => window.setTimeout(() => finish('blocked'), 1500);
      } catch {
        finish('error');
      }
    });
  }

  const serviceWorkerCleanup = 'serviceWorker' in navigator
    ? navigator.serviceWorker.getRegistrations()
      .then(registrations => Promise.all(registrations.map(registration => registration.unregister())))
      .then(results => ({ name: 'serviceWorker', status: results.every(Boolean) ? 'deleted' : 'error' }))
      .catch(() => ({ name: 'serviceWorker', status: 'error' }))
    : Promise.resolve({ name: 'serviceWorker', status: 'unsupported' });
  const cacheCleanup = 'caches' in window
    ? caches.keys()
      .then(keys => Promise.all(keys.map(key => caches.delete(key))))
      .then(results => ({ name: 'cacheStorage', status: results.every(Boolean) ? 'deleted' : 'error' }))
      .catch(() => ({ name: 'cacheStorage', status: 'error' }))
    : Promise.resolve({ name: 'cacheStorage', status: 'unsupported' });

  window.privacyReady = Promise.all([
    serviceWorkerCleanup,
    cacheCleanup,
    ...['vkbStandaloneData', 'videoPromptKbSessions', 'videoPromptKbImageResults'].map(deleteLegacyDatabase)
  ]).then(results => {
    const failures = results.filter(result => result && ['error', 'blocked'].includes(result.status));
    if (failures.length) throw new Error(`旧浏览器数据清理未完成：${failures.map(item => `${item.name} ${item.status}`).join('、')}`);
    return results;
  });

  function clone(value) {
    if (value === undefined) return undefined;
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
  }

  function uid(prefix = '') {
    const id = typeof crypto?.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-4${Math.random().toString(16).slice(2, 5)}-a${Math.random().toString(16).slice(2, 5)}-${Math.random().toString(16).slice(2, 14)}`;
    return prefix ? `${prefix}${id}` : id;
  }

  function nowIso() { return new Date().toISOString(); }

  function uniqueModels(values, fallback = []) {
    const source = Array.isArray(values) ? values : String(values || '').split(/[\n,，]/);
    const models = [...new Set(source.map(value => String(value || '').trim()).filter(Boolean))];
    return models.length ? models : [...fallback];
  }

  function readEmbeddedConfig() {
    return {};
  }

  function normalizeResolutionValues(values) {
    const source = Array.isArray(values) ? values : (values == null ? [] : [values]);
    return [...new Set(source.flatMap(value => {
      if (typeof value === 'string' || typeof value === 'number') return String(value).split(/[,，]/);
      if (value && typeof value === 'object') {
        const dimensions = Number.isInteger(value.width) && Number.isInteger(value.height) && value.width > 0 && value.height > 0 ? `${value.width}x${value.height}` : '';
        return [value.value, value.id, value.name, value.label, dimensions].filter(Boolean);
      }
      return [];
    }).map(value => String(value || '').trim()).filter(value => value && value.length <= 64))];
  }

  function extractDiscoveredModelMetadata(item) {
    if (!item || typeof item !== 'object') return { resolutions: [] };
    const schemas = [item.input_schema, item.inputSchema, item.schema, item.parameters, item.metadata?.input_schema, item.capabilities?.input_schema];
    const enumValues = key => schemas.flatMap(schema => normalizeResolutionValues(schema?.properties?.[key]?.enum));
    const resolutions = normalizeResolutionValues([
      ...enumValues('resolution'),
      ...(normalizeResolutionValues(item.resolutions)),
      ...(normalizeResolutionValues(item.supported_resolutions)),
      ...(normalizeResolutionValues(item.supportedResolutions)),
      ...(normalizeResolutionValues(item.resolution)),
      ...(normalizeResolutionValues(item.capabilities?.resolutions)),
      ...(normalizeResolutionValues(item.capabilities?.supported_resolutions)),
      ...(normalizeResolutionValues(item.capabilities?.supportedResolutions)),
      ...(normalizeResolutionValues(item.metadata?.resolutions)),
      ...(normalizeResolutionValues(item.metadata?.supported_resolutions)),
      ...(normalizeResolutionValues(item.metadata?.supportedResolutions))
    ]);
    const sizeKeys = ['sizes', 'supported_sizes', 'supportedSizes', 'image_sizes', 'imageSizes', 'image_size', 'imageSize'];
    const sizes = normalizeResolutionValues([...enumValues('size'), ...[item, item.capabilities, item.metadata, item.metadata?.capabilities]
      .flatMap(scope => sizeKeys.flatMap(key => normalizeResolutionValues(scope?.[key])))]);
    const qualityKeys = ['qualities', 'supported_qualities', 'supportedQualities', 'quality'];
    const qualities = normalizeResolutionValues([...enumValues('quality'), ...[item, item.capabilities, item.metadata, item.metadata?.capabilities]
      .flatMap(scope => qualityKeys.flatMap(key => normalizeResolutionValues(scope?.[key])))]);
    const formatKeys = ['outputFormats', 'output_formats', 'supported_output_formats', 'formats'];
    const outputFormats = [...new Set(normalizeResolutionValues([
      ...enumValues('output_format'),
      ...[item, item.capabilities, item.metadata, item.metadata?.capabilities]
        .flatMap(scope => formatKeys.flatMap(key => normalizeResolutionValues(scope?.[key])))
    ]).map(value => value.toLowerCase()).filter(value => ['png', 'jpeg', 'webp', 'gif'].includes(value)))];
    return { resolutions, sizes, qualities, outputFormats };
  }

  function normalizeModelMetadata(metadata = {}) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
    return Object.fromEntries(Object.entries(metadata).map(([model, value]) => [
      String(model || '').trim(),
      { resolutions: normalizeResolutionValues(value?.resolutions || value?.supported_resolutions || value?.supportedResolutions), sizes: extractDiscoveredModelMetadata(value).sizes || [], qualities: extractDiscoveredModelMetadata(value).qualities || [], outputFormats: extractDiscoveredModelMetadata(value).outputFormats || [] }
    ]).filter(([model]) => model));
  }

  function normalizeProviderProfile(profile = {}, index = 0, name = 'image') {
    return {
      id: String(profile.id || `${name}-${index + 1}`).trim(),
      label: String(profile.label || '').trim().slice(0, 64) || `${PROVIDER_LABELS[name] || name} Key ${index + 1}`,
      imageProtocol: ['oai', 'gemini', 'async'].includes(profile.imageProtocol) ? profile.imageProtocol : '',
      baseUrl: normalizeBaseUrl(profile.baseUrl || ''),
      apiKey: String(profile.apiKey || '').trim(),
      models: uniqueModels(profile.models),
      modelMetadata: normalizeModelMetadata(profile.modelMetadata)
    };
  }

  function normalizeProviderConfig(config = {}, name = 'image') {
    const model = String(config.model || '').trim();
    const fallbackModels = name === 'image' ? DEFAULT_IMAGE_MODELS : uniqueModels(DEFAULTS[name]?.models);
    let profiles = (Array.isArray(config.profiles) ? config.profiles : [])
      .map((profile, index) => normalizeProviderProfile(profile, index, name))
      .filter(profile => profile.baseUrl || profile.apiKey || profile.models.length);
    const hasExplicitModels = Array.isArray(config.models);
    const legacyModels = uniqueModels(config.models, hasExplicitModels ? [] : (model ? [model] : fallbackModels));
    if (!profiles.length && (config.baseUrl || config.apiKey)) {
      profiles = [normalizeProviderProfile({ id: `${name}-primary`, label: `${PROVIDER_LABELS[name] || name} Key 1`, baseUrl: config.baseUrl, apiKey: config.apiKey, models: legacyModels }, 0, name)];
    }
    const models = uniqueModels([...legacyModels, ...profiles.flatMap(profile => profile.models)]);
    let selectedProfile, selectedRaw;
    if (model.startsWith('api-model:')) {
      try {
        const parts = model.split(':');
        if (parts.length === 3) {
          selectedRaw = decodeURIComponent(parts[2]);
          selectedProfile = profiles.find(profile => profile.id === decodeURIComponent(parts[1]) && profile.models.includes(selectedRaw));
        }
      } catch { /* An invalid saved selection falls back to the configured models. */ }
    }
    const defaultModel = selectedProfile ? model : model && models.includes(model) ? model : models[0];
    const defaultProfile = selectedProfile || profiles.find(profile => profile.models.includes(defaultModel)) || profiles[0];
    return {
      ...config,
      baseUrl: normalizeBaseUrl(config.baseUrl || defaultProfile?.baseUrl || ''),
      apiKey: String(config.apiKey || defaultProfile?.apiKey || '').trim(),
      model: defaultModel || '',
      models,
      profiles
    };
  }

  function normalizeImageProfile(profile = {}, index = 0) {
    return normalizeProviderProfile(profile, index, 'image');
  }

  function normalizeImageConfig(config = {}) {
    return normalizeProviderConfig(config, 'image');
  }

  function localMediaUrl() {
    return '';
  }

  function readConfig() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}'); } catch {}
    if (!Object.keys(saved).length) {
      try {
        const legacy = JSON.parse(legacyProviderConfigRaw || '{}');
        saved = legacy && typeof legacy === 'object' ? legacy : {};
      } catch {}
      if (Object.keys(saved).length) storageSetItem.call(window.localStorage, CONFIG_KEY, JSON.stringify(saved));
    }
    const embedded = readEmbeddedConfig();
    const mergedProvider = name => ({
      ...DEFAULTS[name],
      ...(embedded[name] || {}),
      ...(saved[name] || {}),
      models: saved[name]?.models || embedded[name]?.models || (saved[name]?.model ? [saved[name].model] : DEFAULTS[name].models),
      profiles: saved[name]?.profiles || embedded[name]?.profiles || DEFAULTS[name].profiles
    });
    return {
      video: normalizeProviderConfig(mergedProvider('video'), 'video'),
      image: normalizeProviderConfig(mergedProvider('image'), 'image'),
      llm: normalizeProviderConfig(mergedProvider('llm'), 'llm')
    };
  }

  function writeConfig(next) {
    const current = readConfig();
    const merged = {
      video: normalizeProviderConfig({ ...current.video, ...(next.video || {}) }, 'video'),
      image: normalizeProviderConfig({ ...current.image, ...(next.image || {}) }, 'image'),
      llm: normalizeProviderConfig({ ...current.llm, ...(next.llm || {}) }, 'llm')
    };
    localStorage.setItem(CONFIG_KEY, JSON.stringify(merged));
    return merged;
  }

  function clearStoredConfig() {
    storageRemoveItem.call(window.localStorage, CONFIG_KEY);
    volatileLocalStorage.clear();
    return readConfig();
  }

  function hasAnyConfiguredProvider() {
    const config = readConfig();
    return ['video', 'image', 'llm'].some(name => config[name].profiles?.some(profile => profile.baseUrl && profile.apiKey) || (config[name].baseUrl && config[name].apiKey));
  }

  function memoryStore(name) {
    if (!volatileStores.has(name)) volatileStores.set(name, new Map());
    return volatileStores.get(name);
  }

  function openDb() {
    if (window.PRIVACY_EPHEMERAL_MODE) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        ['tasks', 'media', 'prompts', 'assets'].forEach(name => {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
        });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('浏览器本地数据库打开失败'));
    });
  }

  async function dbRun(storeName, mode, executor) {
    if (window.PRIVACY_EPHEMERAL_MODE) {
      const store = memoryStore(storeName);
      const adapter = {
        put(value) { store.set(value.id, clone(value)); return { result: value }; },
        delete(id) { store.delete(id); return { result: undefined }; },
        get(id) { return { result: clone(store.get(id)) }; },
        getAll() { return { result: [...store.values()].map(clone) }; }
      };
      const result = executor(adapter);
      return result?.result ?? result;
    }
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      try { result = executor(store); } catch (error) { reject(error); return; }
      tx.oncomplete = () => resolve(result?.result ?? result);
      tx.onerror = () => reject(tx.error || new Error('浏览器本地数据库操作失败'));
      tx.onabort = () => reject(tx.error || new Error('浏览器本地数据库操作已取消'));
    }).finally(() => db.close());
  }

  async function dbGet(store, id) {
    if (window.PRIVACY_EPHEMERAL_MODE) return clone(memoryStore(store).get(id)) || null;
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  }

  async function dbAll(store) {
    if (window.PRIVACY_EPHEMERAL_MODE) return [...memoryStore(store).values()].map(clone);
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  }

  async function dbPut(store, value) {
    if (window.PRIVACY_EPHEMERAL_MODE) {
      memoryStore(store).set(value.id, clone(value));
      return value;
    }
    await dbRun(store, 'readwrite', objectStore => objectStore.put(clone(value)));
    return value;
  }

  async function dbDelete(store, id) {
    if (window.PRIVACY_EPHEMERAL_MODE) {
      memoryStore(store).delete(id);
      return;
    }
    await dbRun(store, 'readwrite', objectStore => objectStore.delete(id));
  }

  function normalizeBaseUrl(value) {
    let url = String(value || '').trim();
    if (!url) return '';
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    const parsed = new URL(url);
    const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
      throw new Error('仅允许 HTTPS API 地址；本机 localhost/127.0.0.1 可使用 HTTP');
    }
    return parsed.href.replace(/\/+$/, '');
  }

  function joinUrl(baseUrl, path) {
    const base = normalizeBaseUrl(baseUrl);
    const suffix = String(path || '').startsWith('/') ? String(path) : `/${path}`;
    if (/\/v1$/i.test(base) && /^\/v1\//i.test(suffix)) return `${base}${suffix.slice(3)}`;
    if (/\/v1$/i.test(base) && /^\/v1beta\//i.test(suffix)) return `${base.slice(0, -3)}${suffix}`;
    if (/\/v1beta$/i.test(base) && /^\/v1beta\//i.test(suffix)) return `${base}${suffix.slice(7)}`;
    return `${base}${suffix}`;
  }

  function imageProtocolFor(provider, model) {
    if (['oai', 'gemini', 'async'].includes(provider.imageProtocol)) return provider.imageProtocol;
    // Nano Banana's native contract is model-specific, not limited to one reseller domain.
    if (/^nano-banana(?:-(?:2(?:\.1)?|3|pro))?$/.test(model)) return 'gemini';
    if (model === 'midjourney') return 'async';
    const host = new URL(provider.baseUrl).hostname.toLowerCase();
    if (host === 'ai666.live') {
      if (/^(?:nano-banana(?:-(?:2(?:\.1)?|3|pro))?|gemini-(?:nano-banana-2\.1|[23](?:\.\d)?-(?:pro|flash|flash-lite)-image(?:-preview)?))$/.test(model)) return 'gemini';
    }
    if (host === 'generativelanguage.googleapis.com') return 'gemini';
    return 'oai';
  }

  async function geminiImagePart(value, signal) {
    signal?.throwIfAborted();
    if (typeof value === 'object') value = value?.reference || value?.url || value?.source || (value?.mediaId ? `media://${value.mediaId}` : '');
    if (typeof value !== 'string' || !value) throw new Error('Gemini 参考图片已失效，请重新上传');
    let blob;
    if (value.startsWith('media://')) {
      const media = await dbGet('media', value.slice(8));
      if (!media) throw new Error('Gemini 参考图片已失效，请重新上传');
      blob = media.blob;
      if (!blob) value = media.dataUrl || '';
    }
    if (!blob && /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(value)) {
      if (value.length > 56 * 1024 * 1024) throw new Error('Gemini 单张参考图超过40MiB');
      const match = value.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
      if (!match) throw new Error('Gemini 参考图 base64 无效');
      return { inlineData: { mimeType: match[1].toLowerCase(), data: match[2].replace(/\s/g, '') } };
    }
    if (!blob) {
      let parsed;
      try { parsed = new URL(value); } catch { throw new Error('Gemini 参考图片地址无效'); }
      if (!['https:', 'blob:'].includes(parsed.protocol) && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) throw new Error('Gemini 参考图片使用了不安全协议');
      const response = await fetch(value, { signal, credentials: 'omit', mode: 'cors' });
      if (!response.ok) throw new Error(`读取 Gemini 参考图片失败 HTTP ${response.status}`);
      if (Number(response.headers?.get('content-length')) > 40 * 1024 * 1024) throw new Error('Gemini 单张参考图超过40MiB');
      blob = await response.blob();
    }
    signal?.throwIfAborted();
    if (!/^image\/(png|jpeg|webp|gif)$/i.test(blob.type) || blob.size > 40 * 1024 * 1024) throw new Error('Gemini 参考图需为PNG/JPEG/WebP/GIF且不超过40MiB');
    const dataUrl = await blobToDataUrl(blob);
    signal?.throwIfAborted();
    return { inlineData: { mimeType: blob.type, data: dataUrl.slice(dataUrl.indexOf(',') + 1) } };
  }

  async function prepareGeminiImageInput(input, signal) {
    if (input.size && input.size !== 'auto') throw new Error('Gemini 原生接口不接受独立像素尺寸，请使用比例和分辨率档位，未提交生成');
    if (input.mask) throw new Error('Gemini 原生接口不支持蒙版字段，未提交生成');
    if (input.output_format && input.output_format !== 'png') throw new Error('Gemini 原生生图当前仅支持自动格式或PNG，请更改格式后提交');
    const refs = input.images || (input.image ? [input.image] : []);
    if (!Array.isArray(refs) || refs.length > 14) throw new Error('Gemini 参考图最多14张');
    const parts = [];
    let total = 0;
    for (const value of refs) {
      const part = await geminiImagePart(value, signal);
      total += part.inlineData.data.length;
      if (total > 56 * 1024 * 1024) throw new Error('Gemini 参考图合计超过40MiB，请减少图片');
      parts.push(part);
    }
    return { ...input, _geminiParts: parts };
  }

  // Seedream-compatible gateways may ignore aspect_ratio and use a landscape
  // default. Pin an exact raster before snapshotting, not once per batch job.
  // These are client presets (not an assertion of a reseller's supported tiers).
  const SEEDREAM_SIZES = {
    //                  1K           2K           3K           4K
    '16:9': ['1280x720', '2560x1440', '4096x2304', '5120x2880'],
    '9:16': ['720x1280', '1440x2560', '2304x4096', '2880x5120'],
    '1:1': ['1024x1024', '2048x2048', '3072x3072', '4096x4096'],
    '4:3': ['1152x864', '2304x1728', '3456x2592', '4608x3456'],
    '3:4': ['864x1152', '1728x2304', '2592x3456', '3456x4608']
  };

  function getSeedreamSize(model, input, metadata = {}) {
    if (!/(?:^|[^a-z])(?:seedream|seed[-_ ]?dream)(?=$|[^a-z]|v\d)/i.test(model) ||
        metadata.imageProtocol === 'gemini' || input.output_format === 'gif') return;
    const aspect = input.aspect_ratio;
    if (!Object.hasOwn(SEEDREAM_SIZES, aspect)) return;
    const [x, y] = aspect.split(':').map(Number);
    const matchingSize = value => {
      const match = String(value).match(/^(\d+)\s*[x×]\s*(\d+)$/i);
      if (!match) return;
      const [, w, h] = match.map(Number);
      if (w && h && Math.abs(w / h - x / y) <= 0.01) return `${w}x${h}`;
    };
    const explicit = matchingSize(input.size);
    if (explicit) return explicit;
    const tier = String(input.resolution || input.size || '').trim().match(/^([1-4])\s*k$/i);
    if (!tier) {
      const supplied = [...(metadata.sizes || []), ...(metadata.resolutions || [])].map(matchingSize).find(Boolean);
      if (supplied) return supplied;
    }
    const defaultTier = /dream[-_ ]?v?3(?:\D|$)/i.test(model) ? 1 : 2;
    return SEEDREAM_SIZES[aspect][Number(tier?.[1] || defaultTier) - 1];
  }

  async function submitProviderImage(provider, model, prompt, input, signal) {
    const protocol = provider.imageProtocol;
    if (protocol !== 'gemini') {
      return providerRequest(provider, protocol === 'async' ? '/v1/image/generations' : provider.createPath, {
        method: 'POST', body: JSON.stringify({ model, prompt, ...input, n: 1 }), signal
      });
    }
    const imageConfig = {};
    if (input.aspect_ratio && input.aspect_ratio !== 'auto') imageConfig.aspectRatio = input.aspect_ratio;
    if (input.resolution && input.resolution !== 'auto') imageConfig.imageSize = input.resolution === '512px' || input.resolution === '0.5K' ? '512' : input.resolution;
    const output = await providerRequest(provider, `/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', headers: { Authorization: undefined, 'x-goog-api-key': provider.apiKey }, signal,
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }, ...(input._geminiParts || [])] }],
        generationConfig: { responseModalities: ['IMAGE'], ...(Object.keys(imageConfig).length ? { imageConfig } : {}) } })
    });
    const data = [];
    for (const candidate of output?.candidates || []) {
      for (const part of candidate.content?.parts || []) {
        if (part.thought) continue;
        const inline = part.inlineData || part.inline_data;
        if (inline?.data && /^image\/(png|jpeg|webp|gif)$/i.test(inline.mimeType || inline.mime_type || '')) {
          data.push({ url: `data:${inline.mimeType || inline.mime_type};base64,${inline.data}` });
        }
      }
    }
    if (!data.length) {
      const reason = output?.promptFeedback?.blockReason || output?.candidates?.[0]?.finishReason || output?.error?.message || 'NO_IMAGE';
      throw new Error(`Gemini 未返回图片：${reason}`);
    }
    return compactImageOutput({ data, usageMetadata: output.usageMetadata });
  }

  function providerFor(operation) {
    return operation === 'image' ? 'image' : operation === 'video' ? 'video' : 'llm';
  }

  function configuredProvider(operation, model = '', apiProfileId = '') {
    const name = providerFor(operation);
    const provider = readConfig()[name];
    model = model || provider.model || '';
    if (String(model).startsWith('api-model:')) {
      try {
        const parts = model.split(':');
        if (parts.length !== 3) throw new Error();
        const selectedId = decodeURIComponent(parts[1]);
        if (apiProfileId && selectedId !== apiProfileId) throw new Error();
        apiProfileId = selectedId;
        model = decodeURIComponent(parts[2]);
      } catch { throw new Error('API 分组模型选择无效，请重新选择'); }
    }
    if (provider.profiles?.length) {
      const profile = apiProfileId ? provider.profiles.find(candidate => candidate.id === apiProfileId && candidate.models.includes(model))
        : provider.profiles.find(candidate => candidate.models.includes(model))
        || provider.profiles.find(candidate => candidate.models.includes(provider.model))
        || provider.profiles[0];
      if (apiProfileId && !profile) throw new Error('原 API 分组或模型已移除，请恢复对应分组后重试');
      if (!profile?.baseUrl || !profile?.apiKey) {
        throw new Error(`${PROVIDER_LABELS[name] || name}模型 ${model || provider.model} 对应的 API 地址或 Key 未配置`);
      }
      return { ...provider, ...profile, name, model: model || provider.model, cacheKey: `${name}:${profile.id}`, profileId: profile.id };
    }
    if (apiProfileId) throw new Error('原 API 分组已移除，请恢复对应分组后重试');
    if (!provider.baseUrl || !provider.apiKey) {
      const label = name === 'image' ? '图片' : name === 'video' ? '视频' : 'LLM';
      const error = new Error(`请先点击右上角“API 设置”，填写${label} API 地址和 Key`);
      error.code = 'API_NOT_CONFIGURED';
      throw error;
    }
    return { name, ...provider, model: model || provider.model };
  }

  async function providerRequest(provider, path, options = {}) {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, Number(options.timeoutMs || 420000));
    const externalAbortHandler = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', externalAbortHandler, { once: true });
    }
    try {
      const headers = {
        Authorization: `Bearer ${provider.apiKey}`,
        ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        ...(options.headers || {})
      };
      for (const key of Object.keys(headers)) if (headers[key] === undefined) delete headers[key];
      const response = await fetch(joinUrl(provider.baseUrl, path), {
        ...options,
        signal: controller.signal,
        headers
      });
      const raw = await response.text();
      let body = null;
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = { raw }; }
      if (!response.ok) {
        const detail = body?.error?.message || body?.message || body?.error || raw || response.statusText;
        const error = new Error(`供应商请求失败 HTTP ${response.status}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
        error.status = response.status;
        throw error;
      }
      return body || {};
    } catch (error) {
      if (error?.name === 'AbortError') {
        if (!timedOut && options.signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
        throw new Error('供应商请求超时，请稍后查询任务或重试');
      }
      if (/Failed to fetch/i.test(String(error?.message))) {
        throw new Error('浏览器无法连接 API。请检查地址、网络及供应商是否允许跨域访问（CORS）');
      }
      throw error;
    } finally {
      window.clearTimeout(timeout);
      options.signal?.removeEventListener?.('abort', externalAbortHandler);
    }
  }

  function statusOf(data) {
    return String(data?.status || data?.state || data?.data?.status || data?.data?.state || '').toLowerCase();
  }

  function providerTaskIdOf(data) {
    return data?.id || data?.task_id || data?.taskId || data?.data?.id || data?.data?.task_id || data?.data?.taskId || null;
  }

  function compactImageOutput(data) {
    if (!data || typeof data !== 'object') return data;
    if (Array.isArray(data)) { data.forEach(compactImageOutput); return data; }
    for (const key of ['b64_json', 'base64', 'image_base64', 'url', 'image_url', 'imageUrl', 'result_url', 'resultUrl']) {
      const source = data[key];
      if (typeof source !== 'string' || !source) continue;
      const base64Field = ['b64_json', 'base64', 'image_base64'].includes(key);
      if (!base64Field && !/^data:image\/[a-z0-9.+-]+;base64,/i.test(source)) continue;
      const comma = /^data:/i.test(source) ? source.indexOf(',') : -1;
      let mime = comma >= 0 ? source.slice(5, source.indexOf(';')) : 'image/png';
      const encoded = (comma >= 0 ? source.slice(comma + 1) : source).replace(/[\t\n\f\r ]/g, '');
      const parts = [];
      // Decode bounded chunks, not a second full-size binary string.
      for (let offset = 0; offset < encoded.length; offset += 65536) {
        const binary = atob(encoded.slice(offset, offset + 65536));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        parts.push(bytes);
      }
      const header = parts[0];
      // Only known raster signatures override a declared MIME; keep the original bytes and all frames.
      if (header?.length >= 6 && header[0] === 0x47 && header[1] === 0x49 && header[2] === 0x46
        && header[3] === 0x38 && [0x37, 0x39].includes(header[4]) && header[5] === 0x61) mime = 'image/gif';
      else if (header?.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) mime = 'image/jpeg';
      else if (header?.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
        .every((byte, index) => header[index] === byte)) mime = 'image/png';
      else if (header?.length >= 12 && [0x52, 0x49, 0x46, 0x46].every((byte, index) => header[index] === byte)
        && [0x57, 0x45, 0x42, 0x50].every((byte, index) => header[index + 8] === byte)) mime = 'image/webp';
      const url = URL.createObjectURL(new Blob(parts, { type: mime }));
      if (base64Field) { delete data[key]; data.url = url; }
      else data[key] = url;
    }
    Object.values(data).forEach(value => { if (value && typeof value === 'object') compactImageOutput(value); });
    return data;
  }

  function imageSources(data) {
    const result = [];
    const visit = value => {
      if (!value) return;
      if (Array.isArray(value)) return value.forEach(visit);
      if (typeof value !== 'object') return;
      const url = value.url || value.image_url || value.imageUrl || value.result_url || value.resultUrl;
      if (typeof url === 'string' && url) result.push(url);
      const b64 = value.b64_json || value.base64 || value.image_base64;
      if (typeof b64 === 'string' && b64) result.push(b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`);
      visit(value.data); visit(value.result); visit(value.images);
    };
    visit(data);
    return [...new Set(result)];
  }

  function videoSource(data) {
    return data?.url || data?.video_url || data?.videoUrl || data?.metadata?.url || data?.metadata?.video_url
      || data?.data?.url || data?.data?.video_url || data?.data?.metadata?.url
      || data?.output?.url || data?.output?.video_url || data?.result?.url
      || (Array.isArray(data?.videos) ? (typeof data.videos[0] === 'string' ? data.videos[0] : data.videos[0]?.url) : '') || '';
  }

  function textSource(data) {
    return data?.choices?.[0]?.message?.content || data?.choices?.[0]?.text || data?.content || data?.text || data?.output_text || '';
  }

  function hasOutput(operation, data) {
    return operation === 'image' ? imageSources(data).length > 0 : operation === 'video' ? Boolean(videoSource(data)) : Boolean(textSource(data));
  }

  function isSuccess(status) { return ['completed', 'complete', 'success', 'successful', 'succeeded', 'done', 'finished'].includes(status); }
  function isFailure(status) { return ['failed', 'failure', 'error', 'errored', 'canceled', 'cancelled'].includes(status); }

  async function mapWithConcurrency(items, limit, worker, shouldStop = () => false) {
    const results = new Array(items.length);
    let nextIndex = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (nextIndex < items.length && !shouldStop()) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await worker(items[index], index);
      }
    });
    await Promise.all(runners);
    return results;
  }

  function imageJobFromOutput(output, index) {
    compactImageOutput(output);
    const applicationFailure = output?.code !== undefined && output.code !== 'success' && output.code !== 0 && output.code !== '0';
    const providerStatus = applicationFailure ? 'failed' : statusOf(output);
    const providerTaskId = providerTaskIdOf(output);
    if (isFailure(providerStatus)) {
      return {
        index,
        status: providerStatus.startsWith('cancel') ? 'canceled' : 'failed',
        providerTaskId,
        output,
        errorMessage: output?.data?.fail_reason || output?.fail_reason || output?.error?.message || output?.message || `供应商返回失败状态：${providerStatus}`
      };
    }
    if (hasOutput('image', output)) return { index, status: 'completed', providerTaskId, output, errorMessage: null };
    if (isSuccess(providerStatus)) throw new Error('供应商返回完成状态，但没有可识别的图片结果');
    if (providerTaskId) return { index, status: 'queued', providerTaskId, output, errorMessage: null };
    throw new Error('供应商没有返回图片结果或可查询的任务 ID');
  }

  function updateImageBatchTask(task) {
    const jobs = Array.isArray(task.providerJobs) ? task.providerJobs : [];
    const requested = Math.max(1, Number(task.input?.n || jobs.length || 1));
    const sources = [...new Set(jobs.flatMap(job => imageSources(job.output || {})))].slice(0, requested);
    const pending = jobs.filter(job => !terminal.has(job.status));
    const failed = jobs.filter(job => ['failed', 'canceled'].includes(job.status));
    task.providerTaskId = pending.find(job => job.providerTaskId)?.providerTaskId
      || jobs.find(job => job.providerTaskId)?.providerTaskId
      || null;
    task.output = {
      data: sources.map(source => ({ url: source })),
      batch: { requested, generated: sources.length, failed: failed.length, pending: pending.length }
    };
    if (pending.length) {
      task.status = pending.some(job => job.status === 'running') ? 'running' : 'queued';
      task.errorMessage = null;
      task.finishedAt = null;
      return task;
    }
    task.finishedAt = nowIso();
    if (sources.length) {
      task.status = 'completed';
      task.errorMessage = sources.length < requested
        ? `批量生成部分完成：需要 ${requested} 张，实际返回 ${sources.length} 张`
        : null;
      return task;
    }
    task.status = failed.length && failed.every(job => job.status === 'canceled') ? 'canceled' : 'failed';
    task.errorMessage = failed.map(job => job.errorMessage).filter(Boolean)[0] || '批量图片生成失败';
    return task;
  }

  async function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('文件读取失败'));
      reader.readAsDataURL(blob);
    });
  }

  async function ensureProviderMedia(media, provider) {
    if (!media) return null;
    const cacheKey = provider.cacheKey || provider.name;
    if (media.providerUrls?.[cacheKey]) return media.providerUrls[cacheKey];
    if (media.providerUrl) return media.providerUrl;
    if (media.blob && provider.uploadPath) {
      try {
        const form = new FormData();
        form.append('file', media.blob, media.name || 'reference-media');
        const result = await providerRequest(provider, provider.uploadPath, { method: 'POST', body: form, timeoutMs: 600000 });
        const url = result?.url || result?.data?.url;
        if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
          media.providerUrls = { ...(media.providerUrls || {}), [cacheKey]: url };
          await dbPut('media', media);
          return url;
        }
      } catch (error) {
        console.warn('供应商媒体上传不可用，尝试内联文件', error);
      }
    }
    if (media.dataUrl) return media.dataUrl;
    if (media.blob) {
      if (media.blob.size > 40 * 1024 * 1024) throw new Error(`供应商未提供媒体上传接口，${media.name || '参考文件'} 超过 40 MB，无法以内联方式提交`);
      return blobToDataUrl(media.blob);
    }
    return null;
  }

  async function referenceValue(value, provider) {
    if (!value) return null;
    if (typeof value === 'string') {
      if (value.startsWith('media://')) {
        const media = await dbGet('media', value.slice('media://'.length));
        return ensureProviderMedia(media, provider);
      }
      if (value.startsWith('blob:')) {
        const response = await fetch(value);
        if (!response.ok) throw new Error('本页参考素材已失效，请重新上传');
        const blob = await response.blob();
        return ensureProviderMedia({ blob, name: 'generated-reference' }, provider);
      }
      return value;
    }
    if (typeof value !== 'object') return null;
    if (value.providerUrl) return value.providerUrl;
    if (typeof value.reference === 'string') return referenceValue(value.reference, provider);
    if (value.reference && typeof value.reference === 'object') return referenceValue(value.reference, provider);
    if (value.mediaId || value.id) {
      const media = await dbGet('media', value.mediaId || value.id);
      return ensureProviderMedia(media, provider);
    }
    if (value.url || value.source) return referenceValue(value.url || value.source, provider);
    return null;
  }

  async function prepareProviderInput(input = {}, provider) {
    const prepared = { ...(input || {}) };
    delete prepared.client_context;
    for (const key of ['images', 'videos', 'audios']) {
      if (!Array.isArray(prepared[key])) continue;
      const values = await Promise.all(prepared[key].map(value => referenceValue(value, provider)));
      if (values.some(value => !value)) throw new Error('参考素材已失效，已阻止缺失素材的生成请求，请重新上传');
      prepared[key] = values;
      if (!prepared[key].length) delete prepared[key];
    }
    return prepared;
  }

  async function saveTask(task) {
    liveTasks.set(task.id, task);
    try { await dbPut('tasks', task); } catch (error) { console.warn('任务写入本地数据库失败', error); }
    return task;
  }

  async function loadTask(id) {
    return liveTasks.get(id) || await dbGet('tasks', id);
  }

  function markGenerationCanceled(task, reason = '用户取消任务') {
    if (task.status === 'canceled') return;
    task.status = 'canceled';
    task.errorMessage = reason;
    task.finishedAt = nowIso();
    task.updatedAt = nowIso();
    task.providerJobs?.forEach(job => {
      if (!terminal.has(job.status)) job.status = 'canceled';
    });
  }

  function throwIfGenerationCanceled(task, signal) {
    if (signal?.aborted) markGenerationCanceled(task);
    if (task.status !== 'canceled') return;
    throw new DOMException(task.errorMessage, 'AbortError');
  }

  async function generationCancellationError(task) {
    markGenerationCanceled(task);
    await saveTask(task);
    const error = new DOMException(task.errorMessage, 'AbortError');
    error.task = clone(task);
    return error;
  }

  function watchGenerationCancellation(task, signal) {
    const onAbort = () => {
      markGenerationCanceled(task);
      void saveTask(task);
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    return () => signal?.removeEventListener('abort', onAbort);
  }

  async function createGeneration({ mode = 'creation', operation, model, apiProfileId = '', imageProtocol = '', prompt = '', input = {}, duration = 1, count = 1, requestId, signal, onProgress, regenerationRefs }) {
    // Resolve the selected API group before awaiting; never send the local selection key upstream.
    const provider = configuredProvider(operation, model, apiProfileId);
    model = model || provider.model;
    if (operation === 'image') {
      provider.imageProtocol = imageProtocolFor({ ...provider, imageProtocol: imageProtocol || provider.imageProtocol }, provider.model);
      const size = getSeedreamSize(provider.model, input, {
        ...provider.modelMetadata?.[provider.model], imageProtocol: provider.imageProtocol
      });
      if (size) input = { ...input, size };
    }
    const task = {
      id: uid(), requestId: requestId || uid('request_'), mode, operation, model,
      apiProfileId: provider.profileId || '', providerModel: provider.model,
      ...(operation === 'image' ? { imageProtocol: provider.imageProtocol } : {}),
      status: 'running', reservedCredits: 0, consumedCredits: 0, providerTaskId: null,
      prompt, input: clone(input), output: {}, errorMessage: null,
      createdAt: nowIso(), updatedAt: nowIso(), finishedAt: null
    };
    if (['image', 'video'].includes(operation)) {
      const refs = regenerationRefs || ['images', 'videos', 'audios'].flatMap((key, typeIndex) =>
        (input[key] || []).map(value => ({ type: ['image', 'video', 'audio'][typeIndex], reference: typeof value === 'string' ? value : (value.reference || value.url || value.source), url: typeof value === 'string' && !value.startsWith('media://') ? value : '' }))
      ).map((item, index) => ({ ...item, tag: `@图${index + 1}` }));
      regenerationSnapshots.set(task.id, window.TaskRegeneration.capture({ mode, operation, model, apiProfileId: provider.profileId || '', imageProtocol: provider.imageProtocol, prompt, input, duration, count }, refs));
    }
    const stopWatching = watchGenerationCancellation(task, signal);
    await saveTask(task);
    try {
      throwIfGenerationCanceled(task, signal);
      model = provider.model;
      if (operation === 'image' && Object.prototype.hasOwnProperty.call(input, 'output_format')) {
        if (!['png', 'jpeg', 'webp', 'gif'].includes(input.output_format)) {
          throw new Error('output_format 仅支持 png、jpeg、webp、gif');
        }
        const createPath = new URL(joinUrl(provider.baseUrl, provider.createPath)).pathname;
        if (input.output_format === 'gif' && /\/images\/edits\/?$/i.test(createPath)) {
          throw new Error('GIF 输出不支持 /images/edits，请使用图片生成接口；参考素材未被丢弃');
        }
      }
      if (['image', 'video'].includes(operation)) window.TaskRegeneration.validate(regenerationSnapshots.get(task.id));
      const prepared = operation === 'image' && provider.imageProtocol === 'gemini'
        ? await prepareGeminiImageInput(input, signal) : await prepareProviderInput(input, provider);
      throwIfGenerationCanceled(task, signal);
      const requestedImageCount = operation === 'image' ? Math.min(10, Math.max(1, Number(prepared.n) || Number(count) || 1)) : 1;
      if (operation === 'image' && requestedImageCount > 1) {
        task.providerJobs = Array.from({ length: requestedImageCount }, (_, index) => ({
          index,
          status: 'queued',
          providerTaskId: null,
          output: {},
          errorMessage: null
        }));
        updateImageBatchTask(task);
        await saveTask(task);
        throwIfGenerationCanceled(task, signal);
        onProgress?.(clone(task));
        const jobResults = await mapWithConcurrency(
          Array.from({ length: requestedImageCount }, (_, index) => index),
          3,
          async index => {
            throwIfGenerationCanceled(task, signal);
            task.providerJobs[index] = { ...task.providerJobs[index], status: 'running' };
            updateImageBatchTask(task);
            onProgress?.(clone(task));
            throwIfGenerationCanceled(task, signal);
            let job;
            try {
              // 部分 OpenAI 兼容图片服务会忽略 n>1。拆成独立的 n=1 请求，确保每个模型都能可靠批量生成。
              const output = await submitProviderImage(provider, model, prompt, prepared, signal);
              throwIfGenerationCanceled(task, signal);
              job = imageJobFromOutput(output, index);
            } catch (error) {
              throwIfGenerationCanceled(task, signal);
              job = { index, status: 'failed', providerTaskId: null, output: {}, errorMessage: error.message || '图片生成失败' };
            }
            task.providerJobs[index] = job;
            updateImageBatchTask(task);
            task.updatedAt = nowIso();
            await saveTask(task);
            throwIfGenerationCanceled(task, signal);
            onProgress?.(clone(task));
            return job;
          },
          () => signal?.aborted || task.status === 'canceled'
        );
        throwIfGenerationCanceled(task, signal);
        task.providerJobs = jobResults;
        updateImageBatchTask(task);
        task.updatedAt = nowIso();
        await saveTask(task);
        if (task.status === 'failed' || task.status === 'canceled') {
          const error = new Error(task.errorMessage || '批量图片生成失败');
          error.task = clone(task);
          throw error;
        }
        return { task: clone(task), pricing: pricingFor({ operation, duration, count: requestedImageCount }), duplicate: false };
      }
      const body = operation === 'video'
        ? { model, prompt, ...prepared }
        : operation === 'image'
          ? { model, prompt, n: Number(prepared.n) || Number(count) || 1, ...prepared }
          : { model, messages: prepared.messages || [{ role: 'user', content: prompt }], stream: false, temperature: prepared.temperature ?? 0.7, ...prepared };
      const path = operation === 'video' ? provider.createPath : operation === 'image' ? provider.createPath : provider.createPath;
      const output = operation === 'image'
        ? await submitProviderImage(provider, model, prompt, prepared, signal)
        : await providerRequest(provider, path, { method: 'POST', body: JSON.stringify(body), signal });
      throwIfGenerationCanceled(task, signal);
      const providerStatus = statusOf(output);
      task.providerTaskId = providerTaskIdOf(output);
      task.output = operation === 'image' ? compactImageOutput(output) : output;
      if (isFailure(providerStatus)) {
        task.status = providerStatus.startsWith('cancel') ? 'canceled' : 'failed';
        task.errorMessage = output?.data?.fail_reason || output?.fail_reason || output?.error?.message || output?.message || `供应商返回失败状态：${providerStatus}`;
        task.finishedAt = nowIso();
      } else if (hasOutput(operation, output) || isSuccess(providerStatus)) {
        if (!hasOutput(operation, output)) throw new Error(`供应商返回完成状态，但没有可识别的${operation === 'video' ? '视频' : operation === 'image' ? '图片' : '文本'}结果`);
        task.status = 'completed';
        task.finishedAt = nowIso();
      } else if (task.providerTaskId) {
        task.status = 'queued';
      } else {
        throw new Error('供应商没有返回生成结果或可查询的任务 ID');
      }
      task.updatedAt = nowIso();
      await saveTask(task);
      throwIfGenerationCanceled(task, signal);
      return { task: clone(task), pricing: pricingFor({ operation, duration, count }), duplicate: false };
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError' || task.status === 'canceled') {
        markGenerationCanceled(task);
        error = new DOMException(task.errorMessage, 'AbortError');
      } else {
        task.status = 'failed';
        task.errorMessage = error.message || '生成失败';
        task.finishedAt = nowIso();
        task.updatedAt = nowIso();
      }
      await saveTask(task);
      error.task = clone(task);
      throw error;
    } finally {
      stopWatching();
    }
  }

  async function getGeneration(taskId, signal) {
    const task = await loadTask(taskId);
    if (!task) { const error = new Error('本地任务不存在'); error.status = 404; throw error; }
    if (signal?.aborted) throw await generationCancellationError(task);
    if (terminal.has(task.status) || !task.providerTaskId) return clone(task);
    const stopWatching = watchGenerationCancellation(task, signal);
    try {
      const provider = configuredProvider(task.operation, task.providerModel || task.model, task.apiProfileId);
      const pathTemplate = task.imageProtocol === 'async' ? '/v1/image/generations/{id}' : provider.pollPath || (task.operation === 'video' ? '/v1/videos/{id}' : '/v1/image/generations/{id}');
      if (task.operation === 'image' && Array.isArray(task.providerJobs) && task.providerJobs.length) {
        try {
          const pendingJobs = task.providerJobs.filter(job => !terminal.has(job.status));
          const polledJobs = await mapWithConcurrency(pendingJobs, 3, async job => {
            throwIfGenerationCanceled(task, signal);
            try {
              const output = await providerRequest(provider, pathTemplate.replaceAll('{id}', encodeURIComponent(job.providerTaskId)), { method: 'GET', signal, timeoutMs: 90000 });
              throwIfGenerationCanceled(task, signal);
              return imageJobFromOutput(output, job.index);
            } catch (error) {
              throwIfGenerationCanceled(task, signal);
              if (error?.name === 'AbortError') throw error;
              // 网络或服务端异常交给外层重试；不可解析的“完成”响应只标记该张失败，避免拖死整批任务。
              if (error?.status || /超时|无法连接|Failed to fetch/i.test(String(error?.message))) throw error;
              return { ...job, status: 'failed', errorMessage: error.message || '图片任务返回异常' };
            }
          }, () => signal?.aborted || task.status === 'canceled');
          throwIfGenerationCanceled(task, signal);
          const updates = new Map(polledJobs.map(job => [job.index, job]));
          task.providerJobs = task.providerJobs.map(job => updates.get(job.index) || job);
          updateImageBatchTask(task);
          task.updatedAt = nowIso();
          await saveTask(task);
        } catch (error) {
          if (signal?.aborted || error?.name === 'AbortError' || task.status === 'canceled') throw await generationCancellationError(task);
          task.errorMessage = error.message || '批量图片状态查询失败';
          task.updatedAt = nowIso();
          await saveTask(task);
          throw error;
        }
        return clone(task);
      }
      try {
        const output = await providerRequest(provider, pathTemplate.replaceAll('{id}', encodeURIComponent(task.providerTaskId)), { method: 'GET', signal, timeoutMs: 90000 });
        throwIfGenerationCanceled(task, signal);
        const applicationFailure = task.operation === 'image' && output?.code !== undefined && output.code !== 'success' && output.code !== 0 && output.code !== '0';
        const providerStatus = applicationFailure ? 'failed' : statusOf(output);
        task.output = task.operation === 'image' ? compactImageOutput(output) : output;
        if (isFailure(providerStatus)) {
          task.status = providerStatus.startsWith('cancel') ? 'canceled' : 'failed';
          task.errorMessage = output?.data?.fail_reason || output?.fail_reason || output?.error?.message || output?.message || '供应商生成失败';
          task.finishedAt = nowIso();
        } else if (hasOutput(task.operation, output) || isSuccess(providerStatus)) {
          if (!hasOutput(task.operation, output)) throw new Error('供应商报告任务完成，但没有返回可识别的结果地址');
          task.status = 'completed';
          task.finishedAt = nowIso();
        } else {
          task.status = ['queued', 'pending', 'waiting'].includes(providerStatus) ? 'queued' : 'running';
        }
        task.updatedAt = nowIso();
        await saveTask(task);
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError' || task.status === 'canceled') throw await generationCancellationError(task);
        task.errorMessage = error.message || '状态查询失败';
        task.updatedAt = nowIso();
        await saveTask(task);
        throw error;
      }
      return clone(task);
    } finally {
      stopWatching();
    }
  }

  async function waitForGeneration(taskOrId, options = {}) {
    let task = typeof taskOrId === 'object' ? clone(taskOrId) : await getGeneration(taskOrId, options.signal);
    const started = Date.now();
    const timeoutMs = Number(options.timeoutMs || 3600000);
    let errors = 0;
    const checkCancellation = async () => {
      const current = await loadTask(task.id) || task;
      if (options.signal?.aborted || current.status === 'canceled') throw await generationCancellationError(current);
    };
    while (!terminal.has(task.status)) {
      await checkCancellation();
      if (Date.now() - started > timeoutMs) throw new Error('生成任务等待超时，可稍后在当前浏览器中继续查看');
      await new Promise(resolve => setTimeout(resolve, Number(options.intervalMs || 1500)));
      try {
        task = await getGeneration(task.id, options.signal);
        await checkCancellation();
        errors = 0;
        options.onProgress?.(clone(task));
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        await checkCancellation();
        errors += 1;
        options.onTransientError?.(error, { attempt: errors, maxAttempts: 12, taskId: task.id });
        if (errors > 12) throw error;
        await new Promise(resolve => setTimeout(resolve, Math.min(5000, 600 * errors)));
      }
    }
    if (task.status !== 'completed') {
      const error = new Error(task.errorMessage || '生成失败');
      error.task = task;
      throw error;
    }
    return task;
  }

  async function listGenerations(limit = 100) {
    const rows = await dbAll('tasks');
    rows.forEach(task => { if (!liveTasks.has(task.id)) liveTasks.set(task.id, task); });
    return rows.map(task => liveTasks.get(task.id)).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, limit).map(clone);
  }

  async function cancelGeneration(taskId, reason = '用户取消任务') {
    const task = await loadTask(taskId);
    if (!task) throw new Error('本地任务不存在');
    markGenerationCanceled(task, reason);
    await saveTask(task);
    return clone(task);
  }

  function pricingFor({ operation, duration = 1, count = 1 }) {
    return { credits: 0, unitCredits: 0, multiplier: operation === 'video' ? Number(duration || 1) : Number(count || 1), unit: operation === 'video' ? 'second' : operation === 'image' ? 'image' : 'request' };
  }


  function withOfficialImageSpecifications(model, metadata = {}) {
    // Exact official IDs only. No stripping prefixes or guessing intermediary aliases.
    const openai2 = model === 'gpt-image-2';
    const openai25 = ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'].includes(model);
    const googlePro = ['gemini-3-pro-image', 'gemini-3-pro-image-preview'].includes(model);
    const googleFlash = ['gemini-3.1-flash-image', 'gemini-3.1-flash-image-preview'].includes(model);
    const google21 = model === 'gemini-nano-banana-2.1';
    if (!openai2 && !openai25 && !googlePro && !googleFlash && !google21) return metadata;
    const result = { ...metadata };
    const source = openai2 || openai25
      ? 'https://developers.openai.com/api/docs/guides/image-generation#size-and-quality-options'
      : 'https://ai.google.dev/gemini-api/docs/image-generation#generate-4k-images';
    if (!metadata.sizes?.length && !metadata.resolutions?.length) {
      if (openai2 || openai25) {
        // Useful exact-ratio choices plus largest valid 16px-aligned size for each UI ratio.
        // Official limits: edges <=3840, area 655360..8294400, aspect <=3:1.
        result.sizes = ['1024x1024', '2048x2048', '2880x2880', '1536x864', '2048x1152', '3840x2160', '864x1536', '1152x2048', '2160x3840', '1024x768', '2048x1536', '3264x2448', '768x1024', '1536x2048', '2448x3264'];
      } else result.resolutions = googleFlash ? ['512px', '1K', '2K', '4K'] : ['1K', '2K', '4K'];
      result.resolutionSource = 'official-spec';
      if (openai2 || openai25) result.resolutionExperimentalAbove = '2560x1440';
      result.resolutionSourceUrl = source;
    }
    if (!metadata.qualities?.length) {
      result.qualities = openai25 ? ['low', 'medium', 'high', 'xhigh', 'max'] : openai2 ? ['low', 'medium', 'high'] : [];
      result.qualitySource = openai2 || openai25 ? 'official-spec' : 'official-no-quality';
      result.qualitySourceUrl = source;
    }
    return result;
  }

  function modelRows() {
    const config = readConfig();
    const row = (mode, operation, model, displayName, providerName, isDefault = true, modelMetadata = {}) => ({
      id: `${mode}:${operation}:${model}`, mode, operation, model, display_name: displayName || model,
      provider_name: providerName, is_active: true, metadata: { isDefault, description: '使用本机浏览器 API 配置', ...modelMetadata }
    });
    const configuredModels = provider => {
      const profileModels = (provider.profiles || [])
        .filter(profile => profile.baseUrl && profile.apiKey)
        .flatMap(profile => profile.models || []);
      if (profileModels.length) return uniqueModels(profileModels);
      return provider.baseUrl && provider.apiKey ? uniqueModels(provider.models || []) : [];
    };
    const modelMetadataFor = (provider, model, selectedProfile) => {
      const profile = selectedProfile || (provider.profiles || []).find(item => (item.models || []).includes(model))
        || (provider.profiles || []).find(item => (item.models || []).includes(provider.model))
        || provider.profiles?.[0];
      const metadata = profile?.modelMetadata?.[model] || provider.modelMetadata?.[model] || {};
      return {
        ...(provider === config.image ? withOfficialImageSpecifications(model, metadata) : metadata),
        ...(provider === config.image && typeof imageProtocolFor === 'function' ? { imageProtocol: imageProtocolFor({ ...provider, ...profile }, model) } : {}),
        providerModel: model,
        apiGroupId: profile?.id || '',
        apiGroupName: profile?.label || ''
      };
    };
    const rowsFor = (modes, operation, providerName) => {
      const provider = config[providerName];
      return modes.flatMap(mode => configuredModels(provider).flatMap(model => {
        const owners = (provider.profiles || []).filter(profile => profile.models.includes(model));
        if (owners.length < 2) return [row(mode, operation, model, model, providerName, model === provider.model, modelMetadataFor(provider, model))];
        return owners.filter(profile => profile.baseUrl && profile.apiKey).map((profile, index) => {
          const selection = `api-model:${encodeURIComponent(profile.id)}:${encodeURIComponent(model)}`;
          return row(mode, operation, selection, model, providerName, provider.model === selection || (model === provider.model && index === 0), modelMetadataFor(provider, model, profile));
        });
      }));
    };
    return [
      ...rowsFor(['creation', 'canvas'], 'video', 'video'),
      ...rowsFor(['creation', 'canvas'], 'llm', 'llm'),
      ...rowsFor(['long-script'], 'long-script', 'llm'),
      ...rowsFor(['creation', 'canvas', 'multi-angle'], 'image', 'image')
    ].filter(item => item.model);
  }

  function uploadProviderReference(file, provider, onProgress, signal) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      let settled = false;
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', cancel);
        if (error) reject(error); else resolve(result);
      };
      const cancel = () => { request.abort(); finish(new DOMException('上传已取消', 'AbortError')); };
      if (signal?.aborted) return cancel();
      request.open('POST', joinUrl(provider.baseUrl, provider.uploadPath), true);
      request.timeout = 600000;
      request.setRequestHeader('Authorization', `Bearer ${provider.apiKey}`);
      request.upload.onprogress = event => {
        if (settled) return;
        const percent = event.lengthComputable && event.total > 0 ? Math.round(event.loaded / event.total * 100) : null;
        onProgress?.(percent, { stage: percent === 100 ? 'processing' : 'uploading', loaded: event.loaded, total: event.lengthComputable ? event.total : null, localOnly: false });
      };
      request.onerror = () => finish(new Error('媒体上传连接失败，请检查网络或供应商跨域设置'));
      request.ontimeout = () => finish(new Error('媒体上传超时，请重试'));
      request.onabort = () => finish(new DOMException('上传已取消', 'AbortError'));
      request.onload = () => {
        let payload;
        try { payload = JSON.parse(request.responseText || '{}'); } catch { return finish(new Error('媒体上传响应不是有效JSON')); }
        if (request.status < 200 || request.status >= 300) return finish(new Error(payload?.error?.message || payload?.message || `媒体上传失败 HTTP ${request.status}`));
        const url = payload?.url || payload?.data?.url;
        try {
          if (!url || typeof url !== 'string') throw new Error();
          const parsed = new URL(url);
          if (parsed.username || parsed.password || parsed.hash || !['https:', 'http:'].includes(parsed.protocol)) throw new Error();
          if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) throw new Error();
        } catch { return finish(new Error('媒体上传未返回有效HTTPS素材地址')); }
        finish(null, url);
      };
      signal?.addEventListener('abort', cancel, { once: true });
      const body = new FormData();
      body.append('file', file, file.name || 'reference-media');
      onProgress?.(null, { stage: 'uploading', localOnly: false });
      try { request.send(body); } catch (error) { finish(error); }
    });
  }

  async function uploadReferenceMedia(file, onProgress, options = {}) {
    if (!file) throw new Error('请选择文件');
    const { signal } = options;
    signal?.throwIfAborted();
    const provider = options.operation ? configuredProvider(options.operation, options.model || '', options.apiProfileId || '') : null;
    if (provider && !provider.uploadPath) throw new Error('供应商未配置素材上传接口');
    onProgress?.(null, { stage: 'preparing', localOnly: !provider });
    const id = uid();
    // Keep binary media once; preview/replay metadata must not embed multi-MB base64 strings.
    const dataUrl = '';
    const record = { id, name: file.name || 'reference-media', type: String(file.type || '').split('/')[0] || 'file', mimeType: file.type || 'application/octet-stream', sizeBytes: file.size || 0, blob: file, dataUrl, providerUrls: {}, reference: `media://${id}`, createdAt: Date.now() };
    try {
      if (provider) {
        const url = await uploadProviderReference(file, provider, onProgress, signal);
        record.providerUrls[provider.cacheKey || provider.name] = url;
      }
      signal?.throwIfAborted();
      await dbPut('media', record);
      signal?.throwIfAborted();
      liveMedia.set(id, file);
      referencePreviewUrls.set(id, URL.createObjectURL(file));
      onProgress?.(100, { stage: 'completed', localOnly: !provider });
      return { id, name: record.name, mimeType: record.mimeType, sizeBytes: record.sizeBytes, url: referencePreviewUrls.get(id), reference: record.reference, uploadStatus: provider ? 'completed' : 'local' };
    } catch (error) {
      await dbDelete('media', id);
      liveMedia.delete(id);
      if (referencePreviewUrls.has(id)) URL.revokeObjectURL(referencePreviewUrls.get(id));
      referencePreviewUrls.delete(id);
      throw error;
    }
  }

  async function cacheGenerationMedia(taskId) {
    const task = await loadTask(taskId);
    if (!task) throw new Error('任务不存在');
    const source = task.operation === 'image' ? imageSources(task.output)[0] : videoSource(task.output);
    if (!source) return clone(task);
    const response = await fetch(source);
    if (!response.ok) throw new Error(`生成媒体读取失败 HTTP ${response.status}`);
    const blob = await response.blob();
    const id = uid();
    liveMedia.set(id, blob);
    task.output = { ...(task.output || {}), _localMedia: [{ id, mimeType: blob.type, sizeBytes: blob.size }] };
    await saveTask(task);
    return clone(task);
  }

  async function fetchMediaBlob(mediaId) {
    const live = liveMedia.get(mediaId);
    if (live instanceof Blob) return live;
    const media = await dbGet('media', mediaId);
    if (media?.blob instanceof Blob) return media.blob;
    if (media?.dataUrl) return fetch(media.dataUrl).then(response => response.blob());
    throw new Error('本地媒体不存在');
  }

  function normalizePrompt(payload, existing = {}) {
    const createdAt = existing.createdAt || Date.now();
    return {
      ...existing, id: existing.id || uid(), title: String(payload.title || existing.title || '未命名提示词'),
      prompt: String(payload.prompt ?? existing.prompt ?? ''), description: String(payload.description ?? existing.description ?? ''),
      category: String(payload.category || existing.category || '通用'), targetType: payload.targetType || existing.targetType || 'both',
      scope: 'private', tags: Array.isArray(payload.tags) ? payload.tags.map(String).filter(Boolean) : (existing.tags || []),
      isFavorite: payload.isFavorite ?? existing.isFavorite ?? false, usageCount: existing.usageCount || 0,
      canEdit: true, createdAt, updatedAt: Date.now()
    };
  }

  async function listLibraryPrompts() { return (await dbAll('prompts')).sort((a, b) => b.updatedAt - a.updatedAt); }
  async function createLibraryPrompt(payload) { const item = normalizePrompt(payload); await dbPut('prompts', item); return item; }
  async function updateLibraryPrompt(id, payload) { const item = normalizePrompt(payload, await dbGet('prompts', id) || { id }); await dbPut('prompts', item); return item; }
  async function deleteLibraryPrompt(id) { await dbDelete('prompts', id); return { id }; }
  async function copyLibraryPrompt(id) { const source = await dbGet('prompts', id); if (!source) throw new Error('提示词不存在'); return createLibraryPrompt({ ...source, title: `${source.title} 副本` }); }

  async function mediaRecord(id) {
    const item = await dbGet('media', id);
    if (!item) return null;
    const url = localMediaUrl(item.id) || (item.blob instanceof Blob ? URL.createObjectURL(item.blob) : item.dataUrl);
    return { id: item.id, name: item.name, type: item.type, mimeType: item.mimeType, sizeBytes: item.sizeBytes, url, reference: item.reference, createdAt: item.createdAt };
  }

  async function normalizeAsset(payload, existing = {}) {
    const ids = Array.isArray(payload.mediaIds) ? payload.mediaIds : (existing.media || []).map(item => item.id);
    const media = (await Promise.all(ids.map(mediaRecord))).filter(Boolean).map(item => ({ ...item, isCover: item.id === (payload.coverMediaId || existing.coverMediaId || ids[0]) }));
    return {
      ...existing, id: existing.id || uid(), name: String(payload.name || existing.name || '未命名资产'),
      description: String(payload.description ?? existing.description ?? ''), category: String(payload.category || existing.category || '其他'),
      scope: 'private', tags: Array.isArray(payload.tags) ? payload.tags.map(String).filter(Boolean) : (existing.tags || []),
      isFavorite: payload.isFavorite ?? existing.isFavorite ?? false, canEdit: true, media,
      primaryMedia: media.find(item => item.isCover) || media[0] || null, coverMediaId: payload.coverMediaId || existing.coverMediaId || ids[0] || null,
      createdAt: existing.createdAt || Date.now(), updatedAt: Date.now()
    };
  }

  async function listLibraryAssets() { return (await dbAll('assets')).sort((a, b) => b.updatedAt - a.updatedAt); }
  async function createLibraryAsset(payload) { const item = await normalizeAsset(payload); await dbPut('assets', item); return item; }
  async function updateLibraryAsset(id, payload) { const item = await normalizeAsset(payload, await dbGet('assets', id) || { id }); await dbPut('assets', item); return item; }
  async function deleteLibraryAsset(id) { await dbDelete('assets', id); return { id }; }
  async function copyLibraryAsset(id) { const source = await dbGet('assets', id); if (!source) throw new Error('资产不存在'); const item = { ...source, id: uid(), name: `${source.name} 副本`, createdAt: Date.now(), updatedAt: Date.now() }; await dbPut('assets', item); return item; }
  async function listLibraryUploads(limit = 100) {
    const assets = await dbAll('assets');
    const used = new Set(assets.flatMap(asset => (asset.media || []).map(item => item.id)));
    const rows = (await dbAll('media')).filter(item => !used.has(item.id)).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
    return Promise.all(rows.map(mediaRecord));
  }

  async function discoverProviderModels(name, profile = {}) {
    if (!profile.baseUrl || !profile.apiKey) throw new Error('请先填写 API 地址和 Key');
    const scoped = { ...DEFAULTS[name], ...profile, name, cacheKey: `${name}:${profile.id || 'draft'}` };
    let models = [];
    let modelMetadata = {};
    try {
      const body = await providerRequest(scoped, '/v1/models', { method: 'GET', timeoutMs: 30000 });
      const items = body?.data || body?.models || [];
      models = items.map(item => item?.id || item?.model || item).filter(Boolean).map(String);
      modelMetadata = Object.fromEntries(items.map(item => {
        const id = String(item?.id || item?.model || (typeof item === 'string' ? item : '')).trim();
        return id ? [id, extractDiscoveredModelMetadata(item)] : null;
      }).filter(Boolean));
    } catch (modelsError) {
      try {
        const usage = await providerRequest(scoped, '/api/usage/token/', { method: 'GET', timeoutMs: 30000 });
        models = Object.keys(usage?.data?.model_limits || {}).filter(model => usage.data.model_limits[model]);
      } catch {
        throw modelsError;
      }
    }
    models = uniqueModels(models);
    if (!models.length) throw new Error('连接成功，但这个 Key 没有返回可用模型');
    return { name, models, modelMetadata: normalizeModelMetadata(modelMetadata) };
  }

  async function testProvider(name, override = null) {
    const config = override || readConfig()[name];
    if (config.profiles?.length) {
      const results = await Promise.all(config.profiles.map(async profile => {
        if (!profile.baseUrl || !profile.apiKey) return { profile, ok: false, models: [], error: '未配置地址或 Key' };
        try {
          const { models } = await discoverProviderModels(name, profile);
          return { profile, ok: true, models };
        } catch (error) {
          return { profile, ok: false, models: [], error: error.message };
        }
      }));
      const failed = results.filter(result => !result.ok);
      const models = uniqueModels(results.flatMap(result => result.models));
      return {
        name,
        configured: true,
        ok: !failed.length,
        models,
        profiles: results,
        message: failed.length
          ? `${failed.map(result => result.profile.label).join('、')} 连接失败：${failed[0].error}`
          : `${results.length} 个 Key 均连接成功，可见 ${models.length} 个模型`
      };
    }
    if (!config.baseUrl || !config.apiKey) return { name, configured: false, ok: false, message: '未配置' };
    try {
      const { models } = await discoverProviderModels(name, config);
      return { name, configured: true, ok: true, models, message: models.length ? `连接成功，可见 ${models.length} 个模型` : '连接成功，但模型列表为空' };
    } catch (error) {
      return { name, configured: true, ok: false, message: error.message };
    }
  }

  async function request(path, options = {}) {
    const url = new URL(path, 'http://standalone.local');
    const method = String(options.method || 'GET').toUpperCase();
    let payload = {};
    try { payload = options.body ? JSON.parse(options.body) : {}; } catch {}
    if (url.pathname === '/api/pricing') return modelRows().map(item => ({ mode: item.mode, operation: item.operation, model: item.model, unit: item.operation === 'video' ? 'second' : item.operation === 'image' ? 'image' : 'request', credits: 0, unitCredits: 0, multiplier: 1, isActive: true }));
    if (url.pathname === '/api/pricing/preview') return pricingFor(payload);
    if (url.pathname === '/api/models') return modelRows();
    if (url.pathname === '/api/admin/users') return [];
    if (url.pathname === '/api/admin/providers' && method === 'GET') {
      const config = readConfig();
      return ['video', 'llm', 'image'].map(name => ({ id: name, name, base_url: config[name].baseUrl, enabled: true, metadata: { createPath: config[name].createPath, pollPathTemplate: config[name].pollPath, mediaUploadPath: config[name].uploadPath, models: config[name].models, profiles: config[name].profiles.map(profile => ({ ...profile, apiKey: '' })) } }));
    }
    if (url.pathname === '/api/admin/providers' && method === 'POST') {
      const name = payload.name;
      if (!['video', 'image', 'llm'].includes(name)) throw new Error('未知 API 类型');
      const current = readConfig()[name];
      const metadata = payload.metadata || {};
      let profiles = current.profiles;
      if (Array.isArray(metadata.profiles)) {
        const currentById = new Map((current.profiles || []).map(profile => [profile.id, profile]));
        profiles = metadata.profiles.map((profile, index) => {
          const previous = currentById.get(profile.id) || {};
          return normalizeProviderProfile({ ...previous, ...profile, apiKey: profile.apiKey || previous.apiKey }, index, name);
        });
      }
      const next = { ...current, baseUrl: normalizeBaseUrl(payload.baseUrl || current.baseUrl), apiKey: payload.apiKey || current.apiKey, createPath: metadata.createPath || current.createPath, pollPath: metadata.pollPathTemplate || current.pollPath, uploadPath: metadata.mediaUploadPath || current.uploadPath, models: Array.isArray(metadata.models) ? uniqueModels(metadata.models) : current.models, profiles };
      writeConfig({ [name]: next });
      return { id: name, name, base_url: next.baseUrl, enabled: true, metadata };
    }
    if (url.pathname === '/api/admin/pricing') return payload;
    if (url.pathname === '/api/admin/models') {
      const name = providerFor(payload.operation);
      const config = readConfig();
      const models = uniqueModels([...(config[name].models || []), payload.model]);
      const model = payload.isDefault === true || !config[name].model ? payload.model : config[name].model;
      writeConfig({ [name]: { ...config[name], model, models } });
      return payload;
    }
    if (url.pathname === '/api/admin/overview') return { userCount: 1, taskStatuses: [], ledgerTotals: [] };
    if (/^\/api\/admin\/(tasks|ledger|audit)$/.test(url.pathname)) return [];
    throw new Error(`纯前端版本不需要此服务端接口：${url.pathname}`);
  }

  const client = {
    request,
    login: async () => ({ accessToken: 'local', user: localUser }),
    register: async () => ({ accessToken: 'local', user: localUser }),
    restore: async () => true,
    logout: () => {},
    refreshWallet: async () => localWallet,
    getWalletLedger: async () => [],
    createGeneration,
    getSeedreamSize,
    getRegenerationSnapshot: taskId => {
      const snapshot = regenerationSnapshots.get(taskId);
      return snapshot ? clone(snapshot) : null;
    },
    getReferencePreview: async value => {
      const ref = typeof value === 'string' ? value : (value?.reference || value?.url || value?.source);
      if (typeof ref !== 'string' || !ref) throw new Error('参考素材已失效');
      if (!ref.startsWith('media://')) return ref;
      const mediaId = ref.slice('media://'.length);
      const media = await dbGet('media', mediaId);
      if (!media) throw new Error('参考素材已失效，请重新上传');
      if (!referencePreviewUrls.has(mediaId) && media.blob) referencePreviewUrls.set(mediaId, URL.createObjectURL(media.blob));
      return referencePreviewUrls.get(mediaId) || media.dataUrl || '';
    },
    validateGenerationReferences: async input => {
      for (const key of ['images', 'videos', 'audios']) {
        for (const value of input?.[key] || []) {
          const ref = typeof value === 'string' ? value : (value?.reference || value?.url || value?.source);
          if (!ref || (ref.startsWith('media://') && !await dbGet('media', ref.slice('media://'.length)))) {
            throw new Error('参考素材已失效，不能只发送文字，请重新上传');
          }
          if (ref.startsWith('blob:')) {
            try { const response = await fetch(ref); if (!response.ok) throw new Error(); }
            catch { throw new Error('参考素材已失效，不能只发送文字，请重新上传'); }
          }
        }
      }
      return true;
    },
    getGeneration,
    listGenerations,
    cacheGenerationMedia,
    fetchMediaBlob,
    cancelGeneration,
    getModels: async () => modelRows(),
    listLibraryPrompts,
    createLibraryPrompt,
    updateLibraryPrompt,
    deleteLibraryPrompt,
    copyLibraryPrompt,
    listLibraryAssets,
    createLibraryAsset,
    updateLibraryAsset,
    deleteLibraryAsset,
    copyLibraryAsset,
    listLibraryUploads,
    previewPricing: async payload => pricingFor(payload),
    waitForGeneration,
    uploadReferenceMedia,
    testProvider,
    discoverProviderModels,
    getConfig: readConfig,
    saveConfig: writeConfig,
    clearStoredConfig,
    isConfigured: hasAnyConfiguredProvider,
    getToken: () => 'local',
    getUser: () => localUser,
    getWallet: () => localWallet,
    isAuthenticated: () => true,
    isAdmin: () => true,
    baseUrl: ''
  };

  window.StandaloneBackendClient = client;

  document.addEventListener('DOMContentLoaded', () => {
    document.documentElement.classList.add('standalone-mode');
    document.body.classList.add('standalone-mode');
    const settings = document.getElementById('btnStandaloneSettings');
    settings?.addEventListener('click', () => window.openApiConfigModal?.());
    document.getElementById('btnTestStandaloneApis')?.addEventListener('click', async () => {
      const resultNode = document.getElementById('apiTestResult');
      const saved = readConfig();
      const entries = {
        video: { ...saved.video, baseUrl: document.getElementById('cfgApiBaseUrl')?.value.trim() || saved.video.baseUrl, apiKey: document.getElementById('cfgApiKey')?.value.trim() || saved.video.apiKey },
        llm: { ...saved.llm, baseUrl: document.getElementById('cfgLlmBaseUrl')?.value.trim() || saved.llm.baseUrl, apiKey: document.getElementById('cfgLlmApiKey')?.value.trim() || saved.llm.apiKey },
        image: (() => {
          const currentProfiles = new Map((saved.image.profiles || []).map(profile => [profile.id, profile]));
          const primary = currentProfiles.get('gpt-image') || saved.image.profiles?.[0] || {};
          const image2 = currentProfiles.get('gpt-image-2') || saved.image.profiles?.find(profile => profile.models.includes('gpt-image-2')) || {};
          const nano = currentProfiles.get('nano-banana') || saved.image.profiles?.find(profile => profile.models.includes('nano-banana-2')) || {};
          const profiles = [
            normalizeImageProfile({ ...primary, id: 'gpt-image', label: 'GPT Image 2.5', baseUrl: document.getElementById('cfgImageBaseUrl')?.value.trim() || primary.baseUrl || saved.image.baseUrl, apiKey: document.getElementById('cfgImageApiKey')?.value.trim() || primary.apiKey || saved.image.apiKey, models: document.getElementById('cfgImageModel')?.value || primary.models }),
            normalizeImageProfile({ ...image2, id: 'gpt-image-2', label: 'GPT Image 2', baseUrl: document.getElementById('cfgImage2BaseUrl')?.value.trim() || image2.baseUrl || saved.image.baseUrl, apiKey: document.getElementById('cfgImage2ApiKey')?.value.trim() || image2.apiKey || saved.image.apiKey, models: document.getElementById('cfgImage2Models')?.value || image2.models }),
            normalizeImageProfile({ ...nano, id: 'nano-banana', label: 'Nano Banana', baseUrl: document.getElementById('cfgNanoImageBaseUrl')?.value.trim() || nano.baseUrl, apiKey: document.getElementById('cfgNanoImageApiKey')?.value.trim() || nano.apiKey, models: document.getElementById('cfgNanoImageModels')?.value || nano.models })
          ];
          return normalizeImageConfig({ ...saved.image, profiles, models: profiles.flatMap(profile => profile.models) });
        })()
      };
      if (resultNode) { resultNode.className = 'api-test-status'; resultNode.textContent = '正在分别测试视频、LLM 和图片 API…'; }
      const tests = await Promise.all(['video', 'llm', 'image'].map(name => testProvider(name, entries[name])));
      const failed = tests.filter(item => item.configured && !item.ok);
      if (resultNode) {
        resultNode.className = `api-test-status ${failed.length ? 'error' : 'success'}`;
        resultNode.textContent = tests.map(item => `${item.name === 'video' ? '视频' : item.name === 'image' ? '图片' : 'LLM'}：${item.message}`).join(' ｜ ');
      }
    });
  });
})();
