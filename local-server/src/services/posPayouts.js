/**
 * Money paid out at the shop (Admin only).
 *
 * Quick payout: amount, paid from one or more accounts (drawer cash, petty cash,
 * operational bank accounts), what for, note, optional bill photo. The photo goes
 * to the office Documents inbox (pos_documents) and the office completes the
 * details (supplier, category, bill no.). Cash paid from the drawer leaves cash
 * in hand at once; petty cash is its own pot; bank parts reduce that account.
 * Nothing is deleted: Admin cancels with a reason (audited).
 */
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";
import { getShopSettings } from "./shopSettings.js";
import { createPosDocument } from "./posDocuments.js";
import { queueDayClose } from "./cloudDayClose.js";
import { afterLateEntry, lateEntryText, reviewShift } from "./countReview.js";

export const PAYOUT_KINDS = ["PURCHASE", "EXPENSE", "SALARY", "OTHER"];
/** Pay out types (Money → Pay out). '' = Quick payout. Each maps to a payout kind. */
export const PAY_TYPES = { SUPPLIER: "PURCHASE", SALARY: "SALARY", ADVANCE: "SALARY", BILL: "EXPENSE" };
const ACCOUNTS = ["CASH", "PETTY", "BANK"];

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

export function hasPayoutTables(db = getDb()) {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='pos_payouts'`).get());
  } catch {
    return false;
  }
}

function guardAdmin(auth) {
  if (auth?.role !== "admin" || !auth?.userId) fail(403, "Only Admin can record money paid out.", "ADMIN_ONLY");
}

function bankNames(db, shopId) {
  const map = new Map();
  for (const b of db.prepare(`SELECT account_id, display_name, bank_name, account_type, is_active FROM shop_bank_accounts WHERE shop_id = ?`).all(shopId)) {
    map.set(b.account_id, b);
  }
  return map;
}

function view(db, shopId, row, banks = bankNames(db, shopId)) {
  const parts = db.prepare(`SELECT line_no, account, bank_account_id, amount_cents FROM pos_payout_parts WHERE payout_id = ? ORDER BY line_no`)
    .all(row.payout_id)
    .map((p) => ({
      account: p.account,
      bankAccountId: p.bank_account_id || "",
      bankName: p.bank_account_id ? banks.get(p.bank_account_id)?.display_name || "Bank" : "",
      amountCents: Number(p.amount_cents),
    }));
  return {
    payoutId: row.payout_id,
    payoutNo: Number(row.payout_no),
    businessDate: row.business_date,
    shiftId: row.shift_id || "",
    kind: row.kind,
    totalCents: Number(row.total_cents),
    currencyCode: row.currency_code || "",
    note: row.note || "",
    docId: row.doc_id || "",
    source: row.source,
    detailsStatus: row.details_status,
    partyName: row.party_name || "",
    payType: row.pay_type || "",
    payTo: row.pay_party_id || row.pay_party_name
      ? { id: row.pay_party_id || "", code: row.pay_party_code || "", name: row.pay_party_name || "",
        // A supplier not on the office's list (name only): the office adds it to Parties.
        ...((row.pay_type === "SUPPLIER" || !row.pay_type) && !row.pay_party_id && row.pay_party_name ? { isNew: true } : {}) } : null,
    payMonth: row.pay_month || "",
    billId: row.bill_id || "",
    billNoGiven: row.bill_no_given || "",
    category: row.category || "",
    billNo: row.bill_no || "",
    status: row.status,
    cancelReason: row.cancel_reason || "",
    createdByName: row.created_by_name || "",
    createdAt: row.created_at,
    addedLaterAt: row.added_later_at || null,
    // Can be edited: active, its shift still open, not posted by the office yet.
    editable: row.status === "ACTIVE" && row.details_status !== "COMPLETE" && Boolean(row.shift_id)
      && Boolean(db.prepare(`SELECT 1 FROM shop_business_shifts WHERE shift_id = ? AND status = 'OPEN'`).get(row.shift_id)),
    parts,
  };
}

/** Admin: money paid now. input { submissionId, kind, totalCents, parts:[{account, bankAccountId, amountCents}], note, pages? } */
export function createQuickPayout(config, input, auth) {
  guardAdmin(auth);
  const db = getDb();
  if (!hasPayoutTables(db)) fail(503, "Update the POS database first (restart the POS).", "NO_TABLE");
  const shopId = config.testTenantId;
  const submissionId = String(input?.submissionId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(submissionId)) fail(400, "Missing submission id.", "SUBMISSION_REQUIRED");
  const pay = payDetails(db, shopId, input);
  const kind = pay.type ? PAY_TYPES[pay.type] : String(input?.kind || "").toUpperCase();
  if (!PAYOUT_KINDS.includes(kind)) fail(400, "Choose what it was for.", "BAD_KIND");
  const total = Number(input?.totalCents);
  if (!Number.isSafeInteger(total) || total <= 0) fail(400, "Enter the amount.", "BAD_AMOUNT");
  const banks = bankNames(db, shopId);
  const parts = checkParts(input, total, banks);
  const note = String(input?.note || "").trim().slice(0, 200);
  const billNoGiven = String(input?.billNo || "").trim().slice(0, 60);

  const existing = db.prepare(`SELECT * FROM pos_payouts WHERE shop_id = ? AND submission_id = ?`).get(shopId, submissionId);
  if (existing) return { payout: view(db, shopId, existing, banks), replayed: true };

  // Missing pay out of a shift the office asked about: goes into that (closed) shift, marked "added later".
  const forShiftId = String(input?.forShiftId || "").trim();
  const shift = forShiftId
    ? reviewShift(shopId, forShiftId, db).shift
    : db.prepare(`SELECT shift_id, business_date FROM shop_business_shifts WHERE shop_id = ? AND status = 'OPEN'`).get(shopId);
  if (!shift) fail(409, "Open a shift first: money paid out belongs to a shift.", "BUSINESS_SHIFT_CLOSED");
  if (pay.type === "BILL") {
    if (!pay.month) pay.month = shift.business_date.slice(0, 7);
    const paid = db.prepare(`SELECT payout_no FROM pos_payouts WHERE shop_id = ? AND bill_id = ? AND pay_month = ? AND status = 'ACTIVE'`)
      .get(shopId, pay.billId, pay.month);
    if (paid) fail(409, `This bill is already paid for ${pay.month} (payout #${paid.payout_no}).`, "BILL_ALREADY_PAID");
  }

  // Bill photo → office Documents inbox (sent with the next sync).
  let docId = null;
  const pages = Array.isArray(input?.pages) ? input.pages : [];
  if (!pay.type && kind === "PURCHASE" && !pages.length) fail(400, "Add the bill photo or PDF — a purchase needs its bill.", "BILL_REQUIRED");
  const payoutId = newId("po");
  const run = db.transaction(() => {
    const no = Number(db.prepare(`SELECT COALESCE(MAX(payout_no), 0) + 1 AS n FROM pos_payouts WHERE shop_id = ?`).get(shopId).n);
    if (pages.length) {
      const what = pay.type ? `${PAY_LABEL[pay.type]} #${no}${pay.name ? ` · ${pay.name}` : ""}` : `Quick payout #${no}`;
      docId = createPosDocument(config, { type: kind, note: `${what}${note ? ` · ${note}` : ""}`, pages }, auth).docId;
    }
    const ts = nowIso();
    db.prepare(`INSERT INTO pos_payouts (payout_id, shop_id, payout_no, business_date, shift_id, kind, total_cents, currency_code,
        note, doc_id, source, details_status, submission_id, created_by_user_id, created_by_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'POS', 'NEEDS_DETAILS', ?, ?, ?, ?, ?)`)
      .run(payoutId, shopId, no, shift.business_date, shift.shift_id, kind, total, getShopSettings(shopId).currencyCode,
        note, docId, submissionId, auth.userId, String(auth.fullName || auth.username || "").slice(0, 80), ts, ts);
    if (pay.type || pay.name || billNoGiven) {
      db.prepare(`UPDATE pos_payouts SET pay_type = ?, pay_party_id = ?, pay_party_code = ?, pay_party_name = ?, pay_month = ?, bill_id = ?, bill_no_given = ?
        WHERE payout_id = ?`).run(pay.type, pay.partyId, pay.code, pay.name, pay.month, pay.billId, billNoGiven, payoutId);
    }
    const ins = db.prepare(`INSERT INTO pos_payout_parts (payout_id, line_no, account, bank_account_id, amount_cents) VALUES (?, ?, ?, ?, ?)`);
    parts.forEach((p, i) => ins.run(payoutId, i + 1, p.account, p.bankAccountId, p.amount));
    if (forShiftId) db.prepare(`UPDATE pos_payouts SET added_later_at = ? WHERE payout_id = ?`).run(ts, payoutId);
    recordAudit({ actorRole: auth.role, actorUserId: auth.userId, action: forShiftId ? "payout.create_later" : "payout.create", entityType: "pos_payout", entityId: payoutId,
      detail: { shopId, payoutNo: no, kind, totalCents: total, parts, docId, ...(forShiftId ? { shiftId: shift.shift_id, businessDate: shift.business_date } : {}),
        ...(pay.type ? { payType: pay.type, payTo: pay.name, month: pay.month, billId: pay.billId } : {}) } });
  });
  run.immediate();
  const out = view(db, shopId, db.prepare(`SELECT * FROM pos_payouts WHERE payout_id = ?`).get(payoutId), banks);
  if (forShiftId) {
    const what = `${pay.type ? PAY_LABEL[pay.type] : "Quick payout"} #${out.payoutNo}${pay.name ? ` · ${pay.name}` : ""}`;
    const from = out.parts.map((x) => x.account === "BANK" ? x.bankName || "Bank" : x.account === "PETTY" ? "Petty cash" : "Drawer cash").join(" + ");
    void afterLateEntry(config, shift.shift_id, lateEntryText(shopId, what, total, from, note, auth, shift.business_date), auth);
  }
  return { payout: out, replayed: false };
}

