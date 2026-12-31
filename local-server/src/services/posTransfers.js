/**
 * Transfers between the shop's own accounts (Admin only): drawer cash, locker,
 * petty cash and bank accounts (operational and reserve). Any account to any other.
 * GTCT Analytics Internal Transfers has Drawer↔Bank, Bank↔Bank, Drawer↔Petty,
 * Bank↔Petty, Drawer↔Locker; Locker↔Bank and Locker↔Petty go to the office as two
 * steps through the drawer (legs), posted together. The office posts them when it
 * sends the checked day back ("Day checked — send to shop").
 */
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";
import { getShopSettings } from "./shopSettings.js";
import { createPosDocument } from "./posDocuments.js";
import { afterLateEntry, lateEntryText, reviewShift } from "./countReview.js";

const ACCOUNTS = ["DRAWER", "LOCKER", "PETTY", "BANK"];
// Allowed pairs → GTCT Analytics Internal Transfers type.
const TYPE = {
  "DRAWER>BANK": "CASH_TO_BANK",
  "BANK>DRAWER": "BANK_TO_CASH",
  "BANK>BANK": "BANK_TO_BANK",
  "DRAWER>PETTY": "CASH_TO_PETTI",
  "PETTY>DRAWER": "PETTI_TO_CASH",
  "BANK>PETTY": "BANK_TO_PETTI",
  "PETTY>BANK": "PETTI_TO_BANK",
  "DRAWER>LOCKER": "CASH_TO_LOCKER",
  "LOCKER>DRAWER": "LOCKER_TO_CASH",
};
// Moves Analytics has no type for: two steps through the drawer (drawer in and out by the same amount).
const VIA_DRAWER = {
  "LOCKER>BANK": ["LOCKER_TO_CASH", "CASH_TO_BANK"],
  "BANK>LOCKER": ["BANK_TO_CASH", "CASH_TO_LOCKER"],
  "LOCKER>PETTY": ["LOCKER_TO_CASH", "CASH_TO_PETTI"],
  "PETTY>LOCKER": ["PETTI_TO_CASH", "CASH_TO_LOCKER"],
};
const NAME = { DRAWER: "CASH", LOCKER: "LOCKER", PETTY: "PETTI", BANK: "BANK" };
export const transferType = (from, to) => TYPE[`${from}>${to}`] || (VIA_DRAWER[`${from}>${to}`] ? `${NAME[from]}_TO_${NAME[to]}` : null);
export const transferLegs = (from, to) => VIA_DRAWER[`${from}>${to}`] || null;

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

export function hasTransferTable(db = getDb()) {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pos_transfers'`).get());
  } catch {
    return false;
  }
}

function banks(db, shopId) {
  try {
    return new Map(db.prepare(`SELECT account_id, display_name, account_type, is_active FROM shop_bank_accounts WHERE shop_id = ?`)
      .all(shopId).map((b) => [b.account_id, b]));
  } catch {
    return new Map();
  }
}

const ACCOUNT_LABEL = { DRAWER: "Drawer cash", LOCKER: "Locker", PETTY: "Petty cash" };
function view(row, bankMap) {
  const side = (account, bankId) => ({
    account, bankAccountId: bankId || "",
    label: account === "BANK" ? bankMap.get(bankId)?.display_name || "Bank" : ACCOUNT_LABEL[account],
  });
  return {
    transferId: row.transfer_id, transferNo: row.transfer_no, businessDate: row.business_date, shiftId: row.shift_id,
    from: side(row.from_account, row.from_bank_id), to: side(row.to_account, row.to_bank_id),
    type: transferType(row.from_account, row.to_account), amountCents: row.amount_cents, note: row.note || "",
    ...(transferLegs(row.from_account, row.to_account) ? { legs: transferLegs(row.from_account, row.to_account) } : {}),
    docId: row.doc_id || "", status: row.status, cancelReason: row.cancel_reason || "", officePosted: Number(row.office_posted) === 1,
    createdByName: row.created_by_name || "", createdAt: row.created_at, addedLaterAt: row.added_later_at || null,
  };
}

