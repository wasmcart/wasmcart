// What a cart meant for players should carry and does not: its art (SPEC:
// manifest `art`) and the words a launcher shows (title, description,
// author). Advisory throughout: a host never gates on any of it, and neither
// does the pack tool. `wasmcart-pack` prints the presence checklist after a
// pack; `wasmcart check` adds the picture, label, length and entry checks.
import { describeArtProblems } from './cartArt.js';

export const ART_DOC = 'https://github.com/wasmcart/wasmcart/blob/main/docs/art.md';

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * The presence checklist: what is missing that launchers show. Each item is
 * one line saying what to make. [] when the cart has it all.
 * @param {object} manifest
 * @returns {string[]}
 */
export function cartChecklist(manifest) {
  const m = manifest && typeof manifest === 'object' ? manifest : {};
  const out = [];
  const art = m.art && typeof m.art === 'object' ? m.art : null;
  const shots = art && Array.isArray(art.screenshots) ? art.screenshots : [];
  if (!art || (!str(art.icon) && !str(art.cover) && !shots.length)) {
    out.push('no art: launchers show a blank tile. Make art/icon.png (512 x 512), art/cover.png (600 x 900, the name on it) ' +
      'and 3 to 6 art/screenshot-N.png of real play, then pack with --art art/');
  } else {
    if (!str(art.icon)) out.push('no icon: make art/icon.png, square, 512 x 512 (at least 256), no text, subject inside the centre circle');
    if (!str(art.cover)) out.push('no cover: make art/cover.png or .jpg, portrait 2:3, at least 600 x 900, with the game\'s name on it large');
    if (!shots.length) out.push('no screenshots: capture 3 to 6 of real play at the cart\'s resolution (npx wasmcart game.wasc --frames N --shot art/screenshot-1.png)');
  }
  if (!str(m.title)) out.push('no title: the game\'s name as players read it (--title "Sunlit Isles", or "title" in manifest.json)');
  if (!str(m.description)) out.push('no description: one or two sentences on what the game is, under 300 characters (--description)');
  if (!str(m.author)) out.push('no author: who made it, as it should be credited (--author)');
  return out;
}

/**
 * Everything `wasmcart check` reports for one cart: the checklist, then
 * problems with what is there (pictures of the wrong shape or size, missing
 * files, unlabelled screenshots, over-long text, a missing entry).
 * @param {object} manifest
 * @param {(path: string) => (Uint8Array | null | Promise<Uint8Array | null>)} read
 * @returns {Promise<{ todo: string[], problems: string[], notes: string[] }>}
 */
export async function checkCart(manifest, read) {
  const m = manifest && typeof manifest === 'object' ? manifest : {};
  const todo = cartChecklist(m);
  const problems = [];
  const notes = [];

  const entry = str(m.entry) || 'cart.wasm';
  if (!(await read(entry))) problems.push(`entry ${entry} is not in the cart: no host can run it`);

  if (m.art !== undefined) {
    if (!m.art || typeof m.art !== 'object') {
      problems.push('art is not an object');
    } else {
      const paths = [];
      for (const v of Object.values(m.art)) if (typeof v === 'string') paths.push(v);
      if (Array.isArray(m.art.screenshots)) for (const s of m.art.screenshots) if (s && typeof s.path === 'string') paths.push(s.path);
      const bytes = new Map();
      for (const p of paths) bytes.set(p, await read(p));
      problems.push(...describeArtProblems(m.art, (p) => bytes.get(p) || null));
      if (Array.isArray(m.art.screenshots)) {
        const unlabelled = m.art.screenshots.filter((s) => s && !str(s.label)).length;
        if (unlabelled) problems.push(`${unlabelled} of ${m.art.screenshots.length} screenshots have no label: give each a short description in art/art.json (screen readers read it)`);
        if (m.art.screenshots.length > 0 && m.art.screenshots.length < 3) notes.push(`${m.art.screenshots.length} screenshot${m.art.screenshots.length > 1 ? 's' : ''}: three to six show a game best`);
      }
      for (const k of ['background', 'logo', 'title']) {
        if (!str(m.art[k])) notes.push(`no art ${k}${k === 'background' ? ' (16:9 key art, no text, 1920 x 1080)' : k === 'logo' ? ' (the name, transparent PNG, wider than tall)' : ' (the title screen as the game shows it)'}`);
      }
    }
  }

  const title = str(m.title);
  if (title && title.length > 64) problems.push(`title is ${title.length} characters; hosts may cut it after 64`);
  const desc = str(m.description);
  if (desc && desc.length > 300) problems.push(`description is ${desc.length} characters; hosts may cut it after 300`);
  if (desc && desc.length < 20) notes.push(`description is only ${desc.length} characters; say what the game is in a sentence`);
  if (typeof m.version === 'string' && /-dev\./.test(m.version)) notes.push(`version ${m.version} is a dev build; a release is packed at a clean v<semver> tag (or --version)`);
  if (m.controls === undefined) notes.push('no controls: on-screen pads show the full retro set; --controls dpad,a,b,start names the buttons the game reads');
  return { todo, problems, notes };
}
