// wgpu/host.js - the host half of the `wgpu` capability, shared by CartHost
// (Node, on webgpu-node) and CartHostWeb (the browser's navigator.gpu).
//
// A WebGPU cart is an Emscripten build against Dawn's emdawnwebgpu port: the
// port's C++ half is inside the cart, and its JavaScript half is
// emdawnwebgpu-glue.mjs, generated from the same pinned release (see
// scripts/build-wgpu-glue.mjs). This module runs that glue for one cart:
//
//   - the glue's imports are handed to the cart's instantiation, and the cart's
//     instance is handed back to the glue (Emscripten's instantiateWasm hook);
//   - the device is the HOST's: emscripten_webgpu_get_device() returns it, and
//     a cart that requests an adapter and device gets the host's adapter and
//     that same device;
//   - the cart renders into the surface it creates from the selector
//     "#canvas": a host canvas the cart's own size, which the host reads back
//     and presents.
//
// Async results (buffer maps, error scopes, work-done) reach the cart on the
// host's event loop, never during a wc_render call.

import gluePromise from './glue-loader.js';
import { createCartAllocator } from '../cartMemory.js';
import { createReleaseTracker } from './release.js';
import { createFastImports, fastImportsEnabled, FAST_IMPORT_NAMES } from './fast-imports.js';

/**
 * The adapter request every host makes for a WebGPU cart: core WebGPU, where
 * an HDR scene can multisample and a depth texture can be read directly.
 * requestWgpuAdapter falls back to compatibility mode (GLES 3.1 / D3D11 class),
 * the tier's floor, when the GPU has no core adapter. A cart must still run on
 * that floor, so WASMCART_WGPU_FEATURE_LEVEL=compatibility (or the embedder's
 * `adapterOptions`) forces it: Dawn then enforces the restrictions even on a
 * Vulkan adapter, which is how a cart is tested against them.
 */
export const WGPU_ADAPTER_OPTIONS = Object.freeze({ featureLevel: 'core' });

const POWER_PREFERENCES = ['low-power', 'high-performance'];
const FEATURE_LEVELS = ['core', 'compatibility'];

function featureLevelEnv() {
  const env = typeof process !== 'undefined' ? process.env?.WASMCART_WGPU_FEATURE_LEVEL : undefined;
  if (env && !FEATURE_LEVELS.includes(env)) {
    throw new Error(`WASMCART_WGPU_FEATURE_LEVEL=${env}: expected ${FEATURE_LEVELS.join(' or ')}`);
  }
  return env || null;
}

/**
 * The adapter request for one cart: WGPU_ADAPTER_OPTIONS, then the
 * WASMCART_WGPU_FEATURE_LEVEL and WASMCART_WGPU_POWER environment variables
 * where there are any (Node hosts: 'low-power' or 'high-performance' picks the
 * GPU on a machine with two), then the embedder's `adapterOptions`. Host
 * configuration only: a cart cannot change it.
 * @param {object} [extra] - the embedder's adapterOptions
 */
export function wgpuAdapterOptions(extra) {
  const env = typeof process !== 'undefined' ? process.env?.WASMCART_WGPU_POWER : undefined;
  if (env && !POWER_PREFERENCES.includes(env)) {
    throw new Error(`WASMCART_WGPU_POWER=${env}: expected ${POWER_PREFERENCES.join(' or ')}`);
  }
  const level = featureLevelEnv();
  return { ...WGPU_ADAPTER_OPTIONS, ...(level ? { featureLevel: level } : {}), ...(env ? { powerPreference: env } : {}), ...extra };
}

/**
 * The adapter for one cart and the options that got it: core WebGPU, else
 * compatibility mode when nobody forced a level (a dual cart would otherwise
 * fall back to GL, and a WebGPU-only cart be refused, on a GPU that can run it).
 * @param {object} gpu - navigator.gpu or webgpu-node's GPU
 * @param {object} [extra] - the embedder's adapterOptions
 * @returns {Promise<{adapter: object|null, adapterOptions: object}>}
 */
export async function requestWgpuAdapter(gpu, extra) {
  let adapterOptions = wgpuAdapterOptions(extra);
  let adapter = await gpu.requestAdapter(adapterOptions);
  if (!adapter && !extra?.featureLevel && !featureLevelEnv()) {
    adapterOptions = { ...adapterOptions, featureLevel: 'compatibility' };
    adapter = await gpu.requestAdapter(adapterOptions);
  }
  return { adapter, adapterOptions };
}

/**
 * Which GPU an adapter is, for callers that must assert it (two-GPU
 * machines): GPUAdapterInfo's strings, plus the options it was requested with.
 */
