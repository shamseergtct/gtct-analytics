/**
 * GTCT Analytics link (no per-bill traffic):
 *  - When a shift closes: one DAY SUMMARY + one compressed DAY FILE (all of that
 *    business day's bills, payments, receipts, advance, voids, riders) go to the cloud.
 *  - Once a week: an ENCRYPTED full backup (only the owner's private key opens it).
 * Everything waits in cloud_outbox and is retried until it arrives.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { log } from "../util/logger.js";
import { getShopReports } from "./reports.js";
import { getShopSettings } from "./shopSettings.js";
import { readAllocationSummary } from "./paymentAllocations.js";
import { formatCustomerCode } from "./customers.js";
import { cloudSyncTarget } from "./cloudDeliveryBridge.js";
import { BACKUP_PUBLIC_KEY_PEM, BACKUP_KEY_ID } from "../backup/backupPublicKey.js";

const PART_BYTES = 8 * 1024 * 1024;
const dateExpr = `COALESCE(NULLIF(o.business_date, ''), substr(o.created_at, 1, 10))`;

function hasOutbox(db) {
  return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='cloud_outbox'`).get());
}

/** Queue (or re-queue) something to send. A day sent again replaces the cloud copy. */
export function queueCloudItem(shopId, kind, ref) {
  const db = getDb();
  if (!hasOutbox(db)) return;
  const at = nowIso();
  db.prepare(`INSERT INTO cloud_outbox (item_id, shop_id, kind, ref, status, attempts, next_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'PENDING', 0, ?, ?, ?)
      ON CONFLICT(shop_id, kind, ref) DO UPDATE SET status = 'PENDING', attempts = 0, last_error = NULL,
        next_at = excluded.next_at, updated_at = excluded.updated_at, done_at = NULL`)
    .run(newId("cbx"), shopId, kind, ref, at, at, at);
}

/** Called after a shift is closed. */
export function queueDayClose(shopId, businessDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(businessDate || ""))) return;
  try {
    queueCloudItem(shopId, "DAY", businessDate);
  } catch (err) {
    log.warn("Could not queue day close for Analytics", { businessDate, error: err instanceof Error ? err.message : String(err) });
  }
}

/* ------------------------------ day summary ------------------------------ */

