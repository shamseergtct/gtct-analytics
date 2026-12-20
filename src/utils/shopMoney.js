import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "../firebase";
import { isOperationalBankAccount } from "./bankAccountTypes.js";

/**
 * Shop page (Basic package, no GTCT POS): the shop's money day, the same way as the POS.
 *   shop_days/{clientId}_{date}: opening / closing count, Z-report, status OPEN / CLOSED
 *   shop_payouts, shop_transfers: same shape as the POS (minor units), numbered per shop
 * Closing the day (shopCloseDay) builds the POS-style day summary for the office's day card.
 * Accounts: Drawer cash, Locker, Petty cash and each Analytics bank account (BANK:<id>).
 */

export const ACCOUNT_LABEL = { DRAWER: "Drawer cash", LOCKER: "Locker", PETTY: "Petty cash" };
const dayId = (clientId, date) => `${clientId}_${date}`;
const who = (user, name) => ({ uid: user?.uid || "", name: String(name || user?.email || "").slice(0, 80) });

export function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Bank accounts of the shop (active), with their kind. */
export async function shopBanks(clientId) {
  const snap = await getDocs(query(collection(db, "bank_accounts"), where("clientId", "==", clientId)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((b) => b.isActive !== false)
    .map((b) => ({ id: b.id, label: String(b.accountName || b.bankName || "Bank"), operational: isOperationalBankAccount(b) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Count lines for every account (drawer, locker, petty, each bank). */
export function accountKeys(banks) {
  return [
    { key: "DRAWER", label: ACCOUNT_LABEL.DRAWER },
    { key: "LOCKER", label: ACCOUNT_LABEL.LOCKER },
    { key: "PETTY", label: ACCOUNT_LABEL.PETTY },
    ...banks.map((b) => ({ key: `BANK:${b.id}`, label: b.label })),
  ];
}

export async function getDay(clientId, date) {
  const snap = await getDoc(doc(db, "shop_days", dayId(clientId, date)));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

/** The open day of the shop, if any (the latest OPEN). */
export async function openDayOf(clientId) {
  const snap = await getDocs(query(collection(db, "shop_days"), where("clientId", "==", clientId), where("status", "==", "OPEN")));
  const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.businessDate).localeCompare(String(a.businessDate)));
  return list[0] || null;
}

/** Open a day: opening amounts start from the last closing count (checked by the shop, like the POS). */
export async function openDay(clientId, date, banks, user, userName) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Choose the business date.");
  const open = await openDayOf(clientId);
  if (open && open.businessDate !== date) throw new Error(`Close the day ${open.businessDate} first.`);
  const existing = await getDay(clientId, date);
  if (existing) {
    if (existing.status === "CLOSED") throw new Error(`The day ${date} is already closed. Ask the office to reopen it.`);
    return existing;
  }
  const state = await getDoc(doc(db, "shop_money_state", clientId));
  const last = state.exists() ? state.data()?.lastClose : null;
  const byKey = new Map((last?.lines || []).map((l) => [l.key, Number(l.cents) || 0]));
  const u = who(user, userName);
  const data = {
    clientId, businessDate: date, status: "OPEN", openedAtMs: Date.now(), openedBy: u.uid, openedByName: u.name,
    opening: {
      source: "AUTO", countedBy: "", at: null, lastCloseDate: last?.businessDate || "",
      lines: accountKeys(banks).map((a) => ({ key: a.key, label: a.label, cents: byKey.get(a.key) || 0, lastCloseCents: byKey.has(a.key) ? byKey.get(a.key) : null, note: "" })),
    },
    closing: null, z: null, updatedAtMs: Date.now(),
  };
  await setDoc(doc(db, "shop_days", dayId(clientId, date)), data);
  return { id: dayId(clientId, date), ...data };
}

/** Opening amounts checked / changed (a changed line needs a note), or the blind closing count. */
export async function saveCount(clientId, date, kind, lines, note, user, userName) {
  const u = who(user, userName);
  const clean = lines.map((l) => ({ key: l.key, label: l.label, cents: Math.max(0, Math.round(Number(l.cents) || 0)),
    lastCloseCents: l.lastCloseCents == null ? null : Math.round(Number(l.lastCloseCents)), note: String(l.note || "").trim().slice(0, 200) }));
  if (kind === "OPEN") {
    const missing = clean.find((l) => l.lastCloseCents != null && l.cents !== l.lastCloseCents && !l.note);
    if (missing) throw new Error(`${missing.label}: write why it is different from the last close.`);
  }
  const field = kind === "OPEN" ? "opening" : "closing";
  await updateDoc(doc(db, "shop_days", dayId(clientId, date)), {
    [field]: { source: "ADMIN", countedBy: u.name, countedById: u.uid, at: Date.now(), note: String(note || "").trim().slice(0, 300), lines: clean,
      ...(kind === "OPEN" ? { lastCloseDate: "" } : {}) },
    updatedAtMs: Date.now(),
  });
}

/** Z-report from the shop's own POS: totals per account, credit per customer, photo (document id). */
export async function saveZReport(clientId, date, z, user, userName) {
  const u = who(user, userName);
  const banks = (z.banks || []).map((b) => ({ accountId: b.accountId, label: b.label, cents: Math.max(0, Math.round(Number(b.cents) || 0)) }));
  const credit = (z.credit || []).filter((c) => c.partyId && Number(c.cents) > 0)
    .map((c) => ({ partyId: c.partyId, name: c.name, code: c.code || "", cents: Math.round(Number(c.cents)) }));
  const cashCents = Math.max(0, Math.round(Number(z.cashCents) || 0));
  const totalCents = Math.max(0, Math.round(Number(z.totalCents) || 0));
  const sum = cashCents + banks.reduce((n, b) => n + b.cents, 0) + credit.reduce((n, c) => n + c.cents, 0);
  if (sum !== totalCents) throw new Error("Cash + banks + credit must equal the sales total.");
  if (!z.docId) throw new Error("Add the photo of the Z-report.");
  await updateDoc(doc(db, "shop_days", dayId(clientId, date)), {
    z: { totalCents, cashCents, banks, credit, billCount: Math.max(0, Math.round(Number(z.billCount) || 0)),
      discountCents: Math.max(0, Math.round(Number(z.discountCents) || 0)), docId: z.docId, by: u.name, byId: u.uid, at: Date.now() },
    updatedAtMs: Date.now(),
  });
}

async function nextNo(clientId, field) {
  const ref = doc(db, "shop_counters", clientId);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists() ? snap.data() || {} : {};
    const n = (Number(cur[field]) || 0) + 1;
    tx.set(ref, { payoutNo: Number(cur.payoutNo) || 0, transferNo: Number(cur.transferNo) || 0, [field]: n, updatedAt: serverTimestamp() });
    return n;
  });
}

/**
 * Quick payout / pay out. p: { kind, totalCents, parts:[{account, bankAccountId, bankName, cents}], note, posDocId,
 *   payTo: { id, code, name, isNew? } | null, payMonth, billNo }
 * Same rules as the POS: purchase needs the bill photo and a supplier; salary needs staff and month.
 */
export const PAY_KIND = { SUPPLIER: "PURCHASE", SALARY: "SALARY", ADVANCE: "SALARY", BILL: "EXPENSE" };
export const PAY_LABEL = { SUPPLIER: "Supplier payment", SALARY: "Salary", ADVANCE: "Staff advance", BILL: "Fixed bill" };
export const BILL_CATEGORIES = ["UTILITY BILL", "RENT", "MAINTENANCE", "WAGE", "SALARY", "OTHER"];

/** Suppliers and staff with what is due (same as the POS's dues list). */
export async function shopDues(clientId) {
  const out = await httpsCallable(functions, "shopDues")({ clientId });
  return out.data || { suppliers: [], staff: [] };
}

/** Due date of a bill in a month (day 31 → last day of a short month). */
export function dueDateIn(month, day) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${month}-${String(Math.min(Number(day) || 1, last)).padStart(2, "0")}`;
}

/** The shop's fixed bills with this month's due date and whether it is paid. */
export async function fixedBills(clientId, date) {
  const month = String(date || localDate()).slice(0, 7);
  const [bs, ps] = await Promise.all([
    getDocs(query(collection(db, "shop_fixed_bills"), where("clientId", "==", clientId))),
    getDocs(query(collection(db, "shop_payouts"), where("clientId", "==", clientId), where("payType", "==", "BILL"), where("payMonth", "==", month))),
  ]);
  const paid = new Set(ps.docs.map((d) => d.data()).filter((p) => p.status === "ACTIVE").map((p) => p.billId));
  const today = new Date(`${String(date || localDate())}T12:00:00`);
  return bs.docs.map((d) => ({ id: d.id, ...d.data() }))
    .map((b) => {
      const dueDate = dueDateIn(month, b.dayOfMonth);
      const daysLeft = Math.round((new Date(`${dueDate}T12:00:00`) - today) / 86400000);
      return { ...b, month, dueDate, daysLeft, paid: paid.has(b.id) };
    })
    .sort((a, b) => a.dayOfMonth - b.dayOfMonth || String(a.name).localeCompare(String(b.name)));
}

/** Shop admin: add or change a fixed bill. */
export async function saveFixedBill(clientId, bill, user) {
  const name = String(bill.name || "").trim().slice(0, 80);
  const amountCents = Math.round(Number(bill.amountCents) || 0);
  const dayOfMonth = Math.round(Number(bill.dayOfMonth) || 0);
  if (!name) throw new Error("Write the bill's name.");
  if (!(amountCents > 0)) throw new Error("Enter the usual amount.");
  if (!(dayOfMonth >= 1 && dayOfMonth <= 31)) throw new Error("Choose the day of the month it is due (1–31).");
  const data = { clientId, name, amountCents, dayOfMonth, category: BILL_CATEGORIES.includes(bill.category) ? bill.category : "OTHER",
    account: String(bill.account || "DRAWER"), isActive: bill.isActive !== false, updatedAtMs: Date.now(), updatedBy: user?.uid || "" };
  if (bill.id) await updateDoc(doc(db, "shop_fixed_bills", bill.id), data);
  else await setDoc(doc(collection(db, "shop_fixed_bills")), { ...data, createdAtMs: Date.now(), createdBy: user?.uid || "" });
}

export async function savePayout(clientId, date, p, user, userName) {
  const total = Math.round(Number(p.totalCents) || 0);
  if (!(total > 0)) throw new Error("Enter the amount.");
  // Paid from the drawer is "CASH" (as on the POS).
  const parts = (p.parts || []).map((x) => ({ account: x.account === "DRAWER" ? "CASH" : x.account, bankAccountId: x.account === "BANK" ? x.bankAccountId : "", bankName: x.bankName || "", cents: Math.round(Number(x.cents) || 0) }));
  if (!parts.length || parts.some((x) => !(x.cents > 0))) throw new Error("Each account needs an amount.");
  if (parts.reduce((n, x) => n + x.cents, 0) !== total) throw new Error("The accounts must add up to the amount.");
  const keys = parts.map((x) => `${x.account}:${x.bankAccountId}`);
  if (new Set(keys).size !== keys.length) throw new Error("The same account is chosen twice.");
  const payType = PAY_KIND[p.payType] ? p.payType : "";
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(p.payMonth || "")) ? p.payMonth : "";
  if (payType) {
    // Pay out (as on the POS): supplier due, staff salary / advance, fixed bill.
    if (payType === "SUPPLIER" && !p.payTo?.name) throw new Error("Choose the supplier.");
    if ((payType === "SALARY" || payType === "ADVANCE") && !p.payTo?.id) throw new Error("Choose the staff member.");
    if ((payType === "SALARY" || payType === "BILL") && !month) throw new Error("Choose the month.");
    if (payType === "BILL" && !p.billId) throw new Error("Choose the bill.");
    p = { ...p, kind: PAY_KIND[payType] };
  } else {
    if (p.kind === "PURCHASE" && !p.posDocId) throw new Error("Add the bill photo or PDF — a purchase needs its bill.");
    if (p.kind === "PURCHASE" && !p.payTo?.name) throw new Error("Choose the supplier.");
    if (p.kind === "SALARY" && (!p.payTo?.id || !month)) throw new Error("Choose the staff member and the month.");
  }
  const u = who(user, userName);
  const no = await nextNo(clientId, "payoutNo");
  const ref = doc(collection(db, "shop_payouts"));
  const data = {
    clientId, businessDate: date, no, kind: p.kind, totalCents: total, parts, note: String(p.note || "").trim().slice(0, 200),
    posDocId: p.posDocId || "", payTo: p.payTo || null,
    payMonth: payType === "SALARY" || payType === "BILL" || (!payType && p.kind === "SALARY") ? month : "",
    billNo: String(p.billNo || "").trim().slice(0, 60),
    ...(payType ? { payType } : {}),
    ...(payType === "BILL" ? { billId: p.billId, billName: String(p.billName || "").slice(0, 80), billCategory: String(p.billCategory || "OTHER") } : {}),
    status: "ACTIVE", cancelReason: "", createdBy: u.uid, createdByName: u.name, createdAtMs: Date.now(), updatedAtMs: Date.now(),
  };
  await setDoc(ref, data);
  return { id: ref.id, ...data };
}

/** Edit while the day is open (who it was paid to stays). */
export async function editPayout(id, patch, user) {
  const total = Math.round(Number(patch.totalCents) || 0);
  const parts = (patch.parts || []).map((x) => ({ account: x.account === "DRAWER" ? "CASH" : x.account, bankAccountId: x.account === "BANK" ? x.bankAccountId : "", bankName: x.bankName || "", cents: Math.round(Number(x.cents) || 0) }));
  if (!(total > 0) || parts.reduce((n, x) => n + x.cents, 0) !== total) throw new Error("The accounts must add up to the amount.");
  await updateDoc(doc(db, "shop_payouts", id), { totalCents: total, parts, note: String(patch.note || "").trim().slice(0, 200),
    billNo: String(patch.billNo || "").trim().slice(0, 60), ...(patch.payMonth ? { payMonth: patch.payMonth } : {}), updatedAtMs: Date.now(), updatedBy: user?.uid || "" });
}

export async function cancelEntry(coll, id, reason, user) {
  const why = String(reason || "").trim();
  if (why.length < 3) throw new Error("Write the reason for cancelling.");
  await updateDoc(doc(db, coll, id), { status: "CANCELLED", cancelReason: why.slice(0, 200), cancelledBy: user?.uid || "", updatedAtMs: Date.now() });
}

// Transfer types the office knows (Locker ↔ Bank / Petty go as two steps through the drawer), as on the POS.
const TYPE = { "DRAWER>BANK": "CASH_TO_BANK", "BANK>DRAWER": "BANK_TO_CASH", "BANK>BANK": "BANK_TO_BANK", "DRAWER>PETTY": "CASH_TO_PETTI",
  "PETTY>DRAWER": "PETTI_TO_CASH", "BANK>PETTY": "BANK_TO_PETTI", "PETTY>BANK": "PETTI_TO_BANK", "DRAWER>LOCKER": "CASH_TO_LOCKER", "LOCKER>DRAWER": "LOCKER_TO_CASH" };
const VIA = { "LOCKER>BANK": ["LOCKER_TO_CASH", "CASH_TO_BANK"], "BANK>LOCKER": ["BANK_TO_CASH", "CASH_TO_LOCKER"],
  "LOCKER>PETTY": ["LOCKER_TO_CASH", "CASH_TO_PETTI"], "PETTY>LOCKER": ["PETTI_TO_CASH", "CASH_TO_LOCKER"] };
const NAME = { DRAWER: "CASH", LOCKER: "LOCKER", PETTY: "PETTI", BANK: "BANK" };

/** Transfer: any account to any other. from / to: { account, bankAccountId, label }. */
export async function saveTransfer(clientId, date, t, user, userName) {
  const cents = Math.round(Number(t.cents) || 0);
  if (!(cents > 0)) throw new Error("Enter the amount.");
  const k = `${t.from.account}>${t.to.account}`;
  if (t.from.account === t.to.account && (t.from.account !== "BANK" || t.from.bankAccountId === t.to.bankAccountId)) throw new Error("From and To must be different.");
  const type = TYPE[k] || (VIA[k] ? `${NAME[t.from.account]}_TO_${NAME[t.to.account]}` : null);
  if (!type) throw new Error("This move is not possible.");
  const u = who(user, userName);
  const no = await nextNo(clientId, "transferNo");
  const ref = doc(collection(db, "shop_transfers"));
  const side = (s) => ({ account: s.account, bankAccountId: s.account === "BANK" ? s.bankAccountId : "", label: s.label || ACCOUNT_LABEL[s.account] || "Bank" });
  const data = {
    clientId, businessDate: date, no, from: side(t.from), to: side(t.to), cents, type, ...(VIA[k] ? { legs: VIA[k] } : {}),
    note: String(t.note || "").trim().slice(0, 200), posDocId: t.posDocId || "", status: "ACTIVE", cancelReason: "",
    createdBy: u.uid, createdByName: u.name, createdAtMs: Date.now(), updatedAtMs: Date.now(),
  };
  await setDoc(ref, data);
  return { id: ref.id, ...data };
}

export async function listDayEntries(clientId, date) {
  const [p, t] = await Promise.all([
    getDocs(query(collection(db, "shop_payouts"), where("clientId", "==", clientId), where("businessDate", "==", date))),
    getDocs(query(collection(db, "shop_transfers"), where("clientId", "==", clientId), where("businessDate", "==", date))),
  ]);
  return {
    payouts: p.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => b.no - a.no),
    transfers: t.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => b.no - a.no),
  };
}

/** Close the day (cloud): builds the day summary for the office. */
export async function closeDay(clientId, date) {
  const fn = httpsCallable(functions, "shopCloseDay");
  const out = await fn({ clientId, businessDate: date });
  return out.data;
}

/** Office checked the day (from the day summary). */
export async function officeChecked(clientId, date) {
  try {
    const snap = await getDoc(doc(db, "pos_day_summaries", dayId(clientId, date)));
    return snap.exists() ? Number(snap.data()?.officeCheckedAt) || 0 : 0;
  } catch {
    return 0;
  }
}

/** Supplier and staff lists (names, codes) from Parties — what the shop can pick from. */
export async function shopParties(clientId) {
  const snap = await getDocs(query(collection(db, "parties"), where("clientId", "==", clientId)));
  const all = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((p) => p.isActive !== false && p.status !== "INACTIVE");
  const t = (p) => String(p.type || "").trim().toLowerCase();
  const view = (p) => ({ id: p.id, code: String(p.partyCode || p.code || ""), name: String(p.name || "") });
  return {
    suppliers: all.filter((p) => ["supplier", "vendor", "both"].includes(t(p))).map(view).sort((a, b) => a.name.localeCompare(b.name)),
    staff: all.filter((p) => t(p) === "employee").map(view).sort((a, b) => a.name.localeCompare(b.name)),
    customers: all.filter((p) => ["customer", "both"].includes(t(p))).map(view).sort((a, b) => a.name.localeCompare(b.name)),
  };
}
