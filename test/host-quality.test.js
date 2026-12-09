// wc_host_info_t.preferred_quality (SPEC.md, "wc_host_info_t"): written for a
// cart that sets FLAG_HOST_QUALITY, never for one that does not, 0 when the
// caller has no preference. The fixtures (test/fixtures/hostquality.c, built by
// hostquality.build.sh) copy what they read at wc_init into debug fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { CartHost, FLAG_HOST_QUALITY, QUALITY_NONE, QUALITY_VERY_LOW, QUALITY_LOW, QUALITY_MEDIUM, QUALITY_HIGH, QUALITY_ULTRA } from '../index.js';
import { HOST_INFO_FIELDS } from '../src/abi.js';
import { CartHostWeb } from '../src/CartHostWeb.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CART = join(HERE, 'fixtures', 'hostquality.wasc');
const LEGACY = join(HERE, 'fixtures', 'hostquality_legacy.wasc');
const SENTINEL = 0x5e771e15;

const HOSTS = {
  CartHost: async (opts) => { const h = new CartHost(); await h.load(CART, opts); return h; },
  CartHostWeb: async (opts) => { const h = new CartHostWeb(); await h.load(new Uint8Array(readFileSync(CART)), opts); return h; },
};
const LEGACY_HOSTS = {
  CartHost: async (opts) => { const h = new CartHost(); await h.load(LEGACY, opts); return h; },
  CartHostWeb: async (opts) => { const h = new CartHostWeb(); await h.load(new Uint8Array(readFileSync(LEGACY)), opts); return h; },
};

test('FLAG_HOST_QUALITY is 1 << 8; preferred_quality sits at offset 24; the presets are 0..5', () => {
  assert.equal(FLAG_HOST_QUALITY, 1 << 8);
  assert.equal(HOST_INFO_FIELDS.PREFERRED_QUALITY, 24);
  assert.deepEqual([QUALITY_NONE, QUALITY_VERY_LOW, QUALITY_LOW, QUALITY_MEDIUM, QUALITY_HIGH, QUALITY_ULTRA], [0, 1, 2, 3, 4, 5]);
});

test('the headers agree: offset 24, the flag, the presets, and WC_FILL_INFO sets the flag', () => {
  const h = readFileSync(join(HERE, '..', 'include', 'wasmcart.h'), 'utf8');
  assert.match(h, /uint32_t hardware_threads;[^]*?uint32_t preferred_quality;[^]*?\} wc_host_info_t;/);
  assert.match(h, /#define WC_FLAG_HOST_QUALITY \(1 << 8\)/);
  for (const [name, v] of [['NONE', 0], ['VERY_LOW', 1], ['LOW', 2], ['MEDIUM', 3], ['HIGH', 4], ['ULTRA', 5]]) {
    assert.match(h, new RegExp(`#define WC_QUALITY_${name} +${v}u`));
  }
  const fill = readFileSync(join(HERE, '..', 'include', 'wc_cart.h'), 'utf8').match(/#define _WC_FILL_INFO_AUDIO_FLAG[^\n]*/g);
  assert.equal(fill.length, 2);
  for (const line of fill) assert.match(line, /WC_FLAG_HOST_QUALITY/);
});

for (const [name, make] of Object.entries(HOSTS)) {
  test(`${name} writes preferredQuality for a cart that sets the flag, 0 without one`, async () => {
    for (const q of [QUALITY_MEDIUM, QUALITY_VERY_LOW, QUALITY_ULTRA]) {
      const h = await make({ preferredQuality: q });
      assert.equal(h.info.wantsHostQuality, true);
      assert.equal(h.readDebugValue('quality').value, q, `what wc_init read for ${q}`);
      h.destroy();
    }
    const none = await make({});
    assert.equal(none.readDebugValue('quality').value, QUALITY_NONE, 'no preference is 0');
    none.destroy();
  });

  test(`${name} refuses a preferredQuality outside 0..5`, async () => {
    for (const bad of [6, -1, 2.5, '3', NaN]) {
      await assert.rejects(make({ preferredQuality: bad }), /preferredQuality must be an integer 0 \(none\) to 5/, String(bad));
    }
  });

  test(`${name} writes nothing past a 24-byte host info (a cart without the flag)`, async () => {
    const h = await LEGACY_HOSTS[name]({ preferredQuality: QUALITY_ULTRA });
    assert.equal(h.info.wantsHostQuality, false);
    assert.equal(h.readDebugValue('sentinel').value, SENTINEL, 'the word after the struct is the cart\'s');
    h.destroy();
  });
}
