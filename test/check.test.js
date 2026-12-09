// What a cart lacks that launchers show: the checklist wasmcart-pack prints
// after a pack, and `wasmcart check`. Both are advisory: a pack still
// succeeds, and check exits 0 unless --strict. Every check has a control
// that must not trip it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { unzipSync, zipSync } from 'fflate';
import { cartChecklist, checkCart } from '../src/cartCheck.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACK = join(HERE, '..', 'bin', 'wasmcart-pack.js');
const FRONT = join(HERE, '..', 'bin', 'wasmcart.js');
const HELLO_WASC = join(HERE, 'fixtures', 'hello.wasc');

function png(w, h, colour = 6) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8;
  b[25] = colour;
  return b;
}

const run = (file, args) => spawnSync(process.execPath, [file, ...args], { encoding: 'utf8' });
const WORDS = ['--title', 'Test Cart', '--description', 'A cart the test suite packs to check the checklist.', '--author', 'Tester', '--controls', 'dpad,a,start'];

function setup() {
  const tmp = mkdtempSync(join(tmpdir(), 'wc-check-'));
  const wasm = join(tmp, 'cart.wasm');
  writeFileSync(wasm, unzipSync(readFileSync(HELLO_WASC))['cart.wasm']);
  const art = join(tmp, 'art');
  mkdirSync(art);
  writeFileSync(join(art, 'icon.png'), png(512, 512));
  writeFileSync(join(art, 'cover.png'), png(600, 900, 2));
  writeFileSync(join(art, 'background.png'), png(1920, 1080, 2));
  writeFileSync(join(art, 'logo.png'), png(1280, 400));
  writeFileSync(join(art, 'title.png'), png(320, 240, 2));
  for (const n of [1, 2, 3]) writeFileSync(join(art, `s${n}.png`), png(320, 240, 2));
  writeFileSync(join(art, 'art.json'), JSON.stringify({
    icon: 'icon.png', cover: 'cover.png', background: 'background.png', logo: 'logo.png', title: 'title.png',
    screenshots: [1, 2, 3].map((n) => ({ path: `s${n}.png`, label: `Level ${n}` })),
  }));
  return { tmp, wasm, art };
}

