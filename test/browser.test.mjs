/*
 * CartHostWeb in a REAL browser, via Playwright.
 *
 * The node suite covers CartHost.js. CartHostWeb.js was only ever exercised
 * under node, which is not the environment it ships into: its WebSocket, its
 * WebGL2 and its Gamepad API are the browser's implementations, not node's
 * lookalikes. That distinction is not academic -- node's WebSocket works
 * standalone and is inert inside libnode, so "same API name" has already
 * proven not to mean "same behaviour" once in this codebase.
 *
 * Runs against the same test/wsserver.mjs the node peer tests use, so a
 * difference between hosts is a real difference and not a difference of
 * fixture.
 *
 * Usage:
 *   node test/browser.test.mjs            # starts its own ws server
 *   node test/browser.test.mjs --headed   # watch it
 *
 * Skips cleanly (exit 0) if Playwright or Chromium is not installed, so it
 * never turns a machine without browsers into a red suite.
 */

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { unzipSync, zipSync } from 'fflate';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const WS_PORT = 8794;
const HTTP_PORT = 8795;

// Skipping keeps a machine without browsers from going red, but in CI a skip
// is indistinguishable from a pass -- which is exactly how a suite rots. CI
// sets REQUIRE_BROWSER=1 so a missing browser is a failure there.
//
// Probe the BROWSER BINARY, not the playwright package: `playwright` is a
// devDependency, so after `npm ci` the import succeeds on a machine that has
// never run `npx playwright install` and cannot launch anything.
const required = process.env.REQUIRE_BROWSER === '1';
let chromium;
try {
  const pw = await import('playwright');
  const exe = pw.chromium.executablePath();
  if (!exe || !existsSync(exe)) {
    throw new Error(`no chromium binary at ${exe || '(unknown path)'} - run: npx playwright install chromium`);
  }
  chromium = pw.chromium;
} catch (e) {
  if (required) {
    console.error('browser test REQUIRED but no chromium binary is available:', e.message);
    process.exit(1);
  }
  console.log('browser test SKIPPED:', e.message);
  process.exit(0);
}

let failures = 0;
const check = (what, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(ok ? `  ok    ${what}` : `*** FAIL ${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  if (!ok) failures++;
};

// ─── static server: the page needs real module URLs, not file:// ───────────
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript',
               '.html': 'text/html', '.wasm': 'application/wasm',
               '.wasc': 'application/octet-stream', '.json': 'application/json' };

// Cart-directory tests (5-7) assert on WHAT was fetched and WHEN, so every
// request is logged, and asset responses are delayed so a lazy load really
// has to suspend instead of racing a cache.
const requests = [];
const DIRCART = '/test/fixtures/dircart/';
// The same directory served with a manifest that carries a `files` list.
const DIRCART_LISTED = '/test/fixtures/dircart-listed/';
const LISTED_MANIFEST = JSON.stringify({
  name: 'dircart-listed',
  files: ['hello.txt', 'data/key.txt', 'data/late.bin'],
});

// /test/split/: hello.wasc's wasm on its own (cart.wasm, application/wasm)
// and the archive without it, as a web export ships a cart for
// WebAssembly.compileStreaming (CartHostWeb load's `wasm` option).
const helloParts = unzipSync(readFileSync(join(ROOT, 'test/fixtures/hello.wasc')));
const SPLIT = {
  '/test/split/cart.wasm': ['application/wasm', helloParts['cart.wasm']],
  '/test/split/hello.wasc': ['application/octet-stream', zipSync({ 'manifest.json': helloParts['manifest.json'] })],
};

// /test/fixtures/prefetch-dir/: prefetch.wasc (fixtures/prefetch.c) as a cart
// directory, straight from the archive. Its assets are delayed so a prefetch
// really runs in the background, and a read that was not prefetched really
// suspends. The asset prefetch checks assert on both.
const prefetchParts = unzipSync(readFileSync(join(ROOT, 'test/fixtures/prefetch.wasc')));
const PREFETCH_DIR = '/test/fixtures/prefetch-dir/';
const PREFETCH_DELAY_MS = 60;

// /test/bigcart.wasc: fixtures/bigcart (a threaded cart whose thread reads the
// archive's last entry) with 8 MiB of stored filler, made here.
const { bigCartBytes } = await import('./fixtures/bigcart/bigcart.build.mjs');
const BIGCART = bigCartBytes(8);

const http = createServer(async (req, res) => {
  let path = decodeURIComponent(req.url.split('?')[0]);
  requests.push(path);
  if (path === '/test/bigcart.wasc') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
    res.end(BIGCART);
    return;
  }
  if (path.startsWith(PREFETCH_DIR)) {
    const name = path.slice(PREFETCH_DIR.length);
    const bytes = prefetchParts[name];
    if (!bytes) { res.writeHead(404); res.end(); return; }
    if (name.startsWith('assets/')) await new Promise((r) => setTimeout(r, PREFETCH_DELAY_MS));
    res.writeHead(200, { 'Content-Type': MIME[extname(name)] ?? 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
    res.end(Buffer.from(bytes));
    return;
  }
  if (SPLIT[path]) {
    res.writeHead(200, { 'Content-Type': SPLIT[path][0], 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
    res.end(Buffer.from(SPLIT[path][1]));
    return;
  }
  if (path.startsWith(DIRCART_LISTED)) {
    if (path === DIRCART_LISTED + 'manifest.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(LISTED_MANIFEST);
      return;
    }
    path = DIRCART + path.slice(DIRCART_LISTED.length);
  }
  if (path.startsWith(DIRCART + 'assets/')) await new Promise((r) => setTimeout(r, 40));
  const file = join(ROOT, path === '/' ? 'test/browser-fixture.html' : path);
  if (!file.startsWith(ROOT) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
    // CartHostWeb may use SharedArrayBuffer for threaded carts; these headers
    // are what a real deployment needs, so test with them present.
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  });
  res.end(readFileSync(file));
});
await new Promise((r) => http.listen(HTTP_PORT, '127.0.0.1', r));

const ws = spawn('node', [join(HERE, 'wsserver.mjs'), '--port', String(WS_PORT)],
                 { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 700));

// --enable-unsafe-webgpu: headless Chromium on Linux keeps WebGPU behind it.
// Headless, the adapter it then offers is SwiftShader (CPU), which is what the
// WebGPU checks below run on.
// WASMCART_BROWSER_ARGS adds Chromium flags: on Linux, WebGPU runs on
// SwiftShader (software) unless '--enable-features=Vulkan' is among them
// (with no display, as under a GPU test sandbox, also '--use-angle=vulkan
// --ignore-gpu-blocklist --enable-gpu').
const browser = await chromium.launch({ headless: !process.argv.includes('--headed'),
  args: ['--enable-unsafe-webgpu', ...(process.env.WASMCART_BROWSER_ARGS || '').split(' ').filter(Boolean)] });
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.log('  [page error]', m.text()); });
page.on('pageerror', (e) => { console.log('  [page throw]', e.message); failures++; });

await page.goto(`http://127.0.0.1:${HTTP_PORT}/`);

// ─── 1. a cart loads and renders in a real browser ────────────────────────
const basic = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const bytes = new Uint8Array(await (await fetch('/test/fixtures/hello.wasc')).arrayBuffer());
  const host = new CartHostWeb();
  await host.load(bytes, {});
  const f = host.runFrame([{ connected: true, buttons: 0 }]);
  const out = { w: f.width, h: f.height, bytes: f.framebuffer.length };
  host.destroy();
  return out;
});
check('cart loads and renders', basic, { w: 320, h: 240, bytes: 320 * 240 * 4 });

// ─── 1b. a cart's wasm at a URL is compiled as it streams in ──────────────
// (WebAssembly.compileStreaming: the browser caches its compiled code)
const streamed = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const real = WebAssembly.compileStreaming;
  let calls = 0;
  WebAssembly.compileStreaming = (r) => { calls++; return real.call(WebAssembly, r); };
  const pad = [{ connected: true, buttons: 0 }];
  const out = {};
  try {
    const a = new CartHostWeb();
    await a.load('/test/split/cart.wasm');
    out.url = a.runFrame(pad).width;
    a.destroy();
    const split = new Uint8Array(await (await fetch('/test/split/hello.wasc')).arrayBuffer());
    const b = new CartHostWeb();
    await b.load(split, { wasm: '/test/split/cart.wasm' });
    out.split = b.runFrame(pad).width;
    b.destroy();
    const c = new CartHostWeb();
    await c.load(split, { wasm: fetch('/test/split/cart.wasm') }); // a fetch the page started early
    out.early = c.runFrame(pad).width;
    c.destroy();
    try { await new CartHostWeb().load(split); out.refused = 'loaded'; } catch (e) { out.refused = /missing cart\.wasm/.test(e.message); }
  } finally { WebAssembly.compileStreaming = real; }
  out.calls = calls;
  return out;
});
check('a .wasm URL, and a .wasc with options.wasm, compile with compileStreaming',
      streamed, { url: 320, split: 320, early: 320, refused: true, calls: 3 });

