// The browser host's fast WebGPU imports (src/wgpu/fast-imports.js) make the
// same binding calls, with the same arguments, as the glue's functions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFastImports, fastImportsEnabled, FAST_IMPORT_NAMES } from '../src/wgpu/fast-imports.js';

function fixture() {
  const calls = [];
  const rec = (who) => new Proxy({}, { get: (_, m) => (...a) => calls.push([who, m, ...a.map(x => (Array.isArray(x) ? [...x] : x))]) });
  const mem = { buf: new ArrayBuffer(4096) };
  const Module = {
    WebGPU: { Internals: { jsObjects: [] }, IndexFormat: [, 'uint16', 'uint32'] },
    HEAPU8: new Uint8Array(mem.buf), HEAPU32: new Uint32Array(mem.buf),
  };
  const objs = Module.WebGPU.Internals.jsObjects;
  objs[64] = rec('passA'); objs[128] = rec('pipe'); objs[256] = rec('group'); objs[512] = rec('buf'); objs[1024] = rec('queue');
  let refreshes = 0;
  const refresh = () => { refreshes++; Module.HEAPU8 = new Uint8Array(mem.buf); Module.HEAPU32 = new Uint32Array(mem.buf); };
  const fast = createFastImports(Module, refresh);
  return { calls, Module, objs, mem, fast, rec, refreshes: () => refreshes };
}

test('every fast import has its glue name', () => {
  const { fast } = fixture();
  assert.deepEqual(Object.keys(fast.imports).sort(), [...FAST_IMPORT_NAMES].sort());
  for (const n of FAST_IMPORT_NAMES) assert.match(n, /^wgpu[A-Z]/);
});

test('the arguments the glue passes', () => {
  const { calls, Module, objs, fast } = fixture();
  const f = fast.imports;
  f.wgpuRenderPassEncoderSetPipeline(64, 128);
  f.wgpuRenderPassEncoderSetBindGroup(64, 1, 256, 0, 0);
  Module.HEAPU32[100] = 768; Module.HEAPU32[101] = 1024;
  f.wgpuRenderPassEncoderSetBindGroup(64, 2, 256, 2, 400);
  f.wgpuRenderPassEncoderSetBindGroup(64, 0, 0, 0, 0);
  f.wgpuRenderPassEncoderSetVertexBuffer(64, 3, 512, 32n, -1n);       // WGPU_WHOLE_SIZE: no size
  f.wgpuRenderPassEncoderSetVertexBuffer(64, 0, 512, 0n, 48n);
  f.wgpuRenderPassEncoderSetIndexBuffer(64, 512, 2, 0n, -1n);
  f.wgpuRenderPassEncoderDraw(64, 3, 1, -1, 2);                     // u32 first vertex
  f.wgpuRenderPassEncoderDrawIndexed(64, 36, 4, 6, -5, 7);           // base vertex is signed
  f.wgpuRenderPassEncoderDrawIndirect(64, 512, 16n);
  f.wgpuRenderPassEncoderDrawIndexedIndirect(64, 512, 20n);
  Module.HEAPU8.set([1, 2, 3, 4], 200);
  f.wgpuQueueWriteBuffer(1024, 512, 8n, 200, 4);
  assert.deepEqual(calls.map(c => c.map(x => (x === objs[128] ? 'PIPE' : x === objs[256] ? 'GROUP' : x === objs[512] ? 'BUF' : x instanceof Uint8Array ? [...x] : x))), [
    ['passA', 'setPipeline', 'PIPE'],
    ['passA', 'setBindGroup', 1, 'GROUP'],
    ['passA', 'setBindGroup', 2, 'GROUP', [768, 1024]],
    ['passA', 'setBindGroup', 0, undefined],
    ['passA', 'setVertexBuffer', 3, 'BUF', 32, undefined],
    ['passA', 'setVertexBuffer', 0, 'BUF', 0, 48],
    ['passA', 'setIndexBuffer', 'BUF', 'uint32', 0, undefined],
    ['passA', 'draw', 3, 1, 4294967295, 2],
    ['passA', 'drawIndexed', 36, 4, 6, -5, 7],
    ['passA', 'drawIndirect', 'BUF', 16],
    ['passA', 'drawIndexedIndirect', 'BUF', 20],
    ['queue', 'writeBuffer', 'BUF', 8, [1, 2, 3, 4], 0, 4],
  ]);
});

test('a pass encoder at an address used again is the new one once the table changes', () => {
  const { calls, objs, fast, rec } = fixture();
  fast.imports.wgpuRenderPassEncoderDraw(64, 3, 1, 0, 0);
  objs[64] = rec('passB');   // the old pass let go, a new one made at its address
  fast.forget();             // (the host calls this from the table's made / released hooks)
  fast.imports.wgpuRenderPassEncoderDraw(64, 3, 1, 0, 0);
  assert.deepEqual(calls.map(c => c[0]), ['passA', 'passB']);
});

test('memory read past the views refreshes them (a grown memory)', () => {
  const { calls, Module, mem, fast, refreshes } = fixture();
  const old = new ArrayBuffer(4096);
  Module.HEAPU8 = new Uint8Array(old, 0, 64); Module.HEAPU32 = new Uint32Array(old, 0, 16);   // views of the memory before it grew
  new Uint32Array(mem.buf)[500] = 9;
  fast.imports.wgpuRenderPassEncoderSetBindGroup(64, 0, 256, 1, 2000);
  assert.equal(refreshes(), 1);
  assert.deepEqual(calls[0][4], [9]);
  new Uint8Array(mem.buf)[3000] = 7;
  Module.HEAPU8 = new Uint8Array(old, 0, 64);
  fast.imports.wgpuQueueWriteBuffer(1024, 512, 0n, 3000, 1);
  assert.equal(refreshes(), 2);
  assert.deepEqual([...calls[1][4]], [7]);
  // reads inside the views refresh nothing
  fast.imports.wgpuQueueWriteBuffer(1024, 512, 0n, 3000, 1);
  assert.equal(refreshes(), 2);
});

test('WASMCART_WGPU_FAST_IMPORTS=0 and fastImports: false turn them off', () => {
  const was = process.env.WASMCART_WGPU_FAST_IMPORTS;
  try {
    delete process.env.WASMCART_WGPU_FAST_IMPORTS;
    assert.equal(fastImportsEnabled(undefined), true);
    assert.equal(fastImportsEnabled(false), false);
    process.env.WASMCART_WGPU_FAST_IMPORTS = '0';
    assert.equal(fastImportsEnabled(undefined), false);
  } finally {
    if (was === undefined) delete process.env.WASMCART_WGPU_FAST_IMPORTS; else process.env.WASMCART_WGPU_FAST_IMPORTS = was;
  }
});
