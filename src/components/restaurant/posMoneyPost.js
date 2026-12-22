import { collection, doc, getDocs, query, runTransaction, serverTimestamp, where } from "firebase/firestore";
import { db } from "../../firebase";
import { buildTransactionPayload, toBusinessDate } from "../../utils/transactionContract";

/**
 * POS receipts and customer advance → Analytics Payments & Receipts.
 * Each POS item is posted once (posRef on the payment_receipts doc), the same
 * two records the Payments & Receipts screen writes, so party and bank balances
 * move exactly as for a manual entry.
 */

const KIND = {
  RECEIPT: { entryType: "receipt", category: "SETTLEMENT", label: "Credit receipt" },
  ADVANCE_IN: { entryType: "receipt", category: "ADVANCE", label: "Advance received" },
  ADVANCE_OUT: { entryType: "payment", category: "ADVANCE", label: "Advance given back" },
};
export const posMoneyKind = (type) => KIND[type] || null;

/** One posting per tender: a split receipt (cash + bank) becomes two entries. */
export function posMoneyParts(item) {
  const parts = [];
  if (Number(item.cashCents) > 0) parts.push({ posRef: `${item.id}:CASH`, mode: "CASH", cents: Number(item.cashCents) });
  if (Number(item.bankCents) > 0) parts.push({ posRef: `${item.id}:BANK`, mode: "BANK", cents: Number(item.bankCents) });
  return parts;
}

/** posRefs already posted for this shop. */
export async function findPostedPosRefs(clientId, posRefs) {
  const out = new Set();
  const list = [...new Set(posRefs)].filter(Boolean);
  for (let i = 0; i < list.length; i += 30) {
    const snap = await getDocs(query(collection(db, "payment_receipts"),
      where("clientId", "==", clientId), where("posRef", "in", list.slice(i, i + 30))));
    for (const d of snap.docs) out.add(d.data().posRef);
  }
  return out;
}

/**
 * Post one tender of one POS item.
 * Cash goes on the open shift (its date), as Analytics requires for cash;
 * bank keeps the POS business date.
 */
// posDay: Day desk booking: cash on the POS day itself (no Analytics shift).
export async function postPosMoneyPart({ clientId, item, part, party, bankAccount, openShift, posDate, userId, decimals, posDay = false }) {
  const kind = posMoneyKind(item.type);
  if (!kind) throw new Error("Unknown POS item.");
  const amount = Number((part.cents / 10 ** decimals).toFixed(decimals));
  const isCash = part.mode === "CASH";
  if (isCash && !posDay && !openShift?.id) throw new Error("Open a shift to post cash.");
  if (!isCash && !bankAccount?.id) throw new Error("Link the bank account first.");
  const businessDate = isCash && !posDay ? openShift.businessDate : posDate;
  const shiftId = isCash && !posDay ? openShift.id : "";
  const note = `POS ${kind.label}${item.ref ? ` ${item.ref}` : ""} · ${posDate}`;
  const sourceRef = doc(collection(db, "payment_receipts"));
  const transactionRef = doc(collection(db, "transactions"));
  const shiftRef = shiftId ? doc(db, "shifts", shiftId) : null;
  await runTransaction(db, async (tx) => {
    if (shiftRef) {
      const shiftSnap = await tx.get(shiftRef);
      if (!shiftSnap.exists() || shiftSnap.data()?.status !== "OPEN" || shiftSnap.data()?.clientId !== clientId) {
        throw new Error("The shift is no longer open. Refresh and try again.");
      }
    }
    tx.set(sourceRef, {
      schemaVersion: 1,
      clientId,
      entryType: kind.entryType,
      amount,
      partyId: party.id,
      partyName: party.name || "",
      category: kind.category,
      paymentMode: part.mode,
      bankAccountId: isCash ? "" : bankAccount.id,
      bankAccountName: isCash ? "" : bankAccount.accountName || "",
      liabilityType: "",
      note,
      shiftId,
      businessDate,
      businessDateAt: toBusinessDate(businessDate),
      transactionId: transactionRef.id,
      status: "POSTED",
      posRef: part.posRef,
      posDate,
      createdBy: userId,
      createdAt: serverTimestamp(),
      createdAtMs: Date.now(),
    });
    tx.set(transactionRef, {
      ...buildTransactionPayload({
        clientId,
        date: businessDate,
        type: kind.entryType,
        category: kind.category,
        mode: part.mode,
        bankAccountId: isCash ? "" : bankAccount.id,
        bankAccountName: isCash ? "" : bankAccount.accountName || "",
        partyType: party.type || "Customer",
        partyId: party.id,
        partyName: party.name || "",
        description: note,
        amountBeforeTax: amount,
        totalAmount: amount,
        amountIn: kind.entryType === "receipt" ? amount : 0,
        amountOut: kind.entryType === "payment" ? amount : 0,
        status: "POSTED",
        source: "payment_receipt",
        refType: "payment_receipt",
        refId: sourceRef.id,
        shiftId,
      }),
      liabilityType: "",
      createdBy: userId,
      createdAt: serverTimestamp(),
    });
  });
}
