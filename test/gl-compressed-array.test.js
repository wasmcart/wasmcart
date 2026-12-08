// glCompressedTexImage3D and glGetStringi: declared by include/wasmcart.h,
// served by the GL host.
//
// An engine uploads a BC7 (EXT_texture_compression_bptc) 2D array texture a
// mip level at a time with glCompressedTexImage3D, after finding the format
// among glGetStringi(GL_EXTENSIONS, i). Both calls were served by every host
// but missing from wasmcart.h, so a cart built against the header did not
// compile. Each check below has a control that must fail it.
//
// The fixture is test/fixtures/bc7array.c (see its comment for the frame it
// draws); the GPU tests skip on a machine with no GL context.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CartHost } from '../index.js';
import { createWebGLImports } from '../src/webgl_imports.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HEADER = readFileSync(path.join(HERE, '..', 'include', 'wasmcart.h'), 'utf8');
const BC7ARRAY = path.join(HERE, 'fixtures', 'bc7array.wasc');

const GL_VENDOR = 0x1F00;
const GL_EXTENSIONS = 0x1F03;
const GL_TEXTURE_2D_ARRAY = 0x8C1A;
const GL_COMPRESSED_RGBA_BPTC_UNORM_EXT = 0x8E8C;

// --- the header ---

/** The `gl` imports a header declares with _GL_IMPORT. */
function headerGlImports(src) {
  return new Set([...src.matchAll(/^_GL_IMPORT\((gl\w+)\)\s+extern\b/gm)].map((m) => m[1]));
}

/** Header imports the JS host has no entry for. */
function missingFromHost(names, host) {
  return [...names].filter((n) => typeof host[n] !== 'function');
}

function fakeHost() {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const ctx = {
    getExtension: () => null, getSupportedExtensions: () => [], getParameter: () => 0,
  };
  return createWebGLImports({ getMemory: () => memory, ctx });
}

