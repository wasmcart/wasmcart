#!/usr/bin/env node
/*
 * wasmcart-check - what a cart meant for players lacks, and what is wrong with
 * what it has, without running it.
 *
 *   wasmcart check <cart.wasc | cart-dir | dir of .wasc> [...] [--strict]
 *
 * Per cart: the checklist wasmcart-pack prints (art, title, description,
 * author), then problems (pictures of the wrong shape or under docs/art.md's
 * minimum, files the manifest names that are missing, screenshots without a
 * label, over-long title or description, a missing entry), then notes (art
 * worth adding, a dev version, no controls hint).
 *
 * Exit 0 unless a cart cannot be read. --strict exits 1 when any cart has a
 * checklist item or a problem (notes never fail it).
 */

import { resolve } from 'path';
import { openCart, listCarts, cartName } from '../src/artExport.js';
import { checkCart, ART_DOC } from '../src/cartCheck.js';

const args = process.argv.slice(2);
const carts = [];
let strict = false;
let bad = null;
for (const a of args) {
  if (a === '--strict') strict = true;
  else if (a === '-h' || a === '--help') bad = '';
  else if (a.startsWith('-')) bad = `unknown option ${a}`;
  else carts.push(a);
}
if (bad !== null || !carts.length) {
  if (bad) console.error(`wasmcart check: ${bad}`);
  console.log('Usage: wasmcart check <cart.wasc | cart-dir | dir of .wasc> [...] [--strict]');
  console.log('  Lists what a cart lacks that launchers show (icon, cover, screenshots, title,');
  console.log('  description, author) and what is wrong with the art it has. Advisory: exit 0');
  console.log('  unless a cart cannot be read; --strict exits 1 on any to-do or problem.');
  console.log(`  Art guide: ${ART_DOC}`);
  process.exit(bad === '' ? 0 : 1);
}

let unreadable = false;
let flagged = false;
const list = [];
for (const c of carts) {
  try {
    list.push(...listCarts(resolve(c)));
  } catch (e) {
    console.error(`${c}: ${e.code === 'ENOENT' ? 'not found' : e.message}`);
    unreadable = true;
  }
}

for (const path of list) {
  const name = cartName(path);
  let cart;
  try {
    cart = await openCart(path);
  } catch (e) {
    console.log(`${name}: error: cannot read the cart (${e.message})`);
    unreadable = true;
    continue;
  }
  try {
    const { todo, problems, notes } = await checkCart(cart.manifest, cart.read);
    if (todo.length || problems.length) flagged = true;
    const head = !todo.length && !problems.length ? 'ok' : [todo.length && `${todo.length} to do`, problems.length && `${problems.length} problem${problems.length > 1 ? 's' : ''}`].filter(Boolean).join(', ');
    console.log(`${name}: ${head}`);
    for (const t of todo) console.log(`  [ ] ${t}`);
    for (const p of problems) console.log(`  [!] ${p}`);
    for (const n of notes) console.log(`  [-] ${n}`);
  } catch (e) {
    console.log(`${name}: error: ${e.message}`);
    unreadable = true;
  } finally {
    cart.close();
  }
}
if (flagged) console.log(`Art guide: ${ART_DOC}`);
process.exit(unreadable || (strict && flagged) ? 1 : 0);
