// P2-E1.8 TEST-only UI contract. Source checks; does not start a server or open SQLite.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../');
const html = readFileSync(resolve(root, 'public/index.html'), 'utf8');
const css = readFileSync(resolve(root, 'public/styles.css'), 'utf8');
const js = readFileSync(resolve(root, 'public/app.js'), 'utf8');
// Updated for the current design: a row of order-type buttons (Takeaway, Dine in, Counter, Delivery, Car-Hop)
// drives the original <select id="order-type">, which stays in the page (hidden) as the change-handler authority.
const cases = [
  ['one native select', () => assert.equal((html.match(/id="order-type"/g) || []).length, 1)],
  ['accessible name on select and button group', () => {
    assert.match(html, /<select id="order-type"[^>]*aria-label="Order type"/);
    assert.match(html, /id="order-type-quick"[^>]*role="group"[^>]*aria-label="Order type"/);
  }],
  ['button row present', () => assert.match(html, /id="order-type-quick" class="order-type-segmented"/)],
  ['native select kept but visually hidden', () => assert.match(html, /<select id="order-type" class="sr-only-select"/)],
  ['native dropdown is styled', () => assert.match(css, /-webkit-appearance:\s*none/)],
  ['touch target sized (44px on the cash desk, at least 40px elsewhere)', () => {
    assert.match(css, /\.order-type-option\s*\{[^}]*min-height:\s*40px/s);
    assert.match(css, /\.order-type-option\s*\{[^}]*min-height:\s*44px/s);
  }],
  ['single column on mobile', () => assert.match(css, /@media \(max-width: 1023px\)[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\)/s)],
  ['draft remains visible', () => assert.match(html, /id="order-number"[^>]*readonly/)],
  ['options remain shop-configured', () => assert.match(js, /const types = state\.orderTypes \|\| \[\];/)],
  ['select remains change-handler authority', () => assert.match(js, /\$\("order-type"\)\?\.addEventListener\("change",\s*\(\) => \{\s*renderFulfillmentFields\(\);\s*refreshFulfillmentValidationUi\(\);\s*renderCart\(\);\s*persistActiveCart\(\);/)],
  ['delivery/order settings logic unchanged', () => assert.match(js, /const delivery = type\.behavior === "DELIVERY";/)],
];
for (const [name, fn] of cases) {
  fn();
  console.log(`PASS ${name}`);
}
console.log(`Order type dropdown UI ${cases.length} passed (source UI contract only; no SQLite or financial changes)`);
