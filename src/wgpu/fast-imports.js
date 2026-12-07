// wgpu/fast-imports.js - the hottest WebGPU imports of a frame, served
// straight from the glue's object table (the browser host's path; a Node host
// with native-dawn serves them in C instead).
//
// A frame's pass encoding is most of its WebGPU calls: Slop New York makes
// about 3,500 a frame (1,400 setBindGroup, 740 drawIndexed, 480 setPipeline,
// 400 setVertexBuffer, 250 setIndexBuffer). Through the general path each one
// passes the host's wrapper (the memory views refreshed, the call named for an
// allocation error, a try/finally) and then the glue's function (a lookup of
// every handle in the object table, the BigInt arguments checked). None of
// these calls allocates in cart memory and only setBindGroup's dynamic offsets
// and writeBuffer's data read it, so here:
//   - no wrapper: a call that never allocates needs no name, and the memory
//     views are checked only by the calls that read memory, against the end of
//     what they read (a grown memory leaves an unshared view detached, length
//     0, and a shared one shorter than the new memory: either way too short
//     for an address past the old end, which refreshes it);
//   - the pass encoder the calls name is looked up once while it stays the
//     same (forgotten whenever the table changes: an object made or let go
//     can reuse the address);
//   - the BigInt offsets converted as the glue converts them, without its
//     function call.
// A render bundle encoder's calls are served the same way (a renderer that
// records its draws into bundles makes them in place of the pass's), with the
// holds the release tracker keeps for them (release.js: what a bundle encoder
// names stays alive while the encoder, and the bundle it finishes, do) made
// directly instead of through the tracker's lookup recorder; and a pass's
// executeBundles reads its list into a reused array.
// The answers are the glue's: the same objects, arguments and order of calls.
// WASMCART_WGPU_FAST_IMPORTS=0 (Node) or the embedder's fastImports: false
// keeps every call on the general path.

const INT53_MAX = 9007199254740991n;
const INT53_MIN = -9007199254740991n;
const i53 = (n) => (n < INT53_MIN || n > INT53_MAX ? NaN : Number(n));

/** The fast imports' names (those the cart imports are replaced). */
export const FAST_IMPORT_NAMES = [
  'wgpuRenderPassEncoderSetPipeline',
  'wgpuRenderPassEncoderSetBindGroup',
  'wgpuRenderPassEncoderSetVertexBuffer',
  'wgpuRenderPassEncoderSetIndexBuffer',
  'wgpuRenderPassEncoderDraw',
  'wgpuRenderPassEncoderDrawIndexed',
  'wgpuRenderPassEncoderDrawIndirect',
  'wgpuRenderPassEncoderDrawIndexedIndirect',
  'wgpuQueueWriteBuffer',
  'wgpuRenderPassEncoderExecuteBundles',
  'wgpuRenderBundleEncoderSetPipeline',
  'wgpuRenderBundleEncoderSetBindGroup',
  'wgpuRenderBundleEncoderSetVertexBuffer',
  'wgpuRenderBundleEncoderSetIndexBuffer',
  'wgpuRenderBundleEncoderDraw',
  'wgpuRenderBundleEncoderDrawIndexed',
  'wgpuRenderBundleEncoderDrawIndirect',
  'wgpuRenderBundleEncoderDrawIndexedIndirect',
  'wgpuRenderBundleEncoderFinish',
];

/** The release tracker's part the bundle calls use (release.js; none: no holds kept). */
const NO_HOLDS = { node: () => null, hold: () => {}, finished: () => {} };

/** True unless the environment turns the fast imports off. */
export function fastImportsEnabled(option) {
  if (option === false) return false;
  const env = typeof process !== 'undefined' ? process.env?.WASMCART_WGPU_FAST_IMPORTS : undefined;
  return env !== '0';
}

