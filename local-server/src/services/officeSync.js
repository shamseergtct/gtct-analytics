/**
 * Office entries back from GTCT Analytics (step 1c).
 *  - Payouts: when the office has posted every account part of a payout, it is
 *    marked COMPLETE here with the party and category the office chose.
 *  - Money the office recorded for the shop that did not come from this POS
 *    (posRef empty), e.g. a vendor payment the shop admin reported by message:
 *    counted in cash in hand / petty / bank, from the day this sync started
 *    (older Analytics history is never counted).
 * Pull: action "office-pull" with the version seen per business date; only the
 * days the office changed come back (1 cloud read when nothing changed).
 */
import { getDb } from "../db/db.js";
import { nowIso } from "../util/time.js";
import { getShopSettings } from "./shopSettings.js";
import { markTransfersPosted } from "./posTransfers.js";
import { log } from "../util/logger.js";

const DONE = new Set(["POSTED", "APPROVED", "ACTIVE", ""]);

export function hasOfficeTables(db = getDb()) {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'office_entries'`).get());
  } catch {
    return false;
  }
}

function workingDay(db, shopId) {
  try {
    const open = db.prepare(`SELECT business_date FROM shop_business_shifts WHERE shop_id = ? AND status = 'OPEN'
        ORDER BY opened_at DESC LIMIT 1`).get(shopId);
    if (open?.business_date) return open.business_date;
  } catch { /* no shifts table */ }
  return new Date().toISOString().slice(0, 10);
}

function state(db, shopId) {
  let row = db.prepare(`SELECT * FROM office_sync_state WHERE shop_id = ?`).get(shopId);
  if (!row) {
    // Office money is counted from the day this sync first runs: older Analytics history never is.
    db.prepare(`INSERT INTO office_sync_state (shop_id, seen_json, start_date) VALUES (?, '{}', ?)`).run(shopId, workingDay(db, shopId));
    row = db.prepare(`SELECT * FROM office_sync_state WHERE shop_id = ?`).get(shopId);
  }
  let seen = {};
  try { seen = JSON.parse(row.seen_json || "{}") || {}; } catch { seen = {}; }
  return { ...row, seen };
}

/** Analytics amount (major units) → POS minor units. */
function toCents(amount, decimals) {
  return Math.round(Number(amount || 0) * 10 ** decimals);
}

/** Save one office-pull answer: the rows of each returned date are replaced. */
export function applyOfficePull(shopId, out) {
  const db = getDb();
  const st = state(db, shopId);
  const dec = Number(getShopSettings(shopId).currencyDecimals ?? 3);
  const dates = out?.dates && typeof out.dates === "object" ? out.dates : {};
  const byDate = new Map(Object.keys(dates).map((d) => [d, []]));
  // An entry belongs to the POS day it was pulled for (cash posted from a POS payout can
  // carry the office's open shift date): "day" from the cloud, else its business date.
  for (const e of Array.isArray(out?.entries) ? out.entries : []) {
    const day = e.day || e.businessDate;
    if (byDate.has(day)) byDate.get(day).push(e);
  }
  const ts = nowIso();
  const hasPullDay = db.prepare(`PRAGMA table_info(office_entries)`).all().some((c) => c.name === "pull_day");
  const del = hasPullDay
    ? db.prepare(`DELETE FROM office_entries WHERE shop_id = ? AND (pull_day = ? OR (pull_day = '' AND business_date = ?))`)
    : db.prepare(`DELETE FROM office_entries WHERE shop_id = ? AND business_date = ?`);
  const ins = db.prepare(`INSERT OR REPLACE INTO office_entries (entry_id, shop_id, entry_type, category, party_name, amount_cents,
      mode, bank_account_id, bank_name, business_date, pos_ref, pos_payout_id, bill_no, note, status, synced_at${hasPullDay ? ", pull_day" : ""})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${hasPullDay ? ", ?" : ""})`);
  const seen = { ...st.seen };
  let rows = 0;
  db.transaction(() => {
    for (const [date, list] of byDate) {
      if (hasPullDay) del.run(shopId, date, date);
      else del.run(shopId, date);
      for (const e of list) {
        const type = ["purchase", "expense", "payment", "receipt"].includes(e.entryType) ? e.entryType : null;
        const cents = toCents(e.amount, dec);
        if (!type || !(cents > 0) || !e.id) continue;
        ins.run(String(e.id), shopId, type, String(e.category || ""), String(e.partyName || ""), cents, String(e.mode || "").toUpperCase(),
          String(e.posBankAccountId || ""), String(e.bankName || ""), date, String(e.posRef || ""), String(e.posPayoutId || ""),
          String(e.billNo || ""), String(e.note || ""), String(e.status || "POSTED").toUpperCase(), ts, ...(hasPullDay ? [date] : []));
        rows += 1;
      }
      seen[date] = Number(dates[date]) || 0;
    }
    // Transfers the office posted to Internal Transfers (posRef "TR:<id>") for these days.
    if (Array.isArray(out?.transfers)) {
      markTransfersPosted(db, shopId, [...byDate.keys()],
        out.transfers.map((t) => String(t.posRef || "")).filter((r) => r.startsWith("TR:")).map((r) => r.slice(3)));
    }
    // Forget days that fell out of the office window.
    if (out?.from) for (const d of Object.keys(seen)) if (d < out.from) delete seen[d];
    db.prepare(`UPDATE office_sync_state SET seen_json = ?, last_pull_at = ?, last_ok_at = ?, last_error = NULL WHERE shop_id = ?`)
      .run(JSON.stringify(seen), ts, ts, shopId);
  })();
  // Supplier dues and staff balances (sent with "Day checked"): only when the office's list changed.
  if (out?.dues && typeof out.dues === "object") saveDues(db, shopId, out.dues, dec);
  // Office alerts about money counts: the cloud always sends the open ones (replace them all).
  if (Array.isArray(out?.alerts)) saveAlerts(db, shopId, out.alerts, ts);
  const completed = refreshPayoutDetails(shopId);
  // Closed days the office changed: send them again so Analytics' expected amounts include the office entries.
  if (byDate.size) {
    void import("./cloudDayClose.js").then(({ queueDayClose }) => {
      for (const d of byDate.keys()) {
        const closed = db.prepare(`SELECT 1 FROM shop_business_shifts WHERE shop_id = ? AND business_date = ? AND status <> 'OPEN' LIMIT 1`).get(shopId, d);
        if (closed) queueDayClose(shopId, d);
      }
    }).catch(() => {});
  }
  return { days: byDate.size, rows, completed };
}

/** posRef the office writes for each account part of a payout (see Analytics posPayoutPost.js). */
function partRef(payoutId, part) {
  return `PO:${payoutId}:${part.account === "BANK" ? `BANK:${part.bank_account_id}` : part.account}`;
}

/** Payout details from the office: COMPLETE once every part is posted (back to NEEDS_DETAILS if removed). */
export function refreshPayoutDetails(shopId) {
  const db = getDb();
  if (!hasOfficeTables(db)) return 0;
  let payouts = [];
  try {
    payouts = db.prepare(`SELECT * FROM pos_payouts WHERE shop_id = ? AND business_date >= date('now', '-60 days')`).all(shopId);
  } catch {
    return 0;
  }
  const partsStmt = db.prepare(`SELECT * FROM pos_payout_parts WHERE payout_id = ? ORDER BY line_no`);
  const entStmt = db.prepare(`SELECT * FROM office_entries WHERE shop_id = ? AND pos_payout_id = ?`);
  const upd = db.prepare(`UPDATE pos_payouts SET details_status = ?, party_name = ?, category = ?, bill_no = ?, updated_at = ? WHERE payout_id = ?`);
  let changed = 0;
  for (const p of payouts) {
    const parts = partsStmt.all(p.payout_id);
    const got = new Map(entStmt.all(shopId, `PO:${p.payout_id}`).filter((e) => DONE.has(e.status)).map((e) => [e.pos_ref, e]));
    const all = parts.length > 0 && parts.every((x) => got.has(partRef(p.payout_id, x)));
    const first = got.get(partRef(p.payout_id, parts[0] || {})) || [...got.values()][0];
    const next = all
      ? { status: "COMPLETE", party: first.party_name, category: first.entry_type === "payment" ? "Payment to vendor" : first.category, bill: first.bill_no }
      : { status: "NEEDS_DETAILS", party: "", category: "", bill: "" };
    if (next.status !== p.details_status || next.party !== (p.party_name || "") || next.category !== (p.category || "") || next.bill !== (p.bill_no || "")) {
      upd.run(next.status, next.party || "", next.category || "", next.bill || "", nowIso(), p.payout_id);
      changed += 1;
    }
  }
  return changed;
}

/** Pull what the office changed (a few calls at most). post = cloudDayClose.post, url = syncUrl(...). */
export async function pullOfficeEntries(shopId, target, { post, syncUrl }) {
  const db = getDb();
  if (!hasOfficeTables(db)) return { skipped: true };
  let total = { days: 0, rows: 0, completed: 0 };
  for (let i = 0; i < 5; i += 1) {
    const st = state(db, shopId);
    let out;
    try {
      out = await post(syncUrl(target.url, "office-pull"), target.headers,
        JSON.stringify({ clientId: target.clientId, seen: st.seen, seenDues: Number(st.dues_version || 0) }), "application/json", 20000);
    } catch (err) {
      db.prepare(`UPDATE office_sync_state SET last_pull_at = ?, last_error = ? WHERE shop_id = ?`)
        .run(nowIso(), String(err?.message || err).slice(0, 300), shopId);
      // An older cloud without office-pull answers "Unknown action": nothing to do yet.
      if (!/unknown action/i.test(String(err?.message || ""))) log.warn("Office pull failed - will retry", { error: err?.message || String(err) });
      return { ...total, error: err?.message || String(err) };
    }
    const r = applyOfficePull(shopId, out);
    total = { days: total.days + r.days, rows: total.rows + r.rows, completed: total.completed + r.completed };
    if (!out?.more) break;
  }
  if (total.days) log.info("Office entries updated", total);
  return total;
}

const OUT = new Set(["purchase", "expense", "payment"]);
function pot(mode) {
  const m = String(mode || "").toUpperCase();
  if (m === "CASH") return "cash";
  if (m.startsWith("PETT")) return "petty";
  if (m === "BANK" || m === "BANK_TRANSFER" || m === "CARD" || m === "QR" || m.startsWith("BANK:")) return "bank";
  return "";
}

/**
 * Office money for the shop in a date range (not from this POS, from the sync start day).
 * Signed: money out is negative. byBank keys are POS bank account ids ('' = not linked).
 */
export function officeTotals(shopId, { from, to, shiftId = "" } = {}) {
  const db = getDb();
  const empty = { cashCents: 0, pettyCents: 0, bankCents: 0, byBank: {}, list: [], startDate: "" };
  if (!hasOfficeTables(db)) return empty;
  const st = db.prepare(`SELECT start_date FROM office_sync_state WHERE shop_id = ?`).get(shopId);
  if (!st) return empty;
  let a = from;
  let b = to;
  if (shiftId) {
    const sh = db.prepare(`SELECT business_date FROM shop_business_shifts WHERE shop_id = ? AND shift_id = ?`).get(shopId, shiftId);
    if (!sh) return { ...empty, startDate: st.start_date };
    a = sh.business_date;
    b = sh.business_date;
  }
  if (a < st.start_date) a = st.start_date;
  const rows = db.prepare(`SELECT * FROM office_entries WHERE shop_id = ? AND pos_ref = '' AND business_date >= ? AND business_date <= ?
      ORDER BY business_date, entry_id`).all(shopId, a, b).filter((e) => DONE.has(e.status));
  const out = { ...empty, byBank: {}, list: [], startDate: st.start_date };
  for (const e of rows) {
    const where = pot(e.mode);
    const signed = OUT.has(e.entry_type) ? -e.amount_cents : e.amount_cents;
    if (where === "cash") out.cashCents += signed;
    else if (where === "petty") out.pettyCents += signed;
    else if (where === "bank") {
      out.bankCents += signed;
      out.byBank[e.bank_account_id] = (out.byBank[e.bank_account_id] || 0) + signed;
    }
    out.list.push({
      id: e.entry_id, businessDate: e.business_date, type: e.entry_type, category: e.category, partyName: e.party_name,
      mode: e.mode, where, bankAccountId: e.bank_account_id, bankName: e.bank_name, billNo: e.bill_no, note: e.note,
      cents: e.amount_cents, signedCents: where ? signed : 0,
    });
  }
  return out;
}

export function officeSyncStatus(shopId) {
  const db = getDb();
  if (!hasOfficeTables(db)) return null;
  const row = db.prepare(`SELECT start_date, last_pull_at, last_ok_at, last_error FROM office_sync_state WHERE shop_id = ?`).get(shopId);
  return row ? { startDate: row.start_date, lastPullAt: row.last_pull_at, lastOkAt: row.last_ok_at, lastError: row.last_error || "" } : null;
}

/* ------------------------- when the POS checks ------------------------- */
// The office enters and checks a POS day the next day, then sends it to the shop.
// The POS checks when a shift opens, when Money / Reports open, and every few hours
// while a shift is open — never every few minutes.
const SAFETY_EVERY_MS = 3 * 60 * 60 * 1000;
let inFlight = null;

/** Check now (skipped if the last check was less than minGapMs ago). */
export async function syncOfficeNow(config, { minGapMs = 60000 } = {}) {
  if (inFlight) return inFlight;
  const db = getDb();
  if (!hasOfficeTables(db)) return { skipped: true };
  const shopId = config.testTenantId;
  const st = state(db, shopId);
  if (minGapMs > 0 && st.last_pull_at && Date.now() - Date.parse(st.last_pull_at) < minGapMs) return { skipped: true, recent: true };
  inFlight = (async () => {
    try {
      const { cloudSyncTarget } = await import("./cloudDeliveryBridge.js");
      const { post, syncUrl } = await import("./cloudDayClose.js");
      let target;
      try { target = cloudSyncTarget(shopId, config); } catch { return { skipped: true, notLinked: true }; }
      if (!target?.enabled || !target.clientId || !target.headers) return { skipped: true, notLinked: true };
      return await pullOfficeEntries(shopId, target, { post, syncUrl });
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** Safety net for the outbox loop: a shift is open and the last check is a few hours old. */
export function officePullDue(shopId) {
  const db = getDb();
  if (!hasOfficeTables(db)) return false;
  try {
    const open = db.prepare(`SELECT 1 FROM shop_business_shifts WHERE shop_id = ? AND status = 'OPEN' LIMIT 1`).get(shopId);
    if (!open) return false;
  } catch {
    return false;
  }
  const row = db.prepare(`SELECT last_pull_at FROM office_sync_state WHERE shop_id = ?`).get(shopId);
  return !row?.last_pull_at || Date.now() - Date.parse(row.last_pull_at) >= SAFETY_EVERY_MS;
}

/* ---------------------- money count alerts (office) ---------------------- */
function hasAlertTable(db) {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'count_alerts'`).get());
  } catch {
    return false;
  }
}

