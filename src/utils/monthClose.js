import { collection, doc, getDoc, getDocs, increment, query, serverTimestamp, setDoc, where } from "firebase/firestore";
import { db } from "../firebase";

/**
 * Month close: the stock value (quantity × cost of every stock item) as it was at the
 * end of a month, saved once per shop per month (month_closes/{clientId}_{YYYY-MM}).
 * The owner's profit report uses it for the cost of goods sold:
 *   opening stock + purchases − closing stock.
 * Pressed on the 3rd or 5th, it still finds the month-end quantity from the stock movements
 * saved after the month ended. Redo saves it again (late bills, corrected costs).
 */

export const MONTH_CLOSES = "month_closes";
const MAX_ITEMS = 1500;

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const r3 = (n) => Math.round(n * 1000) / 1000;

export function monthKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** "2026-11" → the month before / after. */
export function shiftMonth(month, by) {
  const [y, m] = month.split("-").map(Number);
  return monthKey(new Date(y, m - 1 + by, 1));
}

export function lastMonth(now = new Date()) {
  return shiftMonth(monthKey(now), -1);
}

/** First moment after the month (shop's local time on this computer). */
export function monthEndMs(month) {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m, 1, 0, 0, 0, 0).getTime();
}

export function monthLabel(month) {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
}

export function closeDocId(clientId, month) {
  return `${clientId}_${month}`;
}

export async function getMonthClose(clientId, month) {
  const snap = await getDoc(doc(db, MONTH_CLOSES, closeDocId(clientId, month)));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function listMonthCloses(clientId, months) {
  const out = {};
  await Promise.all(months.map(async (m) => { out[m] = await getMonthClose(clientId, m); }));
  return out;
}

/**
 * Quantity of one item at the month end, from its current stock and the movements after it.
 * The first movement after the month carries the stock just before it (oldStock): that is
 * the month-end quantity, even if someone edited the stock by hand earlier.
 * Without oldStock (older POS invoice rows), the movements are rolled back from today's stock.
 */
export function stockAtMonthEnd(currentStock, movesAfter) {
  if (!movesAfter.length) return num(currentStock);
  const sorted = [...movesAfter].sort((a, b) => num(a.dateMs) - num(b.dateMs));
  const first = sorted[0];
  if (first.oldStock !== undefined && first.oldStock !== null && Number.isFinite(Number(first.oldStock))) {
    return num(first.oldStock);
  }
  let qty = num(currentStock);
  for (const m of sorted) {
    const type = String(m.type || "").toUpperCase();
    if (type === "IN") qty -= num(m.qty);
    else if (type === "OUT") qty += num(m.qty);
  }
  return qty;
}

/** Builds the month-end stock list and the checks shown before closing. Reads only. */
export async function prepareMonthClose(clientId, month) {
  const endMs = monthEndMs(month);
  const [itemSnap, moveSnap, poSnap] = await Promise.all([
    getDocs(query(collection(db, "inventory"), where("clientId", "==", clientId))),
    getDocs(query(collection(db, "inventory_movements"), where("clientId", "==", clientId), where("dateMs", ">=", endMs))),
    getDocs(query(collection(db, "purchase_orders"), where("clientId", "==", clientId),
      where("businessDate", ">=", `${shiftMonth(month, -2)}-01`), where("businessDate", "<", `${shiftMonth(month, 1)}-01`))),
  ]);
  const movesByItem = new Map();
  moveSnap.forEach((d) => {
    const m = d.data();
    if (!m.itemId) return;
    if (!movesByItem.has(m.itemId)) movesByItem.set(m.itemId, []);
    movesByItem.get(m.itemId).push(m);
  });
  const items = [];
  itemSnap.forEach((d) => {
    const it = d.data();
    if (it.isActive === false && !num(it.currentStock)) return;
    const qty = r3(stockAtMonthEnd(it.currentStock, movesByItem.get(d.id) || []));
    const cost = num(it.cost);
    items.push({
      itemId: d.id,
      itemName: String(it.itemName || it.name || "").slice(0, 120),
      unit: String(it.baseUnit || "pcs").slice(0, 20),
      qty,
      cost,
      value: r3(Math.max(0, qty) * cost),
    });
  });
  items.sort((a, b) => b.value - a.value || a.itemName.localeCompare(b.itemName));
  const noCost = items.filter((i) => i.qty > 0 && !(i.cost > 0));
  const negative = items.filter((i) => i.qty < 0);
  const billMissing = [];
  poSnap.forEach((d) => {
    const po = d.data();
    const st = String(po.status || "").toUpperCase();
    if ((st === "COMPLETED" || st === "PARTIALLY_RECEIVED") && !po.bill?.purchaseId && String(po.businessDate || "") < `${shiftMonth(month, 1)}-01`) {
      billMissing.push({ id: d.id, poNumber: po.poNumber || d.id, supplier: po.supplierName || po.vendorName || "", date: po.businessDate || "" });
    }
  });
  const stockValue = r3(items.reduce((s, i) => s + i.value, 0));
  return { month, endMs, items, stockValue, noCost, negative, billMissing };
}

/** Saves the close (office only; rules check). Redo overwrites and counts the redo. */
export async function saveMonthClose(clientId, prepared, { uid, userName }) {
  const ref = doc(db, MONTH_CLOSES, closeDocId(clientId, prepared.month));
  const before = await getDoc(ref);
  const nowMs = Date.now();
  await setDoc(ref, {
    clientId,
    month: prepared.month,
    stockValue: prepared.stockValue,
    itemCount: prepared.items.length,
    items: prepared.items.slice(0, MAX_ITEMS),
    itemsCut: prepared.items.length > MAX_ITEMS,
    noCostCount: prepared.noCost.length,
    billMissingCount: prepared.billMissing.length,
    closedAt: serverTimestamp(),
    closedAtMs: nowMs,
    closedBy: uid,
    closedByName: String(userName || "").slice(0, 80),
    redoCount: before.exists() ? increment(1) : 0,
  });
  return { stockValue: prepared.stockValue, redo: before.exists() };
}