test('cartChecklist names each missing piece, and nothing for a complete manifest', () => {
  assert.equal(cartChecklist({}).length, 4); // no art, title, description, author
  assert.match(cartChecklist({})[0], /^no art: .*--art art\//);
  const full = { title: 'T', description: 'D', author: 'A', art: { icon: 'art/i.png', cover: 'art/c.png', screenshots: [{ path: 'art/s.png' }] } };
  assert.deepEqual(cartChecklist(full), []);
  assert.deepEqual(cartChecklist({ ...full, art: { cover: 'art/c.png', screenshots: [{ path: 'art/s.png' }] } }).map((t) => t.split(':')[0]), ['no icon']);
  assert.deepEqual(cartChecklist({ ...full, art: { icon: 'art/i.png' } }).map((t) => t.split(':')[0]), ['no cover', 'no screenshots']);
});

test('pack prints the checklist for a cart with no art and still exits 0; --no-checklist drops it', () => {
  const { tmp, wasm } = setup();
  try {
    let r = run(PACK, ['--wasm', wasm, '-o', join(tmp, 'a.wasc')]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Checklist: /m);
    assert.match(r.stdout, /\[ \] no art: /);
    assert.match(r.stdout, /\[ \] no title: /);
    assert.match(r.stdout, /docs\/art\.md/);
    r = run(PACK, ['--wasm', wasm, '-o', join(tmp, 'b.wasc'), '--no-checklist']);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /Checklist/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('pack prints no checklist for a cart with its art and words (control)', () => {
  const { tmp, wasm, art } = setup();
  try {
    const r = run(PACK, ['--wasm', wasm, '--art', art, ...WORDS, '-o', join(tmp, 'a.wasc')]);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /Checklist/);
    assert.match(r.stdout, /Art: {4}8 files/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('wasmcart check: a complete cart is ok, even --strict', () => {
  const { tmp, wasm, art } = setup();
  try {
    const out = join(tmp, 'good.wasc');
    assert.equal(run(PACK, ['--wasm', wasm, '--art', art, ...WORDS, '--version', '1.0.0', '-o', out]).status, 0);
    const r = run(FRONT, ['check', out, '--strict']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stdout.trim(), 'good: ok');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('wasmcart check: a bare cart lists what to make, exit 0, and exit 1 with --strict', () => {
  const r = run(FRONT, ['check', HELLO_WASC]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^hello: 4 to do$/m);
  assert.match(r.stdout, /\[ \] no art: /);
  assert.match(r.stdout, /\[ \] no author: /);
  assert.equal(run(FRONT, ['check', HELLO_WASC, '--strict']).status, 1);
});

test('wasmcart check: wrong sizes, unlabelled screenshots, long text and a missing entry are problems', async () => {
  const { tmp } = setup();
  try {
    const manifest = {
      name: 'bad', entry: 'cart.wasm', title: 'x'.repeat(70), description: 'A cart with every problem check can find in it.', author: 'A',
      controls: ['dpad'],
      art: { icon: 'art/icon.png', cover: 'art/cover.png', screenshots: [{ path: 'art/s1.png' }, { path: 'art/gone.png', label: 'Gone' }] },
    };
    const out = join(tmp, 'bad.wasc');
    writeFileSync(out, zipSync({
      'manifest.json': Buffer.from(JSON.stringify(manifest)),
      'art/icon.png': png(100, 100), // under 256
      'art/cover.png': png(900, 600), // landscape
      'art/s1.png': png(320, 240, 2),
    }));
    const r = run(FRONT, ['check', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^bad: 6 problems$/m);
    assert.match(r.stdout, /\[!\] entry cart\.wasm is not in the cart/);
    assert.match(r.stdout, /\[!\] art icon art\/icon\.png is 100 x 100/);
    assert.match(r.stdout, /\[!\] art cover art\/cover\.png is 900 x 600/);
    assert.match(r.stdout, /\[!\] art screenshot art\/gone\.png is not in the cart/);
    assert.match(r.stdout, /\[!\] 1 of 2 screenshots have no label/);
    assert.match(r.stdout, /\[!\] title is 70 characters/);
    assert.equal(run(FRONT, ['check', out, '--strict']).status, 1);

    // control: the same checks through the library on a clean manifest find nothing
    const files = { 'cart.wasm': Buffer.alloc(8), 'art/icon.png': png(512, 512), 'art/cover.png': png(600, 900), 'art/s1.png': png(320, 240) };
    const clean = { ...manifest, title: 'Fine', art: { icon: 'art/icon.png', cover: 'art/cover.png', screenshots: [{ path: 'art/s1.png', label: 'Play' }] } };
    const res = await checkCart(clean, (p) => files[p] || null);
    assert.deepEqual(res.todo, []);
    assert.deepEqual(res.problems, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('wasmcart check: a file that is not a cart fails the run', () => {
  const { tmp } = setup();
  try {
    const out = join(tmp, 'broken.wasc');
    writeFileSync(out, 'not a zip');
    const r = run(FRONT, ['check', out]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^broken: error: cannot read the cart/m);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('an --art dir inside a --source tree packs once, and its README never ships', () => {
  const { tmp, wasm } = setup();
  try {
    const src = join(tmp, 'game');
    mkdirSync(join(src, 'art'), { recursive: true });
    writeFileSync(join(src, 'cart.wasm'), readFileSync(wasm));
    writeFileSync(join(src, 'manifest.json'), JSON.stringify({ name: 'game', entry: 'cart.wasm' }));
    writeFileSync(join(src, 'data.txt'), 'kept');
    writeFileSync(join(src, 'art', 'README.md'), 'what to make');
    writeFileSync(join(src, 'art', 'icon.png'), png(512, 512));
    const out = join(tmp, 'g.wasc');
    const r = run(PACK, ['--source', src, '--art', join(src, 'art'), '-o', out]);
    assert.equal(r.status, 0, r.stderr);
    const zip = unzipSync(readFileSync(out));
    const names = Object.keys(zip).sort();
    assert.deepEqual(names, ['art/icon.png', 'cart.wasm', 'data.txt', 'manifest.json']);
    // control: without --art the tree's own files all pack, the README included
    const r2 = run(PACK, ['--source', src, '-o', join(tmp, 'h.wasc')]);
    assert.equal(r2.status, 0, r2.stderr);
    assert.ok(unzipSync(readFileSync(join(tmp, 'h.wasc')))['art/README.md']);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('an --art dir with no pictures writes no art field', () => {
  const { tmp, wasm } = setup();
  try {
    const art = join(tmp, 'empty-art');
    mkdirSync(art);
    writeFileSync(join(art, 'README.md'), 'what to make');
    const out = join(tmp, 'e.wasc');
    const r = run(PACK, ['--wasm', wasm, '--art', art, '-o', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /no art found/);
    const m = JSON.parse(new TextDecoder().decode(unzipSync(readFileSync(out))['manifest.json']));
    assert.equal(m.art, undefined);
    assert.match(r.stdout, /\[ \] no art: /);
    // control: one picture does write it
    writeFileSync(join(art, 'icon.png'), png(512, 512));
    const r2 = run(PACK, ['--wasm', wasm, '--art', art, '-o', out]);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(unzipSync(readFileSync(out))['manifest.json'])).art, { icon: 'art/icon.png' });
    assert.equal(r2.status, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
