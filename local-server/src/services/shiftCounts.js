/**
 * Closing count and opening amounts per shift (Admin).
 *  CLOSE: blind — the Admin counts each account and enters it; nothing expected is shown.
 *  OPEN:  filled from the last close; a changed amount needs a note. A shift opened
 *         by a cashier (or an Admin who skips the screen) gets the last close as AUTO.
 * Accounts: DRAWER, LOCKER, PETTY and every active bank account (operational and reserve).
 * The Locker is not counted at the shop: its amount is worked out (last amount + transfers in / out)
 * and saved with the count, so reports and the office still have it.
 * Expected amounts (opening + the shift's money movements) go only to GTCT Analytics.
 */
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";

function fail(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  throw err;
}

export function hasCountTables(db = getDb()) {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'shift_counts'`).get());
  } catch {
    return false;
  }
}

/** The accounts a shop counts, in screen order. */
export function countAccounts(shopId, db = getDb()) {
  const list = [
    { key: "DRAWER", label: "Drawer cash", group: "CASH" },
    { key: "LOCKER", label: "Locker", group: "CASH" },
    { key: "PETTY", label: "Petty cash", group: "CASH" },
  ];
  try {
    for (const b of db.prepare(`SELECT account_id, display_name, account_type FROM shop_bank_accounts
        WHERE shop_id = ? AND is_active = 1 ORDER BY account_type, display_name`).all(shopId)) {
      list.push({ key: `BANK:${b.account_id}`, label: `${b.display_name} · ${b.account_type === "RESERVE" ? "Reserve" : "Operational"}`, group: "BANK" });
    }
  } catch { /* no bank table */ }
  return list;
}

function activeShift(db, shopId) {
  return db.prepare(`SELECT * FROM shop_business_shifts WHERE shop_id = ? AND status = 'OPEN' ORDER BY opened_at DESC LIMIT 1`).get(shopId) || null;
}

function readCount(db, row) {
  if (!row) return null;
  const lines = db.prepare(`SELECT * FROM shift_count_lines WHERE count_id = ? ORDER BY rowid`).all(row.count_id);
  return {
    countId: row.count_id, shiftId: row.shift_id, businessDate: row.business_date, kind: row.kind, source: row.source,
    note: row.note || "", countedBy: row.counted_by_name || "", at: row.updated_at,
    lines: lines.map((l) => ({ key: l.account_key, label: l.label, cents: l.amount_cents,
      lastCloseCents: l.last_close_cents == null ? null : l.last_close_cents, note: l.note || "" })),
  };
}

export const LOCKER_AUTO_NOTE = "Not counted (worked out)";

/** Net money moved into the locker during a shift (transfers in − out). */
function lockerMoves(db, shiftId) {
  try {
    const r = db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN to_account = 'LOCKER' THEN amount_cents ELSE 0 END), 0)
        - COALESCE(SUM(CASE WHEN from_account = 'LOCKER' THEN amount_cents ELSE 0 END), 0) AS net
      FROM pos_transfers WHERE shift_id = ? AND status = 'ACTIVE'`).get(shiftId);
    return Number(r?.net || 0);
  } catch {
    return 0;
  }
}

/** Locker at the start of a shift: the last close's locker (worked out again if it was not counted). */
function baseLocker(db, shopId, shiftId, depth = 0) {
  const base = lastClose(shopId, shiftId, db);
  const line = base?.lines.find((l) => l.key === "LOCKER");
  if (!line) return 0;
  if (line.note === LOCKER_AUTO_NOTE && base.shiftId && depth < 50) return lockerBook(db, shopId, base.shiftId, depth + 1);
  return line.cents;
}

/** Locker at the end of a shift = its opening locker + the shift's locker transfers. */
function lockerBook(db, shopId, shiftId, depth = 0) {
  const open = getCount(shopId, shiftId, "OPEN", db)?.lines.find((l) => l.key === "LOCKER");
  const start = open ? open.cents : baseLocker(db, shopId, shiftId, depth);
  return start + lockerMoves(db, shiftId);
}

/** The latest closing count before this shift (the base for its opening amounts). */
export function lastClose(shopId, beforeShiftId = "", db = getDb()) {
  if (!hasCountTables(db)) return null;
  const row = db.prepare(`SELECT c.* FROM shift_counts c JOIN shop_business_shifts s ON s.shift_id = c.shift_id
      WHERE c.shop_id = ? AND c.kind = 'CLOSE' AND c.shift_id <> ? ORDER BY s.opened_at DESC, c.updated_at DESC LIMIT 1`).get(shopId, beforeShiftId);
  return readCount(db, row);
}