function hasDuesTable(db) {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'office_dues'`).get());
  } catch {
    return false;
  }
}

/** Replace the shop's supplier / staff balances with the office's list (name, code, amount). */
function saveDues(db, shopId, dues, dec) {
  if (!hasDuesTable(db)) return;
  const version = Number(dues.version) || 0;
  const asOf = String(dues.asOf || "").slice(0, 10);
  const rows = [];
  for (const [kind, key] of [["SUPPLIER", "suppliers"], ["STAFF", "staff"]]) {
    for (const p of (Array.isArray(dues[key]) ? dues[key] : []).slice(0, 1000)) {
      const id = String(p?.id || "").slice(0, 120);
      const name = String(p?.name || "").trim().slice(0, 120);
      if (!id || !name) continue;
      rows.push([shopId, kind, id, String(p.code || "").slice(0, 40), name, toCents(p.balance, dec)]);
    }
  }
  db.transaction(() => {
    db.prepare(`DELETE FROM office_dues WHERE shop_id = ?`).run(shopId);
    const ins = db.prepare(`INSERT OR REPLACE INTO office_dues (shop_id, kind, party_id, code, name, balance_cents) VALUES (?, ?, ?, ?, ?, ?)`);
    for (const r of rows) ins.run(...r);
    db.prepare(`UPDATE office_sync_state SET dues_version = ?, dues_as_of = ? WHERE shop_id = ?`).run(version, asOf, shopId);
  })();
}

/** Supplier dues and staff balances as of the office's last "Day checked". */
export function listDues(shopId) {
  const db = getDb();
  if (!hasDuesTable(db)) return { asOf: "", suppliers: [], staff: [] };
  const st = db.prepare(`SELECT dues_as_of FROM office_sync_state WHERE shop_id = ?`).get(shopId);
  const rows = db.prepare(`SELECT * FROM office_dues WHERE shop_id = ? ORDER BY name COLLATE NOCASE`).all(shopId)
    .map((r) => ({ kind: r.kind, id: r.party_id, code: r.code, name: r.name, balanceCents: Number(r.balance_cents) }));
  return { asOf: st?.dues_as_of || "", suppliers: rows.filter((r) => r.kind === "SUPPLIER"), staff: rows.filter((r) => r.kind === "STAFF") };
}

function saveAlerts(db, shopId, alerts, ts) {
  if (!hasAlertTable(db)) return;
  db.transaction(() => {
    db.prepare(`DELETE FROM count_alerts WHERE shop_id = ?`).run(shopId);
    const ins = db.prepare(`INSERT OR REPLACE INTO count_alerts (shift_id, shop_id, business_date, status, lines_json, thread_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const a of alerts) {
      if (!a?.shiftId) continue;
      ins.run(String(a.shiftId), shopId, String(a.businessDate || ""), String(a.status || ""),
        JSON.stringify(Array.isArray(a.lines) ? a.lines : []), JSON.stringify(Array.isArray(a.thread) ? a.thread : []), ts);
    }
  })();
}