/** Paid from: 1–6 accounts (drawer, petty, active operational banks), each once, adding up to the amount. */
function checkParts(input, total, banks) {
  const raw = Array.isArray(input?.parts) ? input.parts : [];
  if (!raw.length || raw.length > 6) fail(400, "Choose where the money was paid from.", "PARTS_REQUIRED");
  const parts = raw.map((p) => {
    const account = String(p?.account || "").toUpperCase();
    const amount = Number(p?.amountCents);
    if (!ACCOUNTS.includes(account)) fail(400, "Choose the account.", "BAD_ACCOUNT");
    if (!Number.isSafeInteger(amount) || amount <= 0) fail(400, "Each account needs an amount.", "BAD_PART");
    let bankAccountId = null;
    if (account === "BANK") {
      bankAccountId = String(p?.bankAccountId || "");
      const b = banks.get(bankAccountId);
      if (!b || b.account_type !== "OPERATIONAL" || Number(b.is_active) !== 1) fail(400, "Choose an active bank account.", "BAD_BANK");
    }
    return { account, bankAccountId, amount };
  });
  const keys = parts.map((p) => `${p.account}:${p.bankAccountId || ""}`);
  if (new Set(keys).size !== keys.length) fail(400, "The same account is chosen twice.", "DUPLICATE_ACCOUNT");
  if (parts.reduce((n, p) => n + p.amount, 0) !== total) fail(400, "The accounts must add up to the amount.", "PARTS_MISMATCH");
  return parts;
}

