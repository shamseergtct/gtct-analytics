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
const KNOWN = new Set(["CASH_TO_BANK", "BANK_TO_CASH", "BANK_TO_BANK", "CASH_TO_PETTI", "PETTI_TO_CASH", "BANK_TO_PETTI", "PETTI_TO_BANK", "CASH_TO_LOCKER", "LOCKER_TO_CASH"]);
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
export function transferBlocker(t, bankFor, openShift, posDay = false) {
  if (t.status === "CANCELLED") return "cancelled";
  if (!t.type) return "unknown";
  // Moves Analytics has no type for must come with two steps through the drawer.
  if (!KNOWN.has(t.type) && !(Array.isArray(t.legs) && t.legs.length === 2 && t.legs.every((x) => KNOWN.has(x)))) return "unknown";
  for (const side of [t.from, t.to]) if (side.account === "BANK" && !bankFor(side.bankAccountId)) return `link:${side.label || "Bank"}`;
  if (!posDay && !openShift?.id) return "no-shift";
  return "";
}

/**
 * Steps posted for one POS transfer. Analytics has no Locker ↔ Bank / Petty, so the POS
 * sends those with legs through the drawer (e.g. LOCKER_TO_CASH + CASH_TO_BANK): both
 * steps are written in one transaction with the same posRef, so they are posted together
 * or not at all, and the drawer goes in and out by the same amount.
 */
export function transferSteps(t) {
  const legs = Array.isArray(t.legs) && t.legs.length === 2 ? t.legs : null;
  if (!legs) return [{ type: t.type, from: t.from, to: t.to }];
  const drawer = { account: "DRAWER", bankAccountId: "", label: "Drawer cash" };
  return [{ type: String(legs[0]), from: t.from, to: drawer }, { type: String(legs[1]), from: drawer, to: t.to }];
}

// posDay: Day desk booking: every step on the POS day, no Analytics shift.
export async function postTransfer({ clientId, t, bankFor, openShift, posDate, userId, decimals, posDay = false }) {
  const shiftId = posDay ? "" : openShift.id;
  const amount = Number((Number(t.cents) / 10 ** decimals).toFixed(decimals));
  if (!(amount > 0)) throw new Error("Bad amount from the POS.");
  const steps = transferSteps(t);
  const plan = steps.map((step, i) => {
    const type = step.type;
    const fromBank = step.from.account === "BANK" ? bankFor(step.from.bankAccountId) : null;
    const toBank = step.to.account === "BANK" ? bankFor(step.to.bankAccountId) : null;
    // Same fields the Internal Transfers screen saves: bankAccountId = the bank side
    // (source for bank → x, destination for x → bank); destination only for bank → bank.
    const bank = type === "BANK_TO_BANK" ? fromBank : fromBank || toBank;
    const dest = type === "BANK_TO_BANK" ? toBank : type === "CASH_TO_BANK" || type === "PETTI_TO_BANK" ? toBank : null;
    const businessDate = !posDay && CASH_LEG.has(type) ? openShift.businessDate : posDate;
    const via = steps.length > 1 ? `${t.from.label} → ${t.to.label} via drawer, step ${i + 1} of ${steps.length}` : "";
    const note = [`POS transfer #${t.no}`, via, t.note || "", posDate].filter(Boolean).join(" · ").slice(0, 300);
    return { type, bank, dest, businessDate, note,
      transferRef: doc(collection(db, "internal_transfers")), transactionRef: doc(collection(db, "transactions")) };
  });
  const shiftRef = posDay ? null : doc(db, "shifts", openShift.id);
  await runTransaction(db, async (tx) => {
    if (shiftRef) {
      const s = await tx.get(shiftRef);
      if (!s.exists() || s.data()?.clientId !== clientId || s.data()?.status !== "OPEN") throw new Error("The shift is no longer open.");
    }
    plan.forEach((x, i) => {
      tx.set(x.transferRef, {
        schemaVersion: 1,
        clientId,
        transferType: x.type,
        amount,
        note: x.note,
        bankAccountId: x.bank?.id || "",
        bankAccountName: x.bank?.accountName || "",
        destinationBankAccountId: x.dest?.id || "",
        destinationBankAccountName: x.dest?.accountName || "",
        paymentMode: transferDocPaymentMode(x.type),
        businessDate: x.businessDate,
        businessDateAt: toBusinessDate(x.businessDate),
        shiftId,
        transactionId: x.transactionRef.id,
        status: "POSTED",
        posRef: t.id,
        posDate,
        createdBy: userId,
        createdAt: serverTimestamp(),
        createdAtMs: Date.now() + i,
      });
      tx.set(x.transactionRef, {
        ...buildTransferTxnFields({
          activeClientId: clientId,
          businessDate: x.businessDate,
          transferType: x.type,
          amount,
          note: x.note,
          shiftId,
          transferId: x.transferRef.id,
          bankAccountId: x.bank?.id || "",
          bankAccountName: x.bank?.accountName || "",
          destinationBankAccountId: x.dest?.id || "",
          destinationBankAccountName: x.dest?.accountName || "",
        }),
        createdBy: userId,
        createdAt: serverTimestamp(),
      });
    });
  });
  return plan.map((x) => x.transferRef.id);
}