// ─── 2. standardized Wasm EH, through wasi-sdk's native SjLj ──────────────
const sjlj = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const bytes = new Uint8Array(await (await fetch('/test/fixtures/sjlj.wasc')).arrayBuffer());
  const host = new CartHostWeb();
  await host.load(bytes, {});
  const result = host.instance.exports.wc_sjlj_result();
  host.runFrame([]);
  host.destroy();
  return result;
});
check('native WebAssembly setjmp/longjmp', sjlj, 42);

// ─── 3. the BROWSER's WebSocket, through the peer ABI ─────────────────────
// This is the point of the whole file: node's WebSocket and the browser's are
// different implementations behind one name.
const peer = await page.evaluate(async (wsPort) => {
  const { CartHostWeb } = await import('/web.js');
  const bytes = new Uint8Array(await (await fetch('/test/fixtures/peernet_net.wasc')).arrayBuffer());
  const host = new CartHostWeb();
  await host.load(bytes, {});
  const ex = host.instance.exports;
  const enc = new TextEncoder();

  const scratch = ex.t_scratch();
  const addr = enc.encode(`ws://127.0.0.1:${wsPort}/echo`);
  host._u8.set(addr, scratch);
  const id = ex.t_open(scratch, addr.length);

  const pump = async (n, until) => {
    for (let i = 0; i < n; i++) {
      host.runFrame([{ connected: true, buttons: 0 }]);
      if (until && until()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  await pump(80, () => ex.t_connects() > 0);

  const msg = enc.encode('hello-from-browser');
  host._u8.set(msg, scratch);
  ex.t_send(id, scratch, msg.length);
  await pump(80, () => ex.t_messages() > 0);

  const out = { id, connects: ex.t_connects(), messages: ex.t_messages(),
                echoed: ex.t_last_msg_len() };
  host.destroy();
  return out;
}, WS_PORT);
check('peer open returns an id', peer.id >= 0, true);
check('browser WebSocket connects', peer.connects, 1);
check('message round-trips', peer.messages, 1);
check('echoed byte count', peer.echoed, 'hello-from-browser'.length);

// ─── 4. the allowlist still refuses, against a REACHABLE server ───────────
// The server is provably up -- test 3 just used it -- so a refusal here is the
// gate doing its job rather than a dead port.
const denied = await page.evaluate(async (wsPort) => {
  const { CartHostWeb } = await import('/web.js');
  const bytes = new Uint8Array(await (await fetch('/test/fixtures/peernet.wasc')).arrayBuffer());
  const host = new CartHostWeb();
  await host.load(bytes, {});           // no net grant in this manifest
  const ex = host.instance.exports;
  const enc = new TextEncoder();
  const scratch = ex.t_scratch();
  const addr = enc.encode(`ws://127.0.0.1:${wsPort}/echo`);
  host._u8.set(addr, scratch);
  const id = ex.t_open(scratch, addr.length);
  host.destroy();
  return id;
}, WS_PORT);
check('ungranted cart refused (-1)', denied, -1);

// ─── 5. a cart DIRECTORY, assets fetched on demand through JSPI ───────────
// dircart has no manifest.json (optional) and no `files` list. Read back what
// the CART saw (its results struct) and which files the host fetched when.
const readResults = () => page.evaluate(() => {
  const h = window.__dirHost;
  const p = h.instance.exports.dc_results();
  const v = new Int32Array(h.memory.buffer, p, 10);
  const str = (ptr) => {
    const u8 = new Uint8Array(h.memory.buffer);
    let end = ptr; while (u8[end]) end++;
    return new TextDecoder().decode(u8.subarray(ptr, end));
  };
  return {
    init_size: v[0], init_loaded: v[1], missing_size: v[2], list_size: v[3],
    list_loaded: v[4], late_loaded: v[5], late_frame: v[6], key_loaded: v[7],
    frames: v[8], late_sum: v[9] >>> 0,
    hello: str(h.instance.exports.dc_hello()), key: str(h.instance.exports.dc_key()),
  };
});
const fetchedAssets = () => requests.filter((p) => p.includes('/assets/'))
  .map((p) => p.split('/assets/')[1]);

const jspi = await page.evaluate(() => typeof WebAssembly.Suspending === 'function');
check('this Chromium has JSPI', jspi, true);

requests.length = 0;
const loaded = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const host = new CartHostWeb();
  window.__dirHost = host;
  await host.load('/test/fixtures/dircart/', {});
  return { lazy: host._lazy, info: host.getInfo().width };
});
check('directory cart loads lazily', loaded, { lazy: true, info: 64 });
let r = await readResults();
check('wc_init: size of an asset fetched on demand', r.init_size, 22);
check('wc_init: asset bytes arrive', [r.init_loaded, r.hello], [22, 'hello from a directory']);
check('missing asset is -1', r.missing_size, -1);
check('no files list: _filelist.txt is missing', [r.list_size, r.list_loaded], [-1, -1]);
check('only what init asked for was fetched', fetchedAssets(), ['hello.txt', 'nope.txt']);

// A path naming the asset prefix resolves as it does packed (asset-prefix.test.js).
const prefixed = await page.evaluate(async () => {
  const h = window.__dirHost;
  const bytes = new TextEncoder().encode('assets/hello.txt');
  const ptr = h.memory.buffer.byteLength - 4096;
  new Uint8Array(h.memory.buffer).set(bytes, ptr);
  return await h._dirAssetSize(ptr, bytes.length);
});
check('a prefixed path ("assets/hello.txt") resolves in a directory', prefixed, 22);

const frames = await page.evaluate(async () => {
  const h = window.__dirHost;
  const out = [];
  for (let i = 0; i < 4; i++) {
    const f = await h.runFrame([]);
    out.push(f.framebuffer[1]);   // green channel of pixel 0 (XRGB bytes: B,G,R,X)
  }
  return out;
});
r = await readResults();
check('frame 3 suspended mid-render and finished it', [r.late_loaded, r.late_frame, r.late_sum], [3000, 3, 382428]);
check('pixels written after the fetch (red, red, green, green)', frames, [0, 0, 255, 255]);
check('late.bin fetched only when the frame needed it', fetchedAssets().slice(2), ['data/late.bin']);

// A keyboard callback that loads an asset is entered through JSPI too.
await page.evaluate(async () => {
  const h = window.__dirHost;
  h.keyDown(4, 0);
  await h.runFrame([]);
  h.keyUp(4, 0);
});
r = await readResults();
check('asset loaded inside wc_kb_on_down', [r.key_loaded, r.key], [9, 'key asset']);

// Overlapping runFrame calls share one frame instead of re-entering the cart.
const overlap = await page.evaluate(async () => {
  const h = window.__dirHost;
  const before = h.instance.exports.dc_results();
  const v = () => new Int32Array(h.memory.buffer, before, 10)[8];
  const n0 = v();
  const a = h.runFrame([]);
  const b = h.runFrame([]);
  await Promise.all([a, b]);
  return { same: a === b, ran: v() - n0 };
});
check('a second runFrame during a frame does not re-enter', overlap, { same: true, ran: 1 });
await page.evaluate(() => { window.__dirHost.destroy(); window.__dirHost = null; });

// ─── 6. the optional manifest `files` list feeds _filelist.txt ────────────
requests.length = 0;
await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const host = new CartHostWeb();
  window.__dirHost = host;
  await host.load('/test/fixtures/dircart-listed/', {});
});
r = await readResults();
const list = await page.evaluate(() => {
  const h = window.__dirHost;
  const u8 = new Uint8Array(h.memory.buffer);
  let p = h.instance.exports.dc_list(), e = p; while (u8[e]) e++;
  return new TextDecoder().decode(u8.subarray(p, e));
});
check('files list served as _filelist.txt', [r.list_size, list],
      [list.length, 'hello.txt\ndata/key.txt\ndata/late.bin']);
check('missing asset still -1', r.missing_size, -1);
check('with a list, an unlisted path is answered locally (no request)', fetchedAssets(), ['hello.txt']);
await page.evaluate(() => { window.__dirHost.destroy(); window.__dirHost = null; });

// ─── 7. without JSPI: prefetch the files list, or refuse with a reason ────
requests.length = 0;
const noJspi = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const saved = WebAssembly.Suspending;
  delete WebAssembly.Suspending;
  try {
    const listed = new CartHostWeb();
    await listed.load('/test/fixtures/dircart-listed/', {});
    window.__dirHost = listed;
    const f1 = listed.runFrame([]);    // synchronous again: no promise
    const sync = !(f1 instanceof Promise);
    listed.runFrame([]); listed.runFrame([]);
    let refused = null;
    try {
      await new CartHostWeb().load('/test/fixtures/dircart/', {});
    } catch (e) { refused = e.message; }
    return { lazy: listed._lazy, sync, refused };
  } finally {
    WebAssembly.Suspending = saved;
  }
});
r = await readResults();
check('no JSPI + files: prefetched, runs synchronously', [noJspi.lazy, noJspi.sync], [false, true]);
check('no JSPI + files: every listed file fetched before start',
      fetchedAssets().sort(), ['data/key.txt', 'data/late.bin', 'hello.txt']);
