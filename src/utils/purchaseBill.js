import {
  collection,
  doc,
  getDoc,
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

/**
 * Totals per line and for the bill. Lines: { qty, subUnitQty, subQty, unitRate, taxRate, taxMode, taxAmt }.
 * opts.inclusive: the rates on the bill already include VAT (some suppliers), else VAT is added on top.
 * A line's own taxIncl (true / false) overrides the bill setting for that line.
 * Per line VAT is a % (taxMode "pct", default) or a fixed amount (taxMode "amt", taxAmt).
 * Stock cost (baseUnitCost) is always without VAT.
 */
export function computeBill(lines = [], decimals = 3, taxType = "NONE", opts = {}) {
  const billInclusive = Boolean(opts.inclusive) && taxType !== "NONE";
  const rows = lines.map((l) => {
    const inclusive = taxType !== "NONE" && (typeof l.taxIncl === "boolean" ? l.taxIncl : billInclusive);
    const billQty = billablePurchaseQty(l);
    const amount = round(billQty * Math.max(0, numMoney(l.unitRate)), decimals);
    const pct = taxType === "NONE" ? 0 : Math.max(0, Number(l.taxRate) || 0);
    const fixed = taxType !== "NONE" && l.taxMode === "amt";
    let tax;
    if (fixed) tax = Math.min(round(Math.max(0, numMoney(l.taxAmt)), decimals), inclusive ? amount : Infinity);
    else tax = inclusive ? round((amount * pct) / (100 + pct), decimals) : round((amount * pct) / 100, decimals);
    const taxable = inclusive ? round(amount - tax, decimals) : amount;
    const total = inclusive ? amount : round(taxable + tax, decimals);
    const rate = fixed ? (taxable > 0 ? round((tax / taxable) * 100, 2) : 0) : pct;
    const baseQty = poReceivedBaseQty({ qty: l.qty, subUnitQty: l.subUnitQty, subQty: l.subQty });
    const baseUnitCost = baseQty > 0 ? taxable / baseQty : baseCostFromPurchaseUnitRate(Math.max(0, numMoney(l.unitRate)), numMoney(l.subQty));
    return { ...l, billQty, taxable, taxRate: rate, taxIncl: inclusive, tax, total, baseQty, baseUnitCost };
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
  const bill = computeBill(lines.filter((l) => l.itemId && (numMoney(l.qty) > 0 || numMoney(l.subUnitQty) > 0)), decimals, taxType, { inclusive: input.taxInclusive });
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
    taxRate: r.taxRate, taxMode: r.taxMode === "amt" ? "amt" : "pct", taxIncl: Boolean(r.taxIncl), taxable: r.taxable, tax: r.tax, total: r.total, baseQty: r.baseQty, baseUnitCost: r.baseUnitCost,
  }));
  const billInfo = {
    billNo, billDate, taxType, taxInclusive: Boolean(input.taxInclusive) && taxType !== "NONE", taxRegNo: String(input.taxRegNo || ""), taxable: bill.taxable, tax: bill.tax, total: bill.total,
    gstSplit: taxType === "GST" ? { cgst: round(bill.tax / 2, decimals), sgst: round(bill.tax - round(bill.tax / 2, decimals), decimals) } : null,
    purchaseId: purchaseRef.id, transactionId: transactionRef.id, supplierId: supplier.id, supplierName: supplier.name,
    payoutId: payout?.id || String(input.posPayoutId || ""), payoutNo: payout?.no || null, paidCents: payout ? Number(payout.totalCents) || 0 : 0,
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
      // Last purchase (shown on the next bill line): price per purchase unit, supplier, date.
      upd.lastPurchase = {
        // Price without VAT per purchase unit (same for suppliers who bill incl. or excl. VAT).
        rate: round(p.r.baseUnitCost * (numMoney(p.r.subQty) > 0 ? numMoney(p.r.subQty) : 1), 6), unit: String(p.r.purchaseUnit || p.r.baseUnit || ""), baseUnitCost: p.r.baseUnitCost,
        supplierId: supplier.id, supplierName: supplier.name, billDate, billNo, atMs: nowMs,
      };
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
      taxType, taxInclusive: Boolean(input.taxInclusive) && taxType !== "NONE", taxableAmount: bill.taxable, taxAmount: bill.tax, posPayoutId: payout?.id || String(input.posPayoutId || ""), docId: input.docId || "",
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

/* ---------- Simple bill (total only) and paying a bill now ---------- */

/** Purchase categories (Firestore rules allow these three for entryType "purchase"). */
export const BILL_CATEGORIES = [
  { value: "COMMODITY", label: "Food & stock items" },
  { value: "CONSUMABLES", label: "Consumables (cleaning, packing, gas)" },
  { value: "ASSET", label: "Equipment / asset" },
];

/** If the bill's month was already closed (Month close), its label — the office should press Redo. */
export async function closedMonthFor(clientId, billDate) {
  const month = String(billDate || "").slice(0, 7);
  if (!clientId || !/^\d{4}-\d{2}$/.test(month)) return "";
  try {
    const snap = await getDoc(doc(db, "month_closes", `${clientId}_${month}`));
    if (!snap.exists()) return "";
    const [y, m] = month.split("-").map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  } catch {
    return "";
  }
}

/** VAT inside a total that already includes it (e.g. 11.000 at 10% → 1.000). */
export function vatInsideTotal(total, ratePercent, decimals = 3) {
  const t = numMoney(total);
  const r = numMoney(ratePercent);
  if (!(t > 0) || !(r > 0)) return 0;
  return round((t * r) / (100 + r), decimals);
}

/**
 * Bill with only its total (no items, no stock): supplier, bill no., date, category, total and the
 * VAT inside it. Same credit purchase + transaction as a bill with items, so supplier dues and
 * reports treat both the same. input: { clientId, supplier, billNo, billDate, category, total,
 * taxAmount, taxType, taxRegNo, decimals, payout, docId, user, displayName }.
 */
export async function confirmTotalOnlyBill(input) {
  const { clientId, supplier, payout = null, user } = input;
  const decimals = Number(input.decimals ?? 3);
  const uid = String(user?.uid || "");
  if (!clientId) throw new Error("Select a shop first.");
  if (!uid) throw new Error("You must be signed in.");
  if (!supplier?.id || !supplier?.name) throw new Error("Choose the supplier.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.billDate || ""))) throw new Error("Enter the bill date.");
  const category = BILL_CATEGORIES.some((c) => c.value === input.category) ? input.category : "";
  if (!category) throw new Error("Choose what the bill is for.");
  const total = round(input.total, decimals);
  if (!(total > 0)) throw new Error("Enter the bill total.");
  const taxType = TAX_TYPES.includes(input.taxType) ? input.taxType : "NONE";
  const tax = taxType === "NONE" ? 0 : round(input.taxAmount, decimals);
  if (tax < 0 || tax >= total) throw new Error("The VAT must be less than the total.");
  const taxable = round(total - tax, decimals);
  const billNo = String(input.billNo || "").trim().slice(0, 60);
  const billDate = input.billDate;
  const note = [billNo ? `Bill ${billNo}` : "Bill", payout ? `POS payout #${payout.no}` : ""].filter(Boolean).join(" · ").slice(0, 300);
  const purchaseRef = doc(collection(db, "purchases"));
  const transactionRef = doc(collection(db, "transactions"));
  const nowMs = Date.now();
  await runTransaction(db, async (tx) => {
    tx.set(purchaseRef, {
      schemaVersion: 1, clientId, entryType: "purchase", amount: total, partyId: supplier.id, vendorName: supplier.name,
      category, paymentMode: "CREDIT", bankAccountId: "", bankAccountName: "", liabilityType: "ACCOUNTS_PAYABLE",
      receiptNote: note, shiftId: "", businessDate: billDate, businessDateAt: toBusinessDate(billDate),
      transactionId: transactionRef.id, status: "POSTED", batchId: nowMs,
      source: "purchase_bill", billMode: "TOTAL", taxInclusive: input.taxInclusive !== false && taxType !== "NONE", purchaseOrderId: "", poNumber: "", billNo, billDate,
      taxType, taxableAmount: taxable, taxAmount: tax, posPayoutId: payout?.id || String(input.posPayoutId || ""), docId: input.docId || "",
      lineCount: 0,
      createdBy: uid, createdByName: String(input.displayName || "").slice(0, 80), createdAt: serverTimestamp(), createdAtMs: nowMs,
    });
    tx.set(transactionRef, {
      ...buildTransactionPayload({
        clientId, date: billDate, type: "purchase", category, mode: "CREDIT",
        partyType: supplier.type || "Supplier", partyId: supplier.id, partyName: supplier.name,
        description: note, amountBeforeTax: taxable, vatPercent: taxable > 0 && tax > 0 ? round((tax / taxable) * 100, 2) : 0, taxAmount: tax,
        totalAmount: total, amountIn: 0, amountOut: total, status: "POSTED",
        source: "purchase_expense", refType: "purchase", refId: purchaseRef.id, shiftId: "", invoiceNo: billNo,
      }),
      liabilityType: "ACCOUNTS_PAYABLE", batchId: nowMs, createdBy: uid, createdAt: serverTimestamp(),
    });
  });
  return { purchaseId: purchaseRef.id, poId: "", poNumber: billNo ? `Bill ${billNo}` : "Bill", total, taxable, tax, stockAdded: 0 };
}

/**
 * Pay a bill now (after Confirm): a vendor payment, the same two records Payments & Receipts writes.
 * Cash comes from the office drawer, so it needs the open shift; bank needs the account.
 * input: { clientId, supplier, amount, mode: "CASH"|"BANK", bank: {id, accountName}, shift, billNo, user, displayName }.
 */
export async function payBillNow(input) {
  const { clientId, supplier, user } = input;
  const uid = String(user?.uid || "");
  const amount = numMoney(input.amount);
  if (!(amount > 0)) throw new Error("Nothing to pay.");
  if (!supplier?.id) throw new Error("Choose the supplier.");
  const mode = input.mode === "BANK" ? "BANK" : "CASH";
  const bank = mode === "BANK" ? input.bank || null : null;
  let shiftId = "";
  let businessDate = "";
  if (mode === "CASH") {
    const shift = input.shift;
    if (!shift?.id || shift.status !== "OPEN") throw new Error("Cash is paid from the office drawer: open a shift first, or choose Bank.");
    shiftId = shift.id;
    businessDate = String(shift.businessDate || "");
  } else {
    if (!bank?.id) throw new Error("Choose the bank account.");
    const d = new Date();
    businessDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) throw new Error("No business date for this payment.");
  const billNo = String(input.billNo || "").trim().slice(0, 60);
  const note = [`Payment for bill${billNo ? ` ${billNo}` : ""}`, supplier.name].filter(Boolean).join(" · ").slice(0, 300);
  const payRef = doc(collection(db, "payment_receipts"));
  const transactionRef = doc(collection(db, "transactions"));
  const nowMs = Date.now();
  await runTransaction(db, async (tx) => {
    if (shiftId) {
      const s = await tx.get(doc(db, "shifts", shiftId));
      if (!s.exists() || s.data()?.status !== "OPEN" || s.data()?.clientId !== clientId) throw new Error("The shift is no longer open. Refresh and try again.");
    }
    tx.set(payRef, {
      schemaVersion: 1, clientId, entryType: "payment", amount, partyId: supplier.id, partyName: supplier.name || "",
      category: "SETTLEMENT", paymentMode: mode, bankAccountId: bank?.id || "", bankAccountName: bank?.accountName || "",
      liabilityType: "", note, shiftId, businessDate, businessDateAt: toBusinessDate(businessDate),
      transactionId: transactionRef.id, status: "POSTED", billNo,
      createdBy: uid, createdAt: serverTimestamp(), createdAtMs: nowMs,
    });
    tx.set(transactionRef, {
      ...buildTransactionPayload({
        clientId, date: businessDate, type: "payment", category: "SETTLEMENT", mode,
        bankAccountId: bank?.id || "", bankAccountName: bank?.accountName || "",
        partyType: supplier.type || "Supplier", partyId: supplier.id, partyName: supplier.name || "",
        description: note, amountBeforeTax: amount, totalAmount: amount, amountIn: 0, amountOut: amount,
        status: "POSTED", source: "payment_receipt", refType: "payment_receipt", refId: payRef.id, shiftId,
      }),
      liabilityType: "", createdBy: uid, createdAt: serverTimestamp(),
    });
  });
  return { paymentId: payRef.id, amount, mode, businessDate };
}

/**
 * Remove a "total only" bill so a corrected one can be entered (super admin; Firestore rules allow
 * only super admin to delete purchases). Payments already made stay with the supplier.
 */
export async function voidTotalOnlyBill({ purchaseId }) {
  const ref = doc(db, "purchases", String(purchaseId || ""));
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Bill not found (already changed?). Refresh and try again.");
    const b = snap.data() || {};
    if (b.source !== "purchase_bill" || b.billMode !== "TOTAL") throw new Error("This is not a total-only bill.");
    tx.delete(ref);
    if (b.transactionId) tx.delete(doc(db, "transactions", b.transactionId));
  });
}
