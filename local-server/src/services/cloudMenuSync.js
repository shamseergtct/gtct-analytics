/**
 * QR menu: a LIGHT copy of the menu goes to the cloud when it changes.
 * Only what a customer may see: categories, item names, codes, sizes, prices, sold out.
 * Never costs, recipes, sales, customers or settings.
 * Checked on every cloud outbox tick (2 min); sent only when the menu changed.
 */
import crypto from "node:crypto";
import { getDb } from "../db/db.js";
import { log } from "../util/logger.js";
import { getShopSettings } from "./shopSettings.js";

let lastSentHash = "";
let lastFailAt = 0;

function hasTable(db, name) {
  return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name));
}

function columns(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
}

export function buildPublicMenu(shopId) {
  const db = getDb();
  if (!hasTable(db, "menu_items")) return null;
  let decimals = 3;
  try { decimals = Number(getShopSettings(shopId)?.currencyDecimals ?? 3); } catch { decimals = 3; }

  const cats = hasTable(db, "menu_categories")
    ? db.prepare(`SELECT category_id, name, sort_order FROM menu_categories WHERE is_active = 1
        ORDER BY sort_order, name`).all()
    : [];
  const catById = new Map(cats.map((c) => [c.category_id, c]));
  const catByName = new Map(cats.map((c) => [String(c.name).trim().toLowerCase(), c]));

  const ic = columns(db, "menu_items");
  const pick = (c, fallback) => (ic.has(c) ? c : `${fallback} AS ${c}`);
  const items = db.prepare(`SELECT item_id, name, ${pick("code", "NULL")}, ${pick("category", "''")},
      ${pick("category_id", "NULL")}, ${pick("price_cents", "0")}, ${pick("is_sold_out", "0")},
      ${pick("sort_order", "0")}, ${pick("has_variants", "0")},
      ${pick("subcategory", "''")}, ${pick("subcategory_id", "NULL")}
      FROM menu_items WHERE is_active = 1 ORDER BY sort_order, name`).all();

  // Sub-categories (e.g. Sandwiches → Burgers, Wraps & Rolls) for the customer page filter.
  const subsByCat = new Map();
  const subById = new Map();
  if (hasTable(db, "menu_subcategories")) {
    for (const s of db.prepare(`SELECT subcategory_id, category_id, name FROM menu_subcategories WHERE is_active = 1
        ORDER BY sort_order, name`).all()) {
      const row = { id: s.subcategory_id, n: String(s.name || "").trim(), c: s.category_id };
      subById.set(row.id, row);
      if (!subsByCat.has(s.category_id)) subsByCat.set(s.category_id, []);
      subsByCat.get(s.category_id).push(row);
    }
  }

  const variantsByItem = new Map();
  if (hasTable(db, "menu_item_variants")) {
    for (const v of db.prepare(`SELECT item_id, variant_id, name, price_cents, is_sold_out FROM menu_item_variants
        WHERE is_active = 1 ORDER BY sort_order, price_cents, name`).all()) {
      if (!variantsByItem.has(v.item_id)) variantsByItem.set(v.item_id, []);
      variantsByItem.get(v.item_id).push({ id: v.variant_id, n: v.name, p: Number(v.price_cents) || 0, ...(Number(v.is_sold_out) ? { so: 1 } : {}) });
    }
  }

  const outItems = [];
  for (const it of items) {
    const cat = catById.get(it.category_id) || catByName.get(String(it.category || "").trim().toLowerCase());
    if (!cat) continue; // item in a hidden / removed category: not on the customer menu
    const sizes = Number(it.has_variants) ? variantsByItem.get(it.item_id) || [] : [];
    if (Number(it.has_variants) && !sizes.length) continue;
    const allOut = sizes.length ? sizes.every((s) => s.so) : false;
    let sub = it.subcategory_id ? subById.get(it.subcategory_id) : null;
    if (sub && sub.c !== cat.category_id) sub = null;
    if (!sub && it.subcategory) {
      const want = String(it.subcategory).trim().toLowerCase();
      sub = (subsByCat.get(cat.category_id) || []).find((x) => x.n.toLowerCase() === want) || null;
    }
    outItems.push({
      id: it.item_id,
      c: cat.category_id,
      n: String(it.name || "").trim(),
      ...(it.code ? { k: String(it.code) } : {}),
      ...(sub ? { sc: sub.id } : {}),
      p: Number(it.price_cents) || 0,
      ...(sizes.length ? { s: sizes } : {}),
      ...(Number(it.is_sold_out) || allOut ? { so: 1 } : {}),
    });
  }
  const usedCats = new Set(outItems.map((i) => i.c));
  const usedSubs = new Set(outItems.map((i) => i.sc).filter(Boolean));
  return {
    v: 1,
    decimals,
    cats: cats.filter((c) => usedCats.has(c.category_id)).map((c) => {
      const subs = (subsByCat.get(c.category_id) || []).filter((x) => usedSubs.has(x.id)).map((x) => ({ id: x.id, n: x.n }));
      return { id: c.category_id, n: String(c.name).trim(), ...(subs.length ? { s: subs } : {}) };
    }),
    items: outItems,
  };
}

export function menuHash(menu) {
  return crypto.createHash("sha256").update(JSON.stringify(menu)).digest("hex").slice(0, 24);
}

/** Called from the cloud outbox loop. Never throws. */
export async function sendMenuIfChanged(shopId, target, { post, syncUrl }) {
  try {
    // After a failure wait 10 minutes before trying again.
    if (lastFailAt && Date.now() - lastFailAt < 10 * 60000) return;
    const menu = buildPublicMenu(shopId);
    if (!menu || !menu.items.length) return;
    const hash = menuHash(menu);
    if (hash === lastSentHash) return;
    await post(syncUrl(target.url, "menu"), target.headers, JSON.stringify({ clientId: target.clientId, hash, menu }), "application/json", 30000);
    lastSentHash = hash;
    lastFailAt = 0;
    log.info("Menu sent for the QR menu", { items: menu.items.length });
  } catch (err) {
    lastFailAt = Date.now();
    log.warn("QR menu send failed - will retry", { error: err?.message || String(err) });
  }
}

/** Tests only. */
export function _resetMenuSync() { lastSentHash = ""; lastFailAt = 0; }