check('no JSPI + files: assets load from the prefetch', [r.init_loaded, r.late_loaded, r.late_sum], [22, 3000, 382428]);
check('no JSPI, no files: refused with the reason', /no WebAssembly JSPI/.test(noJspi.refused ?? ''), true);
await page.evaluate(() => { window.__dirHost.destroy(); window.__dirHost = null; });

// ─── 7b. asset prefetch (SPEC.md, "Asset prefetch") ─────────────────────
// fixtures/prefetch.c on the directory form over HTTP: with the flag the cart
// prefetches big.bin (8 MiB), small.bin and a missing path on frame 1, polls,
// and reads big.bin on the frame it sees READY. The page wraps fetch to count
// the requests each frame starts, and races each runFrame against a
// setTimeout(0): a frame that suspended on a fetch (JSPI) loses that race, a
// frame that answered from the host's copy resolves in the same macrotask.
//
//   throttle: extra delay the wrapper adds before every asset fetch
//   old: load with {assetPrefetch: false}, a host built before the imports
const runPrefetchCart = (source, opts) => page.evaluate(async ([source, { throttle = 0, old = false }]) => {
  const { CartHostWeb } = await import('/web.js');
  const real = globalThis.fetch;
  const fetches = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url instanceof Request ? url.url : url);
    if (u.includes('/assets/')) {
      fetches.push({ url: u.split('/assets/')[1], priority: init?.priority ?? null, frame: window.__pfFrame ?? 0 });
      if (throttle) await new Promise((r) => setTimeout(r, throttle));
    }
    return real(url, init);
  };
  const FIELDS = ['has_flag', 'calls', 'frame', 'state_big', 'state_missing', 'frames_to_ready', 'read_frame',
    'read_bytes', 'hash', 'hash_ok', 'cancel_ok', 'small_ok', 'phase'];
  try {
    const host = new CartHostWeb();
    const src = source.endsWith('.wasc') ? new Uint8Array(await (await real(source)).arrayBuffer()) : source;
    await host.load(src, old ? { assetPrefetch: false } : {});
    const frames = [];
    let sawReady = false;
    for (let i = 1; i <= 600; i++) {
      window.__pfFrame = i;
      const before = fetches.length;
      let late = false;
      const timer = setTimeout(() => { late = true; }, 0);
      const t0 = performance.now();
      await host.runFrame([]);
      const ms = performance.now() - t0;
      clearTimeout(timer);
      const d = Object.fromEntries(FIELDS.map((k) => [k, host.readDebugValue(k).value]));
      if (d.state_big === 1) sawReady = true;
      frames.push({ i, ms, late, fetched: fetches.length - before, read: d.read_frame === d.frame, phase: d.phase });
      if (d.phase === 4) break;
      await new Promise((r) => setTimeout(r, 1));
    }
    const d = Object.fromEntries(FIELDS.map((k) => [k, host.readDebugValue(k).value]));
    const held = host._prefetch ? host._prefetch.heldBytes : 0;
    host.destroy();
    const readFrame = frames.find((f) => f.read);
    return { ...d, sawReady, held, lazy: host._lazy, frameCount: frames.length,
      readFrame: readFrame && { late: readFrame.late, fetched: readFrame.fetched, ms: readFrame.ms },
      anyLate: frames.some((f) => f.late), maxMs: Math.max(...frames.map((f) => f.ms)),
      firstFrameFetched: frames[0].fetched, fetches };
  } finally {
    globalThis.fetch = real;
  }
}, [source, opts]);

const EXPECTED_HASH = (() => {
  let h = 0x811c9dc5;
  for (let i = 0; i < (8 << 20); i++) h = Math.imul(h ^ ((i * 31 + 7) & 255), 0x01000193) >>> 0;
  return h >>> 0;
})();

requests.length = 0;
const pf = await runPrefetchCart(PREFETCH_DIR, {});
check('prefetch: directory cart loads lazily with the flag', [pf.lazy, pf.has_flag], [true, 1]);
check('prefetch: frame 1 started the fetches, missing is -1 without a request',
      [pf.firstFrameFetched, pf.state_missing, pf.fetches.map((f) => f.url).sort()],
      [2, -1, ['big.bin', 'small.bin', 'small.bin']]);
check('prefetch: priority 2 became the browser\'s high hint', pf.fetches.find((f) => f.url === 'big.bin')?.priority, 'high');
check('prefetch: big.bin went PENDING then READY over several frames', [pf.sawReady, pf.frames_to_ready > 1], [true, true]);
check('prefetch: the READY read made no fetch and did not suspend',
      [pf.readFrame?.fetched, pf.readFrame?.late, pf.read_frame === pf.frames_to_ready], [0, false, true]);
check('prefetch: no frame suspended at all', pf.anyLate, false);
check('prefetch: 8 MiB read whole and correct (FNV-1a known answer)', [pf.read_bytes, pf.hash_ok, pf.hash], [8 << 20, 1, EXPECTED_HASH]);
check('prefetch: cancel, prefetch again, READY, small.bin correct; the host holds nothing after', [pf.cancel_ok, pf.small_ok, pf.phase, pf.held], [1, 1, 4, 0]);
check('prefetch: missing.bin was never requested from the server', requests.some((p) => p.includes('missing.bin')), false);

// Control 1: the same cart on a host without the imports must see the flag
// clear, never call them, never see READY, and its reading frame (frame 1)
// must suspend on the fetches it did not predict.
const pfOld = await runPrefetchCart(PREFETCH_DIR, { old: true });
check('prefetch control (old host): flag clear, no calls, never READY, still reads correctly',
      [pfOld.has_flag, pfOld.calls, pfOld.sawReady, pfOld.hash_ok, pfOld.hash, pfOld.small_ok, pfOld.read_frame],
      [0, 0, false, 1, EXPECTED_HASH, 1, 1]);
check('prefetch control (old host): the reading frame suspended on its fetches',
      [pfOld.readFrame?.late, pfOld.readFrame?.fetched >= 2], [true, true]);

// Control 2: a throttled fetch stretches frames_to_ready, not the frame.
const pfSlow = await runPrefetchCart(PREFETCH_DIR, { throttle: 250 });
check('prefetch control (throttled): more frames to READY, none of them late',
      [pfSlow.frames_to_ready > pf.frames_to_ready, pfSlow.anyLate, pfSlow.hash_ok], [true, false, 1]);
console.log(`  (frames to READY: ${pf.frames_to_ready} plain, ${pfSlow.frames_to_ready} throttled; max frame ${pfSlow.maxMs.toFixed(1)} ms; READY read ${pf.readFrame?.ms.toFixed(1)} ms)`);

// A .wasc in the browser: the prefetch inflates with DecompressionStream.
const pfWasc = await runPrefetchCart('/test/fixtures/prefetch.wasc', {});
check('prefetch: a .wasc inflates in the background and reads from the copy',
      [pfWasc.has_flag, pfWasc.sawReady, pfWasc.hash_ok, pfWasc.hash, pfWasc.cancel_ok, pfWasc.small_ok, pfWasc.held],
      [1, true, 1, EXPECTED_HASH, 1, 1, 0]);

// ─── 8. direct present: draw straight into a matching canvas, no blit ─────
// gltri (256x192) paints a red top bar, a green left bar and a white
// top-left square over dark blue, so a flip or a wrong viewport shows. The
// same cart is run three ways: into a canvas that qualifies for direct
// present, into one that does not (wrong size, so the redirect + blit path),
// and into a qualifying canvas with { directPresent: false }. All three must
// read back the same picture.
const direct = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const run = async (w, h, opts) => {
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const gl = canvas.getContext('webgl2', { antialias: false, depth: true, stencil: true, preserveDrawingBuffer: false });
    const host = new CartHostWeb();
    await host.load('/test/fixtures/gltri.wasc', { glBackend: gl, preferredWidth: 256, preferredHeight: 192, ...opts });
    for (let i = 0; i < 3; i++) host.runFrame([]);
    // read the cart-sized frame the way a page would: the default
    // framebuffer, in the same task as the frame (scaled to the canvas)
    const px = (x, y) => {
      const out = new Uint8Array(4);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      // cart coords are y-down over 256x192; map into the canvas
      const cx = Math.floor((x + 0.5) * w / 256), cy = h - 1 - Math.floor((y + 0.5) * h / 192);
      gl.readPixels(cx, cy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return Array.from(out.slice(0, 3)).map((v) => (v > 128 ? 1 : 0)).join('');
    };
    const sample = { topBar: px(128, 2), leftBar: px(2, 96), corner: px(48, 48), middle: px(128, 96) };
    const isDirect = host._glFuncs._isDirectPresent();
    host.destroy();
    return { isDirect, sample };
  };
  return {
    match: await run(256, 192, {}),
    mismatch: await run(320, 240, {}),
    optOut: await run(256, 192, { directPresent: false }),
  };
});
check('direct present: a matching canvas draws direct', direct.match.isDirect, true);
check('direct present: a mismatched canvas keeps the redirect', direct.mismatch.isDirect, false);
check('direct present: { directPresent: false } keeps the redirect', direct.optOut.isDirect, false);
check('direct present: picture (red top, green left, white corner)', direct.match.sample,
      { topBar: '100', leftBar: '010', corner: '111', middle: direct.optOut.sample.middle });
