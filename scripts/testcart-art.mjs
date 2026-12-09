#!/usr/bin/env node
// The test cart's launcher art (testcart/art/): icon, cover, background, logo, title and four labelled
// screenshots, all made from the cart itself. Frames come from the running cart through romdev (one load,
// one input policy over the whole range); the name is drawn in the cart's own 8x8 font (testcart/font8x8.h);
// the key art is composed with ImageMagick from the cart's own pad drawings, scope and pointer trails.
//
//   ROMDEV_URL=http://127.0.0.1:7331 node scripts/testcart-art.mjs            # capture + compose
//   node scripts/testcart-art.mjs --compose <frames-dir>                     # compose from kept frames
//
// Then rebuild the cart (node testcart/build.mjs) and check it (node bin/wasmcart.js check testcart --strict).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CART = join(ROOT, 'testcart', 'testcart.wasc');
const ART = join(ROOT, 'testcart', 'art');
const ROMDEV = (process.env.ROMDEV_URL || `http://127.0.0.1:${process.env.ROMDEV_PORT || 7331}`).replace(/\/$/, '');

// The cart's palette (testcart.c).
const C = { BG: '#101418', PANEL: '#1c232b', EDGE: '#3a4654', OFF: '#2e3844', ON: '#34e07a', TEXT: '#d8e0e8', DIM: '#7c8896', WARN: '#ffb030' };
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

const im = (...a) => execFileSync('convert', a.flat().map(String), { stdio: ['ignore', 'inherit', 'inherit'], maxBuffer: 1 << 28 });
const readRGBA = (png) => {
  const [w, h] = execFileSync('identify', ['-format', '%w %h', png], { encoding: 'utf8' }).split(' ').map(Number);
  return { w, h, px: execFileSync('convert', [png, '-depth', '8', 'rgba:-'], { maxBuffer: 1 << 28 }) };
};
const writeRGBA = (img, png) => execFileSync('convert', ['-size', `${img.w}x${img.h}`, '-depth', '8', 'rgba:-', png], { input: img.px });