export function getCount(shopId, shiftId, kind, db = getDb()) {
  if (!hasCountTables(db)) return null;
  return readCount(db, db.prepare(`SELECT * FROM shift_counts WHERE shop_id = ? AND shift_id = ? AND kind = ?`).get(shopId, shiftId, kind));
}

function writeCount(db, shopId, shift, kind, source, lines, note, auth) {
  const ts = nowIso();
  const prev = db.prepare(`SELECT count_id, created_at FROM shift_counts WHERE shift_id = ? AND kind = ?`).get(shift.shift_id, kind);
  const countId = prev?.count_id || newId("cnt");
  db.prepare(`INSERT INTO shift_counts (count_id, shop_id, shift_id, business_date, kind, source, note, counted_by_user_id, counted_by_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(shift_id, kind) DO UPDATE SET source = excluded.source, note = excluded.note, counted_by_user_id = excluded.counted_by_user_id,
        counted_by_name = excluded.counted_by_name, updated_at = excluded.updated_at`)
    .run(countId, shopId, shift.shift_id, shift.business_date, kind, source, note, auth?.userId || null,
      String(auth?.fullName || auth?.username || (source === "AUTO" ? "Auto" : "")).slice(0, 80), prev?.created_at || ts, ts);
  db.prepare(`DELETE FROM shift_count_lines WHERE count_id = ?`).run(countId);
  const ins = db.prepare(`INSERT INTO shift_count_lines (count_id, account_key, label, amount_cents, last_close_cents, note) VALUES (?, ?, ?, ?, ?, ?)`);
  for (const l of lines) ins.run(countId, l.key, l.label, l.cents, l.lastCloseCents ?? null, l.note || "");
  return countId;
}

/** Closing count of a closed shift, rewritten after an office question (countReview.js keeps the old amounts). */
export function rewriteCloseCount(db, shopId, shift, lines, note, auth) {
  return writeCount(db, shopId, shift, "CLOSE", "ADMIN", lines, note, auth);
}

/** Differences accepted at the shop for a shift (count_differences), per account. */
function acceptedDifferences(db, shiftId) {
  try {
    return db.prepare(`SELECT account_key, label, amount_cents, diff_type, reason, by_name, created_at FROM count_differences
        WHERE shift_id = ? AND status = 'ACTIVE' ORDER BY created_at`).all(shiftId);
  } catch {
    return [];
  }
}

/** Opening = last close, no changes (cashier opened the shift, or the Admin did not change anything yet). */
export function autoOpening(shopId, shiftId, auth = null) {
  const db = getDb();
  if (!hasCountTables(db)) return null;
  const shift = db.prepare(`SELECT * FROM shop_business_shifts WHERE shop_id = ? AND shift_id = ?`).get(shopId, shiftId);
  if (!shift || getCount(shopId, shiftId, "OPEN", db)) return null;
  const base = lastClose(shopId, shiftId, db);
  const baseBy = new Map((base?.lines || []).map((l) => [l.key, l.cents]));
  if (base) baseBy.set("LOCKER", baseLocker(db, shopId, shiftId));
  const lines = countAccounts(shopId, db).map((a) => ({ ...a, cents: baseBy.get(a.key) ?? 0, lastCloseCents: baseBy.has(a.key) ? baseBy.get(a.key) : null }));
  db.transaction(() => writeCount(db, shopId, shift, "OPEN", "AUTO", lines, "", auth))();
  return getCount(shopId, shiftId, "OPEN", db);
}