check('direct present: same picture as the redirect path', direct.match.sample, direct.optOut.sample);
check('direct present: same picture as a scaled redirect', direct.match.sample, direct.mismatch.sample);

// ─── a GPU cart changes its resolution at runtime (SPEC.md "Resolution changes") ─
// glresize (test/fixtures/glresize.c) starts at 256x192 and asks for 512x384
// when pad A is held: red top bar, green left bar, white top-left square and
// a magenta square in the bottom-RIGHT corner at whatever size it draws. Run
// the three ways a page presents a GL cart:
//   redirect   the canvas is not the cart's size, and the page leaves it alone
//   page       redirect, and the page resizes its canvas from the frame size
//              runFrame returns (what play.wasmcart.org's player does)
//   direct     the canvas is the cart's size: the host resizes it, stays direct
// and once as the host before this (its redirect keeps its first size), which
// must NOT show the picture.
const resize = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const PAD = (b) => [{ connected: true, buttons: b }];
  const run = async (cw, ch, mode, cart = 'glresize', opts = {}) => {
    const canvas = document.createElement('canvas');
    canvas.width = cw; canvas.height = ch;
    const gl = canvas.getContext('webgl2', { antialias: false, depth: true, stencil: true, preserveDrawingBuffer: false });
    const host = new CartHostWeb();
    await host.load(`/test/fixtures/${cart}.wasc`, { glBackend: gl, preferredWidth: 256, preferredHeight: 192, ...opts });
    if (mode === 'old') host._applyGpuResize = function (w, h) { this.info.width = w; this.info.height = h; return true; };
    const frame = (b) => {
      const f = host.runFrame(PAD(b));
      if (mode === 'page' && (canvas.width !== f.width || canvas.height !== f.height)) { canvas.width = f.width; canvas.height = f.height; }
      return f;
    };
    // the canvas as presented, read in the frame's task: cart coordinates (y down over w x h) mapped into it
    const sample = (w, h) => {
      const px = (x, y) => {
        const out = new Uint8Array(4);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        const cx = Math.floor((x + 0.5) * canvas.width / w), cy = canvas.height - 1 - Math.floor((y + 0.5) * canvas.height / h);
        gl.readPixels(cx, cy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
        return Array.from(out.slice(0, 3)).map((v) => (v > 128 ? 1 : 0)).join('');
      };
      return { topBar: px(w >> 1, 3), leftBar: px(3, h >> 1), corner: px((w >> 3) + 24, (h >> 3) + 24), farCorner: px(w - 8, h - 8), middle: px(w >> 1, h >> 1) };
    };
    frame(0);
    frame(0); // (a page that resized its canvas after the first frame cleared it: the second is the one it shows)
    const before = { sample: sample(256, 192), isDirect: host._glFuncs._isDirectPresent(), canvas: [canvas.width, canvas.height] };
    const announced = frame(1);
    frame(0);
    frame(0);
    const info = host.getInfo();
    const after = { sample: sample(512, 384), isDirect: host._glFuncs._isDirectPresent(), canvas: [canvas.width, canvas.height],
      info: [info.width, info.height], announced: [announced.width, announced.height], buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight] };
    host.destroy();
    return { before, after };
  };
  return { redirect: await run(320, 240, ''), page: await run(320, 240, 'page'), direct: await run(256, 192, ''), old: await run(320, 240, 'old'),
    // the same cart as a dual one (gpu_api 2) that the host runs on GL
    dual: await run(320, 240, 'page', 'glresize_dual', { wgpu: false }) };
});
const WHOLE = { topBar: '100', leftBar: '010', corner: '111', farCorner: '101', middle: '000' };
check('GPU resize: the picture at load (redirect, page, direct)', [resize.redirect.before.sample, resize.page.before.sample, resize.direct.before.sample], [WHOLE, WHOLE, WHOLE]);
check('GPU resize: the host reports the size the cart announced', [resize.redirect.after.announced, resize.redirect.after.info], [[512, 384], [512, 384]]);
check('GPU resize, redirect: the whole 512x384 frame, scaled into the canvas the page left alone',
      [resize.redirect.after.sample, resize.redirect.after.canvas, resize.redirect.after.isDirect], [WHOLE, [320, 240], false]);
check('GPU resize, a page that follows the frame size: a 512x384 canvas, the whole frame',
      [resize.page.after.sample, resize.page.after.canvas, resize.page.after.buffer], [WHOLE, [512, 384], [512, 384]]);
check('GPU resize, direct present: the host resized the canvas and stayed direct, the whole frame',
      [resize.direct.before.isDirect, resize.direct.after.isDirect, resize.direct.after.canvas, resize.direct.after.sample], [true, true, [512, 384], WHOLE]);
check('GPU resize, a dual cart (gpu_api 2) on GL: a 512x384 canvas, the whole frame',
      [resize.dual.after.sample, resize.dual.after.canvas, resize.dual.after.info], [WHOLE, [512, 384], [512, 384]]);
check('GPU resize control: a redirect that keeps its first size does not show the frame (no far corner, no top bar)',
      [resize.old.after.sample.farCorner === '101', resize.old.after.sample.topBar === '100'], [false, false]);

// ─── glCompressedTexImage3D and glGetStringi (test/gl-compressed-array.test.js) ─
// bc7array uploads a 2-layer BC7 array a mip level at a time and draws three
// columns: layer 0 red, layer 1 green, layer 1 level 1 blue. The control run
// skips the uploads and must not show that picture.
const bc7 = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const run = async (skip) => {
    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 32;
    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
    const host = new CartHostWeb();
    await host.load('/test/fixtures/bc7array.wasc', { glBackend: gl, directPresent: false });
    const ex = host.instance.exports;
    // GL_EXTENSIONS names BPTC exactly when this context has it (wasmcart 0.45.0)
    const want = new TextEncoder().encode('GL_EXT_texture_compression_bptc\0');
    new Uint8Array(host.memory.buffer).set(want, ex.t_name_buf());
    const listsBptc = ex.t_has_ext(ex.t_name_buf()) === 1;
    const hasBptc = !!gl.getExtension('EXT_texture_compression_bptc');
    if (!hasBptc) { host.destroy(); return { noBptc: true, listsBptc }; }
    ex.t_skip_upload(skip);
    const count = ex.t_ext_count();
    const names = ex.t_ext_names(0x1F03, count);
    host.runFrame([]);
    const px = (x) => {
      const out = new Uint8Array(4);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.readPixels(x, 16, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return Array.from(out.slice(0, 3)).map((v) => (v > 128 ? 1 : 0)).join('');
    };
    const res = { listsBptc, allNamed: count > 0 && names === count, error: ex.t_upload_error(), columns: [px(16), px(48), px(80), px(112)] };
    host.destroy();
    return res;
  };
  return { real: await run(0), control: await run(1) };
});
check('GL_EXTENSIONS lists GL_EXT_texture_compression_bptc exactly when the context has EXT_texture_compression_bptc',
      bc7.real.listsBptc, !bc7.real.noBptc);
if (bc7.real.noBptc) {
  console.log('SKIP  bc7array: this browser GPU has no EXT_texture_compression_bptc');
} else {
  check('glGetStringi: every GL_EXTENSIONS index names an extension', bc7.real.allNamed, true);
  check('glCompressedTexImage3D: a BC7 2D array, a mip level at a time, samples red/green/blue',
        { error: bc7.real.error, columns: bc7.real.columns }, { error: 0, columns: ['100', '010', '001', '111'] });
  check('glCompressedTexImage3D control: with the uploads skipped the picture is not there',
        JSON.stringify(bc7.control.columns.slice(0, 3)) === JSON.stringify(['100', '010', '001']), false);
}

