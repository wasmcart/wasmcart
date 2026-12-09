# AGENTS.md: working on wasmcart

This repo is the wasmcart SPEC, the JS reference hosts and the CLI
(`wasmcart`, `wasmcart-pack`).

**Making a cart (a game) rather than changing wasmcart?** Read
[docs/AGENTS-cart.md](docs/AGENTS-cart.md): build, pack with art, check, play.

## Layout

- `SPEC.md`: the normative host/cart contract. `src/abi.js` and
  `include/wasmcart.h` are its machine-readable forms and must agree with it.
- `index.js` / `web.js`: `CartHost` (Node) and `CartHostWeb` (browser).
- `bin/`: `wasmcart` (front door), `wasmcart-pack`, `wasmcart-play`,
  `wasmcart-art`, `wasmcart-check`, `wasmcart-index`.
- `src/cartArt.js`, `src/cartCheck.js`: manifest art checks and the cart
  checklist the pack tool and `wasmcart check` print.
- `testcart/`: the host test cart (`npx wasmcart test`); `test/`: node:test suites.
- `docs/`: per-subsystem guides.

## Rules

- Plain JavaScript ESM with JSDoc. No TypeScript, no build step for the hosts.
- The manifest never gates a capability the cart declares itself, and hosts
  never refuse a cart over an optional field (art included). Tools may warn.
- An ABI or SPEC change touches SPEC.md, `src/abi.js`, `include/`, both hosts
  and tests together. Run `./scripts/sync-headers.sh` with the sibling repos
  checked out before releasing one.
- Every new check gets a test with a control that must not trip it.

## Test

```bash
npm test                       # all node:test suites
node --test test/check.test.js # one suite
npm run test:browser           # the browser host (headless Chrome)
```

## Release

CHANGELOG.md has one section per release (no Unreleased section): fixes bump
the patch, features the minor. Bump `package.json`, commit, tag `v<version>`
(annotated), push main and the tag. Publishing to npm is done by the
maintainer.