test('wasmcart.h declares glCompressedTexImage3D and glGetStringi with their GLES 3.0 signatures', () => {
  assert.match(HEADER, /^_GL_IMPORT\(glCompressedTexImage3D\) extern void glCompressedTexImage3D\(GLenum target, GLint level, GLenum internalformat, GLsizei width, GLsizei height, GLsizei depth, GLint border, GLsizei imageSize, const void\* data\);$/m);
  assert.match(HEADER, /^_GL_IMPORT\(glGetStringi\)\s+extern const unsigned char\* glGetStringi\(GLenum name, GLuint index\);$/m);
  assert.match(HEADER, /^#define GL_EXTENSIONS\s+0x1F03\b/m);
  assert.match(HEADER, /^#define GL_NUM_EXTENSIONS\s+0x821D\b/m);
});

test('every gl import wasmcart.h declares is served by the JS host', () => {
  const names = headerGlImports(HEADER);
  assert.ok(names.size > 100, `parsed ${names.size} _GL_IMPORT declarations`);
  assert.ok(names.has('glCompressedTexImage3D') && names.has('glGetStringi'));
  assert.deepEqual(missingFromHost(names, fakeHost()), []);
});

test('control: a header import the host lacks is reported', () => {
  const names = headerGlImports(HEADER + '\n_GL_IMPORT(glNotAHostCall) extern void glNotAHostCall(void);\n');
  assert.deepEqual(missingFromHost(names, fakeHost()), ['glNotAHostCall']);
});

// --- the JS host, against a recording context ---

// A context that has exactly `extensions`: getSupportedExtensions lists them
// and getExtension returns an object for each (null for the rest), as WebGL
// does. `enabled` records every getExtension that returned one.
function recordingHost(extensions = [], enabled = []) {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const calls = [];
  const ctx = {
    getExtension: (name) => (extensions.includes(name) ? (enabled.push(name), {}) : null),
    getSupportedExtensions: () => extensions, getParameter: () => 0,
    compressedTexImage3D: (...args) => calls.push(args),
  };
  let top = 32768;
  const allocator = { alloc: (size) => { const p = top; top += size; return p; } };
  return { memory, calls, gl: createWebGLImports({ getMemory: () => memory, ctx, allocator }) };
}

/** Did the host upload exactly `bytes` with these arguments? */
function uploadedExactly(calls, args, bytes) {
  if (calls.length !== 1) return false;
  const c = calls[0];
  const data = c.at(-1);
  return c.length === 8 && args.every((v, i) => c[i] === v)
    && data instanceof Uint8Array && data.length === bytes.length && data.every((b, i) => b === bytes[i]);
}

test('glCompressedTexImage3D uploads imageSize bytes of cart memory with every argument', () => {
  const { memory, calls, gl } = recordingHost();
  const ptr = 1024, size = 2 * 4 * 16; // 8x8, 2 layers of BC7: 4 blocks a layer
  const bytes = new Uint8Array(memory.buffer, ptr, size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 37 + 11) & 255;
  const args = [GL_TEXTURE_2D_ARRAY, 0, GL_COMPRESSED_RGBA_BPTC_UNORM_EXT, 8, 8, 2, 0];
  gl.glCompressedTexImage3D(...args, size, ptr);
  assert.ok(uploadedExactly(calls, args, bytes.slice()), JSON.stringify(calls.map((c) => c.slice(0, 7))));
});

test('control: an upload that was skipped, or read from the wrong place, fails the check', () => {
  const { memory, calls, gl } = recordingHost();
  const bytes = new Uint8Array(memory.buffer, 1024, 128);
  bytes.fill(7);
  const args = [GL_TEXTURE_2D_ARRAY, 0, GL_COMPRESSED_RGBA_BPTC_UNORM_EXT, 8, 8, 2, 0];
  assert.equal(uploadedExactly(calls, args, bytes.slice()), false, 'no upload');
  gl.glCompressedTexImage3D(...args, 128, 2048);
  assert.equal(uploadedExactly(calls, args, bytes.slice()), false, 'bytes from another address');
});

test('glCompressedTexImage3D with a null pointer allocates the level with imageSize zero bytes', () => {
  const { memory, calls, gl } = recordingHost();
  new Uint8Array(memory.buffer, 0, 64).fill(0xAA); // address 0 is not where a null upload reads
  gl.glCompressedTexImage3D(GL_TEXTURE_2D_ARRAY, 1, GL_COMPRESSED_RGBA_BPTC_UNORM_EXT, 4, 4, 2, 0, 32, 0);
  assert.equal(calls.length, 1);
  const data = calls[0].at(-1);
  assert.ok(data instanceof Uint8Array && data.length === 32 && data.every((b) => b === 0));
});

function cStringAt(memory, ptr) {
  const u8 = new Uint8Array(memory.buffer);
  let end = ptr;
  while (u8[end]) end++;
  return new TextDecoder().decode(u8.subarray(ptr, end));
}

/** Every glGetStringi(name, i) for i below GL_NUM_EXTENSIONS, as text ('' for a null pointer). */
function stringiNames(memory, gl, name) {
  const count = new Int32Array(memory.buffer, 512, 1);
  gl.glGetIntegerv(0x821D, 512);
  const out = [];
  for (let i = 0; i < count[0]; i++) {
    const p = gl.glGetStringi(name, i);
    out.push(p ? cStringAt(memory, p) : '');
  }
  return out;
}

test('glGetStringi(GL_EXTENSIONS, i) names every extension GL_NUM_EXTENSIONS counts', () => {
  const { memory, gl } = recordingHost(['EXT_texture_compression_bptc', 'EXT_color_buffer_float']);
  const names = stringiNames(memory, gl, GL_EXTENSIONS);
  assert.ok(names.length > 2, `GL_NUM_EXTENSIONS ${names.length}`);
  assert.ok(names.every((n) => n.length > 0), JSON.stringify(names));
  assert.ok(names.includes('GL_EXT_texture_compression_bptc'));
  assert.equal(gl.glGetStringi(GL_EXTENSIONS, names.length), 0, 'past the last index: null');
});

test('control: glGetStringi with a name other than GL_EXTENSIONS returns no names', () => {
  const { memory, gl } = recordingHost(['EXT_texture_compression_bptc']);
  const names = stringiNames(memory, gl, GL_VENDOR);
  assert.ok(names.length > 0);
  assert.equal(names.every((n) => n.length > 0), false);
});

// GL_EXTENSIONS lists a compressed format only when the context has it: a cart
// that finds GL_EXT_texture_compression_bptc there uploads BC7, and on a GPU
// without it the upload fails. Both strings (glGetString's list and
// glGetStringi's names) come from the same list.
const COMPRESSED_GL_NAMES = ['GL_EXT_texture_compression_bptc', 'GL_EXT_texture_compression_s3tc',
  'GL_EXT_texture_compression_dxt1', 'GL_EXT_texture_compression_rgtc', 'GL_EXT_texture_compression_s3tc_srgb',
  'GL_KHR_texture_compression_astc_ldr', 'WEBGL_compressed_texture_s3tc', 'EXT_texture_compression_bptc'];

function listedBoth(memory, gl) {
  const p = gl.glGetString(GL_EXTENSIONS);
  return { string: p ? cStringAt(memory, p).split(' ') : [], stringi: stringiNames(memory, gl, GL_EXTENSIONS) };
}

test('GL_EXTENSIONS lists no compressed format a context without them lacks', () => {
  const { memory, gl } = recordingHost(['EXT_color_buffer_float']);
  const { string, stringi } = listedBoth(memory, gl);
  assert.deepEqual(string, stringi, 'glGetString and glGetStringi list the same names');
  assert.ok(string.includes('GL_EXT_color_buffer_float'), 'what the context has is still listed');
  assert.deepEqual(COMPRESSED_GL_NAMES.filter((n) => string.includes(n)), [], JSON.stringify(string));
});

test('control: a context with BC7, S3TC and RGTC lists them under their GL names, enabled', () => {
  const enabled = [];
  const { memory, gl } = recordingHost(['EXT_texture_compression_bptc', 'WEBGL_compressed_texture_s3tc',
    'EXT_texture_compression_rgtc'], enabled);
  const { string, stringi } = listedBoth(memory, gl);
  assert.deepEqual(string, stringi);
  for (const n of ['GL_EXT_texture_compression_bptc', 'GL_EXT_texture_compression_s3tc',
    'GL_EXT_texture_compression_dxt1', 'GL_EXT_texture_compression_rgtc', 'WEBGL_compressed_texture_s3tc']) {
    assert.ok(string.includes(n), `${n} listed: ${JSON.stringify(string)}`);
  }
  assert.ok(!string.includes('GL_KHR_texture_compression_astc_ldr'), 'ASTC, which it lacks, is not');
  assert.deepEqual(enabled.sort(), ['EXT_texture_compression_bptc', 'EXT_texture_compression_rgtc',
    'WEBGL_compressed_texture_s3tc'], 'each listed one was enabled with getExtension');
});

test('a compressed extension the context lists but will not enable is not listed', () => {
  // getSupportedExtensions names it, getExtension refuses it: only what
  // getExtension returned counts
  const memory = new WebAssembly.Memory({ initial: 1 });
  const ctx = { getExtension: () => null, getSupportedExtensions: () => ['EXT_texture_compression_bptc'], getParameter: () => 0 };
  const gl = createWebGLImports({ getMemory: () => memory, ctx, allocator: { alloc: (n) => 32768 } });
  const { string } = listedBoth(memory, gl);
  assert.ok(!string.includes('GL_EXT_texture_compression_bptc') && !string.includes('EXT_texture_compression_bptc'), JSON.stringify(string));
});

// --- a real cart on a real GL context ---

async function loadOrSkip(t) {
  const host = new CartHost();
  try {
    await host.load(BC7ARRAY);
  } catch (e) {
    t.skip(`no GL context available: ${e.message}`);
    return null;
  }
  return host;
}

/** One pixel of the cart's GL output, y down. */
function pixelAt(host, x, y) {
  const gl = host.getGlContext();
  const { height } = host.getInfo();
  const px = new Uint8Array(4);
  gl.finish();
  gl.readPixels(x, height - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return [px[0], px[1], px[2]];
}

const near = (p, want) => p.every((v, i) => Math.abs(v - want[i]) <= 8);

/** The columns bc7array.c draws: layer 0 red, layer 1 green, layer 1 level 1 blue, then the strings check. */
function columns(host) {
  host.runFrame([{ connected: true, buttons: 0 }]);
  return [16, 48, 80, 112].map((x) => pixelAt(host, x, 16));
}
const RED = [255, 1, 1], GREEN = [1, 255, 1], BLUE = [1, 1, 255], WHITE = [255, 255, 255];
const rightColumns = (c) => near(c[0], RED) && near(c[1], GREEN) && near(c[2], BLUE);

function cartString(host, ptr) {
  return cStringAt(host.memory, ptr);
}

test('a cart enumerates GL_EXTENSIONS with glGetStringi', async (t) => {
  const host = await loadOrSkip(t);
  if (!host) return;
  try {
    const ex = host.instance.exports;
    const count = ex.t_ext_count();
    assert.ok(count > 0, `GL_NUM_EXTENSIONS ${count}`);
    assert.equal(ex.t_ext_names(GL_EXTENSIONS, count), count, 'every index names an extension');
    assert.equal(ex.t_ext_at(GL_EXTENSIONS, count), 0, 'past the last index: null');
    const first = cartString(host, ex.t_ext_at(GL_EXTENSIONS, 0));
    assert.match(first, /^\S+$/, `a name, one word: ${JSON.stringify(first)}`);
    const want = 'GL_EXT_texture_compression_bptc';
    new Uint8Array(host.memory.buffer).set(new TextEncoder().encode(want + '\0'), ex.t_name_buf());
    assert.equal(ex.t_has_ext(ex.t_name_buf()), 1, `${want} is listed`);
    // control: the same loop with GL_VENDOR must not pass
    assert.notEqual(ex.t_ext_names(GL_VENDOR, count), count, 'control: GL_VENDOR names nothing');
  } finally {
    host.destroy();
  }
});

test('a cart uploads a BC7 2D array texture a mip level at a time and samples it', async (t) => {
  const host = await loadOrSkip(t);
  if (!host) return;
  try {
    const c = columns(host);
    assert.equal(host.instance.exports.t_upload_error(), 0, 'no GL error from the uploads');
    assert.ok(rightColumns(c), `layer 0 red, layer 1 green, layer 1 level 1 blue; got ${JSON.stringify(c)}`);
    assert.ok(near(c[3], WHITE), `the cart's own glGetStringi check passed (white); got ${JSON.stringify(c[3])}`);
  } finally {
    host.destroy();
  }
});

test('control: the same cart with the uploads skipped fails the check', async (t) => {
  const host = await loadOrSkip(t);
  if (!host) return;
  try {
    host.instance.exports.t_skip_upload(1);
    const c = columns(host);
    assert.equal(rightColumns(c), false, `an incomplete texture must not pass; got ${JSON.stringify(c)}`);
  } finally {
    host.destroy();
  }
});

test('control: bc7array_control.wasc (no uploads, GL_VENDOR enumerated) fails every column', async (t) => {
  const host = new CartHost();
  try {
    await host.load(path.join(HERE, 'fixtures', 'bc7array_control.wasc'));
  } catch (e) {
    t.skip(`no GL context available: ${e.message}`);
    return;
  }
  try {
    const c = columns(host);
    assert.equal(rightColumns(c), false, `uploads skipped; got ${JSON.stringify(c)}`);
    assert.equal(near(c[3], WHITE), false, `strings check must fail on GL_VENDOR; got ${JSON.stringify(c[3])}`);
  } finally {
    host.destroy();
  }
});