// ─── Runtime code generation (SPEC.md) in a real browser ─────────────────
// fixtures/jitcart.c links a generated module, calls it, unlinks, re-links.
// Small modules compile synchronously; syncLimit 0 forces the main-thread
// async path a large module takes (Chromium refuses sync compiles > 4 KB).
const jit = await page.evaluate(async () => {
  const { CartHostWeb, restoreGeneration } = await import('/web.js');
  const bytes = new Uint8Array(await (await fetch('/test/fixtures/jitcart.wasc')).arrayBuffer());
  const out = {};
  // the restore generation's known answer (test/jit.test.js, wasmcart-native)
  const kat = new Uint8Array(65536);
  for (let i = 0; i < kat.length; i++) kat[i] = (i * 31 + 7) & 255;
  out.generation = { kat: restoreGeneration(kat.buffer, 0) };
  for (const [name, opts] of [['sync', {}], ['async', { jit: { syncLimit: 0 } }]]) {
    const host = new CartHostWeb();
    await host.load(bytes, opts);
    for (let i = 0; i < 40 && host.jitStats.unlinked === 0; i++) {
      await host.runFrame([]);
      await new Promise((r) => setTimeout(r, 5));
    }
    for (let i = 0; i < 40 && host.jitStats.modules === 0; i++) await new Promise((r) => setTimeout(r, 5));
    out[name] = { modules: host.jitStats.modules, unlinked: host.jitStats.unlinked, failures: host.jitStats.failures };
    host.destroy();
  }
  const off = new CartHostWeb();
  await off.load(bytes, { jit: false });
  await off.runFrame([]);
  const banner = document.querySelector('[role=alert]');
  out.off = { refused: off.jitStats.refused, banner: !!banner && /RUNTIME CODE GENERATION IS OFF/.test(banner.textContent) };
  off.destroy();
  out.off.bannerGone = !document.querySelector('[role=alert]');
  return out;
});
check('jit: sync link, call, unlink, re-link', jit.sync, { modules: 1, unlinked: 1, failures: 0 });
check('jit: async link on the main thread', jit.async, { modules: 1, unlinked: 1, failures: 0 });
check('jit: restore generation known answer (same as Node and native)', jit.generation, { kat: 1954405829 });
check('jit: off switch refuses and shows a banner', jit.off, { refused: 1, banner: true, bannerGone: true });

// ─── Input actions (SPEC.md) in a real browser ────────────────────────────
// fixtures/actioncart.c: Pedal (A) and Steer (left stick) in set "driving".
const actions = await page.evaluate(async () => {
  const { CartHostWeb, IN, DEVICE, GLYPH, padOrigin } = await import('/web.js');
  const bytes = new Uint8Array(await (await fetch('/test/fixtures/actioncart.wasc')).arrayBuffer());
  const host = new CartHostWeb();
  await host.load(bytes, {});
  host.setInputDescriber((p, input, dev) => (dev === DEVICE.GAMEPAD ? padOrigin(GLYPH.NINTENDO, input) : null));
  host.setInputDevice(0, DEVICE.GAMEPAD);
  host.runFrame([{ connected: true, buttons: 1 }]);
  const names = host.getActions(0).map((a) => a.name);
  const out = { names, rev: host.inputRevision > 1 };
  host.setActionBinding(0, 1, IN.B);
  host.runFrame([{ connected: true, buttons: 1 }]);
  out.remapped = host.getActions(0)[1].input;
  host.destroy();
  return out;
});
check('actions: declared through the real imports', actions.names, ['Confirm', 'Pedal', 'Steer']);
check('actions: revision moves, remap is in effect', [actions.rev, actions.remapped], [true, 1]);

// ─── WebGPU (SPEC.md, "WebGPU") on the browser's own navigator.gpu ────────
// Same fixtures and contract as test/wgpu.test.js on the Node host. Frames
// are read in the SAME task as runFrame: a browser canvas hands out a fresh
// texture once the page composites.
const wgpu = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const px = (f, x, y) => Array.from(f.data.slice((y * f.width + x) * 4, (y * f.width + x) * 4 + 4));
  const out = { adapter: !!(navigator.gpu && await navigator.gpu.requestAdapter()) };

  let host = new CartHostWeb();
  await host.load('/test/fixtures/wgpucart.wasc');
  const ex = host.instance.exports;
  out.usesWgpu = host.usesWgpu;
  out.flag = ex.wgpucart_host_flags() & 2;
  for (let i = 0; i < 40 && ex.wgpucart_result() < 0; i++) { host.runFrame([]); await tick(); }
  for (let i = 0; i < 4; i++) { host.runFrame([]); await tick(); }
  out.result = ex.wgpucart_result();
  out.mappedDuringRender = ex.wgpucart_mapped_during_render();
  for (let i = 0; i < 20 && ex.wgpucart_scope_error() < 0; i++) { host.runFrame([]); await tick(); }
  out.scopeError = ex.wgpucart_scope_error();
  out.allocs = { info: ex.t_allocs(1) > 0, mapped: ex.t_allocs(2) > 0, msg: ex.t_allocs(0) > 0, freed: ex.t_frees() >= 2 };
  host.runFrame([]);
  let f = await host.readGpuFrame();
  out.size = [f.width, f.height];
  out.triangle = px(f, 128, 110);
  out.background = px(f, 2, 2);
  host.destroy();

  // render bundles and getters through the fast imports (src/wgpu/fast-imports.js; test/wgpu-bundle-fast.test.js)
  host = new CartHostWeb();
  await host.load('/test/fixtures/wgpugetters.wasc');
  for (let i = 0; i < 6; i++) { host.runFrame([]); await tick(); }
  out.getters = { fast: host._wgpu.fastImports, frames: host.readDebugValue('get.frames').value, bad: host.readDebugValue('get.bad').value,
    size: host.readDebugValue('get.size').value };
  host.writeDebugValue('get.stale', 1);
  try { host.runFrame([]); out.stale = 'no throw'; } catch (e) { out.stale = /wgpuBufferGetSize/.test(e.message) && /not live/.test(e.message); }
  host.destroy();
  host = new CartHostWeb();
  await host.load('/test/fixtures/wgpurelease.wasc');
  const quads = (f) => [[16, 16], [48, 16], [16, 48], [48, 48]].map(([x, y]) => px(f, x, y).slice(0, 3));
  for (let i = 0; i < 19; i++) { host.runFrame([]); await tick(); }
  host.runFrame([]);
  out.release = { before: quads(await host.readGpuFrame()) };
  for (let i = 0; i < 19; i++) { host.runFrame([]); await tick(); }
  host.runFrame([]);
  out.release.after = quads(await host.readGpuFrame());
  out.release.errors = host.readDebugValue('rel.errors').value;
  host.destroy();

  host = new CartHostWeb();
  await host.load('/test/fixtures/dualgpu.wasc');
  host.runFrame([]);
  f = await host.readGpuFrame();
  out.dualOnWgpu = { uses: host.instance.exports.dualgpu_uses_wgpu(), px: px(f, 64, 48) };
  host.destroy();

  host = new CartHostWeb();
  await host.load('/test/fixtures/dualgpu.wasc', { wgpu: false });
  host.runFrame([]);
  out.dualOnGl = { uses: host.instance.exports.dualgpu_uses_wgpu(), usesGL: host.usesGL };
  host.destroy();

  host = new CartHostWeb();
  await host.load('/test/fixtures/dualgpu_bad.wasc');
  try { host.runFrame([]); out.badDual = 'ran'; } catch (e) { out.badDual = /called glClear, but this host selected WebGPU/.test(e.message); }
  host.destroy();

  // wasi-sdk producer: threads (Web Workers on shared memory) that never call
  // WebGPU, WebGPU on the main thread, and the error message on the cart stack.
  host = new CartHostWeb();
  await host.load('/test/fixtures/wasicart.wasc');
  {
    const w = host.instance.exports;
    for (let i = 0; i < 80 && !(w.wgpucart_result() >= 0 && w.wgpucart_scope_error() >= 0 && w.wasicart_workers_ok()); i++) { host.runFrame([]); await tick(); }
    host.runFrame([]);
    const wf = await host.readGpuFrame();
    out.wasi = { wgpu: host.usesWgpu, threaded: host.isThreaded, result: w.wgpucart_result(), scope: w.wgpucart_scope_error(),
                 msg: w.wasicart_scope_msg_ok(), workers: w.wasicart_workers_ok(), px: px(wf, 128, 110) };
  }
  host.destroy();

  const refusal = async (path, opts) => {
    try { await new CartHostWeb().load(path, opts); return 'loaded'; } catch (e) { return e.message; }
  };
  out.noWgpu = /cannot provide WebGPU: the page disabled it/.test(await refusal('/test/fixtures/wgpucart.wasc', { wgpu: false }));
  out.gpuApi2 = /imports no WebGPU functions/.test(await refusal('/test/fixtures/gpuapi2.wasc'));
  out.gpuApi3 = /gpu_api 3, which this host does not support/.test(await refusal('/test/fixtures/gpuapi3.wasc'));
  out.fake = /does not provide: wgpuDeviceDoesNotExistYet/.test(await refusal('/test/fixtures/wgpufake.wasc'));
  return out;
});
check('webgpu: the browser offers an adapter', wgpu.adapter, true);
check('webgpu: cart runs on WebGPU with the host flag set', [wgpu.usesWgpu, wgpu.flag], [true, 2]);
check('webgpu: compute result arrives between frames', [wgpu.result, wgpu.mappedDuringRender], [42, 0]);
check('webgpu: an error scope catches a validation error', wgpu.scopeError, 2);
check('webgpu: adapter info, the mapped range and the callback message go through wc_alloc/wc_free', wgpu.allocs,
      { info: true, mapped: true, msg: true, freed: true });
