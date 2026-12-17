import {
  collection,
  doc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  where,
} from "firebase/firestore";
import { db } from "../firebase";
import { buildTransactionPayload, toBusinessDate } from "./transactionContract";
import { baseCostFromPurchaseUnitRate } from "./inventoryPack.js";
import { billablePurchaseQty, buildPoNumber, normalizePoLine, poReceivedBaseQty, PO_STATUS } from "./purchaseOrders.js";
import { numMoney } from "./money.js";

/**
 * Purchase bill (the supplier's bill, entered by the office):
 *  - from a POS payout ("Enter bill items"), a document, or a purchase order;
 *  - one Confirm = credit purchase to the supplier (ledger + payable), VAT/GST kept apart,
 *    stock in for what was not received yet, item cost from the bill (without tax),
 *    and the purchase order marked billed (a direct purchase gets its own PO record).
 * The shop's payout is then posted as "Payment to vendor" (separately, by the caller),
 * so bill − paid stays due to the supplier.
 */

export const TAX_TYPES = ["NONE", "VAT", "GST"];

/** Shop tax for purchases: { type, rate, regNo, gstSplit } from the client doc. */
export function shopPurchaseTax(client = {}) {
  const t = client?.purchaseTax || {};
  const type = TAX_TYPES.includes(String(t.type || "").toUpperCase()) ? String(t.type).toUpperCase() : "NONE";
  return { type, rate: Math.max(0, Number(t.rate) || 0), regNo: String(t.regNo || ""), gstSplit: t.gstSplit !== false && type === "GST" };
}

const round = (n, dec) => Number((Math.round((Number(n) || 0) * 10 ** dec) / 10 ** dec).toFixed(dec));

/** Totals per line and for the bill. Lines: { qty, subUnitQty, subQty, unitRate, taxRate } (rate per purchase unit, without tax). */
export function computeBill(lines = [], decimals = 3, taxType = "NONE") {
  const rows = lines.map((l) => {
    const billQty = billablePurchaseQty(l);
    const taxable = round(billQty * Math.max(0, numMoney(l.unitRate)), decimals);
    const rate = taxType === "NONE" ? 0 : Math.max(0, Number(l.taxRate) || 0);
    const tax = round((taxable * rate) / 100, decimals);
    const baseQty = poReceivedBaseQty({ qty: l.qty, subUnitQty: l.subUnitQty, subQty: l.subQty });
    return { ...l, billQty, taxable, taxRate: rate, tax, total: round(taxable + tax, decimals), baseQty,
      baseUnitCost: baseCostFromPurchaseUnitRate(Math.max(0, numMoney(l.unitRate)), numMoney(l.subQty)) };
  });
  const taxable = round(rows.reduce((n, r) => n + r.taxable, 0), decimals);
  const tax = round(rows.reduce((n, r) => n + r.tax, 0), decimals);
  const rates = [...new Set(rows.filter((r) => r.taxable > 0).map((r) => r.taxRate))];
  return { rows, taxable, tax, total: round(taxable + tax, decimals), singleRate: rates.length === 1 ? rates[0] : null };
}

/** Base qty already received into stock for a purchase order, per item (from its stock movements). */
export async function receivedForPo(clientId, poId) {
  const out = new Map();
  if (!poId) return out;
  const snap = await getDocs(query(collection(db, "inventory_movements"), where("clientId", "==", clientId), where("purchaseOrderId", "==", poId)));
  for (const d of snap.docs) {
    const m = d.data() || {};
    const q = numMoney(m.qty) * (m.type === "OUT" ? -1 : 1);
    out.set(m.itemId, numMoney((out.get(m.itemId) || 0) + q));
  }
  return out;
}

/**
 * Confirm the bill. input: {
 *   clientId, supplier: { id, name, type }, billNo, billDate (YYYY-MM-DD), taxType, taxRegNo,
 *   lines (computeBill rows with itemId / itemCode / itemName / purchaseUnit / baseUnit / subQty),
 *   decimals, po (existing order or null), payout ({ id, no, totalCents, posDocId } or null), docId ('' or client_documents id),
 *   user, displayName, shiftId }
 * Returns { purchaseId, poId, poNumber, total, stockAdded }.
 */
