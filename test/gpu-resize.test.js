// A GPU cart changes its own resolution at runtime (SPEC.md "Resolution
// changes", GPU carts): it writes the new size into wc_info_t and the host
// gives it a default framebuffer of that size. Here the host's redirect
// framebuffer must follow, or the cart draws its larger frame into the old
// one and every reader gets a cropped corner.
//
// Fixture: glresize.wasc (test/fixtures/glresize.c). 256x192 at load; pad A
// asks for 512x384, B for 768x432 (another aspect), X for 256x192 again. It
// paints a red bar across the top, a green bar down the left, a white square
// top-left and a magenta square in the bottom-RIGHT corner, at whatever size
// it is: the far corner says whether the whole frame arrived.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CartHost } from '../index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CART = path.join(HERE, 'fixtures', 'glresize.wasc');
// the same cart as a dual one (gpu_api 2, a WebGPU import) that the host runs on GL
const DUAL = path.join(HERE, 'fixtures', 'glresize_dual.wasc');
const PAD = (buttons) => [{ connected: true, buttons }];

async function loadOrSkip(t, options = {}, cart = CART) {
  const host = new CartHost();
  try {
    await host.load(cart, options);
  } catch (e) {
    if (/GL|EGL|webgl/i.test(String(e.message))) { t.skip(`no GL context available: ${e.message}`); return null; }
    throw e;
  }
  return host;
}

/** The frame as the host hands it to a reader (withRenderedFrame), top-down. */
function readFrame(host) {
  const gl = host.getGlContext();
  let out = null;
  const ok = host.withRenderedFrame((w, h) => {
    const raw = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    const px = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) px.set(raw.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    out = { width: w, height: h, px };
  });
  assert.ok(ok, 'the host has a frame to read');
  return out;
}
const at = (f, x, y) => { const i = (y * f.width + x) * 4; return { r: f.px[i], g: f.px[i + 1], b: f.px[i + 2] }; };
const isRed = (p) => p.r > 200 && p.g < 90 && p.b < 90;
const isGreen = (p) => p.g > 200 && p.r < 90;
const isWhite = (p) => p.r > 200 && p.g > 200 && p.b > 200;
const isMagenta = (p) => p.r > 200 && p.b > 200 && p.g < 90;
const isBlue = (p) => p.b > p.r && p.b > p.g && p.b < 100;

/** every mark of the picture, where a w x h frame has it */
function picture(f, w, h) {
  return {
    size: [f.width, f.height],
    redTop: isRed(at(f, w >> 1, 4)) && isRed(at(f, w - 5, 4)),
    greenLeft: isGreen(at(f, 4, h >> 1)) && isGreen(at(f, 4, h - 5)),
    whiteTopLeft: isWhite(at(f, (w >> 3) + 24, (h >> 3) + 24)),
    magentaFarCorner: isMagenta(at(f, w - 5, h - 5)) && isMagenta(at(f, w - 28, h - 28)),
    blueMiddle: isBlue(at(f, w >> 1, h >> 1)),
  };
}
const WHOLE = (w, h) => ({ size: [w, h], redTop: true, greenLeft: true, whiteTopLeft: true, magentaFarCorner: true, blueMiddle: true });

test('a GL cart that grows at runtime gets a frame of the new size, whole', async (t) => {
  const host = await loadOrSkip(t);
  if (!host) return;
  host.runFrame(PAD(0));
  assert.deepEqual(picture(readFrame(host), 256, 192), WHOLE(256, 192), 'the frame at load');

  // the frame that sees A announces 512x384; the next one is drawn at it
  const announced = host.runFrame(PAD(1));
  assert.deepEqual([announced.width, announced.height], [512, 384], 'runFrame reports the size the cart announced');
  assert.deepEqual([host.getInfo().width, host.getInfo().height], [512, 384]);
  host.runFrame(PAD(0));
  assert.deepEqual(picture(readFrame(host), 512, 384), WHOLE(512, 384), 'the first frame at 512x384');

  // another aspect, then back down
  host.runFrame(PAD(2));
  host.runFrame(PAD(0));
  assert.deepEqual(picture(readFrame(host), 768, 432), WHOLE(768, 432), '768x432');
  host.runFrame(PAD(4));
  host.runFrame(PAD(0));
  assert.deepEqual(picture(readFrame(host), 256, 192), WHOLE(256, 192), 'back at 256x192');
  host.destroy();
});