check('webgpu: frame size', wgpu.size, [256, 192]);
check('webgpu: triangle pixel', wgpu.triangle, [255, 128, 64, 255]);
check('webgpu: background carries the compute result', wgpu.background, [42, 0, 255, 255]);
check('webgpu: getters answer on objects a pass and a bundle used (fast imports)', wgpu.getters, { fast: true, frames: 6, bad: 0, size: 24 });
check('webgpu: a getter on a released buffer names the call', wgpu.stale, true);
check('webgpu: a bundle recorded through the fast imports keeps what it uses until released', wgpu.release,
      { before: [[255, 0, 255], [0, 255, 0], [255, 255, 255], [255, 255, 0]], after: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [255, 255, 0]], errors: 0 });
check('webgpu: dual cart picks WebGPU', wgpu.dualOnWgpu, { uses: 1, px: [0, 255, 0, 255] });
check('webgpu: dual cart falls back to GL', wgpu.dualOnGl, { uses: 0, usesGL: true });
check('webgpu: dual cart calling the unselected API throws', wgpu.badDual, true);
check('webgpu: WebGPU-only cart refused without WebGPU', wgpu.noWgpu, true);
check('webgpu: gpu_api 2 without WebGPU imports refused', wgpu.gpuApi2, true);
check('webgpu: gpu_api 3 refused', wgpu.gpuApi3, true);
check('webgpu: unknown WebGPU function refused by name', wgpu.fake, true);
check('webgpu: a wasi-sdk threaded cart runs (workers never call WebGPU)', wgpu.wasi,
      { wgpu: true, threaded: true, result: 42, scope: 2, msg: 1, workers: 1, px: [255, 128, 64, 255] });

// ─── Cart memory the host writes (SPEC.md): wc_alloc in CartHostWeb ────────
// Same fixtures as test/cartmem.test.js on the Node host.
const cartmem = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const GL_VERSION = 0x1F02;
  const load = async (name) => { const h = new CartHostWeb(); await h.load(`/test/fixtures/${name}.wasc`); return h; };
  const str = (h, p) => { const u8 = new Uint8Array(h.memory.buffer); let e = p; while (u8[e]) e++; return new TextDecoder().decode(u8.slice(p, e)); };
  const out = {};
  const warnings = [];
  const warn = console.warn;
  console.warn = (...a) => warnings.push(a.join(' '));
  try {
    let h = await load('alloc_count');
    let ex = h.instance.exports;
    out.glString = /^OpenGL ES/.test(str(h, ex.t_gl_string(GL_VERSION))) && ex.t_allocs(1) === 1;
    const frees = ex.t_frees();
    out.map = ex.t_map(512, 9) % 16 === 0 && ex.t_allocs(2) === 1 && ex.t_frees() === frees + 1;
    ex.t_alloc_mode(1);
    try { ex.t_gl_stringi(0x1F03, 1); out.bounds = 'accepted'; } catch (e) { out.bounds = e.code === 'bounds' && /outside its \d+-byte memory/.test(e.message); }
    h.destroy();

    h = await load('alloc_none');
    ex = h.instance.exports;
    try { for (let i = 0; i < 3; i++) h.runFrame([]); out.noneRuns = true; } catch (e) { out.noneRuns = e.message; }
    try { ex.t_gl_string(GL_VERSION); out.noneError = 'no error'; } catch (e) { out.noneError = e.code === 'missing' && /glGetString must write into the cart's memory/.test(e.message); }
    h.destroy();

    h = await load('alloc_malloc');
    ex = h.instance.exports;
    try { ex.t_gl_string(GL_VERSION); out.malloc = 'no error'; } catch (e) { out.malloc = e.code === 'missing' && /does not export wc_alloc\/wc_free/.test(e.message); }
    h.destroy();
  } finally {
    console.warn = warn;
  }
  out.warnings = warnings.length;
  return out;
});
check('cart memory: GL strings and mappings through wc_alloc, mapping freed at unmap', [cartmem.glString, cartmem.map], [true, true]);
check('cart memory: a bad pointer from wc_alloc is refused', cartmem.bounds, true);
check('cart memory: a cart with no allocator runs while it needs none', cartmem.noneRuns, true);
check('cart memory: ...and gets the clear error when it calls glGetString', cartmem.noneError, true);
check('cart memory: a malloc-only cart gets the same clear error, no fallback, no warning', [cartmem.malloc, cartmem.warnings], [true, 0]);

// ─── Debug ABI and the fixed-step clock (SPEC.md, "Debug state") ──────────
// (test/carthost.test.js and test/deterministic.test.js on the Node host).
// test/fixtures/detrng.wasc sets WC_FLAG_DEBUG, exposes three u32 fields,
// marks init (1) and frame 5 (2), and logs once at init.
const dbg = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const host = new CartHostWeb();
  await host.load('/test/fixtures/detrng.wasc');
  const RIGHT = { connected: true, buttons: 1 << 11 };
  const clock = () => {
    const dv = new DataView(host.memory.buffer), p = host.info.timePtr;
    return [dv.getFloat64(p, true), dv.getFloat64(p + 8, true)];
  };
  host.setFixedStep(1000); // above MAX_DELTA_MS: a step the caller chose is not clamped
  const times = [];
  for (let i = 0; i < 10; i++) {
    host.runFrame([RIGHT]);
    times.push(clock());
    await new Promise((r) => setTimeout(r, i % 3 ? 0 : 30)); // uneven real time between frames
  }
  const out = {
    hasDebug: host.getInfo().hasDebug,
    fields: host.readDebugState().map((f) => [f.name, f.typeName, f.len]),
    frame: host.readDebugValue('frame_n'),
    playerX: host.readDebugValue('player_x').value,
    times,
  };
  host.writeDebugValue('player_x', 7);
  out.written = host.readDebugValue('player_x').value;
  host.runFrame([RIGHT]);
  out.steered = host.readDebugValue('player_x').value;
  try { host.readDebugValue('nope'); out.missing = 'no error'; } catch (e) { out.missing = /not found/.test(e.message); }
  const ev = host.drainDebugEvents();
  out.marks = ev.marks;
  out.log = ev.log.map((l) => [l.frame, /detrng init/.test(l.text)]);
  out.drained = host.drainDebugEvents();
  host.setFixedStep(0);
  host.runFrame([RIGHT]);
  out.wallDelta = clock()[1] < 1000;
  host.destroy();
  const plain = new CartHostWeb();
  await plain.load('/test/fixtures/hello.wasc');
  out.plain = plain.readDebugState();
  plain.destroy();
  return out;
});
check('debug ABI: FLAG_DEBUG read and the cart\'s field table listed',
      [dbg.hasDebug, dbg.fields], [true, [['frame_n', 'u32', 1], ['noise_x', 'u32', 1], ['player_x', 'u32', 1]]]);
check('debug ABI: fields read by name (10 frames, right held: player_x 64 -> 84)',
      [dbg.frame, dbg.playerX], [{ name: 'frame_n', type: 'u32', value: 10 }, 84]);
check('debug ABI: a written field is what the cart runs with', [dbg.written, dbg.steered, dbg.missing], [7, 9, true]);
check('debug ABI: wc_debug_mark and wc_log captured frame-stamped, drained once',
      [dbg.marks, dbg.log, dbg.drained], [[{ frame: 0, id: 1 }, { frame: 4, id: 2 }], [[0, true]], { log: [], marks: [] }]);
check('setFixedStep: frame N reports time N * step and delta step, whatever the real time',
      dbg.times, Array.from({ length: 10 }, (_, i) => [i * 1000, 1000]));
check('setFixedStep(0) returns to the wall clock', dbg.wallDelta, true);
check('debug ABI: a cart without FLAG_DEBUG has no debug state', dbg.plain, null);

