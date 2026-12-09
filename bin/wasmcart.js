#!/usr/bin/env node
/*
 * wasmcart - the package's front door. `npx wasmcart game.wasc` just plays.
 *
 *   wasmcart <cart.wasc | cart-dir | URL> [options]    run it (default)
 *   wasmcart play <cart> [options]                     same, explicit
 *   wasmcart pack --wasm cart.wasm [options]           package a .wasc
 *   wasmcart index <cart-dir> [--check|--remove]       write manifest `files`
 *   wasmcart art <carts> --esde|--libretro|--out <dir>  copy carts' art for frontends
 *   wasmcart check <carts> [--strict]                 what a cart lacks (art, title...)
 *   wasmcart test [options]                            play the test cart (testcart/)
 *
 * Player options and keys: see `wasmcart play --help` (bin/wasmcart-play.js).
 */

const sub = process.argv[2];

if (sub === 'pack') {
  process.argv.splice(2, 1); // wasmcart-pack parses argv from index 2
  await import('./wasmcart-pack.js');
} else if (sub === 'index') {
  process.argv.splice(2, 1);
  await import('./wasmcart-index.js');
} else if (sub === 'art') {
  process.argv.splice(2, 1);
  await import('./wasmcart-art.js');
} else if (sub === 'check') {
  process.argv.splice(2, 1);
  await import('./wasmcart-check.js');
} else if (sub === 'test') {
  // the host test cart: pads, touch, keyboard, sound and saves on one screen
  const { fileURLToPath } = await import('node:url');
  process.argv[2] = fileURLToPath(new URL('../testcart/testcart.wasc', import.meta.url));
  await import('./wasmcart-play.js');
} else if (sub === 'play') {
  process.argv.splice(2, 1);
  await import('./wasmcart-play.js');
} else if (sub === '-h' || sub === '--help' || sub === undefined) {
  console.log('Usage: wasmcart <cart.wasc | cart-dir | https://.../cart.wasc> [options]');
  console.log('       wasmcart pack --wasm cart.wasm');
  console.log('       wasmcart index <cart-dir>   (list assets for web hosts)');
  console.log('       wasmcart art <carts> --esde <dir>   (art for ES-DE; --libretro, --out)');
  console.log('       wasmcart check <carts> [--strict]   (what a cart lacks: art, title, description)');
  console.log('       wasmcart test               (the test cart: pads, touch, sound, saves)');
  console.log('Player options: --term, --window, --gl, --zoom n, --width px, --height px, --quality 0-5,');
  console.log('  --no-resize, --stretch, --fullscreen (-f), --frames n, --shot out.png,');
  console.log('  --wav out.wav, --seed n, --scale cols, --stats   (details: wasmcart play --help)');
  console.log('Terminal (--term): --symbols set, --colors mode, --fg-only, --dither, --contrast n,');
  console.log('  --term-fps n, --frame-skip n   (default: ASCII in foreground colour on black)');
} else {
  await import('./wasmcart-play.js'); // bare cart path → play
}