export function describeAdapter(adapter, options) {
  const i = adapter?.info || {};
  return {
    vendor: i.vendor || '', architecture: i.architecture || '',
    device: i.device || '', description: i.description || '',
    featureLevel: adapter?.featureLevel || options?.featureLevel || '',
    powerPreference: options?.powerPreference || null,
  };
}

/**
 * The optional features the host's device carries where the adapter has them
 * (SPEC.md, "The host owns the GPU"): the compressed texture formats, so a cart
 * that ships BC, ETC2 or ASTC textures uploads them on the device
 * emscripten_webgpu_get_device() gives it, after checking each with
 * wgpuDeviceHasFeature. Only features the adapter reports are requested, so a
 * GPU without them still gets its device.
 */
export const WGPU_HOST_OPTIONAL_FEATURES = Object.freeze([
  'texture-compression-bc',
  'texture-compression-bc-sliced-3d',
  'texture-compression-etc2',
  'texture-compression-astc',
]);

/**
 * The descriptor the host's device is requested with: the floor (no required
 * limits) plus each of WGPU_HOST_OPTIONAL_FEATURES the adapter has.
 * texture-compression-bc-sliced-3d is only asked for with
 * texture-compression-bc, which it depends on.
 * @param {object} adapter - a GPUAdapter
 * @returns {{requiredFeatures: string[]}}
 */
export function hostDeviceDescriptor(adapter) {
  const has = f => !!adapter?.features?.has?.(f);
  const requiredFeatures = WGPU_HOST_OPTIONAL_FEATURES.filter(f => has(f)
    && (f !== 'texture-compression-bc-sliced-3d' || has('texture-compression-bc')));
  return { requiredFeatures };
}

/** True for a function name the WebGPU glue provides. */
export function isWgpuImportName(name) {
  return /^(wgpu|emwgpu)[A-Z]/.test(name) || name.startsWith('emscripten_webgpu_');
}

/** True if a module's import list makes it a WebGPU cart. */
export function importsWgpu(moduleImports) {
  return moduleImports.some(imp => imp.kind === 'function'
    && (imp.module === 'env' || imp.module === 'wgpu') && isWgpuImportName(imp.name));
}

/**
 * The binding for a GPU import the host did NOT select for a dual cart (one
 * importing both `gl` and WebGPU). It throws, naming the call: a cart that
 * ignored the host-info flag fails loudly instead of rendering nothing.
 * @param {string} name - the import's name
 * @param {'GL'|'WebGPU'} selected - what the host picked instead
 */
export function gpuImportTrap(name, selected) {
  return () => {
    throw new Error(`wasmcart: the cart called ${name}, but this host selected ${selected} for it. A cart importing both GPU APIs must read WC_HOST_FLAG_GPU_WGPU in host-info flags at wc_init and use only that API.`);
  };
}

/**
 * The default cart canvas: a host-owned texture behind the canvas API, the
 * WebGPU counterpart of the GL redirect FBO. The cart configures it and takes
 * its current texture exactly as with a real canvas; the host reads it back
 * or draws it into whatever it presents on (drawTo).
 *
 * Why not a real canvas: a browser hands a canvas's texture back to its
 * compositor at the end of the task, so a host could only read a frame in the
 * same task that drew it, and a headless Chromium was measured failing EVERY
 * later mapAsync on a device once it had taken a canvas texture. A texture the
 * host owns has neither problem and behaves the same in Node and a browser.
 *
 * Like a canvas, present() ends the frame: the next getCurrentTexture() is
 * another texture, so a cart cannot depend on last frame's contents here and
 * then break on a real canvas. The textures come from a ring, as a swap
 * chain's do (webgpu-node's offscreen canvas, 2746769): allocating and
 * destroying a full-size texture every frame cost ~90 us at 1280x720. A
 * presented texture comes back two presents later, so the next frame never
 * gets the one just presented; the ring is dropped on resize and reconfigure.
 *
 * A host presenting into a window the cart's size can have the cart draw
 * straight into the window's texture: setDirect(() => texture) makes
 * getCurrentTexture() return what the function gives (null: the ring's), so
 * no copy into the window is needed (drawTo then reports it drew nothing).
 */
