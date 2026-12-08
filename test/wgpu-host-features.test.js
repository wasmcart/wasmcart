// The host's WebGPU device carries the compressed texture features the adapter
// has (SPEC.md, "The host owns the GPU"): texture-compression-bc,
// texture-compression-bc-sliced-3d, texture-compression-etc2 and
// texture-compression-astc, each only where the adapter reports it.
//
// The first tests need no GPU: createWgpuSession runs on a fake adapter that
// records the device request. The last ones run wgpubc7.wasc (its C source is
// beside it in test/fixtures) on webgpu-node's real adapter and skip where
// there is none, or where the adapter has no texture-compression-bc. Each
// check has a control that must fail it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CartHost } from '../index.js';
import { createWgpuSession, hostDeviceDescriptor, WGPU_HOST_OPTIONAL_FEATURES } from '../src/wgpu/host.js';
import manifestPromise from '../src/wgpu/glue-loader.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = name => path.join(HERE, 'fixtures', name);

const BC = 'texture-compression-bc';
const ALL = ['texture-compression-bc', 'texture-compression-bc-sliced-3d', 'texture-compression-etc2', 'texture-compression-astc'];

// --- the descriptor ---

test('the host device asks for each compressed texture feature the adapter has, and no other', () => {
  assert.deepEqual([...WGPU_HOST_OPTIONAL_FEATURES], ALL);
  const all = { features: new Set([...ALL, 'timestamp-query', 'shader-f16', 'core-features-and-limits']) };
  assert.deepEqual(hostDeviceDescriptor(all), { requiredFeatures: ALL });
  const bcOnly = { features: new Set([BC, 'float32-filterable']) };
  assert.deepEqual(hostDeviceDescriptor(bcOnly), { requiredFeatures: [BC] });
});

test('control: an adapter with none of them gets the plain floor, and sliced-3d never comes without bc', () => {
  assert.deepEqual(hostDeviceDescriptor({ features: new Set(['timestamp-query']) }), { requiredFeatures: [] });
  assert.deepEqual(hostDeviceDescriptor({ features: new Set() }), { requiredFeatures: [] });
  // sliced-3d depends on bc: asking for it alone would fail the request
  assert.deepEqual(hostDeviceDescriptor({ features: new Set(['texture-compression-bc-sliced-3d', 'texture-compression-etc2']) }),
    { requiredFeatures: ['texture-compression-etc2'] });
});

// --- a session on a fake adapter (no GPU) ---

/** A GPUDevice stand-in with exactly the features it was asked for. */
function fakeDevice(desc) {
  return { features: new Set(desc?.requiredFeatures || []), limits: {}, lost: new Promise(() => {}), destroy() {}, queue: {} };
}

/** An adapter with `features` that records each requestDevice descriptor. */
function fakeAdapter(features) {
  const requests = [];
  const adapter = {
    features: new Set(features),
    limits: {},
    info: { vendor: 'fake', architecture: '', device: 'fake adapter', description: '' },
    featureLevel: 'core',
    async requestDevice(desc) {
      requests.push(desc);
      // as a real adapter: a feature it lacks fails the request
      for (const f of desc?.requiredFeatures || []) if (!this.features.has(f)) throw new TypeError(`${f} is not supported`);
      return fakeDevice(desc);
    },
  };
  return { adapter, requests };
}

async function fakeSession(features) {
  const { manifest } = await manifestPromise();
  const globals = Object.fromEntries(manifest.globals.map(name => [name, function () {}]));
  const { adapter, requests } = fakeAdapter(features);
  const gpu = { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => 'rgba8unorm', wgslLanguageFeatures: new Set() };
  const createCanvas = () => ({ getContext: () => ({ configure() {}, unconfigure() {}, getCurrentTexture() {} }) });
  const session = await createWgpuSession({ moduleImports: [], gpu, adapter, createCanvas, width: 4, height: 4, globals });
  return { session, requests };
}

test('on an adapter with texture-compression-bc the cart-visible device has it', async () => {
  const { session, requests } = await fakeSession([BC, 'texture-compression-astc', 'timestamp-query']);
  assert.equal(requests.length, 1, 'one device');
  assert.deepEqual(requests[0].requiredFeatures, [BC, 'texture-compression-astc']);
  assert.ok(session.device.features.has(BC), 'emscripten_webgpu_get_device()\'s device has BC');
  assert.ok(!session.device.features.has('timestamp-query'), 'other optional features stay off');
});