export function createTransfer(config, input, auth) {
  if (auth?.role !== "admin" || !auth.userId) fail(403, "Only Admin can move money between accounts.", "ADMIN_ONLY");
  const db = getDb();
  if (!hasTransferTable(db)) fail(503, "Update the POS database first (restart the POS).", "NO_TABLE");
  const shopId = config.testTenantId;
  const submissionId = String(input?.submissionId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(submissionId)) fail(400, "Missing submission id.", "SUBMISSION_REQUIRED");
  const from = String(input?.from?.account || "").toUpperCase();
  const to = String(input?.to?.account || "").toUpperCase();
  if (!ACCOUNTS.includes(from) || !ACCOUNTS.includes(to)) fail(400, "Choose where the money comes from and goes to.", "BAD_ACCOUNT");
  const bankMap = banks(db, shopId);
  const bankId = (side, account) => {
    if (account !== "BANK") return null;
    const id = String(side?.bankAccountId || "");
    const b = bankMap.get(id);
    if (!b || Number(b.is_active) !== 1) fail(400, "Choose an active bank account.", "BAD_BANK");
    return id;
  };
  const fromBank = bankId(input.from, from);
  const toBank = bankId(input.to, to);
  if (from === to && (from !== "BANK" || fromBank === toBank)) fail(400, "From and To must be different.", "SAME_ACCOUNT");
  if (!transferType(from, to)) fail(400, "This move is not possible.", "NOT_ALLOWED");
  const amount = Number(input?.amountCents);
  if (!Number.isSafeInteger(amount) || amount <= 0) fail(400, "Enter the amount.", "BAD_AMOUNT");
  const note = String(input?.note || "").trim().slice(0, 200);

  const existing = db.prepare(`SELECT * FROM pos_transfers WHERE shop_id = ? AND submission_id = ?`).get(shopId, submissionId);
  if (existing) return { transfer: view(existing, bankMap), replayed: true };
  // Missing transfer of a shift the office asked about: goes into that (closed) shift, marked "added later".
  const forShiftId = String(input?.forShiftId || "").trim();
  const shift = forShiftId
    ? reviewShift(shopId, forShiftId, db).shift
    : db.prepare(`SELECT shift_id, business_date FROM shop_business_shifts WHERE shop_id = ? AND status = 'OPEN'`).get(shopId);
  if (!shift) fail(409, "Open a shift first.", "BUSINESS_SHIFT_CLOSED");

  const pages = Array.isArray(input?.pages) ? input.pages : [];
  const id = newId("tr");
  const run = db.transaction(() => {
    const no = Number(db.prepare(`SELECT COALESCE(MAX(transfer_no), 0) + 1 AS n FROM pos_transfers WHERE shop_id = ?`).get(shopId).n);
    let docId = null;
    if (pages.length) {
      const label = `${view({ from_account: from, from_bank_id: fromBank, to_account: to, to_bank_id: toBank }, bankMap).from.label} → ${view({ from_account: from, from_bank_id: fromBank, to_account: to, to_bank_id: toBank }, bankMap).to.label}`;
      docId = createPosDocument(config, { type: "BANK", note: `Transfer #${no} · ${label}${note ? ` · ${note}` : ""}`, pages }, auth).docId;
    }
    const ts = nowIso();
    db.prepare(`INSERT INTO pos_transfers (transfer_id, shop_id, transfer_no, business_date, shift_id, from_account, from_bank_id, to_account, to_bank_id,
        amount_cents, currency_code, note, doc_id, submission_id, created_by_user_id, created_by_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, shopId, no, shift.business_date, shift.shift_id, from, fromBank, to, toBank, amount, getShopSettings(shopId).currencyCode,
        note, docId, submissionId, auth.userId, String(auth.fullName || auth.username || "").slice(0, 80), ts, ts);
    if (forShiftId) db.prepare(`UPDATE pos_transfers SET added_later_at = ? WHERE transfer_id = ?`).run(ts, id);
    recordAudit({ actorRole: auth.role, actorUserId: auth.userId, action: forShiftId ? "transfer.create_later" : "transfer.create", entityType: "pos_transfer", entityId: id,
      detail: { shopId, transferNo: no, from, fromBank, to, toBank, amountCents: amount, docId, ...(forShiftId ? { shiftId: shift.shift_id, businessDate: shift.business_date } : {}) } });
  });
  run.immediate();
  const out = view(db.prepare(`SELECT * FROM pos_transfers WHERE transfer_id = ?`).get(id), bankMap);
  if (forShiftId) {
    void afterLateEntry(config, shift.shift_id,
      lateEntryText(shopId, `Transfer #${out.transferNo} · ${out.from.label} → ${out.to.label}`, amount, "", note, auth, shift.business_date), auth);
  }
  return { transfer: out, replayed: false };
}

/**
 * Change for a bill paid with too much (inside the payment's own database transaction, cashier allowed):
 * DRAWER → BANK when the extra came by bank and was given back in cash, BANK → DRAWER the other way.
 */
export function insertChangeTransfer(db, { shopId, shift, from, to, bankId, amountCents, note, orderId, allocationId, auth }) {
  if (!hasTransferTable(db)) fail(503, "Update the POS database first (restart the POS).", "NO_TABLE");
  if (!shift) fail(409, "Open a shift first: change given belongs to a shift.", "BUSINESS_SHIFT_CLOSED");
  if (!transferType(from, to)) fail(400, "This move is not possible.", "NOT_ALLOWED");
  const id = newId("tr");
  const no = Number(db.prepare(`SELECT COALESCE(MAX(transfer_no), 0) + 1 AS n FROM pos_transfers WHERE shop_id = ?`).get(shopId).n);
  const ts = nowIso();
  db.prepare(`INSERT INTO pos_transfers (transfer_id, shop_id, transfer_no, business_date, shift_id, from_account, from_bank_id, to_account, to_bank_id,
      amount_cents, currency_code, note, doc_id, submission_id, created_by_user_id, created_by_name, created_at, updated_at, order_id, allocation_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)`)
    .run(id, shopId, no, shift.business_date, shift.shift_id, from, from === "BANK" ? bankId : null, to, to === "BANK" ? bankId : null,
      amountCents, getShopSettings(shopId).currencyCode, String(note || "").slice(0, 200), auth.userId,
      String(auth.fullName || auth.username || "").slice(0, 80), ts, ts, orderId, allocationId);
  recordAudit({ actorRole: auth.role, actorUserId: auth.userId, action: "transfer.change_for_bill", entityType: "pos_transfer", entityId: id,
    detail: { shopId, transferNo: no, from, to, bankId, amountCents, orderId, allocationId } });
  return { transferId: id, transferNo: no };
}

export function cancelTransfer(config, transferId, input, auth) {
  if (auth?.role !== "admin" || !auth.userId) fail(403, "Only Admin can cancel a transfer.", "ADMIN_ONLY");
  const db = getDb();
  const shopId = config.testTenantId;
  const row = db.prepare(`SELECT * FROM pos_transfers WHERE shop_id = ? AND transfer_id = ?`).get(shopId, transferId);
  if (!row) fail(404, "Transfer not found.", "NOT_FOUND");
  if (row.status === "CANCELLED") return { transfer: view(row, banks(db, shopId)) };
  const reason = String(input?.reason || "").trim();
  if (reason.length < 3) fail(400, "Write why it is cancelled.", "REASON_REQUIRED");
  db.prepare(`UPDATE pos_transfers SET status = 'CANCELLED', cancel_reason = ?, cancelled_by_user_id = ?, cancelled_at = ?, updated_at = ? WHERE transfer_id = ?`)
    .run(reason.slice(0, 200), auth.userId, nowIso(), nowIso(), transferId);
  recordAudit({ actorRole: auth.role, actorUserId: auth.userId, action: "transfer.cancel", entityType: "pos_transfer", entityId: transferId, detail: { shopId, reason } });
  // A closed day goes to Analytics again with the change.
  const closed = db.prepare(`SELECT status FROM shop_business_shifts WHERE shift_id = ?`).get(row.shift_id);
  if (closed && closed.status !== "OPEN") void import("./cloudDayClose.js").then((m) => m.queueDayClose(shopId, row.business_date)).catch(() => {});
  return { transfer: view(db.prepare(`SELECT * FROM pos_transfers WHERE transfer_id = ?`).get(transferId), banks(db, shopId)) };
}

export function listTransfers(shopId, { from = "", to = "", shiftId = "", includeCancelled = true } = {}) {
  const db = getDb();
  if (!hasTransferTable(db)) return [];
  const where = ["shop_id = ?"];
  const args = [shopId];
  if (shiftId) { where.push("shift_id = ?"); args.push(shiftId); } else {
    if (from) { where.push("business_date >= ?"); args.push(from); }
    if (to) { where.push("business_date <= ?"); args.push(to); }
  }
  if (!includeCancelled) where.push("status = 'ACTIVE'");
  const bankMap = banks(db, shopId);
  return db.prepare(`SELECT * FROM pos_transfers WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT 500`).all(...args).map((r) => view(r, bankMap));
}

/** Signed movement per account in a range (active transfers). byBank: account id → net cents. */
export function transferTotals(shopId, range = {}) {
  const list = listTransfers(shopId, { ...range, includeCancelled: true });
  const out = { drawerCents: 0, lockerCents: 0, pettyCents: 0, byBank: {}, list };
  const add = (side, cents) => {
    if (side.account === "DRAWER") out.drawerCents += cents;
    else if (side.account === "LOCKER") out.lockerCents += cents;
    else if (side.account === "PETTY") out.pettyCents += cents;
    else out.byBank[side.bankAccountId] = (out.byBank[side.bankAccountId] || 0) + cents;
  };
  for (const t of list) {
    if (t.status !== "ACTIVE") continue;
    add(t.from, -t.amountCents);
    add(t.to, t.amountCents);
  }
  return out;
}

/** Office posted these (posRef "TR:<id>") — from the office check. */
export function markTransfersPosted(db, shopId, dates, postedIds) {
  if (!hasTransferTable(db)) return;
  const set = new Set(postedIds);
  for (const d of dates) {
    for (const r of db.prepare(`SELECT transfer_id, office_posted FROM pos_transfers WHERE shop_id = ? AND business_date = ?`).all(shopId, d)) {
      const want = set.has(r.transfer_id) ? 1 : 0;
      if (Number(r.office_posted) !== want) db.prepare(`UPDATE pos_transfers SET office_posted = ?, updated_at = ? WHERE transfer_id = ?`).run(want, nowIso(), r.transfer_id);
    }
  }
}