// ---- capture ---------------------------------------------------------------------------------------------
async function call(session, tool, args) {
  const res = await fetch(`${ROMDEV}/tool/${tool}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-romdev-session': session }, body: JSON.stringify(args) });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok || body?.isError) throw new Error(`romdev ${tool}: ${text.slice(0, 1500)}`);
  return body;
}

// One policy over 660 frames, four phases, a frame kept at the end of each:
//   A (0-150)   all four pads held, each a different face button (its own note and waveform), sticks circling
//   B (150-300) the pads let go; the mouse and three fingers drag loops across the screen
//   C (300-420) pointers lifted; pad 1 alone: both sticks, both triggers, L (the notes go left only), A
//   D (420-660) SELECT+START held for 3 s: the save is cleared
const POLICY = String.raw`(f, h, t) => {
  const k = t.frame, s = Math.sin(k / 14), c = Math.cos(k / 14);
  if (k < 150) return { ports: [
    { a: (k % 40) < 24 || k > 120, right: true, axes: { lx: s, ly: c, rx: -c * 0.7, ry: s * 0.7, rt: 0.35 } },
    { b: (k % 50) < 30 || k > 120, up: true, l: true, axes: { lx: c * 0.6, ly: -s * 0.6, lt: 1 } },
    { x: (k % 36) < 20 || k > 120, left: true, r: true, axes: { rx: -s, ry: -c, rt: 0.8 } },
    { y: (k % 44) < 26 || k > 120, down: true, start: true, axes: { lx: -c, ly: s, lt: 0.5 } } ] };
  if (k < 300) {
    const id = t.look % 4, a = k / 16 + id * 1.5708;
    const cx = [470, 120, 300, 520][id], cy = [280, 90, 160, 70][id], r = [70, 60, 80, 55][id];
    return { ports: [{}, {}, {}, {}], pointer: { id, x: Math.round(cx + Math.cos(a) * r), y: Math.round(cy + Math.sin(a * 1.3) * r * 0.6), left: id === 0 } };
  }
  if (k < 312) return { pointer: { id: t.look % 4, x: 0, y: 0, active: false } };
  if (k < 420) return { ports: [{ l: true, a: (k % 30) < 18 || k > 390, axes: { lx: s, ly: -c, rx: c, ry: s, lt: 0.75, rt: 0.3 } }, {}, {}, {}] };
  return { ports: [{ select: true, start: true }, {}, {}, {}] };
}`;

async function capture(dir) {
  const session = `testcart-art-${process.pid}`;
  await call(session, 'loadMedia', { platform: 'wasmcart', path: CART });
  try {
    await call(session, 'frame', { op: 'stepAndShot', frames: 1, path: join(dir, 'title.png') });
    const r = await call(session, 'input', { op: 'policy', maxFrames: 660, every: 2, seed: 1, script: POLICY, shots: { dir, at: [150, 300, 420, 660], prefix: 'play' } });
    if (!r.shots || r.shots.length !== 4) throw new Error(`policy kept ${r.shots?.length} frames, wanted 4`);
    const names = ['pads', 'pointers', 'pad1', 'saveclear'];
    r.shots.forEach((s, i) => execFileSync('mv', [s.path, join(dir, `${names[i]}.png`)]));
  } finally {
    await call(session, 'host', { op: 'shutdown' }).catch(() => {});
  }
}

// ---- the cart's font -------------------------------------------------------------------------------------
const FONT = (() => {
  const src = readFileSync(join(ROOT, 'testcart', 'font8x8.h'), 'utf8');
  return [...src.matchAll(/\{((?:\s*0x[0-9A-Fa-f]{2},?){8})\s*\}/g)].map((m) => m[1].split(',').map((v) => parseInt(v, 16)));
})();

/**
 * Text in the cart's font as an RGBA image: drawn one image pixel a font pixel with a one-pixel dark outline and a
 * one-pixel drop shadow (pixel art, as the cart would draw it), then scaled up `scale` times, nearest-neighbour.
 */
function fontText(lines, scale) {
  // lines: [{ text, color }], one row each, centred
  const pad = 2;
  const cols = Math.max(...lines.map((l) => l.text.length));
  const lineH = 10;
  const w = cols * 8 + pad * 2, h = lines.length * lineH - 2 + pad * 2;
  const mask = new Uint8Array(w * h), color = new Array(w * h);
  lines.forEach((l, li) => {
    const x0 = pad + Math.round(((cols - l.text.length) * 8) / 2), y0 = pad + li * lineH;
    [...l.text].forEach((ch, ci) => {
      const g = FONT[ch.charCodeAt(0) - 32] || FONT[31];
      for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) if (g[row] & (1 << col)) {
        const p = (y0 + row) * w + x0 + ci * 8 + col;
        mask[p] = 1; color[p] = rgb(l.color);
      }
    });
  });
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x];
  const grown = (x, y) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (at(x + dx, y + dy)) return true; return false; };
  const dark = rgb("#05070a");
  const small = { w, h, px: Buffer.alloc(w * h * 4) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const q = (y * w + x) * 4;
    if (mask[y * w + x]) small.px.set([...color[y * w + x], 255], q);
    else if (grown(x, y)) small.px.set([...dark, 255], q);
    else if (grown(x - 1, y - 1)) small.px.set([...dark, 140], q);
  }
  const big = { w: w * scale, h: h * scale, px: Buffer.alloc(w * h * scale * scale * 4) };
  for (let y = 0; y < big.h; y++) for (let x = 0; x < big.w; x++) small.px.copy(big.px, (y * big.w + x) * 4, (((y / scale) | 0) * w + ((x / scale) | 0)) * 4, (((y / scale) | 0) * w + ((x / scale) | 0)) * 4 + 4);
  return big;
}

// ---- text-free pad drawings for the background and icon ---------------------------------------------------
/**
 * A pad's controller drawing (the shoulder bars, buttons, d-pad and sticks of panel `i`, 160x100 from y 25) with
 * its letters painted out: every label pixel (DIM, TEXT or black) takes the commonest non-label colour around it.
 * The sticks' dots and lines are TEXT-coloured too, so the two stick circles keep theirs.
 */
function padDrawing(frame, i) {
  const X = i * 160, Y = 25, w = 160, h = 100;
  const src = (x, y) => { const q = ((Y + y) * frame.w + X + x) * 4; return [frame.px[q], frame.px[q + 1], frame.px[q + 2]]; };
  const key = (c) => c.join(',');
  const label = new Set([key(rgb(C.DIM)), key(rgb(C.TEXT)), '0,0,0']);
  const inStick = (x, y) => y >= 62 && ((x - 50) ** 2 + (y - 83) ** 2 <= 17 ** 2 || (x - 110) ** 2 + (y - 83) ** 2 <= 17 ** 2);
  const out = { w, h, px: Buffer.alloc(w * h * 4) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let c = src(x, y);
    if (label.has(key(c)) && !inStick(x, y)) {
      // a letter sits inside its button or on the panel: the commonest of the nearest non-label pixels left, right,
      // up and down is the fill it was drawn over (a round button's outline can be the nearest on one side only)
      const votes = new Map();
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        let xx = x, yy = y;
        while (xx >= 0 && yy >= 0 && xx < w && yy < h && label.has(key(src(xx, yy)))) { xx += dx; yy += dy; }
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) { const k = key(src(xx, yy)); votes.set(k, (votes.get(k) || 0) + 1); }
      }
      const best = [...votes.entries()].sort((p, q) => q[1] - p[1])[0];
      c = best ? best[0].split(",").map(Number) : rgb(C.PANEL);
    }
    out.px.set([...c, 255], (y * w + x) * 4);
  }
  return out;
}

// ---- compose -----------------------------------------------------------------------------------------------
function compose(dir) {
  mkdirSync(ART, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'testcart-art-'));
  try {
    const f = (n) => { const p = join(dir, `${n}.png`); if (!existsSync(p)) throw new Error(`no ${p}: capture first`); return p; };
    // title and screenshots: the cart's frames as they are
    im(f('title'), join(ART, 'title.png'));
    const shots = [
      ['pads', 'screenshot-1.png', 'Four pads at once: every button, stick and trigger lit, each pad playing its own note on the scope'],
      ['pointers', 'screenshot-2.png', 'The mouse and three fingers leave numbered trails, with their event counts'],
      ['pad1', 'screenshot-3.png', 'Pad 1 alone: both sticks, both triggers and L, which sends its notes to the left channel'],
      ['saveclear', 'screenshot-4.png', 'Holding SELECT and START for three seconds clears the save'],
    ];
    for (const [n, out] of shots) im(f(n), join(ART, out));

    // the logo: the name in the cart's font, "wasmcart" in the cart's green, "test cart" in its text colour
    const logoA = fontText([{ text: 'wasmcart          ', color: C.ON }], 10), logoB = fontText([{ text: '         test cart', color: C.TEXT }], 10);
    writeRGBA(logoA, join(work, 'logo-a.png')); writeRGBA(logoB, join(work, 'logo-b.png'));
    im(join(work, 'logo-a.png'), join(work, 'logo-b.png'), '-compose', 'over', '-composite', join(ART, 'logo.png'));

    // the pad drawings without their letters, lit as frame 'pads' shows them
    const pads = readRGBA(f('pads'));
    for (let i = 0; i < 4; i++) writeRGBA(padDrawing(pads, i), join(work, `pad${i}.png`));
    const big = (i, s) => ['(', join(work, `pad${i}.png`), '-filter', 'point', '-resize', `${s * 100}%`, ')'];

    // background 1920x1080, no text: the four pads at 4x on a dark field with the cart's panel grid, the scope's
    // traces (four waveforms and the pointer loops, letters painted out) across the bottom, a calm upper left
    const scope = readRGBA(f('pads'));
    const sx = 330, sy = 258, sw = 296, sh = 42; // the scope's trace area, below its text rows and the L R marks
    const sc = { w: sw, h: sh, px: Buffer.alloc(sw * sh * 4) };
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const q = ((sy + y) * scope.w + sx + x) * 4;
      const c = [scope.px[q], scope.px[q + 1], scope.px[q + 2]];
      const bgish = Math.max(...c) < 40;
      sc.px.set(bgish ? [0, 0, 0, 0] : [...c, 255], (y * sw + x) * 4);
    }
    writeRGBA(sc, join(work, 'scope.png'));
    im('-size', '1920x1080', `xc:${C.BG}`,
      // the cart's panel grid, faint
      '-fill', 'none', '-stroke', C.PANEL, '-strokewidth', '4',
      ...Array.from({ length: 7 }, (_, i) => ['-draw', `line ${i * 320},0 ${i * 320},1080`]).flat(),
      ...Array.from({ length: 5 }, (_, i) => ['-draw', `line 0,${i * 270} 1920,${i * 270}`]).flat(),
      '-stroke', 'none',
      ...big(0, 4), '-geometry', '+1210+70', '-composite',
      ...big(1, 4), '-geometry', '+560+300', '-composite',
      ...big(2, 4), '-geometry', '+1260+500', '-composite',
      ...big(3, 4), '-geometry', '+80+560', '-composite',
      '(', join(work, 'scope.png'), '-filter', 'point', '-resize', '600%', ')', '-gravity', 'south', '-geometry', '+0-40', '-compose', 'screen', '-composite',
      '-gravity', 'northwest', '-compose', 'over',
      join(ART, 'background.png'));

    // cover 1200x1800: the name large in the cart's font at the top, the four pad panels as the cart draws them
    // (2x2 at 3x) below, on the cart's dark field
    writeRGBA(fontText([{ text: 'wasmcart', color: C.ON }], 13), join(work, 'cover-l1.png'));
    writeRGBA(fontText([{ text: 'TEST CART', color: C.TEXT }], 14), join(work, 'cover-l2.png'));
    const panel = (i) => ['(', f('pads'), '-crop', `160x212+${i * 160}+0`, '+repage', '-filter', 'point', '-resize', '300%', ')'];
    im('-size', '1200x1800', `xc:${C.BG}`,
      ...panel(0), '-geometry', '+120+470', '-composite',
      ...panel(1), '-geometry', '+600+470', '-composite',
      ...panel(2), '-geometry', '+120+1106', '-composite',
      ...panel(3), '-geometry', '+600+1106', '-composite',
      '-fill', 'none', '-stroke', C.EDGE, '-strokewidth', '6', '-draw', 'rectangle 114,464 1086,1748',
      join(work, 'cover-l1.png'), '-gravity', 'north', '-geometry', '+0+48', '-composite',
      join(work, 'cover-l2.png'), '-gravity', 'north', '-geometry', '+0+232', '-composite',
      join(ART, 'cover.png'));

    // icon 512x512, no text: pad 1's d-pad, face buttons and sticks (lit, letters painted out) at 3x on a gamepad
    // body in the cart's panel colours, everything inside the centred 80% circle
    im('-size', '512x512', 'radial-gradient:#26303b-#101418',
      '-fill', C.PANEL, '-stroke', C.EDGE, '-strokewidth', '6', '-draw', 'roundrectangle 46,121 466,391 110,110', '-stroke', 'none',
      '(', join(work, 'pad0.png'), '-crop', '130x71+16+28', '+repage', '-transparent', C.PANEL, '-filter', 'point', '-resize', '300%', ')',
      '-gravity', 'center', '-geometry', '+0+0', '-composite', join(ART, 'icon.png'));

    writeFileSync(join(ART, 'art.json'), JSON.stringify({
      icon: 'icon.png', cover: 'cover.png', background: 'background.png', logo: 'logo.png', title: 'title.png',
      screenshots: shots.map(([, path, label]) => ({ path, label })),
    }, null, 2) + '\n');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args[0] === '--compose') {
  compose(args[1]);
} else {
  const dir = mkdtempSync(join(tmpdir(), 'testcart-frames-'));
  try { await capture(dir); compose(dir); } finally { if (!args.includes('--keep')) rmSync(dir, { recursive: true, force: true }); else console.log(`frames kept in ${dir}`); }
}
console.log(`art written to ${ART}`);