/** Open alerts from the office; waiting = the office spoke last (an answer is needed). */
export function listCountAlerts(shopId) {
  const db = getDb();
  if (!hasAlertTable(db)) return [];
  const hides = new Map();
  try {
    for (const h of db.prepare(`SELECT shift_id, office_upto FROM count_alert_hides WHERE shop_id = ?`).all(shopId)) hides.set(h.shift_id, Number(h.office_upto || 0));
  } catch { /* older database */ }
  return db.prepare(`SELECT * FROM count_alerts WHERE shop_id = ? ORDER BY business_date DESC`).all(shopId).map((r) => {
    let lines = [];
    let thread = [];
    try { lines = JSON.parse(r.lines_json || "[]"); } catch { lines = []; }
    try { thread = JSON.parse(r.thread_json || "[]"); } catch { thread = []; }
    thread.sort((a, b) => Number(a.at || 0) - Number(b.at || 0));
    // Hidden by the Admin: stays hidden until the office writes again.
    const lastOffice = thread.filter((t) => t.from !== "SHOP").reduce((n, t) => Math.max(n, Number(t.at || 0)), 0);
    const hide = hides.get(r.shift_id);
    const hidden = Boolean(hide) && lastOffice <= hide;
    return { shiftId: r.shift_id, businessDate: r.business_date, status: r.status, lines, thread, hidden,
      waiting: !hidden && (!thread.length || thread[thread.length - 1].from !== "SHOP") };
  });
}