export async function confirmPurchaseBill(input) {
  const { clientId, supplier, lines, decimals = 3, po = null, payout = null, user } = input;
  const uid = String(user?.uid || "");
  if (!clientId) throw new Error("Select a shop first.");
  if (!uid) throw new Error("You must be signed in.");
  if (!supplier?.id || !supplier?.name) throw new Error("Choose the supplier.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.billDate || ""))) throw new Error("Enter the bill date.");
  const taxType = TAX_TYPES.includes(input.taxType) ? input.taxType : "NONE";
  const bill = computeBill(lines.filter((l) => l.itemId && (numMoney(l.qty) > 0 || numMoney(l.subUnitQty) > 0)), decimals, taxType);
  if (!bill.rows.length) throw new Error("Add at least one item with a quantity.");
  if (!(bill.total > 0)) throw new Error("The bill total must be more than zero.");
  if (po?.bill?.purchaseId) throw new Error("This purchase order already has its bill.");

  // Received earlier on this order (Receive to stock): only the rest goes into stock now.
  const received = await receivedForPo(clientId, po?.id || "");
  const left = new Map(received);
  const plan = bill.rows.map((r) => {
    const already = Math.max(0, left.get(r.itemId) || 0);
    const add = numMoney(Math.max(0, r.baseQty - already));
    left.set(r.itemId, numMoney(already - Math.min(already, r.baseQty)));
    return { r, add, itemRef: doc(db, "inventory", r.itemId), movementRef: add > 0 ? doc(collection(db, "inventory_movements")) : null };
  });

  const poRef = po?.id ? doc(db, "purchase_orders", po.id) : doc(collection(db, "purchase_orders"));
  const purchaseRef = doc(collection(db, "purchases"));
  const transactionRef = doc(collection(db, "transactions"));
  const nowMs = Date.now();
  const billNo = String(input.billNo || "").trim().slice(0, 60);
  const billDate = input.billDate;
  const note = [billNo ? `Bill ${billNo}` : "Bill", po?.poNumber || "", payout ? `POS payout #${payout.no}` : ""].filter(Boolean).join(" · ").slice(0, 300);
  const poNumber = po?.poNumber || buildPoNumber(billDate);
  const billLines = bill.rows.map((r) => ({
    itemId: r.itemId, itemCode: r.itemCode || "", itemName: r.itemName || "", qty: numMoney(r.qty), subUnitQty: numMoney(r.subUnitQty),
    purchaseUnit: r.purchaseUnit || "", baseUnit: r.baseUnit || "", subQty: numMoney(r.subQty), unitRate: numMoney(r.unitRate),
    taxRate: r.taxRate, taxable: r.taxable, tax: r.tax, total: r.total, baseQty: r.baseQty, baseUnitCost: r.baseUnitCost,
  }));
  const billInfo = {
    billNo, billDate, taxType, taxRegNo: String(input.taxRegNo || ""), taxable: bill.taxable, tax: bill.tax, total: bill.total,
    gstSplit: taxType === "GST" ? { cgst: round(bill.tax / 2, decimals), sgst: round(bill.tax - round(bill.tax / 2, decimals), decimals) } : null,
    purchaseId: purchaseRef.id, transactionId: transactionRef.id, supplierId: supplier.id, supplierName: supplier.name,
    payoutId: payout?.id || "", payoutNo: payout?.no || null, paidCents: payout ? Number(payout.totalCents) || 0 : 0,
    docId: input.docId || "", lines: billLines, billedAtMs: nowMs, billedBy: uid, billedByName: String(input.displayName || ""),
  };

  let stockAdded = 0;
  await runTransaction(db, async (tx) => {
    const snaps = [];
    for (const p of plan) snaps.push(await tx.get(p.itemRef));
    if (po?.id) {
      const poSnap = await tx.get(poRef);
      if (!poSnap.exists()) throw new Error("Purchase order not found.");
      if (poSnap.data()?.bill?.purchaseId) throw new Error("This purchase order already has its bill.");
      if (String(poSnap.data()?.status || "") === PO_STATUS.CANCELLED) throw new Error("This purchase order was cancelled.");
    }
    snaps.forEach((s, i) => {
      if (!s.exists() || s.data()?.clientId !== clientId) throw new Error(`${plan[i].r.itemName || "Item"} is missing from this shop's inventory.`);
    });
    // Stock and cost per line (cost without tax).
    plan.forEach((p, i) => {
      const item = snaps[i].data() || {};
      const oldStock = numMoney(item.currentStock);
      const totalStock = numMoney(oldStock + p.add);
      const upd = { updatedAt: serverTimestamp(), updatedBy: uid };
      if (p.add > 0) upd.currentStock = totalStock;
      if (Math.abs(p.r.baseUnitCost - numMoney(item.cost)) > 0.000001) upd.cost = p.r.baseUnitCost;
      tx.update(p.itemRef, upd);
      if (p.movementRef) {
        stockAdded += 1;
        tx.set(p.movementRef, {
          clientId, itemId: p.r.itemId, itemCode: p.r.itemCode || "", itemName: p.r.itemName || "",
          type: "IN", qty: p.add, unitCost: p.r.baseUnitCost, amount: numMoney(p.add * p.r.baseUnitCost),
          oldStock, totalStock, source: "STOCK_RECEIVING", reason: "PURCHASE_BILL",
          purchaseOrderId: poRef.id, poNumber, purchaseId: purchaseRef.id,
          shiftId: String(input.shiftId || ""), userId: uid, userName: String(input.displayName || ""), createdBy: uid,
          date: new Date(nowMs), dateMs: nowMs, createdAt: serverTimestamp(),
        });
      }
    });
    // Credit purchase to the supplier (same records as Purchases & Expenses, with the bill details).
    tx.set(purchaseRef, {
      schemaVersion: 1, clientId, entryType: "purchase", amount: bill.total, partyId: supplier.id, vendorName: supplier.name,
      category: "COMMODITY", paymentMode: "CREDIT", bankAccountId: "", bankAccountName: "", liabilityType: "ACCOUNTS_PAYABLE",
      receiptNote: note, shiftId: "", businessDate: billDate, businessDateAt: toBusinessDate(billDate),
      transactionId: transactionRef.id, status: "POSTED", batchId: nowMs,
      source: "purchase_bill", purchaseOrderId: poRef.id, poNumber, billNo, billDate,
      taxType, taxableAmount: bill.taxable, taxAmount: bill.tax, posPayoutId: payout?.id || "", docId: input.docId || "",
      lineCount: billLines.length,
      createdBy: uid, createdAt: serverTimestamp(), createdAtMs: nowMs,
    });
    tx.set(transactionRef, {
      ...buildTransactionPayload({
        clientId, date: billDate, type: "purchase", category: "COMMODITY", mode: "CREDIT",
        partyType: supplier.type || "Supplier", partyId: supplier.id, partyName: supplier.name,
        description: note, amountBeforeTax: bill.taxable, vatPercent: bill.singleRate ?? 0, taxAmount: bill.tax,
        totalAmount: bill.total, amountIn: 0, amountOut: bill.total, status: "POSTED",
        source: "purchase_expense", refType: "purchase", refId: purchaseRef.id, shiftId: "", invoiceNo: billNo,
      }),
      liabilityType: "ACCOUNTS_PAYABLE", batchId: nowMs, createdBy: uid, createdAt: serverTimestamp(),
    });
    // The purchase order: an ordered one gets its bill; a direct purchase gets its own (already received) record.
    if (po?.id) {
      tx.update(poRef, {
        bill: billInfo, status: PO_STATUS.COMPLETED, completedAtMs: po.completedAtMs || nowMs,
        stockReceivedAtMs: nowMs, updatedBy: uid, updatedAt: serverTimestamp(), updatedAtMs: nowMs,
      });
    } else {
      const poLines = billLines.map((l) => normalizePoLine({ ...l, receivedQty: l.qty, receivedSubUnitQty: l.subUnitQty, receivedBaseQty: l.baseQty }));
      tx.set(poRef, {
        clientId, businessDate: billDate, poNumber, vendorId: supplier.id, vendorName: supplier.name, vendorPhone: "",
        notes: payout ? `Direct purchase · POS payout #${payout.no}` : "Direct purchase (bill)", lines: poLines, lineCount: poLines.length,
        status: PO_STATUS.COMPLETED, source: "BILL", bill: billInfo,
        createdBy: uid, createdAt: serverTimestamp(), createdAtMs: nowMs, updatedBy: uid, updatedAt: serverTimestamp(), updatedAtMs: nowMs,
        sentAtMs: null, completedAtMs: nowMs, stockReceivedAtMs: nowMs, stockReceivedBy: uid,
      });
    }
  });
  return { purchaseId: purchaseRef.id, poId: poRef.id, poNumber, total: bill.total, taxable: bill.taxable, tax: bill.tax, stockAdded };
}

/**
 * Void a bill (super admin, with a reason): removes the credit purchase, takes back the stock the bill
 * added (if it is still there), and clears the bill from the purchase order. A payment already posted
 * for it stays with the supplier (as an advance until a corrected bill is entered).
 */
export async function voidPurchaseBill({ clientId, po, reason, user, displayName }) {
  const uid = String(user?.uid || "");
  const why = String(reason || "").trim();
  if (why.length < 3) throw new Error("Write why the bill is voided.");
  const b = po?.bill;
  if (!b?.purchaseId) throw new Error("This purchase order has no bill.");
  const moves = await getDocs(query(collection(db, "inventory_movements"), where("clientId", "==", clientId), where("purchaseId", "==", b.purchaseId)));
  const adds = moves.docs.map((d) => d.data()).filter((m) => m.type === "IN" && m.reason === "PURCHASE_BILL");
  const nowMs = Date.now();
  await runTransaction(db, async (tx) => {
    const itemSnaps = [];
    for (const m of adds) itemSnaps.push(await tx.get(doc(db, "inventory", m.itemId)));
    adds.forEach((m, i) => {
      const s = itemSnaps[i];
      if (!s.exists()) return;
      const oldStock = numMoney(s.data()?.currentStock);
      const take = numMoney(Math.min(oldStock, numMoney(m.qty)));
      if (take <= 0) return;
      tx.update(doc(db, "inventory", m.itemId), { currentStock: numMoney(oldStock - take), updatedAt: serverTimestamp(), updatedBy: uid });
      tx.set(doc(collection(db, "inventory_movements")), {
        clientId, itemId: m.itemId, itemCode: m.itemCode || "", itemName: m.itemName || "", type: "OUT", qty: take,
        unitCost: m.unitCost || 0, amount: numMoney(take * (m.unitCost || 0)), oldStock, totalStock: numMoney(oldStock - take),
        source: "STOCK_RECONCILIATION", reason: "PURCHASE_BILL_VOID", purchaseOrderId: po.id, purchaseId: b.purchaseId,
        note: why.slice(0, 200), userId: uid, userName: String(displayName || ""), createdBy: uid,
        date: new Date(nowMs), dateMs: nowMs, createdAt: serverTimestamp(),
      });
    });
    tx.delete(doc(db, "purchases", b.purchaseId));
    if (b.transactionId) tx.delete(doc(db, "transactions", b.transactionId));
    tx.update(doc(db, "purchase_orders", po.id), {
      bill: null, lastVoidedBill: { ...b, voidedAtMs: nowMs, voidedBy: uid, voidReason: why.slice(0, 200) },
      updatedBy: uid, updatedAt: serverTimestamp(), updatedAtMs: nowMs,
    });
  });
}