/**
 * The fast imports for one cart.
 * @param {object} Module - the glue's module (WebGPU.Internals.jsObjects and IndexFormat, read at the first call;
 *   HEAPU8, HEAPU32)
 * @param {() => void} refresh - brings the glue's memory views up to date
 * @param {{ node: (obj: object) => object|null, hold: (holder: object, obj: object) => void,
 *   finished: (encoder: object|null, bundle: object) => void }} [holds] - the release tracker's holds (release.js)
 * @param {Record<string, Function>} [glue] - the glue's own functions, for the calls that hand back to it
 *   (wgpuRenderBundleEncoderFinish: its label and the new handle)
 * @returns {{ imports: Record<string, Function>, forget: () => void }} forget: call when the object table changes
 */
export function createFastImports(Module, refresh, holds = NO_HOLDS, glue = {}) {
  // the glue's object table, taken at the first call: the glue publishes its WebGPU object once the cart's instance is
  // handed to it, after these functions are given to the instantiation
  let objs = null, indexFormat = null;
  const table = () => {
    objs = Module.WebGPU.Internals.jsObjects;
    indexFormat = Module.WebGPU.IndexFormat;
    return objs;
  };
  // the pass encoder of the last call (its handle, then the object)
  let lastPass = -1, pass = null;
  const passOf = (p) => {
    if (p !== lastPass) { lastPass = p; pass = (objs || table())[p]; }
    return pass;
  };
  const obj = (p) => (p ? (objs || table())[p >>> 0] : undefined);
  // the render bundle encoder of the last call, and its node in the release tracker (what it names is held)
  let lastEnc = -1, enc = null, encNode = null;
  const encOf = (p) => {
    if (p !== lastEnc) { lastEnc = p; enc = (objs || table())[p]; encNode = holds.node(enc); }
    return enc;
  };
  const held = (o) => { if (encNode && o) holds.hold(encNode, o); return o; };
  // executeBundles' list, reused (the binding copies it)
  const bundles = [];
  // dynamic offsets: one array per count, reused (the binding copies them)
  const offsets = [];
  const u32For = (end) => {
    let h = Module.HEAPU32;
    if (!h || end > h.length) { refresh(); h = Module.HEAPU32; }
    return h;
  };
  const u8For = (end) => {
    let h = Module.HEAPU8;
    if (!h || end > h.length) { refresh(); h = Module.HEAPU8; }
    return h;
  };
  const imports = {
    wgpuRenderPassEncoderSetPipeline: (p, pipeline) => { passOf(p >>> 0).setPipeline(obj(pipeline)); },
    wgpuRenderPassEncoderSetBindGroup: (p, index, group, count, offsPtr) => {
      const pe = passOf(p >>> 0);
      if (count == 0) { pe.setBindGroup(index, obj(group)); return; }
      const at = offsPtr >>> 2;
      const h = u32For(at + count);
      const a = offsets[count] ??= new Array(count);
      for (let i = 0; i < count; i++) a[i] = h[at + i];
      pe.setBindGroup(index, obj(group), a);
    },
    wgpuRenderPassEncoderSetVertexBuffer: (p, slot, buffer, offset, size) => {
      let s = i53(size);
      if (s == -1) s = undefined;
      passOf(p >>> 0).setVertexBuffer(slot, obj(buffer), i53(offset), s);
    },
    wgpuRenderPassEncoderSetIndexBuffer: (p, buffer, format, offset, size) => {
      let s = i53(size);
      if (s == -1) s = undefined;
      passOf(p >>> 0).setIndexBuffer(obj(buffer), indexFormat[format], i53(offset), s);
    },
    wgpuRenderPassEncoderDraw: (p, vertexCount, instanceCount, firstVertex, firstInstance) => {
      passOf(p >>> 0).draw(vertexCount, instanceCount, firstVertex >>> 0, firstInstance >>> 0);
    },
    wgpuRenderPassEncoderDrawIndexed: (p, indexCount, instanceCount, firstIndex, baseVertex, firstInstance) => {
      passOf(p >>> 0).drawIndexed(indexCount, instanceCount, firstIndex >>> 0, baseVertex, firstInstance >>> 0);
    },
    wgpuRenderPassEncoderDrawIndirect: (p, buffer, offset) => { passOf(p >>> 0).drawIndirect(obj(buffer), i53(offset)); },
    wgpuRenderPassEncoderDrawIndexedIndirect: (p, buffer, offset) => { passOf(p >>> 0).drawIndexedIndirect(obj(buffer), i53(offset)); },
    wgpuQueueWriteBuffer: (queue, buffer, offset, data, size) => {
      const end = data + size;
      obj(queue).writeBuffer(obj(buffer), i53(offset), u8For(end).subarray(data, end), 0, size);
    },
  };
  const glueFinish = glue.wgpuRenderBundleEncoderFinish;
  Object.assign(imports, {
    wgpuRenderPassEncoderExecuteBundles: (p, count, listPtr) => {
      const at = listPtr >>> 2;
      const h = u32For(at + count);
      const t = objs || table();
      bundles.length = count;
      for (let i = 0; i < count; i++) bundles[i] = h[at + i] ? t[h[at + i]] : undefined;
      passOf(p >>> 0).executeBundles(bundles);
    },
    wgpuRenderBundleEncoderSetPipeline: (e, pipeline) => { encOf(e >>> 0).setPipeline(obj(pipeline)); },
    wgpuRenderBundleEncoderSetBindGroup: (e, index, group, count, offsPtr) => {
      const be = encOf(e >>> 0);
      const g = held(obj(group));
      if (count == 0) { be.setBindGroup(index, g); return; }
      const at = offsPtr >>> 2;
      const h = u32For(at + count);
      const a = offsets[count] ??= new Array(count);
      for (let i = 0; i < count; i++) a[i] = h[at + i];
      be.setBindGroup(index, g, a);
    },
    wgpuRenderBundleEncoderSetVertexBuffer: (e, slot, buffer, offset, size) => {
      let s = i53(size);
      if (s == -1) s = undefined;
      const be = encOf(e >>> 0);
      be.setVertexBuffer(slot, held(obj(buffer)), i53(offset), s);
    },
    wgpuRenderBundleEncoderSetIndexBuffer: (e, buffer, format, offset, size) => {
      let s = i53(size);
      if (s == -1) s = undefined;
      const be = encOf(e >>> 0);
      be.setIndexBuffer(held(obj(buffer)), indexFormat[format], i53(offset), s);
    },
    wgpuRenderBundleEncoderDraw: (e, vertexCount, instanceCount, firstVertex, firstInstance) => {
      encOf(e >>> 0).draw(vertexCount, instanceCount, firstVertex >>> 0, firstInstance >>> 0);
    },
    wgpuRenderBundleEncoderDrawIndexed: (e, indexCount, instanceCount, firstIndex, baseVertex, firstInstance) => {
      encOf(e >>> 0).drawIndexed(indexCount, instanceCount, firstIndex >>> 0, baseVertex, firstInstance >>> 0);
    },
    wgpuRenderBundleEncoderDrawIndirect: (e, buffer, offset) => {
      const be = encOf(e >>> 0);
      be.drawIndirect(held(obj(buffer)), i53(offset));
    },
    wgpuRenderBundleEncoderDrawIndexedIndirect: (e, buffer, offset) => {
      const be = encOf(e >>> 0);
      be.drawIndexedIndirect(held(obj(buffer)), i53(offset));
    },
    // the glue's function (its label and the new handle; the table changes, so the encoder is forgotten), then
    // the bundle holds its encoder
    wgpuRenderBundleEncoderFinish: (e, desc) => {
      refresh();
      const encoder = obj(e);
      const ptr = glueFinish(e, desc);
      holds.finished(encoder, obj(ptr));
      return ptr;
    },
  });
  return { imports, forget: () => { lastPass = -1; pass = null; lastEnc = -1; enc = null; encNode = null; } };
}