/** What the count screen needs (open shift). CLOSE stays blind: no amounts are filled in. */
export function countForm(shopId, kind) {
  const db = getDb();
  if (!hasCountTables(db)) fail(409, "Update the POS first.", "NO_TABLES");
  if (!["OPEN", "CLOSE"].includes(kind)) fail(400, "Unknown count.", "BAD_KIND");
  const shift = activeShift(db, shopId);
  if (!shift) fail(409, "Open a shift first.", "BUSINESS_SHIFT_CLOSED");
  // The Locker is not counted every time: it is worked out from transfers, and can be entered when it is counted.
  const all = countAccounts(shopId, db);
  const accounts = all.filter((a) => a.key !== "LOCKER");
  const lockerAcc = all.find((a) => a.key === "LOCKER");
  const saved = getCount(shopId, shift.shift_id, kind, db);
  if (kind === "CLOSE") {
    return { kind, shiftId: shift.shift_id, businessDate: shift.business_date, accounts,
      locker: lockerAcc ? { ...lockerAcc, optional: true } : null, saved: saved && saved.source === "ADMIN" ? saved : null };
  }
  const base = lastClose(shopId, shift.shift_id, db);
  const baseBy = new Map((base?.lines || []).map((l) => [l.key, l.cents]));
  return {
    kind, shiftId: shift.shift_id, businessDate: shift.business_date,
    accounts: accounts.map((a) => ({ ...a, lastCloseCents: baseBy.has(a.key) ? baseBy.get(a.key) : null })),
    locker: lockerAcc ? { ...lockerAcc, optional: true, lastCloseCents: base ? baseLocker(db, shopId, shift.shift_id) : null } : null,
    lastCloseDate: base?.businessDate || "", saved,
  };
}

/** Save a count for the open shift (Admin). lines: [{ key, cents, note }] — every account once. */
export function saveCount(config, input, auth) {
  if (auth?.role !== "admin" || !auth.userId) fail(403, "Only Admin can enter money counts.", "ADMIN_ONLY");
  const shopId = config.testTenantId;
  const db = getDb();
  const kind = String(input?.kind || "");
  const form = countForm(shopId, kind);
  const given = new Map();
  for (const l of Array.isArray(input?.lines) ? input.lines : []) {
    const key = String(l?.key || "");
    const cents = Number(l?.cents);
    if (!form.accounts.some((a) => a.key === key) && !(key === "LOCKER" && form.locker)) fail(400, "Unknown account in the count.", "BAD_ACCOUNT");
    if (!Number.isInteger(cents) || cents < 0) fail(400, "Enter each amount (0 if empty).", "BAD_AMOUNT");
    given.set(key, { cents, note: String(l?.note || "").trim().slice(0, 200) });
  }
  const lines = form.accounts.map((a) => {
    const g = given.get(a.key);
    if (!g) fail(400, `Enter the amount for ${a.label} (0 if empty).`, "MISSING_ACCOUNT");
    const lastCloseCents = kind === "OPEN" ? a.lastCloseCents ?? null : null;
    if (kind === "OPEN" && lastCloseCents != null && g.cents !== lastCloseCents && g.note.length < 3) {
      fail(400, `${a.label} is different from the last close: write why.`, "NOTE_REQUIRED");
    }
    return { key: a.key, label: a.label, cents: g.cents, lastCloseCents, note: kind === "OPEN" && g.cents === lastCloseCents ? "" : g.note };
  });
  const shift = activeShift(db, shopId);
  // Locker: opening = last close's locker; closing = opening + this shift's locker transfers.
  // When the Locker was counted (entered), that amount is kept like any other line.
  const locker = form.locker;
  if (locker) {
    const g = given.get("LOCKER");
    if (g) {
      const last = kind === "OPEN" ? locker.lastCloseCents ?? null : null;
      if (kind === "OPEN" && last != null && g.cents !== last && g.note.length < 3) fail(400, "Locker is different from the last close: write why.", "NOTE_REQUIRED");
      lines.splice(1, 0, { key: "LOCKER", label: locker.label, cents: g.cents, lastCloseCents: last, note: kind === "OPEN" && g.cents === last ? "" : g.note });
    } else {
      const cents = kind === "OPEN" ? baseLocker(db, shopId, shift.shift_id) : lockerBook(db, shopId, shift.shift_id);
      lines.splice(1, 0, { key: "LOCKER", label: locker.label, cents, lastCloseCents: kind === "OPEN" ? cents : null, note: kind === "OPEN" ? "" : LOCKER_AUTO_NOTE });
    }
  }
  const note = String(input?.note || "").trim().slice(0, 300);
  db.transaction(() => {
    writeCount(db, shopId, shift, kind, "ADMIN", lines, note, auth);
    recordAudit({ actorRole: auth.role, actorUserId: auth.userId, action: kind === "OPEN" ? "count.open" : "count.close",
      entityType: "business_shift", entityId: shift.shift_id,
      detail: { shopId, lines: lines.map((l) => [l.key, l.cents]), changed: lines.filter((l) => l.lastCloseCents != null && l.cents !== l.lastCloseCents).length } });
  })();
  return getCount(shopId, shift.shift_id, kind, db);
}

