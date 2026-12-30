/**
 * Office question about a money count → fixed at the shop (Admin), only for a shift the office asked about:
 *  1. Correct the closing count (old amounts kept in count_corrections, with the reason).
 *  2. Add a missing pay out / transfer into that shift (posPayouts / posTransfers with forShiftId → added_later_at).
 *  3. Accept a difference: type + reason; the expected amount then includes it (counted = expected).
 * Each action answers the office in the alert thread and sends that day to GTCT Analytics again.
 * The expected amounts are shown here only because the office already showed them in its question.
 */
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { log } from "../util/logger.js";
import { recordAudit } from "./audit.js";
import { getShopSettings } from "./shopSettings.js";
import { countsForDay, getCount, LOCKER_AUTO_NOTE, rewriteCloseCount } from "./shiftCounts.js";

export const DIFF_TYPES = {
  MISSING: "Missing",
  LOST: "Lost",
  COUNT_ERROR: "Counting error",
  EXTRA: "Extra money found",
  OTHER: "Other",
};

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function guardAdmin(auth) {
  if (auth?.role !== "admin" || !auth.userId) fail(403, "Admin only.", "ADMIN_ONLY");
}

function hasTable(db, name) {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name));
  } catch {
    return false;
  }
}

/** The shift the office asked about: must have an office alert and be closed. */
export function reviewShift(shopId, shiftId, db = getDb()) {
  const id = String(shiftId || "");
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) fail(400, "Unknown shift.", "BAD_SHIFT");
  if (!hasTable(db, "count_alerts") || !hasTable(db, "count_differences")) fail(503, "Update the POS database first (restart the POS).", "NO_TABLE");
  const alert = db.prepare(`SELECT * FROM count_alerts WHERE shop_id = ? AND shift_id = ?`).get(shopId, id);
  if (!alert) fail(403, "Only a shift the office asked about can be changed later.", "NO_OFFICE_ALERT");
  const shift = db.prepare(`SELECT * FROM shop_business_shifts WHERE shop_id = ? AND shift_id = ?`).get(shopId, id);
  if (!shift) fail(404, "This shift is not on this POS.", "SHIFT_NOT_FOUND");
  if (shift.status === "OPEN") fail(409, "This shift is still open: use the normal screens.", "SHIFT_OPEN");
  return { shift, alert };
}

function money(shopId) {
  const s = getShopSettings(shopId);
  const d = Number.isInteger(s.currencyDecimals) ? s.currencyDecimals : 3;
  return (cents) => {
    const n = Number(cents || 0);
    const sign = n < 0 ? "−" : "";
    return `${sign}${(Math.abs(n) / 10 ** d).toFixed(d)}`;
  };
}

function byName(auth) {
  return String(auth?.fullName || auth?.username || "").slice(0, 80);
}

async function report(shopId, date) {
  const { getShopReports } = await import("./reports.js");
  return (shiftId) => getShopReports(shopId, { from: date, to: date, shiftId });
}

/** What the three screens need: the saved closing count, and counted / expected / difference per account. */
export async function reviewForm(shopId, shiftId) {
  const db = getDb();
  const { shift, alert } = reviewShift(shopId, shiftId, db);
  const close = getCount(shopId, shift.shift_id, "CLOSE", db);
  const day = countsForDay(shopId, shift.business_date, await report(shopId, shift.business_date));
  const row = day.find((x) => x.shiftId === shift.shift_id);
  const expected = row?.expected || null;
  const counted = row?.close?.lines || close?.lines || [];
  const accounts = counted.map((l) => {
    const exp = expected && expected[l.key] != null ? Number(expected[l.key]) : null;
    return {
      key: l.key, label: l.label, countedCents: l.cents,
      worked: l.key === "LOCKER" && l.note === LOCKER_AUTO_NOTE,
      expectedCents: exp, diffCents: exp == null ? null : l.cents - exp,
    };
  });
  let lines = [];
  try { lines = JSON.parse(alert.lines_json || "[]"); } catch { lines = []; }
  return {
    shiftId: shift.shift_id, businessDate: shift.business_date, alertLines: lines,
    hasCount: Boolean(close), countedBy: close?.countedBy || "", countNote: close?.note || "",
    accounts, accepted: listDifferences(shopId, shift.shift_id), corrections: listCorrections(shopId, shift.shift_id),
    types: Object.entries(DIFF_TYPES).map(([key, label]) => ({ key, label })),
  };
}

export function listDifferences(shopId, shiftId, db = getDb()) {
  if (!hasTable(db, "count_differences")) return [];
  return db.prepare(`SELECT * FROM count_differences WHERE shop_id = ? AND shift_id = ? AND status = 'ACTIVE' ORDER BY created_at`)
    .all(shopId, shiftId).map((r) => ({
      diffId: r.diff_id, key: r.account_key, label: r.label, cents: r.amount_cents, type: r.diff_type,
      typeLabel: DIFF_TYPES[r.diff_type] || r.diff_type, reason: r.reason, by: r.by_name, at: r.created_at,
    }));
}