// ─── WebGPU textures and samplers, the documented example, the tier's edges ──
// (test/wgpu-claim.test.js and test/wgpu-example.test.js on the Node host)
const wgpu2 = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const px = (f, x, y) => Array.from(f.data.slice((y * f.width + x) * 4, (y * f.width + x) * 4 + 3));
  // named debug fields (SPEC.md, "Debug state"), read from cart memory
  const field = (host, name) => {
    const ex = host.instance.exports;
    const dv = new DataView((host.memory || ex.memory).buffer);
    const str = (q) => { let s = ''; for (let b; (b = dv.getUint8(q)); q++) s += String.fromCharCode(b); return s; };
    for (let p = ex.wc_debug_state(); ; p += 16) {
      const n = dv.getUint32(p, true);
      if (!n) return undefined;
      if (str(n) !== name) continue;
      const vp = dv.getUint32(p + 4, true), len = dv.getUint32(p + 12, true);
      const vals = Array.from({ length: len }, (_, i) => dv.getUint32(vp + 4 * i, true));
      return len === 1 ? vals[0] : vals;
    }
  };
  const out = { adapter: (await navigator.gpu.requestAdapter())?.info?.description || '' };

  let host = new CartHostWeb();
  await host.load('/test/fixtures/wgputex.wasc');
  for (let i = 0; i < 40 && !field(host, 'tex.done'); i++) { host.runFrame([]); await tick(); }
  host.runFrame([]);
  let f = await host.readGpuFrame();
  out.tex = { done: field(host, 'tex.done'), pass: field(host, 'tex.pass'), errors: field(host, 'tex.errors'), size: [f.width, f.height],
              cells: [0, 1, 2, 3, 4, 5, 6, 7, 8].map((c) => px(f, c * 32 + 16, 16)) };
  host.destroy();

  host = new CartHostWeb();
  await host.load('/examples/webgpu-hello/webgpu-hello.wasc');
  for (let i = 0; i < 10; i++) { host.runFrame([]); await tick(); }
  host.runFrame([]);
  f = await host.readGpuFrame();
  out.hello = { size: [f.width, f.height], px: [[2, 2], [155, 60], [140, 160], [180, 160]].map(([x, y]) => px(f, x, y)) };
  host.destroy();

  host = new CartHostWeb();
  await host.load('/test/fixtures/wgpuedges.wasc', { adapterOptions: { featureLevel: 'compatibility' } }); // the floor: it asks for a device above the host's
  for (let i = 0; i < 8; i++) { host.runFrame([]); await tick(); }
  host.runFrame([]); // frame 9, read in the task that drew it
  const g = await host.readGpuFrame();
  for (let i = 0; i < 5; i++) { host.runFrame([]); await tick(); }
  // a browser can take several frames to grant the second device, and the
  // cart raises the error and then destroys the device only after it has it
  for (let i = 0; i < 60 && !field(host, 'edge.lost'); i++) { host.runFrame([]); await new Promise((r) => setTimeout(r, 10)); }
  host.runFrame([]);
  f = await host.readGpuFrame();
  out.edges = { adapter: field(host, 'edge.adapter'), device: field(host, 'edge.device'), separate: field(host, 'edge.separate'),
                uncaptured: field(host, 'edge.uncaptured'), lost: field(host, 'edge.lost'), info: [host.getInfo().width, host.getInfo().height],
                before: [g.width, g.height, ...px(g, 4, 4)], after: [f.width, f.height, ...px(f, 4, 4)] };
  host.destroy();

  // the host device carries texture-compression-bc where the adapter has it
  // (wasmcart 0.45.0), so the cart's BC7 block is sampled on it, and the
  // cart's request for BC returns that device
  const bcAdapter = (await navigator.gpu.requestAdapter())?.features?.has('texture-compression-bc') || false;
  host = new CartHostWeb();
  await host.load('/test/fixtures/wgpubc7.wasc');
  for (let i = 0; i < 60 && !field(host, 'bc.request'); i++) { host.runFrame([]); await new Promise((r) => setTimeout(r, 10)); }
  for (let i = 0; i < 3; i++) { host.runFrame([]); await tick(); }
  host.runFrame([]);
  f = await host.readGpuFrame();
  out.bc7 = { adapter: bcAdapter, device: host.getGpuDevice().features.has('texture-compression-bc'), host: field(host, 'bc.host'),
              request: field(host, 'bc.request'), errors: field(host, 'bc.errors'), px: px(f, 16, 16) };
  host.destroy();

  host = new CartHostWeb();
  await host.load('/test/fixtures/wgpuvram.wasc');
  for (let i = 0; i < 600; i++) { host.runFrame([]); await tick(); }
  out.vram = { frames: field(host, 'vram.frames'), errors: field(host, 'vram.errors') };
  host.destroy();
  return out;
});
console.log(`  (WebGPU adapter: ${wgpu2.adapter || 'unnamed'})`);
check('webgpu textures: every sampler / mip / render-target case matches (the cart\'s own check)',
      [wgpu2.tex.done, wgpu2.tex.pass, wgpu2.tex.errors, wgpu2.tex.size], [1, 0x1ff, 0, [288, 32]]);
{
  const want = [[255, 0, 0], [128, 0, 255], [128, 128, 0], [0, 255, 0], [255, 255, 0], [0, 0, 255], [20, 200, 40], [200, 20, 180], [51, 102, 204]];
  const tol = [1, 1, 3, 1, 1, 1, 1, 1, 1];
  const bad = wgpu2.tex.cells.map((c, i) => (c.every((v, k) => Math.abs(v - want[i][k]) <= tol[i]) ? null : `cell ${i}: ${c}`)).filter(Boolean);
  check('webgpu textures: the host reads back the same cells', bad, []);
}
{
  // within 1 per channel, as on the Node host (test/wgpu-example.test.js):
  // the background's 0.1 clear is 25.5, which GPUs round either way
  const want = [[26, 26, 38], [255, 0, 0], [0, 0, 255], [255, 255, 255]];
  const near = wgpu2.hello.px.every((c, i) => c.every((v, k) => Math.abs(v - want[i][k]) <= 1));
  check('webgpu example: examples/webgpu-hello draws its textured triangle', [wgpu2.hello.size, near ? want : wgpu2.hello.px],
        [[320, 240], want]);
}
check('webgpu edges: second device, its uncaptured error, device loss, resize',
      wgpu2.edges, { adapter: 1, device: 1, separate: 1, uncaptured: 1, lost: 2, info: [160, 120], before: [128, 96, 0, 255, 0], after: [160, 120, 0, 0, 255] });
check('webgpu: 600 frames of create / use / release, no errors', wgpu2.vram, { frames: 600, errors: 0 });
if (wgpu2.bc7.adapter) {
  const near = wgpu2.bc7.px.every((v, k) => Math.abs(v - [255, 129, 65][k]) <= 2);
  check('webgpu: the host device has texture-compression-bc, and a cart samples its BC7 texture',
        [wgpu2.bc7.device, wgpu2.bc7.host, wgpu2.bc7.request, wgpu2.bc7.errors, near ? 'bc7 colour' : wgpu2.bc7.px], [true, 1, 1, 0, 'bc7 colour']);
} else {
  check('webgpu: an adapter without texture-compression-bc gives a device without it, and the cart still runs',
        [wgpu2.bc7.device, wgpu2.bc7.host, wgpu2.bc7.px], [false, 0, [0, 0, 0]]);
}

// ─── WebGPU: released textures and buffers are destroyed once unused ──────
// (src/wgpu/release.js; test/wgpu-claim.test.js on the Node host)
const rel = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const host = new CartHostWeb();
  await host.load('/test/fixtures/wgpurelease.wasc');
  const quads = async () => {
    host.runFrame([]);
    const f = await host.readGpuFrame();
    return [[16, 16], [48, 16], [16, 48], [48, 48]].map(([x, y]) => Array.from(f.data.slice((y * 64 + x) * 4, (y * 64 + x) * 4 + 3)));
  };
  for (let i = 0; i < 19; i++) { host.runFrame([]); await tick(); }
  const before = await quads();
  const destroyedBefore = host._wgpu.released.destroyed;
  for (let i = 0; i < 19; i++) { host.runFrame([]); await tick(); }
  const after = await quads();
  for (let i = 0; i < 5; i++) await tick();
  const ex = host.instance.exports;
  const dv = new DataView(ex.memory.buffer);
  const field = (name) => {
    for (let p = ex.wc_debug_state(); dv.getUint32(p, true); p += 16) {
      let s = '';
      for (let q = dv.getUint32(p, true), b; (b = dv.getUint8(q)); q++) s += String.fromCharCode(b);
      if (s === name) return dv.getUint32(dv.getUint32(p + 4, true), true);
    }
  };
  const out = { before, after, errors: field('rel.errors'), frames: field('rel.frames'),
                destroyed: [destroyedBefore >= 60, host._wgpu.released.destroyed - destroyedBefore >= 45] };
  host.destroy();
  return out;
});
check('webgpu release: a kept bind group, view and bundle and a texture released before submit all draw', rel.before,
      [[255, 0, 255], [0, 255, 0], [255, 255, 255], [255, 255, 0]]);
check('webgpu release: no validation errors, the released three stop drawing', [rel.frames, rel.errors, rel.after],
      [40, 0, [[0, 0, 0], [0, 0, 0], [0, 0, 0], [255, 255, 0]]]);
check('webgpu release: released textures and buffers are destroyed once unused', rel.destroyed, [true, true]);