export function createTextureCanvas(width, height) {
  let w = width, h = height, config = null, texture = null, direct = null, fromDirect = false;
  let spare = [];
  const drop = (recycle = false) => {
    const t = texture;
    texture = null;
    if (!t || fromDirect) { fromDirect = false; return; }
    if (recycle && spare.length < 3) spare.push(t); else t.destroy();
  };
  const flush = () => { drop(); for (const t of spare) t.destroy(); spare = []; };
  const canvas = {
    get width() { return w; },
    set width(v) { if (v !== w) { w = v; flush(); direct = null; } },
    get height() { return h; },
    set height(v) { if (v !== h) { h = v; flush(); direct = null; } },
    getContext: type => (type === 'webgpu' ? context : null),
    /** (host) draw straight into another texture of the canvas's size and
     *  configuration: fn() gives it, or null. Cleared when the canvas is
     *  resized or reconfigured. */
    setDirect(fn) { if (fn !== direct) { drop(); direct = fn; } },
    /** (host) a setDirect function is in place */
    get hasDirect() { return direct !== null; },
    /** (host) the current texture came from setDirect's function */
    get isDirect() { return fromDirect; },
  };
  const context = {
    canvas,
    configure(c) { flush(); direct = null; config = { ...c, viewFormats: [...(c.viewFormats || [])] }; },
    unconfigure() { flush(); direct = null; config = null; },
    getConfiguration() { return config ? { ...config } : null; },
    getCurrentTexture() {
      if (!config) throw new Error('the cart canvas is not configured');
      if (texture) return texture;
      const d = direct?.();
      if (d) { fromDirect = true; return (texture = d); }
      texture = (spare.length >= 2 ? spare.shift() : null) ?? config.device.createTexture({
        label: 'wasmcart cart canvas', size: [w, h, 1], format: config.format,
        usage: config.usage, viewFormats: config.viewFormats,
      });
      return texture;
    },
    present() { drop(true); },
    destroy() { flush(); config = null; },
  };
  return canvas;
}

// The cart's canvas always gets COPY_SRC (host readback) and TEXTURE_BINDING
// (host drawing it into a window), whatever usage the cart configured.
const HOST_USAGE = 0x01 /* COPY_SRC */ | 0x04 /* TEXTURE_BINDING */;

/**
 * Prepare a WebGPU session for one cart, before it is instantiated.
 *
 * @param {object} o
 * @param {WebAssembly.ModuleImportDescriptor[]} o.moduleImports
 * @param {object} o.gpu        - a navigator.gpu (browser) or webgpu-node GPU
 * @param {GPUAdapter} [o.adapter] - already requested from gpu; else requested here
 * @param {(w:number,h:number)=>object} [o.createCanvas] - makes a canvas with
 *   getContext('webgpu'); default createTextureCanvas (a host-owned texture)
 * @param {number} o.width      - initial canvas size (the cart's resolution)
 * @param {number} o.height
 * @param {GPURequestAdapterOptions} [o.adapterOptions]
 * @param {object} [o.globals] - where the WebGPU classes live (GPUValidationError, ...):
 *   globalThis in a browser, webgpu-node's `globals` in Node
 * @param {(msg:string)=>void} [o.log]
 * @param {(info:{reason:string,message:string})=>void} [o.onLost] - called once
 *   if the host's device is lost while the session is open (a driver reset, a
 *   GPU removed, or something destroying it); the host stops the cart then
 * @param {(handle:number, object:object)=>void} [o.onObject] - every WebGPU
 *   object the cart gets a handle to, with that handle (its pointer in cart
 *   memory): an embedder that serves some of the cart's WebGPU imports
 *   natively keeps its own handle -> object table (wasmcart-native)
 * @param {(handle:number, object:object)=>void} [o.onRelease] - the cart
 *   released its last reference to that handle
 * @param {boolean} [o.fastImports] - false keeps the hottest pass-encoder
 *   calls on the glue's general path (fast-imports.js; default on, as is
 *   WASMCART_WGPU_FAST_IMPORTS unless it is 0)
 */
// A call into t[name], for native-dawn's fallbacks (createWgpuSession). It is
// declared out here so its closure holds only t and name: a function declared
// inside the session shares the session's scope, cart Module and all.
function trampoline(t, name, arity) {
  switch (arity) {
    case 0: return () => t[name]();
    case 1: return (a) => t[name](a);
    case 2: return (a, b) => t[name](a, b);
    case 3: return (a, b, c) => t[name](a, b, c);
    case 4: return (a, b, c, d) => t[name](a, b, c, d);
    case 5: return (a, b, c, d, e) => t[name](a, b, c, d, e);
    case 6: return (a, b, c, d, e, f) => t[name](a, b, c, d, e, f);
    case 7: return (a, b, c, d, e, f, g) => t[name](a, b, c, d, e, f, g);
    case 8: return (a, b, c, d, e, f, g, h) => t[name](a, b, c, d, e, f, g, h);
    default: return (...args) => t[name](...args);
  }
}