test('a dual cart (gpu_api 2) run on GL grows the same way', async (t) => {
  // gpu_api says what the cart imports, not what the host picked: a dual
  // cart on a GL host is a GL cart, and its redirect must follow too
  const host = await loadOrSkip(t, { wgpu: false }, DUAL);
  if (!host) return;
  assert.equal(host.getInfo().gpuApi, 2);
  assert.equal(host.usesGL && !host.usesWgpu, true, 'the host picked GL');
  host.runFrame(PAD(0));
  assert.deepEqual(picture(readFrame(host), 256, 192), WHOLE(256, 192));
  host.runFrame(PAD(1));
  host.runFrame(PAD(0));
  assert.deepEqual(picture(readFrame(host), 512, 384), WHOLE(512, 384), 'the first frame at 512x384');
  host.destroy();
});

test('control: a host whose redirect keeps its first size crops the larger frame', async (t) => {
  // The behaviour before this: _applyResize took the numbers and left the
  // redirect framebuffer alone. The same run then must NOT show the picture,
  // or the test above proves nothing.
  const host = await loadOrSkip(t);
  if (!host) return;
  host.runFrame(PAD(0));
  host._glFuncs._setupRedirectFBO = () => {};
  host.runFrame(PAD(1));
  host.runFrame(PAD(0));
  const f = readFrame(host);
  assert.deepEqual([f.width, f.height], [256, 192], 'the old redirect is still 256x192');
  const inOldFrame = { redTop: isRed(at(f, 128, 4)), magenta: isMagenta(at(f, 251, 187)) };
  assert.deepEqual(inOldFrame, { redTop: false, magenta: false }, 'the 512x384 picture does not fit the 256x192 redirect');
  host.destroy();
});

test('a GPU resize is not held to the fb_ptr bound, and an absurd size is refused', async (t) => {
  const host = await loadOrSkip(t);
  if (!host) return;
  host.runFrame(PAD(0));
  // glresize has fb_ptr 0 and one page of memory: 512x384x4 bytes do not fit
  // behind fb_ptr, which is the software-cart rule, not this cart's
  assert.ok(512 * 384 * 4 > host.memory.buffer.byteLength, 'the fixture is smaller than the frame it asks for');
  assert.equal(host._applyResize(512, 384), true);
  const warned = [];
  const warn = console.warn;
  console.warn = (m) => warned.push(String(m));
  try {
    assert.equal(host._applyResize(70000, 384), false, 'a side over the limit is refused');
    assert.equal(host._applyResize(512, 9000), false);
  } finally { console.warn = warn; }
  assert.deepEqual([host.getInfo().width, host.getInfo().height], [512, 384], 'the size before the refusal is kept');
  assert.equal(warned.length, 1, 'warned once');
  host.destroy();
});

test('direct present (opt in): a cart that outgrows the context goes back to the redirect, whole', async (t) => {
  const host = await loadOrSkip(t, { directPresent: true, preferredWidth: 256, preferredHeight: 192 });
  if (!host) return;
  host.runFrame(PAD(0));
  if (!host._glFuncs?._isDirectPresent?.()) { host.destroy(); t.skip('this context did not qualify for direct present'); return; }
  host.runFrame(PAD(1));
  host.runFrame(PAD(0));
  assert.equal(host._glFuncs._isDirectPresent(), false, 'a 256x192 context cannot hold a 512x384 frame');
  assert.deepEqual(picture(readFrame(host), 512, 384), WHOLE(512, 384));
  host.destroy();
});
