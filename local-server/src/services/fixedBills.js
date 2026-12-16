/**
 * Fixed bills (Admin): rent, electricity, internet… set up once on the POS and paid
 * once a month from Money → Pay out. Kept on this POS only (no cloud cost); each
 * payment is a payout (pay_type BILL, bill_id, pay_month) that the office posts as an expense.
 * Status for the month: PAID, OVERDUE, DUE_SOON (within 3 days) or NOT_DUE.
 */
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";

export const BILL_CATEGORIES = ["RENT", "UTILITY BILL", "MAINTENANCE", "WAGE", "OTHER"];
const ACCOUNTS = ["CASH", "PETTY", "BANK"];
const SOON_DAYS = 3;

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

export function hasBillTable(db = getDb()) {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fixed_bills'`).get());
  } catch {
    return false;
  }
}

function guardAdmin(auth) {
  if (auth?.role !== "admin" || !auth?.userId) fail(403, "Only Admin can manage fixed bills.", "ADMIN_ONLY");
}

/** Today's business date: the open shift's, else the local date. */
export function payDay(shopId, db = getDb()) {
  try {
    const open = db.prepare(`SELECT business_date FROM shop_business_shifts WHERE shop_id = ? AND status = 'OPEN'
        ORDER BY opened_at DESC LIMIT 1`).get(shopId);
    if (open?.business_date) return open.business_date;
  } catch { /* no shifts table */ }
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Due date of a bill in a month (day 31 → last day of a short month). */
export function dueDateIn(month, day) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

function bankLabel(db, shopId, id) {
  if (!id) return "";
  const b = db.prepare(`SELECT display_name, bank_name FROM shop_bank_accounts WHERE shop_id = ? AND account_id = ?`).get(shopId, id);
  return b ? b.display_name || b.bank_name || "Bank" : "Bank";
}

/** Active bills with this month's status (today = business date). */
export function listBills(shopId, today = payDay(shopId)) {
  const db = getDb();
  if (!hasBillTable(db)) return [];
  const month = today.slice(0, 7);
  const paidStmt = db.prepare(`SELECT payout_id, payout_no, total_cents, business_date FROM pos_payouts
      WHERE shop_id = ? AND bill_id = ? AND pay_month = ? AND status = 'ACTIVE' ORDER BY payout_no LIMIT 1`);
  return db.prepare(`SELECT * FROM fixed_bills WHERE shop_id = ? AND is_active = 1 ORDER BY day_of_month, name COLLATE NOCASE`).all(shopId)
    .map((b) => {
      const due = dueDateIn(month, Number(b.day_of_month));
      const paid = paidStmt.get(shopId, b.bill_id, month);
      const left = daysBetween(today, due);
      const status = paid ? "PAID" : left < 0 ? "OVERDUE" : left <= SOON_DAYS ? "DUE_SOON" : "NOT_DUE";
      return {
        billId: b.bill_id, name: b.name, dayOfMonth: Number(b.day_of_month), amountCents: Number(b.amount_cents),
        account: b.account, bankAccountId: b.bank_account_id || "", bankName: bankLabel(db, shopId, b.bank_account_id),
        category: b.category, partyId: b.party_id || "", partyName: b.party_name || "",
        month, dueDate: due, daysLeft: left, status,
        paid: paid ? { payoutId: paid.payout_id, payoutNo: Number(paid.payout_no), cents: Number(paid.total_cents), date: paid.business_date } : null,
      };
    });
}

/** Bills to remind the Admin about: overdue or due within 3 days, not paid this month. */
export function billsDue(shopId) {
  return listBills(shopId).filter((b) => b.status === "OVERDUE" || b.status === "DUE_SOON");
}

/** Admin: add or change a fixed bill. */
export function saveBill(config, input, auth) {
  guardAdmin(auth);
  const db = getDb();
  if (!hasBillTable(db)) fail(503, "Update the POS database first (restart the POS).", "NO_TABLE");
  const shopId = config.testTenantId;
  const name = String(input?.name || "").trim().slice(0, 60);
  if (name.length < 2) fail(400, "Enter the bill name (for example Rent).", "NAME_REQUIRED");
  const day = Number(input?.dayOfMonth);
  if (!Number.isInteger(day) || day < 1 || day > 31) fail(400, "Choose the day of the month it is due (1–31).", "BAD_DAY");
  const amount = Number(input?.amountCents);
  if (!Number.isSafeInteger(amount) || amount <= 0) fail(400, "Enter the usual amount.", "BAD_AMOUNT");
  const account = String(input?.account || "").toUpperCase();
  if (!ACCOUNTS.includes(account)) fail(400, "Choose where it is usually paid from.", "BAD_ACCOUNT");
  let bankAccountId = null;
  if (account === "BANK") {
    bankAccountId = String(input?.bankAccountId || "");
    const b = db.prepare(`SELECT account_type, is_active FROM shop_bank_accounts WHERE shop_id = ? AND account_id = ?`).get(shopId, bankAccountId);
    if (!b || b.account_type !== "OPERATIONAL" || Number(b.is_active) !== 1) fail(400, "Choose an active bank account.", "BAD_BANK");
  }
  const category = BILL_CATEGORIES.includes(String(input?.category || "").toUpperCase()) ? String(input.category).toUpperCase() : "OTHER";
  // Optional: who it is paid to (a supplier from the office's list), so the office posts it to that party.
  let partyId = String(input?.partyId || "");
  let partyName = "";
  if (partyId) {
    const p = db.prepare(`SELECT name FROM office_dues WHERE shop_id = ? AND party_id = ?`).get(shopId, partyId);
    if (!p) fail(400, "Choose who it is paid to from the list.", "BAD_PARTY");
    partyName = p.name;
  } else partyId = "";
  const ts = nowIso();
  const id = String(input?.billId || "");
  if (id) {
    const row = db.prepare(`SELECT bill_id FROM fixed_bills WHERE shop_id = ? AND bill_id = ? AND is_active = 1`).get(shopId, id);
    if (!row) fail(404, "Fixed bill not found.", "NOT_FOUND");
    db.prepare(`UPDATE fixed_bills SET name = ?, day_of_month = ?, amount_cents = ?, account = ?, bank_account_id = ?, category = ?,
        party_id = ?, party_name = ?, updated_at = ? WHERE bill_id = ?`)
      .run(name, day, amount, account, bankAccountId, category, partyId, partyName, ts, id);
  } else {
    const dup = db.prepare(`SELECT 1 FROM fixed_bills WHERE shop_id = ? AND is_active = 1 AND lower(name) = lower(?)`).get(shopId, name);
    if (dup) fail(409, "A fixed bill with this name already exists.", "DUPLICATE");
    db.prepare(`INSERT INTO fixed_bills (bill_id, shop_id, name, day_of_month, amount_cents, account, bank_account_id, category,
        party_id, party_name, is_active, created_by_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`)
      .run(newId("fb"), shopId, name, day, amount, account, bankAccountId, category, partyId, partyName, auth.userId, ts, ts);
  }
  recordAudit({ actorRole: auth.role, actorUserId: auth.userId, action: id ? "fixed_bill.update" : "fixed_bill.create",
    entityType: "fixed_bill", entityId: id || name, detail: { shopId, name, day, amountCents: amount, account, category } });
  return { bills: listBills(shopId) };
}

/** Admin: stop a fixed bill (kept for history, no longer listed). */
export function removeBill(config, billId, auth) {
  guardAdmin(auth);
  const db = getDb();
  const shopId = config.testTenantId;
  const row = db.prepare(`SELECT name FROM fixed_bills WHERE shop_id = ? AND bill_id = ? AND is_active = 1`).get(shopId, billId);
  if (!row) fail(404, "Fixed bill not found.", "NOT_FOUND");
  db.prepare(`UPDATE fixed_bills SET is_active = 0, updated_at = ? WHERE bill_id = ?`).run(nowIso(), billId);
  recordAudit({ actorRole: auth.role, actorUserId: auth.userId, action: "fixed_bill.remove", entityType: "fixed_bill", entityId: billId,
    detail: { shopId, name: row.name } });
  return { bills: listBills(shopId) };
}