export async function createWgpuSession({ moduleImports, gpu, adapter: givenAdapter, createCanvas = createTextureCanvas, width, height, adapterOptions, globals = globalThis, log = () => {}, onLost = () => {}, onObject = null, onRelease = null, wasmImports = null, fastImports: fastOption }) {
  const { factory, manifest } = await gluePromise();
  // The WebGPU classes the glue names as globals (GPUValidationError, ...):
  // window's in a browser, the implementation's own (webgpu-node `globals`)
  // in Node. Missing ones are a host bug, so say which.
  const missingClasses = manifest.globals.filter(c => typeof globals[c] !== 'function');
  if (missingClasses.length) throw new Error(`this host's WebGPU implementation does not provide ${missingClasses.join(', ')}; pass its classes as \`globals\``);

  // Every WebGPU function the cart imports must exist in this glue. A missing
  // one is a load error naming it, never a stub: a stubbed GPU call returns 0
  // and the cart renders nothing with no error anywhere.
  const wanted = moduleImports.filter(imp => imp.kind === 'function'
    && (imp.module === 'env' || imp.module === 'wgpu')
    && (isWgpuImportName(imp.name) || imp.name === 'emscripten_has_asyncify'));
  const known = new Set(manifest.imports);
  const missing = wanted.filter(imp => !known.has(imp.name)).map(imp => imp.name);
  if (missing.length) {
    throw new Error(`WebGPU cart imports ${missing.length} function(s) this host's glue (emdawnwebgpu ${manifest.release}) does not provide: ${missing.join(', ')}. Build the cart against emdawnwebgpu ${manifest.release}.`);
  }

  const requested = givenAdapter ? { adapter: givenAdapter, adapterOptions: wgpuAdapterOptions(adapterOptions) }
    : await requestWgpuAdapter(gpu, adapterOptions);
  const adapter = requested.adapter;
  const adapterOpts = requested.adapterOptions;
  if (!adapter) throw new Error('This host has no WebGPU adapter (check the GPU driver), so it cannot run a WebGPU cart');
  // The host's device has the default limits and, beyond the tier's floor,
  // the compressed texture features the adapter has (hostDeviceDescriptor):
  // that is what emscripten_webgpu_get_device() hands a cart. A cart that asks
  // for more through wgpuAdapterRequestDevice gets a device made for exactly
  // that request (see cartAdapter below), as in a browser; one asking only
  // for what this device has gets this device.
  const device = await adapter.requestDevice(hostDeviceDescriptor(adapter));
  const extraDevices = [];
  // The host's device lost while the cart runs: every WebGPU call after it
  // does nothing, so the host stops calling wc_render and tells its embedder
  // (docs/webgpu.md, "Errors and device loss"). Not when the host itself
  // destroyed it at teardown.
  let closed = false;
  let lost = null;
  device.lost.then(info => {
    if (closed) return;
    lost = { reason: info.reason || 'unknown', message: info.message || '' };
    log(`wasmcart: the WebGPU device was lost (${lost.reason}${lost.message ? ': ' + lost.message : ''}); the cart is stopped`);
    onLost(lost);
  });

  // The canvas the cart renders into. Its context is the real one, with
  // COPY_SRC forced into every configuration so frames can be read back.
  const canvas = createCanvas(width, height);
  const realContext = canvas.getContext('webgpu');
  if (!realContext) throw new Error('the host canvas has no WebGPU context');
  // Tracked here rather than read from getConfiguration(), which older
  // browsers lack.
  let configured = false;
  // The device the cart configured its canvas with: the host's, or one it
  // requested with more features or limits. Reads and draws use it.
  let canvasDevice = null;
  const context = new Proxy(realContext, {
    get(target, prop) {
      if (prop === 'configure') {
        return cfg => {
          target.configure({
            ...cfg,
            usage: (cfg.usage ?? 0x10) | HOST_USAGE,
            alphaMode: cfg.alphaMode === 'premultiplied' ? 'premultiplied' : 'opaque',
          });
          configured = true;
          canvasDevice = cfg.device;
        };
      }
      if (prop === 'unconfigure') return () => { configured = false; target.unconfigure(); };
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const cartCanvas = new Proxy(canvas, {
    get(target, prop) {
      if (prop === 'getContext') return type => (type === 'webgpu' ? context : null);
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });

  // The cart's view of navigator.gpu and its adapter. A request the host's
  // device already satisfies returns that device. One asking for features or
  // limits beyond it gets a new device with exactly those (from a fresh
  // adapter: a browser adapter makes one device only); a request the
  // hardware cannot meet fails, as in a browser. The host owns and destroys
  // both.
  const satisfies = desc => {
    for (const f of desc?.requiredFeatures || []) if (!device.features.has(f)) return false;
    for (const [k, v] of Object.entries(desc?.requiredLimits || {})) {
      if (v === undefined || v === null) continue;
      const have = device.limits[k];
      if (typeof have !== 'number') return false;
      // "min..." limits are better when lower (alignments); the rest higher.
      if (k.startsWith('min') ? have > v : have < v) return false;
    }
    return true;
  };
  const cartAdapter = new Proxy(adapter, {
    get(target, prop) {
      if (prop === 'requestDevice') {
        return async desc => {
          if (satisfies(desc)) return device;
          const fresh = await gpu.requestAdapter(adapterOpts);
          if (!fresh) throw new Error('no WebGPU adapter for the requested device');
          const d = await fresh.requestDevice(desc);
          extraDevices.push(d);
          return d;
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const cartGpu = {
    requestAdapter: async () => cartAdapter,
    getPreferredCanvasFormat: () => gpu.getPreferredCanvasFormat(),
    get wgslLanguageFeatures() { return gpu.wgslLanguageFeatures; },
  };
  const cartDocument = {
    querySelector: sel => (sel === '#canvas' || sel === 'canvas' ? cartCanvas : null),
    getElementById: id => (id === 'canvas' ? cartCanvas : null),
  };

  // Start the glue; it stops at instantiateWasm and hands over its imports.
  let gotImports, giveInstance;
  const importsReady = new Promise(resolve => { gotImports = resolve; });
  const Module = {
    wcNavigator: { gpu: cartGpu, userAgent: 'wasmcart' },
    wcDocument: cartDocument,
    wcGlobals: globals,
    preinitializedWebGPUDevice: device,
    print: log,
    printErr: log,
    instantiateWasm(info, receive) { gotImports(info); giveInstance = receive; return {}; },
  };
  const ready = factory(Module);
  const info = await importsReady;

  let memory = null;
  // The cart can grow its memory without the glue knowing (a standalone cart
  // grows inside wasm), which detaches the glue's typed-array views. Refresh
  // them on the way into every glue function and after every call back into
  // the cart.
  const refresh = () => {
    if (memory && Module.HEAPU8 && Module.HEAPU8.buffer !== memory.buffer) updateViews();
  };
  const updateViews = () => { Module.wcUpdateMemoryViews(); native?.memory(Module.HEAPU8); };
  // native-dawn's direct calls for the hot imports (see `env` below), or null
  let native = null;
  // The glue functions native-dawn falls back to, behind trampolines; destroy() empties it
  let glue = null;

  // Every allocation the glue makes in cart memory goes through the cart's
  // wc_alloc/wc_free (scripts/wgpu/glue-alloc.mjs; SPEC.md "Cart memory the
  // host writes"). The allocator is set at attach.
  let allocator = null;
  // The cart's glue call in progress, so an allocation error names it; none
  // means an async result or callback (an error message, a device loss).
  let inCall = null;
  // An allocation failure can happen inside an async callback (the glue's or
  // the cart's), where a throw reaches no caller: it is kept and thrown from
  // the host's next frame (takeFatal), so the cart stops with the reason.
  let fatal = null;
  const what = () => (inCall ? `WebGPU ${inCall}` : 'a WebGPU callback (an async result, error message or device loss)');
  const cartAlloc = (size, align) => {
    try {
      const p = allocator.alloc(size, align, what());
      refresh();
      return p;
    } catch (e) {
      fatal ??= e;
      throw e;
    }
  };
  // Emscripten's stack helpers, as heap allocations freed at the matching
  // restore: a scope per stackSave, released by stackRestore.
  const scopes = [];
  Module.wcAlloc = cartAlloc;
  // the glue's handleException: a cart-memory error from a callback is kept
  // for the next frame (true = handled); anything else the glue handles
  Module.wcAsyncError = e => (e?.name === 'CartMemoryError' ? ((fatal ??= e), true) : false);
  Module.wcFree = ptr => { allocator.free(ptr); };
  Module.wcScopeOpen = () => { scopes.push([]); return scopes.length; };
  Module.wcScopeAlloc = size => {
    const p = cartAlloc(size, 16);
    if (scopes.length) scopes[scopes.length - 1].push(p);
    return p;
  };
  Module.wcScopeClose = mark => {
    while (scopes.length >= mark && scopes.length) for (const p of scopes.pop()) allocator.free(p);
  };

  // Released textures and buffers are destroyed once nothing the cart still
  // holds uses them (release.js; the glue's hooks: scripts/wgpu/glue-release.mjs).
  const tracker = createReleaseTracker(globals, ptr => Module.WebGPU.Internals.jsObjects[ptr >>> 0],
    fn => { Module.WebGPU.wcRecord = fn; });
  // (the fast imports' remembered pass encoder is forgotten whenever the table changes)
  let fast = null;
  Module.wcGpuMade = (obj, ptr) => { fast?.forget(); tracker.made(obj); native?.register(ptr >>> 0, obj); onObject?.(ptr >>> 0, obj); };
  Module.wcGpuRelease = (obj, ptr) => { fast?.forget(); onRelease?.(ptr >>> 0, obj); native?.forget(ptr >>> 0); tracker.released(obj); };

  // The cart's imports: each glue function behind a wrapper of its own arity
  // (a rest-args wrapper allocated an array per call), refreshing the memory
  // views and naming the call for an allocation error. The few calls the
  // release tracker needs to see (release.js) get their own wrappers.
  const env = {};
  for (const { name } of wanted) env[name] = wrapImport(name, info.env[name]);
  // A frame's pass encoding (state, draws, dispatches) and buffer writes are
  // most of its calls. Through the glue each costs about 1.5 us: its handle
  // lookups and BigInt conversions, then the binding's argument conversion.
  // native-dawn's wasmImports serves them by calling Dawn's C API on the
  // objects the glue made (it learns each object's handle from the hooks
  // above), and hands any call it cannot serve to the glue's function.
  //
  // native-dawn holds each function it is given in a strong reference that it
  // drops only once its import functions are collected. The glue functions
  // reach this session, and the session holds those import functions: a cycle
  // through a GC root, so no WebGPU session was ever freed (each load kept its
  // GPU instance, device, every object it made and Dawn's threads; about
  // 240 MB a load on a server). It gets trampolines into `glue` instead, and
  // destroy() empties `glue`, which leaves the cycle nothing to hold.
  if (wasmImports) {
    glue = { ...env };
    const fallbacks = {};
    for (const name of Object.keys(glue)) fallbacks[name] = trampoline(glue, name, glue[name].length);
    native = wasmImports(fallbacks);
    for (const [name, fn] of Object.entries(native.imports)) env[name] = fn;
  }
  if (fastImportsEnabled(fastOption)) {
    // the hottest pass-encoder and bundle-encoder calls and buffer writes straight from the glue's object table
    // (fast-imports.js); with native-dawn, those it does not serve itself (the bundle encoder's)
    fast = createFastImports(Module, refresh, tracker, info.env);
    for (const name of FAST_IMPORT_NAMES) if (name in env && !native?.imports[name]) env[name] = fast.imports[name];
  }

  // A glue function that reads a property of a missing object (a handle the cart released, or never had: the
  // glue's table has no entry for it) throws a TypeError that names neither the call nor the cause; say both.
  function named(name, e) {
    if (!(e instanceof TypeError) || e.wcNamed) return e;
    const hint = /of (undefined|null)/.test(e.message)
      ? ': a WebGPU object it was passed is not live (the cart released it, or the handle was never made)' : '';
    const n = new TypeError(`WebGPU ${name}: ${e.message}${hint}`, { cause: e });
    n.wcNamed = true;
    return n;
  }

  function wrapImport(name, fn) {
    const enter = () => { refresh(); const outer = inCall; inCall = name; return outer; };
    if (name === 'wgpuTextureCreateView') {
      return (tex, desc) => { const o = enter(); try { return tracker.view(tex, () => fn(tex, desc)); } finally { inCall = o; } };
    }
    if (name === 'wgpuDeviceCreateBindGroup') {
      return (dev, desc) => { const o = enter(); try { return tracker.bindGroup(() => fn(dev, desc)); } finally { inCall = o; } };
    }
    if (name === 'wgpuSurfaceGetCurrentTexture') {
      return (surface, out) => { const o = enter(); try { return tracker.surfaceTexture(() => fn(surface, out)); } finally { inCall = o; } };
    }
    if (name.startsWith('wgpuRenderBundleEncoder')) {
      return (enc, ...rest) => { const o = enter(); try { return tracker.bundle(enc, () => fn(enc, ...rest)); } finally { inCall = o; } };
    }
    if (name === 'wgpuCommandEncoderFinish') {
      return (enc, desc) => { const o = enter(); try { return fn(enc, desc); } finally { tracker.finish(enc); inCall = o; } };
    }
    if (name === 'wgpuQueueSubmit') {
      return (queue, count, cbs) => { const o = enter(); try { return fn(queue, count, cbs); } finally { tracker.submit(count, cbs, Module.HEAPU32); inCall = o; } };
    }
    switch (fn.length) {
      case 0: return () => { const o = enter(); try { return fn(); } catch (e) { throw named(name, e); } finally { inCall = o; } };
      case 1: return (a) => { const o = enter(); try { return fn(a); } catch (e) { throw named(name, e); } finally { inCall = o; } };
      case 2: return (a, b) => { const o = enter(); try { return fn(a, b); } catch (e) { throw named(name, e); } finally { inCall = o; } };
      case 3: return (a, b, c) => { const o = enter(); try { return fn(a, b, c); } catch (e) { throw named(name, e); } finally { inCall = o; } };
      case 4: return (a, b, c, d) => { const o = enter(); try { return fn(a, b, c, d); } catch (e) { throw named(name, e); } finally { inCall = o; } };
      case 5: return (a, b, c, d, e) => { const o = enter(); try { return fn(a, b, c, d, e); } catch (e) { throw named(name, e); } finally { inCall = o; } };
      case 6: return (a, b, c, d, e, f) => { const o = enter(); try { return fn(a, b, c, d, e, f); } catch (e) { throw named(name, e); } finally { inCall = o; } };
      case 7: return (a, b, c, d, e, f, g) => { const o = enter(); try { return fn(a, b, c, d, e, f, g); } catch (e) { throw named(name, e); } finally { inCall = o; } };
      case 8: return (a, b, c, d, e, f, g, h) => { const o = enter(); try { return fn(a, b, c, d, e, f, g, h); } catch (e) { throw named(name, e); } finally { inCall = o; } };
      default: return (...args) => { const o = enter(); try { return fn(...args); } catch (e) { throw named(name, e); } finally { inCall = o; } };
    }
  }

  // One full-screen-triangle pipeline per target format, for drawTo(), and
  // its bind group per source texture (the canvas's ring of up to three).
  const blitters = new Map();
  const blitGroups = new WeakMap();
  function blitter(dev, format) {
    const key = format + (dev === device ? '' : ':extra');
    let b = blitters.get(key);
    if (b) return b;
    const module = dev.createShaderModule({ code: `
      struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
      @vertex fn vs(@builtin(vertex_index) i: u32) -> V {
        let p = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
        var v: V;
        v.pos = vec4f(p[i], 0, 1);
        v.uv = vec2f((p[i].x + 1) * 0.5, (1 - p[i].y) * 0.5);
        return v;
      }
      @group(0) @binding(0) var s: sampler;
      @group(0) @binding(1) var t: texture_2d<f32>;
      @fragment fn fs(v: V) -> @location(0) vec4f { return vec4f(textureSample(t, s, v.uv).rgb, 1); }
    ` });
    b = {
      pipeline: dev.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [{ format }] } }),
      sampler: dev.createSampler({ magFilter: 'nearest', minFilter: 'linear' }),
    };
    blitters.set(key, b);
    return b;
  }

  return {
    env,
    /** True when the hottest calls are served by fast-imports.js. */
    get fastImports() { return !!fast; },
    /** Which GPU the cart runs on (describeAdapter). */
    adapterInfo: describeAdapter(adapter, adapterOpts),
    /** The device the cart renders with: present windows on THIS one. */
    get device() { return canvasDevice || device; },
    context: realContext,
    canvas,

    /** Give the instantiated cart to the glue. memory: the cart's memory
     *  (exported, or the shared one a threaded cart imports). cartAllocator:
     *  the host's allocator for this cart (src/cartMemory.js), shared with
     *  its other paths; made from the cart's exports if not given. */
    async attach(instance, cartMemory, cartAllocator) {
      memory = cartMemory;
      allocator = cartAllocator || createCartAllocator({ getExports: () => instance.exports, getMemory: () => memory });
      const exports = { memory: cartMemory, __wasm_call_ctors: () => {} };
      for (const [name, value] of Object.entries(instance.exports)) {
        if (name === 'memory' || name === '_initialize') continue;
        exports[name] = typeof value === 'function'
          ? (...args) => { const r = value(...args); refresh(); return r; }
          : value;
      }
      giveInstance({ exports }, null);
      await ready;
      Module.WebGPU.wcRecord = null; // the release tracker's lookup recorder (none installed)
      updateViews();
    },

    /** Called before wc_render: ends the previous frame (a browser compositor
     *  does this itself; Node has none). */
    beginFrame() {
      if (closed || !configured) return;
      if (typeof realContext.present === 'function') realContext.present();
    },

    /** Called after wc_render returns, after the frame's last submit:
     *  destroys the textures and buffers the cart released that nothing
     *  uses (release.js). */
    endFrame() {
      if (!closed) tracker.frameEnd();
    },

    /** The last rendered frame as top-down RGBA, or null if the cart has not
     *  configured its canvas. Asynchronous: GPU readback always is. */
    //
    // The copy is encoded and submitted synchronously, at the call: the frame
    // read is the one current NOW, even if the caller runs more frames before
    // awaiting. Each call has its own buffer, so reads may overlap.
    readFrame() {
      if (closed || !configured) return Promise.resolve(null);
      const texture = realContext.getCurrentTexture();
      const w = texture.width, h = texture.height, format = texture.format;
      const bytesPerRow = Math.ceil(w * 4 / 256) * 256;
      const dev = canvasDevice || device;
      const buffer = dev.createBuffer({ size: bytesPerRow * h, usage: 0x0008 /* COPY_DST */ | 0x0001 /* MAP_READ */ });
      const encoder = dev.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow, rowsPerImage: h }, [w, h, 1]);
      dev.queue.submit([encoder.finish()]);
      return readMapped(buffer, w, h, bytesPerRow, format);
    },

    /** Draw the cart's current frame into `target` (another configured
     *  canvas context on this device, e.g. a window), scaled into `dst`
     *  ({x,y,w,h}, top-down target pixels; the whole target if omitted) on a
     *  black background. The caller presents the target. */
    drawTo(target, dst) {
      if (closed || !configured) return false;
      const source = realContext.getCurrentTexture();
      const out = target.getCurrentTexture();
      const dev = canvasDevice || device;
      const blit = blitter(dev, out.format);
      let cached = blitGroups.get(source);
      if (cached?.blit !== blit) {
        cached = { blit, group: dev.createBindGroup({
          layout: blit.pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: blit.sampler }, { binding: 1, resource: source.createView() }],
        }) };
        blitGroups.set(source, cached);
      }
      const bind = cached.group;
      const encoder = dev.createCommandEncoder();
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: out.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
      const r = dst || { x: 0, y: 0, w: out.width, h: out.height };
      const x = Math.max(0, Math.min(out.width, r.x)), y = Math.max(0, Math.min(out.height, r.y));
      const w = Math.max(1, Math.min(out.width - x, r.w)), h = Math.max(1, Math.min(out.height - y, r.h));
      pass.setViewport(x, y, w, h, 0, 1);
      pass.setPipeline(blit.pipeline);
      pass.setBindGroup(0, bind);
      pass.draw(3);
      pass.end();
      dev.queue.submit([encoder.finish()]);
      return true;
    },

    /** {reason, message} once the host's device was lost while the cart
     *  ran (not at teardown), else null. */
    get lost() { return lost; },

    /** Calls the direct Dawn imports served, and handed to the glue
     *  ({native, fallback, handles}); null without them. */
    get nativeImports() { return native ? native.stats() : null; },

    /** Textures and buffers destroyed after the cart released them (tests). */
    get released() { return tracker.stats(); },

    /** An allocation error from an async WebGPU callback (the cart has no
     *  allocator, or it failed), once; the host throws it from its next frame. */
    takeFatal() { const e = fatal; fatal = null; return e; },

    /** Release the device. Returns a promise that settles once Dawn has
     *  delivered device.lost, by which point every callback the cart still
     *  had pending (a mapAsync, an error scope) has been answered; an
     *  embedder tearing Node down must let it settle first, or Dawn's Node
     *  binding aborts on a promise destroyed unresolved. */
    destroy() {
      if (closed) return device.lost.then(() => {});
      closed = true;
      // The glue's async callbacks (a mapAsync, onSubmittedWorkDone, an error
      // scope, device loss) settle after this, some because of it: none may
      // reach a cart whose host is letting go of its memory
      // (scripts/wgpu/glue-closed.mjs).
      Module.wcClosed = true;
      try { realContext.unconfigure?.(); } catch {}
      try { realContext.destroy?.(); } catch {}
      for (const d of extraDevices) d.destroy();
      device.destroy();
      // Let go of everything a native handle could reach the cart through, so
      // this session, its device and Dawn's instance can be collected: Dawn
      // keeps each device's error handler (the glue's) and some object
      // wrappers, and native-dawn its fallbacks (see `glue` above).
      tracker.dispose();
      try { native?.dispose?.(); } catch {}
      if (glue) for (const name of Object.keys(glue)) delete glue[name];
      // The glue sets a fresh error handler when device.lost settles; on these
      // devices that assignment now lands on a no-op property instead.
      for (const d of [device, ...extraDevices]) {
        try {
          d.onuncapturederror = null;
          Object.defineProperty(d, 'onuncapturederror', { get: () => null, set() {}, configurable: true });
        } catch {}
      }
      return device.lost.then(() => {});
    },
  };

  async function readMapped(buffer, w, h, bytesPerRow, format) {
    try {
      try {
        await buffer.mapAsync(0x0001 /* READ */);
      } catch (e) {
        // the host was destroyed with this read in flight: no frame, no error
        if (closed) return null;
        throw e;
      }
      if (closed) return null;
      const mapped = new Uint8Array(buffer.getMappedRange());
      const out = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + w * 4), y * w * 4);
      buffer.unmap();
      if (format.startsWith('bgra')) {
        for (let i = 0; i < out.length; i += 4) { const b = out[i]; out[i] = out[i + 2]; out[i + 2] = b; }
      }
      return { width: w, height: h, data: out, format };
    } finally {
      buffer.destroy();
    }
  }
}