/**
 * Admin: change a payout while its shift is still open (the day has not gone to the office yet).
 * What for, amount and accounts, note, bill no., salary month, and a bill photo if it has none.
 * Who it was paid to stays (cancel and pay again to change that). Audited with before / after.
 */
export function editPayout(config, payoutId, input, auth) {
  guardAdmin(auth);
  const db = getDb();
  const shopId = config.testTenantId;
  const row = db.prepare(`SELECT * FROM pos_payouts WHERE shop_id = ? AND payout_id = ?`).get(shopId, payoutId);
  if (!row) fail(404, "Payout not found.", "NOT_FOUND");
  if (row.status !== "ACTIVE") fail(409, "This payout was cancelled.", "CANCELLED");
  const open = row.shift_id && db.prepare(`SELECT 1 FROM shop_business_shifts WHERE shift_id = ? AND status = 'OPEN'`).get(row.shift_id);
  if (!open) fail(409, "This shift is closed and the day went to the office. Cancel the payout and enter it again.", "SHIFT_CLOSED");
  if (row.details_status === "COMPLETE") fail(409, "The office has already posted this payout. Cancel it and enter it again.", "POSTED");
  const banks = bankNames(db, shopId);
  const before = view(db, shopId, row, banks);
  const payType = row.pay_type || "";
  const kind = payType ? row.kind : String(input?.kind || row.kind).toUpperCase();
  if (!PAYOUT_KINDS.includes(kind)) fail(400, "Choose what it was for.", "BAD_KIND");
  const total = Number(input?.totalCents);
  if (!Number.isSafeInteger(total) || total <= 0) fail(400, "Enter the amount.", "BAD_AMOUNT");
  const parts = checkParts(input, total, banks);
  const note = String(input?.note ?? row.note ?? "").trim().slice(0, 200);
  const billNoGiven = String(input?.billNo ?? row.bill_no_given ?? "").trim().slice(0, 60);
  let month = row.pay_month || "";
  if (payType === "SALARY" || (!payType && kind === "SALARY")) {
    month = String(input?.payMonth || month);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail(400, "Choose the salary month.", "BAD_MONTH");
  }
  const pages = Array.isArray(input?.pages) ? input.pages : [];
  if (pages.length && row.doc_id) fail(409, "A bill photo was already sent with this payout.", "HAS_PHOTO");
  if (!payType && kind !== row.kind) {
    // Changing what it was for: Purchase needs a supplier and the bill; Salary needs staff (choose them when paying).
    if (kind === "PURCHASE" && !(row.pay_party_name && (row.doc_id || pages.length))) {
      fail(409, "A purchase needs its supplier and bill photo. Cancel this payout and enter it again as a purchase.", "NEEDS_PARTY");
    }
    if (kind === "SALARY" && !row.pay_party_id) fail(409, "Salary needs the staff member. Cancel this payout and enter it again.", "NEEDS_PARTY");
  }
  const ts = nowIso();
  db.transaction(() => {
    let docId = row.doc_id;
    if (pages.length) {
      const what = payType ? `${PAY_LABEL[payType]} #${row.payout_no}${row.pay_party_name ? ` · ${row.pay_party_name}` : ""}` : `Quick payout #${row.payout_no}`;
      docId = createPosDocument(config, { type: kind, note: `${what}${note ? ` · ${note}` : ""}`, pages }, auth).docId;
    }
    db.prepare(`UPDATE pos_payouts SET kind = ?, total_cents = ?, note = ?, doc_id = ?, updated_at = ? WHERE payout_id = ?`)
      .run(kind, total, note, docId, ts, payoutId);
    if (hasPayColumns(db)) db.prepare(`UPDATE pos_payouts SET bill_no_given = ?, pay_month = ? WHERE payout_id = ?`).run(billNoGiven, month, payoutId);
    db.prepare(`DELETE FROM pos_payout_parts WHERE payout_id = ?`).run(payoutId);
    const ins = db.prepare(`INSERT INTO pos_payout_parts (payout_id, line_no, account, bank_account_id, amount_cents) VALUES (?, ?, ?, ?, ?)`);
    parts.forEach((p, i) => ins.run(payoutId, i + 1, p.account, p.bankAccountId, p.amount));
    const after = view(db, shopId, db.prepare(`SELECT * FROM pos_payouts WHERE payout_id = ?`).get(payoutId), banks);
    const brief = (v) => ({ kind: v.kind, totalCents: v.totalCents, note: v.note, billNo: v.billNoGiven, month: v.payMonth, docId: v.docId,
      parts: v.parts.map((x) => [x.account, x.bankAccountId, x.amountCents]) });
    recordAudit({ actorRole: auth.role, actorUserId: auth.userId, action: "payout.edit", entityType: "pos_payout", entityId: payoutId,
      detail: { shopId, payoutNo: row.payout_no, before: brief(before), after: brief(after) } });
  }).immediate();
  return { payout: view(db, shopId, db.prepare(`SELECT * FROM pos_payouts WHERE payout_id = ?`).get(payoutId), banks) };
}