/** Admin hides an office alert on this POS (until the office writes again). */
export function hideCountAlert(config, shiftId, auth) {
  const db = getDb();
  const shopId = config.testTenantId;
  const err = (status, message) => Object.assign(new Error(message), { status });
  const a = listCountAlerts(shopId).find((x) => x.shiftId === shiftId);
  if (!a) throw err(404, "This alert is no longer open.");
  const upto = a.thread.filter((t) => t.from !== "SHOP").reduce((n, t) => Math.max(n, Number(t.at || 0)), 0);
  db.prepare(`INSERT OR REPLACE INTO count_alert_hides (shop_id, shift_id, office_upto, hidden_by_user_id, hidden_at) VALUES (?, ?, ?, ?, ?)`)
    .run(shopId, shiftId, upto, auth?.userId || null, nowIso());
  return listCountAlerts(shopId).find((x) => x.shiftId === shiftId) || null;
}

/** Shop admin answers the office (needs the internet). */
export async function replyCountAlert(config, shiftId, text, auth) {
  const shopId = config.testTenantId;
  const clean = String(text || "").trim().slice(0, 500);
  const err = (status, message) => Object.assign(new Error(message), { status });
  if (!clean) throw err(400, "Write your answer first.");
  const db = getDb();
  const row = hasAlertTable(db) ? db.prepare(`SELECT * FROM count_alerts WHERE shop_id = ? AND shift_id = ?`).get(shopId, shiftId) : null;
  if (!row) throw err(404, "This alert is no longer open.");
  const { cloudSyncTarget } = await import("./cloudDeliveryBridge.js");
  const { post, syncUrl } = await import("./cloudDayClose.js");
  let t;
  try { t = cloudSyncTarget(shopId, config); } catch { t = null; }
  if (!t?.enabled || !t.clientId || !t.headers) throw err(409, "This POS is not linked to GTCT Analytics.");
  const byName = String(auth?.fullName || auth?.username || "").slice(0, 60);
  await post(syncUrl(t.url, "count-reply"), t.headers, JSON.stringify({ clientId: t.clientId, shiftId, text: clean, byName }), "application/json", 15000);
  let thread = [];
  try { thread = JSON.parse(row.thread_json || "[]"); } catch { thread = []; }
  thread.push({ from: "SHOP", text: clean, at: Date.now(), byName: `${byName || "Shop admin"} (POS)` });
  db.prepare(`UPDATE count_alerts SET status = 'ANSWERED', thread_json = ?, updated_at = ? WHERE shift_id = ?`).run(JSON.stringify(thread), nowIso(), shiftId);
  return listCountAlerts(shopId).find((a) => a.shiftId === shiftId) || null;
}
