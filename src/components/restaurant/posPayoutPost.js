import { collection, doc, getDocs, query, runTransaction, serverTimestamp, where } from "firebase/firestore";
import { db } from "../../firebase";
import { buildTransactionPayload, toBusinessDate } from "../../utils/transactionContract";

/**
 * POS Quick payouts → Analytics, the office chooses per payout:
 *   "payment" → a payment to the vendor in Payments & Receipts (SETTLEMENT): it pays
 *               the vendor's bill that was entered from the inbox (purchase on credit);
 *   "expense" → a direct purchase/expense in Purchases & Expenses (no separate bill).
 * The money already left the shop; the office only records it. Each account
 * part of a payout becomes one purchase/expense (posRef "PO:<id>:<account>"),
 * written exactly like the Purchases & Expenses screen, so cash, petty, bank
 * and party balances move as for a manual entry. One payout = one transaction.
 *   Drawer cash → the open shift (its date), as Analytics requires for cash.
 *   Petty cash  → Petti, on the POS date (not the drawer).
 *   Bank        → the linked operational bank account, on the POS date.
 */

export const PURCHASE_CATEGORIES = ["COMMODITY", "CONSUMABLES", "ASSET"];
export const EXPENSE_CATEGORIES = ["UTILITY BILL", "WAGE", "SALARY", "RENT", "MAINTENANCE", "OTHER"];

export const POS_PAY_LABEL = { SUPPLIER: "Supplier payment", SALARY: "Salary", ADVANCE: "Staff advance", BILL: "Fixed bill" };

/**
 * Suggested entry for a POS payout (the office can change it). A POS "Pay out" already says
 * who it was paid to (payTo = Analytics party) and what for: supplier due → payment to the
 * vendor; staff advance → payment to the employee; salary → SALARY expense; fixed bill → its category.
 */
export function payoutDefaults(kind, payout = null) {
  const type = payout?.payType || "";
  const partyId = payout?.payTo?.id || "";
  if (type === "SUPPLIER") return { postAs: "payment", entryType: "purchase", category: "COMMODITY", partyId, billNo: String(payout.billNo || "") };
  if (type === "ADVANCE") return { postAs: "payment", entryType: "expense", category: "SALARY", partyId };
  if (type === "SALARY") return { postAs: "expense", entryType: "expense", category: "SALARY", partyId };
  if (type === "BILL") {
    return { postAs: "expense", entryType: "expense", category: EXPENSE_CATEGORIES.includes(payout.billCategory) ? payout.billCategory : "OTHER", partyId };
  }
  // Quick payout: the shop chose who it was paid to (supplier / staff) — pre-fill that party.
  const quick = partyId ? { partyId } : {};
  if (kind === "SALARY" && partyId) return { postAs: "expense", entryType: "expense", category: "SALARY", partyId };
  if (kind === "PURCHASE") return { postAs: "payment", entryType: "purchase", category: "COMMODITY", ...quick };
  if (kind === "SALARY") return { postAs: "expense", entryType: "expense", category: "SALARY" };
  return { postAs: "expense", entryType: "expense", category: "OTHER", ...quick };
}

export function payoutPartRef(payout, part) {
  return `${payout.id}:${part.account === "BANK" ? `BANK:${part.bankAccountId}` : part.account}`;
}

/** posRef → { id, partyName, category, entryType, as } already posted for this shop (either way). */
export async function findPostedPayoutRefs(clientId, posRefs) {
  const out = new Map();
  const list = [...new Set(posRefs)].filter(Boolean);
  for (let i = 0; i < list.length; i += 30) {
    const chunk = list.slice(i, i + 30);
    const [buy, pay] = await Promise.all([
      getDocs(query(collection(db, "purchases"), where("clientId", "==", clientId), where("posRef", "in", chunk))),
      getDocs(query(collection(db, "payment_receipts"), where("clientId", "==", clientId), where("posRef", "in", chunk))),
    ]);
    for (const d of buy.docs) {
      const v = d.data() || {};
      if (v.status === "VOID" || v.status === "DELETED") continue;
      out.set(v.posRef, { id: d.id, partyName: v.vendorName || "", category: v.category || "", entryType: v.entryType || "", as: "expense" });
    }
    for (const d of pay.docs) {
      const v = d.data() || {};
      if (v.status === "VOID" || v.status === "DELETED") continue;
      out.set(v.posRef, { id: d.id, partyName: v.partyName || "", category: "Payment to vendor", entryType: "payment", as: "payment" });
    }
  }
  return out;
}