const PAY_LABEL = { SUPPLIER: "Supplier payment", SALARY: "Salary", ADVANCE: "Staff advance", BILL: "Bill" };

function hasPayColumns(db) {
  return db.prepare(`PRAGMA table_info(pos_payouts)`).all().some((c) => c.name === "pay_type");
}

/**
 * Who / what a Pay out is for. Suppliers and staff come from the office's list (office_dues);
 * a fixed bill from fixed_bills. Returns { type, partyId, code, name, month, billId } ('' = Quick payout).
 */
function payDetails(db, shopId, input) {
  const type = String(input?.payType || "").toUpperCase();
  const none = { type: "", partyId: "", code: "", name: "", month: "", billId: "" };
  if (!type) return quickParty(db, shopId, input);
  if (!PAY_TYPES[type]) fail(400, "Unknown payment type.", "BAD_PAY_TYPE");
  if (!hasPayColumns(db)) fail(503, "Update the POS database first (restart the POS).", "NO_TABLE");
  const month = String(input?.payMonth || "");
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail(400, "Choose the month.", "BAD_MONTH");
  if (type === "BILL") {
    const bill = db.prepare(`SELECT * FROM fixed_bills WHERE shop_id = ? AND bill_id = ? AND is_active = 1`).get(shopId, String(input?.billId || ""));
    if (!bill) fail(404, "Fixed bill not found.", "BILL_NOT_FOUND");
    return { type, partyId: bill.party_id || "", code: "", name: bill.name, month, billId: bill.bill_id };
  }
  const kind = type === "SUPPLIER" ? "SUPPLIER" : "STAFF";
  const partyId = String(input?.partyId || "");
  // Supplier not on the office's list yet: name only (no phone / address). Same name on the list → use that one.
  const newName = String(input?.newSupplierName || "").trim().replace(/\s+/g, " ").slice(0, 120);
  if (type === "SUPPLIER" && !partyId && newName) {
    if (newName.length < 2) fail(400, "Enter the supplier's name.", "NAME_REQUIRED");
    const same = db.prepare(`SELECT name FROM office_dues WHERE shop_id = ? AND kind = 'SUPPLIER' AND lower(name) = lower(?)`).get(shopId, newName);
    if (same) fail(409, `${same.name} is already on the list — choose it there.`, "SUPPLIER_ON_LIST");
    return { type, partyId: "", code: "", name: newName, month: "", billId: "" };
  }
  const p = partyId && db.prepare(`SELECT * FROM office_dues WHERE shop_id = ? AND kind = ? AND party_id = ?`).get(shopId, kind, partyId);
  if (!p) fail(400, type === "SUPPLIER" ? "Choose the supplier." : "Choose the staff member.", "PARTY_REQUIRED");
  if (type === "SALARY" && !month) fail(400, "Choose the salary month.", "MONTH_REQUIRED");
  return { type, partyId: p.party_id, code: p.code || "", name: p.name, month: type === "SALARY" ? month : "", billId: "" };
}

