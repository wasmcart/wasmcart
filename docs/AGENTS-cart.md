# Making a wasmcart cart: notes for agents

For an agent building a game as a wasmcart cart (`.wasc`), in any language.
Each language repo (wasmcart-lua, wasmcart-rust, ...) carries an AGENTS.md
adapted from this one with its own build commands; copy it into your project.
For working ON wasmcart itself, see the repo root's AGENTS.md instead.

## The loop

```bash
# 1. build: your toolchain's step, producing cart.wasm (or the SDK's runtime + your source)
# 2. pack, with the art and the words a launcher shows
npx wasmcart-pack --wasm cart.wasm --assets assets/ --art art/ -o game.wasc \
  --title "Sunlit Isles" --description "Sail, trade and fight across a sunlit archipelago." \
  --author "Your Name" --controls dpad,a,b,start --width 640 --height 360
# 3. check: what the cart still lacks (exit 0; --strict exits 1 for CI)
npx wasmcart check game.wasc
# 4. play it, and look at frames
npx wasmcart game.wasc                                  # window, audio, gamepad
npx wasmcart game.wasc --frames 300 --shot out.png      # headless: 300 frames, then a PNG
```

`npx wasmcart my-cart-dir/` runs a dev directory (manifest.json, cart.wasm,
assets) straight off disk, with no pack step.

## A cart is not done until

- [ ] it carries its art: `icon`, `cover`, 3 to 6 labelled `screenshots`
      (and ideally `background`, `logo`, `title`), packed with `--art art/`
- [ ] the manifest has `title`, `description` and `author`
- [ ] `npx wasmcart check game.wasc` shows no `[ ]` or `[!]` lines
- [ ] you have LOOKED at frames from the packed `.wasc` (not just the dev dir)
- [ ] every screen plays on a gamepad alone (keyboard and touch are extras)
- [ ] `--controls` names the buttons the game reads, so on-screen pads match

## Art

Launchers, play.wasmcart.org, ES-DE and RetroArch show the pictures a cart
carries, with no scraping. A cart without them is a blank tile. Full guide:
[docs/art.md](art.md).

| file in `art/` | shape | size |
|---|---|---|
| `icon.png` | square, no text, subject in the centre 80% circle | 512 x 512 (min 256) |
| `cover.png` / `.jpg` | portrait 2:3, the game's name on it, large | 600 x 900 or more |
| `screenshot-1.png` ... | real play, the cart's resolution | the cart's resolution |
| `background.jpg` | 16:9 key art, no text, a calm area for the logo | 1920 x 1080 |
| `logo.png` | the name, transparent, wider than tall | 1280 wide |
| `title.png` | the title screen as the game shows it | the cart's resolution |

- Screenshots and the title come from the running cart:
  `npx wasmcart game.wasc --frames 600 --shot art/screenshot-1.png`, or play
  it with `--term --shot art/screenshot-2.png` and quit with `q` to keep that
  frame. Never mock-ups.
- Label the screenshots in `art/art.json`:
  `{"screenshots":[{"path":"screenshot-1.png","label":"Trading in a busy harbour"}]}`
  (with an art.json, name every file there: it replaces the by-name lookup).
- Icon, cover, background and logo are drawn or rendered art: make them from
  the game's own assets and look, at the sizes above.
- Never commit placeholder images into `art/`: whatever is there ships.

## Manifest fields worth setting

Every field is optional and none gates the cart, but these are what players see:

| flag | field | what |
|---|---|---|
| `--title` | `title` | the name as people read it (`--name` is the short id) |
| `--description` | `description` | one or two sentences, under 300 characters |
| `--author` | `author` | who made it |
| `--art art/` | `art` | the pictures above |
| `--controls dpad,a,b,start` | `controls` | the pad buttons the game reads; `none` for touch-only |
| `--width W --height H` | `width`, `height` | the cart's resolution, so a host sizes its window first |
| `--ws api.example.com` | `net.domains` | the only network grant: no entry, no network |

`version` comes from git: a clean `v1.2.3` tag packs as `1.2.3`, anything
else as a `-dev` build. `--version` overrides it.

## Input, saves, determinism

- Gamepad input always arrives. Pointer and keyboard only if the cart sets
  `WC_FLAG_POINTER` / `WC_FLAG_KEYBOARD` in its own info (the SDKs do this);
  no manifest field gates them. The host draws any on-screen pad; never draw one.
- Saves: the cart exposes a save region (`save_ptr`/`save_size`); the host
  loads it before `wc_init` and persists it. Never write files.
- `--seed n` makes a run deterministic (fixed clock, seeded RNG): use it to
  compare frames between builds.

## Checking on a host

- `npx wasmcart test` plays the test cart: pads, touch, keyboard, sound and
  saves, to tell a host problem from a game problem.
- Test the packed `.wasc`, and in a browser host as well as Node when the
  game targets the web (`wasmcart/web`, `CartHostWeb`).
- Read the pack warnings. Run `npx wasmcart check game.wasc --strict` on the final file before release. Fix missing entries, mislabeled screenshots and art problems.
- If the game lets players change resolution, test growing, shrinking and changing aspect ratio on Node and in the browser. Check the whole image, including the corners, after each switch.

## References

- [SPEC.md](../SPEC.md): the cart ABI and manifest, normative
- [docs/art.md](art.md): the pictures; [docs/input.md](input.md): pads, pointer, keys
- [README "wasmcart-pack"](../README.md#wasmcart-pack): every pack flag