/**
 * For GTCT Analytics only: counts of the shifts of a business date, with the expected
 * closing per account = opening + that shift's movements. report(shiftId) = getShopReports filtered by shift.
 */
export function countsForDay(shopId, businessDate, report) {
  const db = getDb();
  if (!hasCountTables(db)) return [];
  const shifts = db.prepare(`SELECT * FROM shop_business_shifts WHERE shop_id = ? AND business_date = ? ORDER BY opened_at`).all(shopId, businessDate);
  const out = [];
  for (const s of shifts) {
    const open = getCount(shopId, s.shift_id, "OPEN", db);
    const close = getCount(shopId, s.shift_id, "CLOSE", db);
    if (!open && !close) continue;
    let expected = null;
    if (open) {
      const r = report(s.shift_id);
      const move = { DRAWER: Number(r?.cashInHand?.totalCents || 0), LOCKER: Number(r?.transfers?.lockerCents || 0),
        PETTY: -Number(r?.payouts?.pettyCents || 0) + Number(r?.office?.pettyCents || 0) + Number(r?.transfers?.pettyCents || 0) };
      for (const b of r?.bankAccounts || []) {
        if (b.accountId) {
          move[`BANK:${b.accountId}`] = Number(b.totalCents || 0) - Number(b.payoutCents || 0) + Number(b.officeCents || 0) + Number(b.transferCents || 0);
        }
      }
      expected = {};
      const keys = new Set([...open.lines.map((l) => l.key), ...(close?.lines || []).map((l) => l.key)]);
      const openBy = new Map(open.lines.map((l) => [l.key, l.cents]));
      for (const k of keys) expected[k] = (openBy.get(k) || 0) + (move[k] || 0);
    }
    // Differences accepted at the shop (missing, lost, …) are part of the expected amount.
    const differences = acceptedDifferences(db, s.shift_id);
    if (expected) for (const d of differences) expected[d.account_key] = (expected[d.account_key] || 0) + Number(d.amount_cents || 0);
    const closeOut = close ? { ...close, lines: close.lines.map((l) => (l.key === "LOCKER" && l.note === LOCKER_AUTO_NOTE
      ? { ...l, cents: expected?.LOCKER ?? lockerBook(db, shopId, s.shift_id) } : l)) } : close;
    out.push({ shiftId: s.shift_id, status: s.status, openedAt: s.opened_at, closedAt: s.closed_at || null, open, close: closeOut, expected,
      ...(differences.length ? { differences: differences.map((d) => ({ key: d.account_key, label: d.label, cents: d.amount_cents,
        type: d.diff_type, reason: d.reason, by: d.by_name, at: d.created_at })) } : {}) });
  }
  return out;
}

/**
 * For POS Reports: opening amounts and closing counts of the shifts in a range.
 * No expected amounts or differences here — the count stays blind at the shop.
 */
export function countsInRange(shopId, { from = "", to = "", shiftId = "" } = {}) {
  const db = getDb();
  if (!hasCountTables(db)) return [];
  const where = ["shop_id = ?"];
  const args = [shopId];
  if (shiftId) { where.push("shift_id = ?"); args.push(shiftId); } else {
    if (from) { where.push("business_date >= ?"); args.push(from); }
    if (to) { where.push("business_date <= ?"); args.push(to); }
  }
  const shifts = db.prepare(`SELECT * FROM shop_business_shifts WHERE ${where.join(" AND ")} ORDER BY opened_at`).all(...args);
  const out = [];
  for (const s of shifts) {
    const open = getCount(shopId, s.shift_id, "OPEN", db);
    const close = getCount(shopId, s.shift_id, "CLOSE", db);
    if (!open && !close) continue;
    // A worked-out (not counted) locker follows transfers made after the closing count.
    const closeOut = close ? { ...close, lines: close.lines.map((l) => (l.key === "LOCKER" && l.note === LOCKER_AUTO_NOTE
      ? { ...l, cents: lockerBook(db, shopId, s.shift_id) } : l)) } : close;
    out.push({ shiftId: s.shift_id, businessDate: s.business_date, status: s.status, openedAt: s.opened_at, closedAt: s.closed_at || null, open, close: closeOut });
  }
  return out;
}