function listCorrections(shopId, shiftId, db = getDb()) {
  if (!hasTable(db, "count_corrections")) return [];
  return db.prepare(`SELECT * FROM count_corrections WHERE shop_id = ? AND shift_id = ? ORDER BY created_at`).all(shopId, shiftId).map((r) => {
    let before = [];
    let after = [];
    try { before = JSON.parse(r.old_json); after = JSON.parse(r.new_json); } catch { /* keep empty */ }
    return { at: r.created_at, by: r.by_name, reason: r.reason, before, after };
  });
}

/** 1. Correct the closing count of the shift the office asked about. input { lines:[{key, cents}], reason } */
export async function correctCount(config, shiftId, input, auth) {
  guardAdmin(auth);
  const shopId = config.testTenantId;
  const db = getDb();
  const { shift } = reviewShift(shopId, shiftId, db);
  const close = getCount(shopId, shift.shift_id, "CLOSE", db);
  if (!close) fail(409, "This shift has no closing count to correct.", "NO_COUNT");
  const reason = String(input?.reason || "").trim().slice(0, 300);
  if (reason.length < 3) fail(400, "Write the reason for the change.", "REASON_REQUIRED");
  const given = new Map();
  for (const l of Array.isArray(input?.lines) ? input.lines : []) {
    const key = String(l?.key || "");
    const cents = Number(l?.cents);
    if (!close.lines.some((x) => x.key === key)) fail(400, "Unknown account in the count.", "BAD_ACCOUNT");
    if (!Number.isInteger(cents) || cents < 0) fail(400, "Enter each amount (0 if empty).", "BAD_AMOUNT");
    given.set(key, cents);
  }
  const changes = [];
  const lines = close.lines.map((l) => {
    if (!given.has(l.key) || given.get(l.key) === l.cents) return l;
    changes.push({ key: l.key, label: l.label, from: l.cents, to: given.get(l.key) });
    // A worked-out Locker that is now entered becomes a counted amount.
    return { ...l, cents: given.get(l.key), note: l.note === LOCKER_AUTO_NOTE ? "Counted (corrected later)" : l.note };
  });
  if (!changes.length) fail(400, "Nothing changed.", "NO_CHANGE");
  const ts = nowIso();
  db.transaction(() => {
    db.prepare(`INSERT INTO count_corrections (correction_id, shop_id, shift_id, business_date, old_json, new_json, reason, by_user_id, by_name, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(newId("ccr"), shopId, shift.shift_id, shift.business_date,
        JSON.stringify(close.lines.map((l) => ({ key: l.key, label: l.label, cents: l.cents }))),
        JSON.stringify(lines.map((l) => ({ key: l.key, label: l.label, cents: l.cents }))), reason, auth.userId, byName(auth), ts);
    rewriteCloseCount(db, shopId, shift, lines, close.note, auth);
    recordAudit({ actorRole: auth.role, actorUserId: auth.userId, action: "count.correct", entityType: "business_shift", entityId: shift.shift_id,
      detail: { shopId, businessDate: shift.business_date, changes, reason } });
  })();
  const f = money(shopId);
  const text = `Count corrected by ${byName(auth) || "Admin"}: ${changes.map((c) => `${c.label} ${f(c.from)} → ${f(c.to)}`).join(", ")} · Reason: ${reason}`;
  await afterChange(config, shift, text, auth);
  return { ok: true, changes, text };
}

/** 3. Accept the remaining difference of accounts. input { items:[{ key, type, reason }] } — amount = counted − expected now. */
export async function acceptDifferences(config, shiftId, input, auth) {
  guardAdmin(auth);
  const shopId = config.testTenantId;
  const db = getDb();
  const { shift } = reviewShift(shopId, shiftId, db);
  const form = await reviewForm(shopId, shift.shift_id);
  const items = Array.isArray(input?.items) ? input.items : [];
  if (!items.length) fail(400, "Choose the account and the reason.", "NO_ITEMS");
  const rows = items.map((it) => {
    const key = String(it?.key || "");
    const acc = form.accounts.find((a) => a.key === key);
    if (!acc) fail(400, "Unknown account.", "BAD_ACCOUNT");
    if (!acc.diffCents) fail(409, `${acc.label} has no difference now.`, "NO_DIFFERENCE");
    const type = String(it?.type || "").toUpperCase();
    if (!DIFF_TYPES[type]) fail(400, "Choose the type (missing, lost, …).", "BAD_TYPE");
    const reason = String(it?.reason || "").trim().slice(0, 300);
    if (reason.length < 3) fail(400, `Write the reason for ${acc.label}.`, "REASON_REQUIRED");
    return { key, label: acc.label, cents: acc.diffCents, type, reason };
  });
  if (new Set(rows.map((r) => r.key)).size !== rows.length) fail(400, "The same account is chosen twice.", "DUPLICATE_ACCOUNT");
  const ts = nowIso();
  db.transaction(() => {
    const ins = db.prepare(`INSERT INTO count_differences (diff_id, shop_id, shift_id, business_date, account_key, label, amount_cents, diff_type, reason,
        status, by_user_id, by_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`);
    for (const r of rows) ins.run(newId("cdf"), shopId, shift.shift_id, shift.business_date, r.key, r.label, r.cents, r.type, r.reason, auth.userId, byName(auth), ts);
    recordAudit({ actorRole: auth.role, actorUserId: auth.userId, action: "count.accept_difference", entityType: "business_shift", entityId: shift.shift_id,
      detail: { shopId, businessDate: shift.business_date, items: rows } });
  })();
  const f = money(shopId);
  const text = `Accepted difference by ${byName(auth) || "Admin"}: ${rows.map((r) => `${r.label} ${f(r.cents)} (${DIFF_TYPES[r.type]}) · ${r.reason}`).join("; ")}`;
  await afterChange(config, shift, text, auth);
  return { ok: true, items: rows, text };
}

/** 2. After a pay out / transfer was added into the shift later. */
export async function afterLateEntry(config, shiftId, text, auth) {
  const db = getDb();
  const shift = db.prepare(`SELECT * FROM shop_business_shifts WHERE shop_id = ? AND shift_id = ?`).get(config.testTenantId, shiftId);
  if (shift) await afterChange(config, shift, text, auth);
}

export function lateEntryText(shopId, what, cents, from, note, auth, businessDate) {
  const f = money(shopId);
  return `Added later to ${businessDate} by ${byName(auth) || "Admin"}: ${what} · ${f(cents)}${from ? ` · ${from}` : ""}${note ? ` · ${note}` : ""}`;
}

/** Send that day again, and answer the office (now, or when the internet is back). */
async function afterChange(config, shift, text, auth) {
  const shopId = config.testTenantId;
  try {
    const { queueDayClose } = await import("./cloudDayClose.js");
    queueDayClose(shopId, shift.business_date);
  } catch (err) {
    log.warn("count review: day not queued", { error: err?.message || String(err) });
  }
  await answerOffice(config, shift.shift_id, text, auth);
}

/** Answer in the alert thread: sent now if online, else kept and sent by the outbox loop. */
export async function answerOffice(config, shiftId, text, auth) {
  const shopId = config.testTenantId;
  const db = getDb();
  const clean = String(text || "").trim().slice(0, 500);
  try {
    const { replyCountAlert } = await import("./officeSync.js");
    await replyCountAlert(config, shiftId, clean, auth);
    return { sent: true };
  } catch (err) {
    if (err?.status === 404) return { sent: false }; // alert closed meanwhile
    const ts = nowIso();
    const name = `${byName(auth) || "Shop admin"} (POS)`;
    db.prepare(`INSERT INTO count_reply_outbox (reply_id, shop_id, shift_id, text, by_name, status, attempts, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'PENDING', 0, ?, ?)`).run(newId("crp"), shopId, shiftId, clean, name, ts, ts);
    // Shown in the thread now, marked as waiting.
    const row = db.prepare(`SELECT thread_json FROM count_alerts WHERE shop_id = ? AND shift_id = ?`).get(shopId, shiftId);
    if (row) {
      let thread = [];
      try { thread = JSON.parse(row.thread_json || "[]"); } catch { thread = []; }
      thread.push({ from: "SHOP", text: clean, at: Date.now(), byName: name, pending: true });
      db.prepare(`UPDATE count_alerts SET thread_json = ?, updated_at = ? WHERE shop_id = ? AND shift_id = ?`).run(JSON.stringify(thread), ts, shopId, shiftId);
    }
    return { sent: false, queued: true };
  }
}

/** Outbox loop: answers kept while offline. */
export async function sendPendingCountReplies(config, target, { post, syncUrl }) {
  const db = getDb();
  if (!hasTable(db, "count_reply_outbox")) return;
  const shopId = config.testTenantId;
  const due = db.prepare(`SELECT * FROM count_reply_outbox WHERE shop_id = ? AND status = 'PENDING' ORDER BY created_at LIMIT 10`).all(shopId);
  for (const r of due) {
    try {
      await post(syncUrl(target.url, "count-reply"), target.headers,
        JSON.stringify({ clientId: target.clientId, shiftId: r.shift_id, text: r.text, byName: r.by_name.replace(/ \(POS\)$/, "") }), "application/json", 15000);
      db.prepare(`UPDATE count_reply_outbox SET status = 'DONE', attempts = attempts + 1, updated_at = ? WHERE reply_id = ?`).run(nowIso(), r.reply_id);
    } catch (err) {
      const msg = String(err?.message || err);
      // The office closed the alert: nothing to answer any more.
      const closed = /no longer open|closed this alert/i.test(msg);
      db.prepare(`UPDATE count_reply_outbox SET status = ?, attempts = attempts + 1, last_error = ?, updated_at = ? WHERE reply_id = ?`)
        .run(closed ? "DONE" : "PENDING", msg.slice(0, 300), nowIso(), r.reply_id);
      if (!closed) break; // offline: try again next round
    }
  }
}