export function buildDaySummary(shopId, businessDate) {
  const report = getShopReports(shopId, { from: businessDate, to: businessDate });
  const s = report.summary || {};
  const shop = getShopSettings(shopId);
  const db = getDb();
  // Credit given per customer (for the Z-report credit entries).
  const creditCustomers = db.prepare(`SELECT a.credit_customer_id AS cid, SUM(a.credit_cents) AS cents,
        c.name, c.phone, c.customer_no
      FROM order_payment_allocations a
      JOIN orders o ON o.order_id = a.order_id AND o.tenant_id = a.shop_id
      LEFT JOIN shop_customers c ON c.customer_id = a.credit_customer_id AND c.shop_id = a.shop_id
      WHERE a.shop_id = ? AND a.credit_cents > 0 AND o.status = 'OPEN' AND ${dateExpr} = ?
      GROUP BY a.credit_customer_id`).all(shopId, businessDate)
    .map((r) => ({ posCustomerId: r.cid || "", customerCode: r.customer_no != null ? formatCustomerCode(r.customer_no) : "",
      name: r.name || "", phone: r.phone || "", cents: Number(r.cents || 0) }));
  const voids = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(o.total_cents), 0) AS cents FROM orders o
      WHERE o.tenant_id = ? AND o.status = 'VOID' AND ${dateExpr} = ?`).get(shopId, businessDate);
  const gross = Number(s.totalCents || 0);
  const credit = Number(s.creditCents || 0);
  return {
    v: 1,
    businessDate,
    generatedAt: nowIso(),
    shopName: shop.displayName || "",
    currency: shop.currencyCode || "",
    currencyDecimals: Number(shop.currencyDecimals ?? 3),
    // All money in minor units (fils).
    orderCount: Number(s.orderCount || 0),
    goodsCents: Number(s.goodsCents || 0),
    discountCents: Number(s.discountCents || 0),
    taxCents: Number(s.taxCents || 0),
    deliveryCents: Number(s.deliveryCents || 0),
    grossSalesCents: gross,
    creditSalesCents: credit,
    netSalesCents: gross - credit,
    cashCents: Number(s.cashCents || 0),
    bankCents: Number(s.bankCents || 0),
    advanceUsedCents: Number(s.advanceUsedCents || 0),
    outstandingCents: Number(s.outstandingCents || 0),
    banks: (report.bankAccounts || []).map((b) => ({ accountId: b.accountId || "", label: b.label || "",
      billsCents: Number(b.counterCents || 0), riderCents: Number(b.riderCents || 0), receiptsCents: Number(b.receiptCents || 0),
      advanceCents: Number(b.advanceCents || 0), totalCents: Number(b.totalCents || 0) })),
    creditCustomers,
    creditCollected: report.creditCollected || null,
    advance: report.advance ? {
      openingCents: report.advance.openingCents, receivedCents: report.advance.receivedCents,
      receivedCashCents: report.advance.receivedCashCents, receivedBankCents: report.advance.receivedBankCents,
      usedOnBillsCents: report.advance.usedOnBillsCents, usedOnReceiptsCents: report.advance.usedOnReceiptsCents,
      returnedCents: report.advance.returnedCents, returnedCashCents: report.advance.returnedCashCents,
      returnedBankCents: report.advance.returnedBankCents, closingCents: report.advance.closingCents,
    } : null,
    cashInHand: report.cashInHand || null,
    byOrderType: (report.byOrderType || []).map((t) => ({ orderType: t.orderType, orderCount: t.orderCount, totalCents: t.totalCents })),
    voids: { count: Number(voids?.n || 0), cents: Number(voids?.cents || 0) },
  };
}

/* -------------------------------- day file ------------------------------- */

export function buildDayFile(shopId, businessDate) {
  const db = getDb();
  const summary = buildDaySummary(shopId, businessDate);
  const report = getShopReports(shopId, { from: businessDate, to: businessDate });
  const orders = db.prepare(`SELECT o.* FROM orders o WHERE o.tenant_id = ? AND ${dateExpr} = ? ORDER BY o.created_at`).all(shopId, businessDate);
  const lineStmt = db.prepare(`SELECT * FROM order_lines WHERE order_id = ? ORDER BY line_index`);
  const addonStmt = db.prepare(`SELECT addon_name, quantity, line_price_cents FROM order_line_addons WHERE line_id = ? ORDER BY sort_index`);
  let instrStmt = null;
  try { instrStmt = db.prepare(`SELECT label FROM order_line_instructions WHERE line_id = ? ORDER BY sort_index`); } catch { instrStmt = null; }
  const custStmt = db.prepare(`SELECT customer_no FROM shop_customers WHERE customer_id = ? AND shop_id = ?`);
  const riderStmt = db.prepare(`SELECT COALESCE(NULLIF(u.full_name,''), u.username, '') AS name, l.status
      FROM order_delivery_claims c LEFT JOIN staff_users u ON u.user_id = c.driver_user_id
      LEFT JOIN delivery_order_lifecycle l ON l.shop_id = c.shop_id AND l.order_id = c.order_id
      WHERE c.shop_id = ? AND c.order_id = ?`);
  const voidStmt = db.prepare(`SELECT reason, voided_at FROM order_void_events WHERE shop_id = ? AND order_id = ?`);
  const bankStmt = db.prepare(`SELECT b.display_name AS name, SUM(a.bank_cents) AS cents FROM order_payment_allocations a
      LEFT JOIN shop_bank_accounts b ON b.account_id = a.bank_account_id
      WHERE a.shop_id = ? AND a.order_id = ? AND a.bank_cents > 0 GROUP BY a.bank_account_id`);
  const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
  const bills = orders.map((o) => {
    const pay = safe(() => readAllocationSummary(db, shopId, o.order_id, Number(o.total_cents || 0), { lenient: true }), {});
    const rider = safe(() => riderStmt.get(shopId, o.order_id), null);
    const voided = o.status === "VOID" ? safe(() => voidStmt.get(shopId, o.order_id), null) : null;
    const cust = o.customer_id ? safe(() => custStmt.get(o.customer_id, shopId), null) : null;
    return {
      orderId: o.order_id,
      orderNumber: o.order_number,
      token: o.token_number == null ? null : Number(o.token_number),
      orderType: o.order_type_name || o.order_type || "",
      behavior: o.fulfillment_behavior || "",
      status: o.status,
      createdAt: o.created_at,
      updatedAt: o.updated_at,
      customer: o.customer_id || o.customer_name ? {
        code: cust?.customer_no != null ? formatCustomerCode(cust.customer_no) : "",
        name: o.customer_name || "", phone: o.customer_phone || "",
        address: [o.building_number && `Bldg ${o.building_number}`, o.flat_number && `Flat ${o.flat_number}`,
          o.road_number && `Road ${o.road_number}`, o.block_number && `Block ${o.block_number}`].filter(Boolean).join(" · "),
      } : null,
      note: o.order_note || "",
      lines: lineStmt.all(o.order_id).map((l) => ({
        name: l.item_name, variant: l.variant_name || "", qty: Number(l.quantity || 0),
        unitCents: Number(l.unit_total_cents || 0), totalCents: Number(l.line_total_cents || 0),
        priceChanged: Number(l.base_price_adjusted || 0) === 1,
        addons: addonStmt.all(l.line_id).map((a) => ({ name: a.addon_name, qty: Number(a.quantity || 0), cents: Number(a.line_price_cents || 0) })),
        notes: instrStmt ? instrStmt.all(l.line_id).map((r) => r.label) : [],
      })),
      goodsCents: Number(o.goods_cents || 0),
      discount: Number(o.discount_cents || 0) ? { cents: Number(o.discount_cents), type: o.discount_type || "", reason: o.discount_reason || "" } : null,
      taxCents: Number(o.tax_cents || 0),
      deliveryCents: Number(o.delivery_charge_cents || 0),
      totalCents: Number(o.total_cents || 0),
      payment: {
        status: pay.paymentStatus || "UNPAID",
        cashCents: Number(pay.cashCents || 0),
        bankCents: Number(pay.bankCents || 0),
        banks: pay.bankCents ? safe(() => bankStmt.all(shopId, o.order_id).map((b) => ({ name: b.name || "Bank", cents: Number(b.cents || 0) })), []) : [],
        creditCents: Number(pay.creditCents || 0),
        advanceCents: Number(pay.advanceCents || 0),
        dueCents: Number(pay.unallocatedCents || 0),
      },
      rider: rider ? { name: rider.name || "", status: rider.status || "" } : null,
      voided: voided ? { reason: voided.reason || "", at: voided.voided_at } : null,
    };
  });
  return {
    v: 1,
    kind: "GTCT_POS_DAY",
    businessDate,
    generatedAt: nowIso(),
    summary,
    bills,
    receipts: report.creditReceipts || [],
    advance: report.advance || null,
    bankAccounts: report.bankAccounts || [],
    credit: report.credit || null,
    riders: report.riderDays?.rows || [],
    audit: report.opsAudit || null,
    byOrderType: report.byOrderType || [],
    items: report.items || [],
  };
}

/* -------------------------------- upload --------------------------------- */

function syncUrl(bridgeUrl, action, params = {}) {
  const base = /restaurantDeliveryBridge\/?$/.test(bridgeUrl)
    ? bridgeUrl.replace(/restaurantDeliveryBridge\/?$/, "restaurantPosCloudSync")
    : new URL("restaurantPosCloudSync", bridgeUrl.endsWith("/") ? bridgeUrl : `${bridgeUrl}/`).toString();
  const u = new URL(base);
  u.searchParams.set("action", action);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  return u.toString();
}

async function post(url, headers, body, contentType, timeoutMs = 60000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "POST", headers: { Accept: "application/json", "Content-Type": contentType, ...headers }, body, signal: ac.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    if (!res.ok) throw new Error(json?.error || `Cloud answered ${res.status}`);
    return json || {};
  } catch (err) {
    if (err?.name === "AbortError") throw new Error("Cloud timed out.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function sendDay(shopId, businessDate, target) {
  const file = buildDayFile(shopId, businessDate);
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(file), "utf8"), { level: 9 });
  await post(syncUrl(target.url, "day"), target.headers, JSON.stringify({
    clientId: target.clientId,
    businessDate,
    summary: file.summary,
    file: gz.toString("base64"),
    fileBytes: gz.length,
    sha256: crypto.createHash("sha256").update(gz).digest("hex"),
  }), "application/json");
  return { bytes: gz.length };
}

/** Encrypted full backup: RSA-OAEP(SHA-256) wraps a random AES-256-GCM key. */
export function encryptBackup(plain, publicKeyPem, keyId = "") {
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  const header = Buffer.from(JSON.stringify({
    v: 1, alg: "RSA-OAEP-256+AES-256-GCM+gzip", keyId,
    wrappedKey: crypto.publicEncrypt({ key: publicKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, key).toString("base64"),
    iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"),
  }), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(header.length);
  return Buffer.concat([Buffer.from("GTCTBK1\n", "utf8"), len, header, body]);
}

async function sendBackup(shopId, week, target, config) {
  if (!BACKUP_PUBLIC_KEY_PEM) throw Object.assign(new Error("Backup key is not set on this POS."), { retryHours: 24 });
  const dir = config?.dataDir || path.dirname(config?.dbPath || ".");
  const tmp = path.join(dir, `cloud-backup-${Date.now()}.sqlite`);
  try {
    await getDb().backup(tmp);
    const gz = zlib.gzipSync(fs.readFileSync(tmp), { level: 6 });
    const enc = encryptBackup(gz, BACKUP_PUBLIC_KEY_PEM, BACKUP_KEY_ID);
    const parts = Math.max(1, Math.ceil(enc.length / PART_BYTES));
    for (let i = 0; i < parts; i++) {
      await post(syncUrl(target.url, "backup-part", { clientId: target.clientId, week, part: i, parts }),
        target.headers, enc.subarray(i * PART_BYTES, (i + 1) * PART_BYTES), "application/octet-stream", 180000);
    }
    await post(syncUrl(target.url, "backup-done"), target.headers, JSON.stringify({
      clientId: target.clientId, week, parts, bytes: enc.length, keyId: BACKUP_KEY_ID,
      sha256: crypto.createHash("sha256").update(enc).digest("hex"),
    }), "application/json");
    return { bytes: enc.length };
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* not created */ }
  }
}

/* ---------------------------------- loop --------------------------------- */

export function isoWeek(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

let running = false;
export async function runCloudOutbox(config) {
  if (running) return;
  running = true;
  try {
    const db = getDb();
    if (!hasOutbox(db)) return;
    const shopId = config.testTenantId;
    const target = cloudSyncTarget(shopId, config);
    if (!target.enabled || !target.clientId || !target.headers) return;
    if (BACKUP_PUBLIC_KEY_PEM) queueWeeklyBackup(shopId);
    const due = db.prepare(`SELECT * FROM cloud_outbox WHERE shop_id = ? AND status = 'PENDING'
        AND (next_at IS NULL OR next_at <= ?) ORDER BY kind = 'BACKUP', created_at LIMIT 5`).all(shopId, nowIso());
    for (const item of due) {
      try {
        const out = item.kind === "DAY"
          ? await sendDay(shopId, item.ref, target)
          : await sendBackup(shopId, item.ref, target, config);
        db.prepare(`UPDATE cloud_outbox SET status = 'DONE', attempts = attempts + 1, last_error = NULL,
            updated_at = ?, done_at = ? WHERE item_id = ?`).run(nowIso(), nowIso(), item.item_id);
        log.info("Sent to Analytics", { kind: item.kind, ref: item.ref, bytes: out.bytes });
      } catch (err) {
        const attempts = Number(item.attempts || 0) + 1;
        const waitMin = err?.retryHours ? err.retryHours * 60 : Math.min(360, 2 ** Math.min(attempts, 8));
        db.prepare(`UPDATE cloud_outbox SET attempts = ?, last_error = ?, next_at = ?, updated_at = ? WHERE item_id = ?`)
          .run(attempts, String(err?.message || err).slice(0, 300), new Date(Date.now() + waitMin * 60000).toISOString(), nowIso(), item.item_id);
        log.warn("Analytics send failed - will retry", { kind: item.kind, ref: item.ref, attempts, error: err?.message || String(err) });
      }
    }
  } catch (err) {
    log.warn("Analytics outbox error", { error: err instanceof Error ? err.message : String(err) });
  } finally {
    running = false;
  }
}

function queueWeeklyBackup(shopId) {
  const week = isoWeek();
  const db = getDb();
  const have = db.prepare(`SELECT 1 FROM cloud_outbox WHERE shop_id = ? AND kind = 'BACKUP' AND ref = ?`).get(shopId, week);
  if (!have) queueCloudItem(shopId, "BACKUP", week);
}

export function cloudOutboxStatus(shopId, config = null) {
  const db = getDb();
  if (!hasOutbox(db)) return { items: [] };
  let linked = false;
  let clientId = "";
  try {
    const t = cloudSyncTarget(shopId, config || {});
    linked = Boolean(t.enabled && t.clientId && t.headers);
    clientId = t.clientId || "";
  } catch { /* not set up */ }
  // Business days with bills (for the "Send to Analytics" day picker).
  let days = [];
  try {
    days = db.prepare(`SELECT COALESCE(NULLIF(business_date,''), substr(created_at,1,10)) AS d, COUNT(*) AS n
        FROM orders WHERE tenant_id = ? GROUP BY d ORDER BY d DESC LIMIT 14`).all(shopId)
      .map((r) => ({ businessDate: r.d, bills: Number(r.n) }));
  } catch { days = []; }
  return {
    linked,
    clientId,
    days,
    backupKeySet: Boolean(BACKUP_PUBLIC_KEY_PEM),
    items: db.prepare(`SELECT kind, ref, status, attempts, last_error, updated_at, done_at FROM cloud_outbox
        WHERE shop_id = ? ORDER BY updated_at DESC LIMIT 30`).all(shopId),
  };
}

export function startCloudOutboxLoop(config) {
  const tick = () => void runCloudOutbox(config);
  const first = setTimeout(tick, 30000);
  const timer = setInterval(tick, 2 * 60 * 1000);
  first.unref?.();
  timer.unref?.();
  return { stop() { clearTimeout(first); clearInterval(timer); } };
}
