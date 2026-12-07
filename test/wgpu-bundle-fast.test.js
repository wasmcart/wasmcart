// A render bundle encoder's calls and a pass's executeBundles served by the
// fast imports (src/wgpu/fast-imports.js), and the getters a cart asks of its
// objects, on the Node host's three paths: native-dawn (the default), the fast
// imports without it (the browser host's path), and the glue's general path.
//
// Fixtures (sources beside them in test/fixtures):
//   wgpugetters.wasc  a buffer's size, usage and map state, a texture's size
//                     and format, a query set's count, asked of objects bound
//                     in a pass and in a bundle; a buffer it released, asked
//                     once a test sets get.stale
//   wgpurelease.wasc  uses textures and buffers after releasing them (through
//                     a kept view, bind group or render bundle)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CartHost } from '../index.js';
import { createFastImports } from '../src/wgpu/fast-imports.js';
import { createReleaseTracker } from '../src/wgpu/release.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = name => path.join(HERE, 'fixtures', name);
const tick = () => new Promise(resolve => setImmediate(resolve));
const LOW_POWER = { powerPreference: 'low-power' };

// The Node host on one of its paths: 'native' (native-dawn serves the hot calls, the fast imports the rest),
// 'fast' (webgpu-node's binding through the fast imports), 'general' (every call through the glue).
async function load(name, mode) {
  const was = process.env.WASMCART_WGPU_FAST_IMPORTS;
  if (mode === 'general') process.env.WASMCART_WGPU_FAST_IMPORTS = '0'; else delete process.env.WASMCART_WGPU_FAST_IMPORTS;
  try {
    const host = new CartHost();
    let opts = {};
    if (mode !== 'native') {
      const wn = await import('webgpu-node');
      opts = { gpu: wn.createGPU(), gpuGlobals: wn.globals };
    }
    await host.load(fixture(name), { ...opts, adapterOptions: LOW_POWER });
    return host;
  } finally {
    if (was === undefined) delete process.env.WASMCART_WGPU_FAST_IMPORTS; else process.env.WASMCART_WGPU_FAST_IMPORTS = was;
  }
}

async function frames(host, n) {
  for (let i = 0; i < n; i++) { host.runFrame(); await tick(); }
  const f = await host.readGpuFrame();
  return { hash: createHash('sha256').update(f.data).digest('hex'), data: f.data, width: f.width };
}

test('the fast bundle imports make the glue\'s calls, with the same arguments', () => {
  const calls = [];
  const rec = (who) => new Proxy({}, { get: (_, m) => (...a) => calls.push([who, m, ...a.map(x => (Array.isArray(x) ? [...x] : x))]) });
  const mem = new ArrayBuffer(4096);
  const Module = { WebGPU: { Internals: { jsObjects: [] }, IndexFormat: [, 'uint16', 'uint32'] }, HEAPU8: new Uint8Array(mem), HEAPU32: new Uint32Array(mem) };
  const objs = Module.WebGPU.Internals.jsObjects;
  objs[64] = rec('enc'); objs[96] = rec('pass'); objs[128] = rec('pipe'); objs[256] = rec('group'); objs[512] = rec('buf');
  objs[768] = rec('bundleA'); objs[800] = rec('bundleB');
  const glue = { wgpuRenderBundleEncoderFinish: (e, d) => { calls.push(['glue', 'finish', e, d]); return 768; } };
  const fast = createFastImports(Module, () => {}, undefined, glue);
  const f = fast.imports;
  f.wgpuRenderBundleEncoderSetPipeline(64, 128);
  f.wgpuRenderBundleEncoderSetBindGroup(64, 1, 256, 0, 0);
  Module.HEAPU32[100] = 768; Module.HEAPU32[101] = 1024;
  f.wgpuRenderBundleEncoderSetBindGroup(64, 2, 256, 2, 400);
  f.wgpuRenderBundleEncoderSetVertexBuffer(64, 3, 512, 32n, -1n);
  f.wgpuRenderBundleEncoderSetVertexBuffer(64, 0, 512, 0n, 48n);
  f.wgpuRenderBundleEncoderSetIndexBuffer(64, 512, 1, 4n, -1n);
  f.wgpuRenderBundleEncoderDraw(64, 3, 1, -1, 2);
  f.wgpuRenderBundleEncoderDrawIndexed(64, 36, 4, -2, -5, 7);
  f.wgpuRenderBundleEncoderDrawIndirect(64, 512, 16n);
  f.wgpuRenderBundleEncoderDrawIndexedIndirect(64, 512, 20n);
  assert.equal(f.wgpuRenderBundleEncoderFinish(64, 0), 768);
  Module.HEAPU32[200] = 768; Module.HEAPU32[201] = 800; Module.HEAPU32[202] = 0;
  f.wgpuRenderPassEncoderExecuteBundles(96, 3, 800);
  f.wgpuRenderPassEncoderExecuteBundles(96, 0, 0);
  const name = x => (x === objs[128] ? 'PIPE' : x === objs[256] ? 'GROUP' : x === objs[512] ? 'BUF' : x === objs[768] ? 'A' : x === objs[800] ? 'B' : x);
  assert.deepEqual(calls.map(c => c.map(x => (Array.isArray(x) ? x.map(name) : name(x)))), [
    ['enc', 'setPipeline', 'PIPE'],
    ['enc', 'setBindGroup', 1, 'GROUP'],
    ['enc', 'setBindGroup', 2, 'GROUP', [768, 1024]],
    ['enc', 'setVertexBuffer', 3, 'BUF', 32, undefined],
    ['enc', 'setVertexBuffer', 0, 'BUF', 0, 48],
    ['enc', 'setIndexBuffer', 'BUF', 'uint16', 4, undefined],
    ['enc', 'draw', 3, 1, 4294967295, 2],
    ['enc', 'drawIndexed', 36, 4, 4294967294, -5, 7],
    ['enc', 'drawIndirect', 'BUF', 16],
    ['enc', 'drawIndexedIndirect', 'BUF', 20],
    ['glue', 'finish', 64, 0],
    ['pass', 'executeBundles', ['A', 'B', undefined]],
    ['pass', 'executeBundles', []],
  ]);
});