// ─── WebGPU: losing the host's device stops the cart and is reported ──────
// (test/wgpu-claim.test.js on the Node host). Forced by destroying the
// host's device from the page.
const lost = await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const reports = [];
  const host = new CartHostWeb();
  await host.load('/test/fixtures/wgpurelease.wasc', { onGpuLost: (info) => reports.push(info) });
  const frames = () => {
    const ex = host.instance.exports, dv = new DataView(ex.memory.buffer);
    for (let p = ex.wc_debug_state(); dv.getUint32(p, true); p += 16) {
      let s = '';
      for (let q = dv.getUint32(p, true), b; (b = dv.getUint8(q)); q++) s += String.fromCharCode(b);
      if (s === 'rel.frames') return dv.getUint32(dv.getUint32(p + 4, true), true);
    }
  };
  for (let i = 0; i < 5; i++) { host.runFrame([]); await tick(); }
  const before = host.gpuLost;
  host.getGpuDevice().destroy();
  // the loss arrives a few tasks later (device.lost); frames keep running until then
  for (let i = 0; i < 100 && !host.gpuLost; i++) { host.runFrame([]); await new Promise((r) => setTimeout(r, 5)); }
  const at = frames();
  for (let i = 0; i < 10; i++) { host.runFrame([]); await tick(); }
  const out = { before, reason: host.gpuLost?.reason, stopped: frames() === at, reports: reports.length };
  host.destroy();
  await tick();
  out.afterDestroy = reports.length;
  return out;
});
check('webgpu device loss: the host stops calling wc_render and reports it once', lost,
      { before: null, reason: 'destroyed', stopped: true, reports: 1, afterDestroy: 1 });

// GPU memory over a long run of create / use / release (test/fixtures/wgpuvram.c),
// read from the kernel's DRM accounting of Chromium's GPU process (Linux, a
// hardware adapter: on Linux pass '--enable-features=Vulkan --use-angle=vulkan
// --ignore-gpu-blocklist --enable-gpu' in WASMCART_BROWSER_ARGS). Without the
// host destroying released objects this grew ~2.5 MiB a frame (7 GB by 3000).
function browserGpuBytes() {
  let total = null;
  let pids;
  try { pids = readdirSync('/proc').filter((p) => /^\d+$/.test(p)); } catch { return null; }
  for (const pid of pids) {
    let cmd, stat;
    try { cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8'); stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); } catch { continue; }
    if (!cmd.includes('--type=gpu-process')) continue;
    // ours: a descendant of this process
    let ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    for (let i = 0; i < 8 && ppid > 1 && ppid !== process.pid; i++) {
      try { const st = readFileSync(`/proc/${ppid}/stat`, 'utf8'); ppid = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]); } catch { ppid = 0; }
    }
    if (ppid !== process.pid) continue;
    const clients = new Map();
    let fds = [];
    try { fds = readdirSync(`/proc/${pid}/fdinfo`); } catch { continue; }
    for (const fd of fds) {
      let text;
      try { text = readFileSync(`/proc/${pid}/fdinfo/${fd}`, 'utf8'); } catch { continue; }
      const id = /drm-client-id:\s*(\d+)/.exec(text);
      if (!id) continue;
      let bytes = 0;
      for (const m of text.matchAll(/drm-(?:memory|total)-(vram|gtt):\s*(\d+)\s*(KiB|MiB)?/g)) {
        bytes += Number(m[2]) * (m[3] === 'MiB' ? 1 << 20 : m[3] === 'KiB' ? 1024 : 1);
      }
      clients.set(id[1], Math.max(clients.get(id[1]) || 0, bytes));
    }
    if (clients.size) total = (total || 0) + [...clients.values()].reduce((a, b) => a + b, 0);
  }
  return total;
}
await page.evaluate(async () => {
  const { CartHostWeb } = await import('/web.js');
  window.vramHost = new CartHostWeb();
  await window.vramHost.load('/test/fixtures/wgpuvram.wasc');
  window.vramHost.runFrame([]);
  await new Promise((r) => setTimeout(r, 0));
});
if (browserGpuBytes() === null) {
  console.log('  (GPU memory over a long run: not measured; no DRM accounting for the browser\'s GPU process, e.g. a software adapter)');
} else {
  const frames = Number(process.env.WASMCART_VRAM_FRAMES || 3000);
  const samples = [];
  for (let done = 1; done < frames;) {
    const n = Math.min(250 - (done % 250), frames - done);
    await page.evaluate(async (n) => {
      for (let i = 0; i < n; i++) { window.vramHost.runFrame([]); await new Promise((r) => setTimeout(r, 0)); }
    }, n);
    done += n;
    if (done % 250 === 0) samples.push({ frame: done, mib: browserGpuBytes() / (1 << 20) });
  }
  const vram = await page.evaluate(() => {
    const h = window.vramHost, ex = h.instance.exports, dv = new DataView(ex.memory.buffer);
    const field = (name) => {
      for (let p = ex.wc_debug_state(); dv.getUint32(p, true); p += 16) {
        let s = '';
        for (let q = dv.getUint32(p, true), b; (b = dv.getUint8(q)); q++) s += String.fromCharCode(b);
        if (s === name) return dv.getUint32(dv.getUint32(p + 4, true), true);
      }
    };
    return { frames: field('vram.frames'), errors: field('vram.errors') };
  });
  console.log(`  (Chromium GPU memory (MiB) by frame: ${samples.map((s) => `${s.frame}:${s.mib.toFixed(0)}`).join(' ')})`);
  const settled = samples.filter((s) => s.frame >= frames / 3);
  const first = settled[0].mib, peak = Math.max(...settled.map((s) => s.mib));
  check(`webgpu: ${frames} frames of create / use / release, no errors`, vram, { frames, errors: 0 });
  check(`webgpu: Chromium's GPU memory levels off (within 64 MiB after frame ${settled[0].frame})`, peak - first < 64, true);
}
await page.evaluate(() => window.vramHost.destroy());

// ─── Large carts: a .wasc read from a Blob entry by entry; cart threads get ──
// the archive as a Blob handle, never its bytes. Posting the archive's
// ArrayBuffer to each thread cloned the whole cart into every one: a 1 GB cart
// with four threads failed to start with "DataCloneError ... out of memory".
{
  const big = await page.evaluate(async () => {
    const { CartHostWeb } = await import('/web.js');
    // what each thread was sent: the kind of its archive and any large buffer
    const posted = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (msg, ...rest) {
      if (msg && 'assetConfig' in msg) {
        const big = [];
        const walk = (v, depth) => {
          if (!v || typeof v !== 'object' || depth > 3) return;
          if (v instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && v instanceof SharedArrayBuffer)) { if (v.byteLength > (1 << 20)) big.push(v.byteLength); return; }
          if (ArrayBuffer.isView(v)) { if (v.byteLength > (1 << 20)) big.push(v.byteLength); return; }
          if (v instanceof Blob || v instanceof WebAssembly.Module || v instanceof WebAssembly.Memory) return;
          for (const k of Object.keys(v)) walk(v[k], depth + 1);
        };
        walk(msg, 0);
        posted.push({ type: msg.assetConfig?.type ?? null, blob: msg.assetConfig?.blob instanceof Blob, bigBuffers: big.length });
      }
      return post.call(this, msg, ...rest);
    };
    const run = (source, opts) => runOne(source, opts).catch((e) => ({ error: String(e?.message ?? e) }));
    const runOne = async (source, opts) => {
      posted.length = 0;
      const host = new CartHostWeb();
      await host.load(source, opts);
      const v = (n) => host.readDebugValue(n).value;
      for (let i = 0; i < 300 && !(v('threads_ran') === 4 && v('song_ok') && v('played') >= 1600); i++) {
        await host.runFrame([]);
        await new Promise((r) => setTimeout(r, 5));
      }
      const out = {
        ran: v('threads_ran'), tail: v('tail_bytes'), tailOk: v('tail_ok'), song: v('song_bytes'), songOk: v('song_ok'),
        playing: v('played') >= 1600, streamed: !host._assetBuf, threads: [...new Set(posted.map((p) => `${p.type}:${p.blob}:${p.bigBuffers}`))],
      };
      host.destroy();
      return out;
    };
    const blob = await (await fetch('/test/bigcart.wasc')).blob();
    const res = {
      streamed: await run(blob, { streamAbove: 0 }),
      blobWhole: await run(blob, {}),
      bytes: await run(new Uint8Array(await blob.arrayBuffer()), {}),
      url: await run('/test/bigcart.wasc', { streamAbove: 0 }),
    };
    Worker.prototype.postMessage = post;
    return res;
  });
  const want = (streamed) => ({ ran: 4, tail: 4096, tailOk: 1, song: 4 << 20, songOk: 1, playing: true, streamed, threads: ['blob:true:0'] });
  check('large cart: a Blob read entry by entry (streamAbove 0) starts, its thread reads the last entry, the song plays', big.streamed, want(true));
  check('large cart: a Blob under streamAbove is read whole; threads still get the Blob, not its bytes', big.blobWhole, want(false));
  check('large cart: a cart given as bytes; threads get one Blob made from them, never the buffer', big.bytes, want(false));
  check('large cart: a .wasc URL is kept as a Blob and read entry by entry', big.url, want(true));
}

await browser.close();
ws.kill();
http.close();

console.log(failures ? `\nFAILED (${failures})` : '\nall browser checks passed');
process.exit(failures ? 1 : 0);