/**
 * Post every not-yet-posted part of one payout in one transaction.
 * entry: { entryType, category, billNo } chosen by the office; party: Analytics party.
 * bankFor(posBankAccountId) → linked Analytics bank account (operational) or null.
 */
// posDay: Day desk booking: drawer cash is booked on the POS day itself (no Analytics shift).
export async function postPayout({ clientId, payout, entry, party, bankFor, openShift, posDate, userId, decimals, already = new Set(), posDay = false }) {
  // "payment" = vendor payment (SETTLEMENT); "receipt" = money in (count adjustment, category OTHER).
  const asReceipt = entry.postAs === "receipt";
  const asPayment = entry.postAs === "payment" || asReceipt;
  const cats = entry.entryType === "purchase" ? PURCHASE_CATEGORIES : EXPENSE_CATEGORIES;
  if (!party?.id) throw new Error(asPayment ? "Choose the vendor first." : "Choose the party first.");
  if (!asPayment && !cats.includes(entry.category)) throw new Error("Choose a category.");
  if (payout.status === "CANCELLED") throw new Error("This payout was cancelled in the POS.");
  const parts = (payout.parts || []).filter((p) => !already.has(payoutPartRef(payout, p)));
  if (!parts.length) return [];
  const plan = parts.map((p) => {
    const amount = Number((Number(p.cents) / 10 ** decimals).toFixed(decimals));
    if (!(amount > 0)) throw new Error("Bad amount from the POS.");
    if (p.account === "CASH") {
      if (posDay) return { p, amount, paymentMode: "CASH", shiftId: "", businessDate: posDate, bank: null };
      if (!openShift?.id) throw new Error("Open a shift to post drawer cash.");
      return { p, amount, paymentMode: "CASH", shiftId: openShift.id, businessDate: openShift.businessDate, bank: null };
    }
    if (p.account === "PETTY") return { p, amount, paymentMode: "PETTY_CASH", shiftId: "", businessDate: posDate, bank: null };
    const bank = bankFor(p.bankAccountId);
    if (!bank?.id) throw new Error(`Link the POS bank “${p.bankName || "Bank"}” above first.`);
    return { p, amount, paymentMode: "BANK", shiftId: "", businessDate: posDate, bank };
  });
  const note = (entry.noteText || [`POS payout #${payout.no}`, POS_PAY_LABEL[payout.payType] || "",
    payout.payType === "BILL" && payout.billName ? payout.billName : "", payout.payMonth ? `for ${payout.payMonth}` : "",
    entry.billNo ? `bill ${entry.billNo}` : "", payout.note || "", posDate]
    .filter(Boolean).join(" · ")).slice(0, 300);
  const payCategory = asReceipt ? "OTHER" : entry.payCategory || "SETTLEMENT";
  const payType = asReceipt ? "receipt" : "payment";
  const refs = plan.map(() => ({ purchaseRef: doc(collection(db, asPayment ? "payment_receipts" : "purchases")), transactionRef: doc(collection(db, "transactions")) }));
  const shiftRef = plan.some((x) => x.shiftId) ? doc(db, "shifts", openShift.id) : null;
  const createdAtMs = Date.now();
  await runTransaction(db, async (tx) => {
    if (shiftRef) {
      const s = await tx.get(shiftRef);
      if (!s.exists() || s.data()?.status !== "OPEN" || s.data()?.clientId !== clientId) {
        throw new Error("The shift is no longer open. Refresh and try again.");
      }
    }
    plan.forEach((x, i) => {
      const { purchaseRef, transactionRef } = refs[i];
      if (asPayment) {
        // Same two records the Payments & Receipts screen writes for a vendor payment.
        tx.set(purchaseRef, {
          schemaVersion: 1,
          clientId,
          entryType: payType,
          amount: x.amount,
          partyId: party.id,
          partyName: party.name || "",
          category: payCategory,
          paymentMode: x.paymentMode,
          bankAccountId: x.bank?.id || "",
          bankAccountName: x.bank?.accountName || "",
          liabilityType: "",
          note,
          shiftId: x.shiftId,
          businessDate: x.businessDate,
          businessDateAt: toBusinessDate(x.businessDate),
          transactionId: transactionRef.id,
          status: "POSTED",
          posRef: payoutPartRef(payout, x.p),
          posPayoutId: payout.id,
          posDate,
          billNo: String(entry.billNo || "").slice(0, 60),
          createdBy: userId,
          createdAt: serverTimestamp(),
          createdAtMs: createdAtMs + i,
        });
        tx.set(transactionRef, {
          ...buildTransactionPayload({
            clientId,
            date: x.businessDate,
            type: payType,
            category: payCategory,
            mode: x.paymentMode,
            bankAccountId: x.bank?.id || "",
            bankAccountName: x.bank?.accountName || "",
            partyType: party.type || "Supplier",
            partyId: party.id,
            partyName: party.name || "",
            description: note,
            amountBeforeTax: x.amount,
            totalAmount: x.amount,
            amountIn: asReceipt ? x.amount : 0,
            amountOut: asReceipt ? 0 : x.amount,
            status: "POSTED",
            source: "payment_receipt",
            refType: "payment_receipt",
            refId: purchaseRef.id,
            shiftId: x.shiftId,
          }),
          liabilityType: "",
          createdBy: userId,
          createdAt: serverTimestamp(),
        });
        return;
      }
      tx.set(purchaseRef, {
        schemaVersion: 1,
        clientId,
        entryType: entry.entryType,
        amount: x.amount,
        partyId: party.id,
        vendorName: party.name || "",
        category: entry.category,
        paymentMode: x.paymentMode,
        bankAccountId: x.bank?.id || "",
        bankAccountName: x.bank?.accountName || "",
        liabilityType: "",
        receiptNote: note,
        shiftId: x.shiftId,
        businessDate: x.businessDate,
        businessDateAt: toBusinessDate(x.businessDate),
        transactionId: transactionRef.id,
        status: "POSTED",
        batchId: createdAtMs,
        posRef: payoutPartRef(payout, x.p),
        posPayoutId: payout.id,
        posDate,
        billNo: String(entry.billNo || "").slice(0, 60),
        createdBy: userId,
        createdAt: serverTimestamp(),
        createdAtMs: createdAtMs + i,
      });
      tx.set(transactionRef, {
        ...buildTransactionPayload({
          clientId,
          date: x.businessDate,
          type: entry.entryType,
          category: entry.category,
          mode: x.paymentMode,
          bankAccountId: x.bank?.id || "",
          bankAccountName: x.bank?.accountName || "",
          partyType: party.type || "Supplier",
          partyId: party.id,
          partyName: party.name || "",
          description: note,
          amountBeforeTax: x.amount,
          totalAmount: x.amount,
          amountIn: 0,
          amountOut: x.amount,
          status: "POSTED",
          source: "purchase_expense",
          refType: "purchase",
          refId: purchaseRef.id,
          shiftId: x.shiftId,
        }),
        liabilityType: "",
        batchId: createdAtMs,
        createdBy: userId,
        createdAt: serverTimestamp(),
      });
    });
  });
  return refs.map((r) => r.purchaseRef.id);
}
