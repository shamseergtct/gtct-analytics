import { collection, doc, getDocs, query, runTransaction, serverTimestamp, where } from "firebase/firestore";
import { db } from "../../firebase";
import { toBusinessDate } from "../../utils/transactionContract";
import { buildTransferTxnFields, transferDocPaymentMode } from "../../utils/internalTransferFields.js";

/**
 * POS transfers → Analytics Internal Transfers, once each (posRef "TR:<id>"), written
 * exactly like the Internal Transfers screen. Posted automatically when the office
 * sends the checked day back. Internal Transfers needs the open shift; moves with a
 * cash / locker leg use its date, bank ↔ bank and bank ↔ petty keep the POS date.
 */
const CASH_LEG = new Set(["CASH_TO_BANK", "BANK_TO_CASH", "CASH_TO_PETTI", "PETTI_TO_CASH", "CASH_TO_LOCKER", "LOCKER_TO_CASH"]);

export async function findPostedTransferRefs(clientId, posRefs) {
  const out = new Set();
  const list = [...new Set(posRefs)].filter(Boolean);
  for (let i = 0; i < list.length; i += 30) {
    const snap = await getDocs(query(collection(db, "internal_transfers"),
      where("clientId", "==", clientId), where("posRef", "in", list.slice(i, i + 30))));
    for (const d of snap.docs) if (d.data()?.status !== "VOID" && d.data()?.status !== "DELETED") out.add(d.data().posRef);
  }
  return out;
}

/** What still stops a transfer from posting ("" = ready). */
export function transferBlocker(t, bankFor, openShift) {
  if (t.status === "CANCELLED") return "cancelled";
  if (!t.type) return "unknown";
  for (const side of [t.from, t.to]) if (side.account === "BANK" && !bankFor(side.bankAccountId)) return `link:${side.label || "Bank"}`;
  if (!openShift?.id) return "no-shift";
  return "";
}

export async function postTransfer({ clientId, t, bankFor, openShift, posDate, userId, decimals }) {
  const type = t.type;
  const amount = Number((Number(t.cents) / 10 ** decimals).toFixed(decimals));
  if (!(amount > 0)) throw new Error("Bad amount from the POS.");
  const fromBank = t.from.account === "BANK" ? bankFor(t.from.bankAccountId) : null;
  const toBank = t.to.account === "BANK" ? bankFor(t.to.bankAccountId) : null;
  // Same fields the Internal Transfers screen saves: bankAccountId = the bank side
  // (source for bank → x, destination for x → bank); destination only for bank → bank.
  const bank = type === "BANK_TO_BANK" ? fromBank : fromBank || toBank;
  const dest = type === "BANK_TO_BANK" ? toBank : type === "CASH_TO_BANK" || type === "PETTI_TO_BANK" ? toBank : null;
  const businessDate = CASH_LEG.has(type) ? openShift.businessDate : posDate;
  const note = [`POS transfer #${t.no}`, t.note || "", posDate].filter(Boolean).join(" · ").slice(0, 300);
  const transferRef = doc(collection(db, "internal_transfers"));
  const transactionRef = doc(collection(db, "transactions"));
  const shiftRef = doc(db, "shifts", openShift.id);
  await runTransaction(db, async (tx) => {
    const s = await tx.get(shiftRef);
    if (!s.exists() || s.data()?.clientId !== clientId || s.data()?.status !== "OPEN") throw new Error("The shift is no longer open.");
    tx.set(transferRef, {
      schemaVersion: 1,
      clientId,
      transferType: type,
      amount,
      note,
      bankAccountId: bank?.id || "",
      bankAccountName: bank?.accountName || "",
      destinationBankAccountId: dest?.id || "",
      destinationBankAccountName: dest?.accountName || "",
      paymentMode: transferDocPaymentMode(type),
      businessDate,
      businessDateAt: toBusinessDate(businessDate),
      shiftId: openShift.id,
      transactionId: transactionRef.id,
      status: "POSTED",
      posRef: t.id,
      posDate,
      createdBy: userId,
      createdAt: serverTimestamp(),
      createdAtMs: Date.now(),
    });
    tx.set(transactionRef, {
      ...buildTransferTxnFields({
        activeClientId: clientId,
        businessDate,
        transferType: type,
        amount,
        note,
        shiftId: openShift.id,
        transferId: transferRef.id,
        bankAccountId: bank?.id || "",
        bankAccountName: bank?.accountName || "",
        destinationBankAccountId: dest?.id || "",
        destinationBankAccountName: dest?.accountName || "",
      }),
      createdBy: userId,
      createdAt: serverTimestamp(),
    });
  });
  return transferRef.id;
}