/**
 * Quick payout: who it was paid to.
 *   Purchase → a supplier (office list or a new name) is required (the bill photo too: see createQuickPayout).
 *   Salary   → a staff member from the office list and the month are required.
 *   Expense / Other → optional (supplier from the list or a new name).
 * Older POS screens send no party: Purchase / Salary are refused with a clear message.
 */
function quickParty(db, shopId, input) {
  const kind = String(input?.kind || "").toUpperCase();
  const none = { type: "", partyId: "", code: "", name: "", month: "", billId: "" };
  const partyId = String(input?.partyId || "");
  const newName = String(input?.newSupplierName || "").trim().replace(/\s+/g, " ").slice(0, 120);
  const listed = (k) => partyId && hasDuesTable(db)
    ? db.prepare(`SELECT * FROM office_dues WHERE shop_id = ? AND kind = ? AND party_id = ?`).get(shopId, k, partyId) : null;
  if (kind === "SALARY") {
    const p = listed("STAFF");
    if (!p) fail(400, "Choose the staff member.", "PARTY_REQUIRED");
    const month = String(input?.payMonth || "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail(400, "Choose the salary month.", "MONTH_REQUIRED");
    return { ...none, partyId: p.party_id, code: p.code || "", name: p.name, month };
  }
  if (partyId) {
    const p = listed("SUPPLIER");
    if (!p) fail(400, "Choose the supplier from the list.", "PARTY_REQUIRED");
    return { ...none, partyId: p.party_id, code: p.code || "", name: p.name };
  }
  if (newName) {
    if (newName.length < 2) fail(400, "Enter the supplier's name.", "NAME_REQUIRED");
    const same = hasDuesTable(db)
      ? db.prepare(`SELECT name FROM office_dues WHERE shop_id = ? AND kind = 'SUPPLIER' AND lower(name) = lower(?)`).get(shopId, newName) : null;
    if (same) fail(409, `${same.name} is already on the list — choose it there.`, "SUPPLIER_ON_LIST");
    return { ...none, name: newName };
  }
  if (kind === "PURCHASE") fail(400, "Choose the supplier (or add a new one).", "PARTY_REQUIRED");
  return none;
}

function hasDuesTable(db) {
  return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'office_dues'`).get());
}

/** Admin: cancel a payout (kept, marked cancelled, audited). */
export function cancelPayout(config, payoutId, input, auth) {
  guardAdmin(auth);
  const db = getDb();
  const shopId = config.testTenantId;
  const reason = String(input?.reason || "").trim().slice(0, 200);
  if (reason.length < 3) fail(400, "Write the reason for cancelling.", "REASON_REQUIRED");
  const row = db.prepare(`SELECT * FROM pos_payouts WHERE shop_id = ? AND payout_id = ?`).get(shopId, payoutId);
  if (!row) fail(404, "Payout not found.", "NOT_FOUND");
  if (row.status === "CANCELLED") return { payout: view(db, shopId, row), alreadyCancelled: true };
  const ts = nowIso();
  db.prepare(`UPDATE pos_payouts SET status = 'CANCELLED', cancel_reason = ?, cancelled_by_user_id = ?, cancelled_at = ?, updated_at = ?
    WHERE payout_id = ?`).run(reason, auth.userId, ts, ts, payoutId);
  // That day was already sent to Analytics (shift closed): send it again with the cancellation.
  const shiftClosed = row.shift_id && db.prepare(`SELECT 1 FROM shop_business_shifts WHERE shift_id = ? AND status != 'OPEN'`).get(row.shift_id);
  if (shiftClosed) queueDayClose(shopId, row.business_date);
  recordAudit({ actorRole: auth.role, actorUserId: auth.userId, action: "payout.cancel", entityType: "pos_payout", entityId: payoutId,
    detail: { shopId, payoutNo: row.payout_no, totalCents: row.total_cents, reason } });
  return { payout: view(db, shopId, db.prepare(`SELECT * FROM pos_payouts WHERE payout_id = ?`).get(payoutId)) };
}

/** Payouts in a business-date range (or one shift). */
export function listPayouts(shopId, { from, to, shiftId = "", includeCancelled = true } = {}) {
  const db = getDb();
  if (!hasPayoutTables(db)) return [];
  const banks = bankNames(db, shopId);
  const where = [`shop_id = ?`];
  const args = [shopId];
  if (from) { where.push(`business_date >= ?`); args.push(from); }
  if (to) { where.push(`business_date <= ?`); args.push(to); }
  if (shiftId) { where.push(`shift_id = ?`); args.push(shiftId); }
  if (!includeCancelled) where.push(`status = 'ACTIVE'`);
  return db.prepare(`SELECT * FROM pos_payouts WHERE ${where.join(" AND ")} ORDER BY business_date DESC, payout_no DESC LIMIT 500`)
    .all(...args).map((r) => view(db, shopId, r, banks));
}

/** Totals of ACTIVE payouts for reports: drawer cash, petty cash, per bank, per kind. */
export function payoutTotals(shopId, range) {
  const list = listPayouts(shopId, { ...range, includeCancelled: true });
  const out = { count: 0, totalCents: 0, cashCents: 0, pettyCents: 0, bankCents: 0, byBank: {}, byKind: {}, needsDetails: 0, list };
  for (const p of list) {
    if (p.status !== "ACTIVE") continue;
    out.count += 1;
    out.totalCents += p.totalCents;
    out.byKind[p.kind] = (out.byKind[p.kind] || 0) + p.totalCents;
    if (p.detailsStatus === "NEEDS_DETAILS") out.needsDetails += 1;
    for (const part of p.parts) {
      if (part.account === "CASH") out.cashCents += part.amountCents;
      else if (part.account === "PETTY") out.pettyCents += part.amountCents;
      else {
        out.bankCents += part.amountCents;
        out.byBank[part.bankAccountId] = (out.byBank[part.bankAccountId] || 0) + part.amountCents;
      }
    }
  }
  return out;
}