test('control: on an adapter without it the device lacks it, and creation still succeeds', async () => {
  const { session, requests } = await fakeSession(['texture-compression-etc2']);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].requiredFeatures, ['texture-compression-etc2']);
  assert.equal(session.device.features.has(BC), false);
  const none = await fakeSession([]);
  assert.deepEqual(none.requests[0].requiredFeatures, []);
  assert.equal(none.session.device.features.size, 0, 'the plain floor');
});

// --- a cart on the real adapter ---

const SOLID = [255, 129, 65]; // the BC7 block's colour (wgpubc7.c)
const near = (a, b, tol = 2) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

/** wgpubc7.wasc on webgpu-node, with `gpu` wrapping the adapters it hands out. */
async function runBc7(t, { hideBc = false } = {}) {
  let createGPU, globals;
  try { ({ createGPU, globals } = await import('webgpu-node')); } catch (e) { t.skip(`no webgpu-node: ${e.message}`); return null; }
  const real = createGPU();
  let adapters = 0;
  // Each adapter the host (or the cart, through the host) asks for is
  // counted. With hideBc its features leave texture-compression-bc out, as an
  // adapter without it would.
  const gpu = {
    async requestAdapter(o) {
      const a = await real.requestAdapter(o);
      if (!a) return null;
      adapters++;
      if (!hideBc) return a;
      const features = new Set([...a.features].filter(f => !f.startsWith('texture-compression-bc')));
      return new Proxy(a, { get(target, prop) {
        if (prop === 'features') return features;
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      } });
    },
    getPreferredCanvasFormat: () => real.getPreferredCanvasFormat(),
    get wgslLanguageFeatures() { return real.wgslLanguageFeatures; },
  };
  const probe = await real.requestAdapter({ featureLevel: 'core' }) || await real.requestAdapter({ featureLevel: 'compatibility' });
  if (!probe) { t.skip('no WebGPU adapter'); return null; }
  if (!probe.features.has(BC)) { t.skip('this adapter has no texture-compression-bc'); return null; }
  const host = new CartHost();
  await host.load(fixture('wgpubc7.wasc'), { gpu, gpuGlobals: globals });
  return { host, adapters: () => adapters };
}

const field = (host, name) => host.readDebugValue(name).value;

/** Frames until the cart's device request has an answer (it arrives between frames). */
async function settle(host) {
  for (let i = 0; i < 400 && field(host, 'bc.request') === 0; i++) {
    host.runFrame();
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  for (let i = 0; i < 4; i++) { host.runFrame(); await new Promise(resolve => setTimeout(resolve, 5)); }
}

async function centre(host) {
  const f = await host.readGpuFrame();
  const i = ((f.height >> 1) * f.width + (f.width >> 1)) * 4;
  return [...f.data.slice(i, i + 3)];
}

test('a cart samples a BC7 texture it uploads on the host device, and its BC request gets that device back', async (t) => {
  const r = await runBc7(t);
  if (!r) return;
  const { host } = r;
  try {
    await settle(host);
    assert.equal(field(host, 'bc.host'), 1, 'wgpuDeviceHasFeature(host device, BC) in wc_init');
    assert.equal(field(host, 'bc.request'), 1, 'its wgpuAdapterRequestDevice for BC was granted');
    assert.equal(field(host, 'bc.errors'), 0, 'no validation error');
    assert.equal(r.adapters(), 1, 'no second adapter or device: the request got the host device');
    assert.ok(host.getGpuDevice().features.has(BC));
    const px = await centre(host);
    assert.ok(near(px, SOLID), `the BC7 block's colour; got ${px}`);
  } finally {
    host.destroy();
  }
});

test('control: on an adapter that hides texture-compression-bc the cart sees no BC and its request needs a second device', async (t) => {
  const r = await runBc7(t, { hideBc: true });
  if (!r) return;
  const { host } = r;
  try {
    await settle(host);
    assert.equal(field(host, 'bc.host'), 0, 'the host device lacks BC');
    assert.ok(!host.getGpuDevice().features.has(BC));
    assert.equal(r.adapters(), 2, 'the BC request made a second adapter and device');
    const px = await centre(host);
    assert.equal(near(px, SOLID), false, `no BC7 colour without BC on the host device; got ${px}`);
  } finally {
    host.destroy();
  }
});