test('a bundle encoder\'s fast calls hold what they name, and its bundle holds it (release.js)', () => {
  class GPUTexture {} class GPUBuffer { destroy() { this.dead = true; } } class GPUTextureView {} class GPUBindGroup {}
  class GPURenderBundle {} class GPURenderBundleEncoder { constructor() { this.n = 0; } setVertexBuffer() {} setBindGroup() {} }
  class GPUCommandEncoder {} class GPUCommandBuffer {}
  const globals = { GPUTexture, GPUBuffer, GPUTextureView, GPUBindGroup, GPURenderBundle, GPURenderBundleEncoder, GPUCommandEncoder, GPUCommandBuffer };
  const objs = [];
  const Module = { WebGPU: { Internals: { jsObjects: objs }, IndexFormat: [] }, HEAPU8: new Uint8Array(64), HEAPU32: new Uint32Array(16) };
  const tracker = createReleaseTracker(globals, p => objs[p], () => {});
  const put = (p, o) => { objs[p] = o; tracker.made(o); fast.forget(); };
  const drop = (p) => { const o = objs[p]; delete objs[p]; tracker.released(o); fast.forget(); };
  const glue = { wgpuRenderBundleEncoderFinish: () => { put(30, new GPURenderBundle()); return 30; } };
  const fast = createFastImports(Module, () => {}, tracker, glue);
  put(10, new GPURenderBundleEncoder());
  put(20, new GPUBuffer());
  const buf = objs[20];
  fast.imports.wgpuRenderBundleEncoderSetVertexBuffer(10, 0, 20, 0n, -1n);
  fast.imports.wgpuRenderBundleEncoderFinish(10, 0);
  drop(10); drop(20);
  tracker.frameEnd();
  assert.equal(buf.dead, undefined, 'the bundle still uses the buffer the cart released');
  drop(30);
  tracker.frameEnd();
  assert.equal(buf.dead, true, 'destroyed once the bundle is released');
});

for (const mode of ['native', 'fast', 'general']) {
  test(`getters on objects a frame uses, ${mode} path`, async () => {
    const host = await load('wgpugetters.wasc', mode);
    try {
      await frames(host, 6);
      assert.equal(host.readDebugValue('get.frames').value, 6);
      assert.equal(host.readDebugValue('get.bad').value, 0, 'every getter answered what the cart asked for');
      assert.equal(host.readDebugValue('get.size').value, 24);
      assert.equal(host.readDebugValue('get.errors').value, 0);
    } finally { host.destroy(); }
  });
}

test('a getter on a buffer the cart released names the call and the cause', async () => {
  const host = await load('wgpugetters.wasc', 'fast');
  try {
    host.runFrame();
    host.writeDebugValue('get.stale', 1);
    assert.throws(() => host.runFrame(), (e) => {
      const all = `${e.message} ${e.cause?.message || ''}`;
      return /wgpuBufferGetSize/.test(all) && /not live/.test(all);
    });
  } finally { host.destroy(); }
});

test('bundles drawn through the fast imports draw the general path\'s frames byte for byte', async () => {
  const shots = {};
  for (const cart of ['wgpugetters.wasc', 'wgpurelease.wasc']) {
    for (const mode of ['general', 'fast', 'native']) {
      const host = await load(cart, mode);
      try {
        const a = await frames(host, 10);
        const b = await frames(host, 30);   // wgpurelease releases its kept bundle at frame 30
        shots[`${cart} ${mode}`] = [a.hash, b.hash];
        if (cart === 'wgpurelease.wasc') assert.equal(host.readDebugValue('rel.errors').value, 0);
      } finally { host.destroy(); }
    }
    assert.deepEqual(shots[`${cart} fast`], shots[`${cart} general`], `${cart}: fast against general`);
    assert.deepEqual(shots[`${cart} native`], shots[`${cart} general`], `${cart}: native against general`);
  }
});

test('released textures and buffers a bundle recorded through the fast imports stay usable, and go once unused', async () => {
  const host = await load('wgpurelease.wasc', 'fast');
  try {
    assert.equal(host._wgpu.fastImports, true);
    const px = (f, x, y) => [...f.data.slice((y * f.width + x) * 4, (y * f.width + x) * 4 + 3)];
    const before = await frames(host, 20);
    assert.deepEqual(px(before, 16, 48), [255, 255, 255], 'the kept bundle draws white');
    const destroyedBefore = host._wgpu.released.destroyed;
    const after = await frames(host, 20);
    assert.deepEqual(px(after, 16, 48), [0, 0, 0]);
    assert.ok(host._wgpu.released.destroyed - destroyedBefore >= 20 * 2 + 5);
    assert.equal(host.readDebugValue('rel.errors').value, 0);
  } finally { host.destroy(); }
});
