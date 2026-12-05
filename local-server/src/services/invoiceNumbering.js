/**
 * Invoice (bill) number setup — Shop Settings → Invoice number.
 *
 *   number = prefix + running number (zero padded) + suffix
 *
 * No "TEST-" label on the number (owner's choice); TEST orders stay marked by
 * orders.is_test, which is the real TEST guard.
 * The running number never resets and can only be raised, so two bills can
 * never share a number. Each order keeps its running number (orders.invoice_seq)
 * for the bill barcode and scanning, whatever prefix / suffix was used.
 */
import { getDb } from "../db/db.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";

const TEST_MARK = "";
const PART_RE = /^[A-Za-z0-9/-]{0,10}$/;

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/** Current setup (defaults keep the old TEST-UI-000123 look). */
export function getInvoiceNumbering(shopId) {
  const db = getDb();
  let row = null;
  try {
    row = db.prepare(`SELECT invoice_prefix, invoice_suffix, invoice_digits FROM shop_settings WHERE shop_id = ?`).get(shopId);
  } catch {
    row = null; // before migration 064
  }
  const counter = db.prepare(`SELECT last_number FROM shop_order_counters WHERE shop_id = ?`).get(shopId);
  const settings = {
    prefix: row?.invoice_prefix ?? "UI-",
    suffix: row?.invoice_suffix ?? "",
    digits: Math.min(8, Math.max(4, Number(row?.invoice_digits || 6))),
  };
  const nextNumber = Number(counter?.last_number || 0) + 1;
  return { ...settings, testMark: TEST_MARK, nextNumber, preview: formatInvoiceNumber(nextNumber, settings) };
}

export function formatInvoiceNumber(sequence, settings) {
  const digits = Math.min(8, Math.max(4, Number(settings?.digits || 6)));
  return `${TEST_MARK}${settings?.prefix ?? "UI-"}${String(sequence).padStart(digits, "0")}${settings?.suffix ?? ""}`;
}

/** A number the Sales screen showed as "next" (not a real bill yet). */
export function isInvoicePreviewNumber(orderNumber, settings) {
  const s = String(orderNumber || "");
  if (/^TEST-UI-\d{6}$/.test(s)) return true;
  const digits = Math.min(8, Math.max(4, Number(settings?.digits || 6)));
  // "TEST-" optional: drafts shown before the label was removed still count as previews.
  const re = new RegExp(`^(?:TEST-)?${escapeRe(settings?.prefix ?? "UI-")}\\d{${digits},}${escapeRe(settings?.suffix ?? "")}$`);
  return re.test(s);
}

/** Running number of an existing bill (stored, or read from an old TEST-UI-000123 number). */
export function invoiceSeqOf(order) {
  const stored = Number(order?.invoice_seq ?? order?.invoiceSeq);
  if (Number.isSafeInteger(stored) && stored > 0) return stored;
  const m = /^TEST-UI-(\d{1,12})$/.exec(String(order?.order_number ?? order?.orderNumber ?? ""));
  return m ? Number(m[1]) : null;
}

/** input: { prefix, suffix, digits, nextNumber } — admin only. */
export function updateInvoiceNumbering(shopId, input, actor) {
  if (!actor?.userId || actor.role !== "admin") fail(403, "Only an admin can change the invoice number setup.", "INVOICE_FORBIDDEN");
  const prefix = String(input?.prefix ?? "").trim();
  const suffix = String(input?.suffix ?? "").trim();
  if (!PART_RE.test(prefix)) fail(400, "Prefix: up to 10 letters, digits, - or /.", "INVALID_PREFIX");
  if (!PART_RE.test(suffix)) fail(400, "Suffix: up to 10 letters, digits, - or /.", "INVALID_SUFFIX");
  const digits = Number(input?.digits);
  if (!Number.isInteger(digits) || digits < 4 || digits > 8) fail(400, "Digits must be 4 to 8.", "INVALID_DIGITS");
  const db = getDb();
  return db.transaction(() => {
    const before = getInvoiceNumbering(shopId);
    let next = before.nextNumber;
    if (input?.nextNumber != null && input.nextNumber !== "") {
      const n = Number(input.nextNumber);
      if (!Number.isSafeInteger(n) || n < 1) fail(400, "Next number must be a whole number.", "INVALID_NEXT");
      if (n < before.nextNumber) {
        fail(409, `Next number can only go up (it is ${before.nextNumber} now), so two bills never share a number.`, "NEXT_NUMBER_LOWER");
      }
      if (String(n).length > digits && n >= 10 ** digits) fail(400, `Next number does not fit in ${digits} digits.`, "NEXT_TOO_BIG");
      next = n;
    }
    db.prepare(
      `UPDATE shop_settings SET invoice_prefix = ?, invoice_suffix = ?, invoice_digits = ?, updated_at = ? WHERE shop_id = ?`
    ).run(prefix, suffix, digits, nowIso(), shopId);
    db.prepare(`INSERT INTO shop_order_counters (shop_id, last_number) VALUES (?, 0) ON CONFLICT(shop_id) DO NOTHING`).run(shopId);
    db.prepare(`UPDATE shop_order_counters SET last_number = ? WHERE shop_id = ? AND last_number < ?`).run(next - 1, shopId, next - 1);
    const after = getInvoiceNumbering(shopId);
    // The new format must not produce a number that already exists.
    const clash = db.prepare(`SELECT order_number FROM orders WHERE tenant_id = ? AND order_number = ?`).get(shopId, after.preview);
    if (clash) fail(409, `${after.preview} already exists. Raise the next number or change the prefix / suffix.`, "INVOICE_NUMBER_TAKEN");
    recordAudit({
      actorRole: actor.role,
      actorUserId: actor.userId,
      action: "shop.invoice_numbering.update",
      entityType: "shop_settings",
      entityId: shopId,
      detail: { before: { prefix: before.prefix, suffix: before.suffix, digits: before.digits, nextNumber: before.nextNumber }, after: { prefix, suffix, digits, nextNumber: after.nextNumber } },
    });
    return after;
  })();
}

/** Order id for a scanned bill barcode (its running number). */
export function findOrderByInvoiceSeq(shopId, code) {
  const n = Number(String(code || "").replace(/\D/g, ""));
  if (!Number.isSafeInteger(n) || n < 1) return null;
  const db = getDb();
  try {
    const row = db.prepare(`SELECT order_id FROM orders WHERE tenant_id = ? AND invoice_seq = ? LIMIT 1`).get(shopId, n);
    if (row) return row.order_id;
  } catch {
    /* before migration 064 */
  }
  const old = db.prepare(`SELECT order_id FROM orders WHERE tenant_id = ? AND order_number = ? LIMIT 1`).get(shopId, `TEST-UI-${String(n).padStart(6, "0")}`);
  return old?.order_id || null;
}
