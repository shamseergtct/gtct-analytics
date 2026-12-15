/**
 * Internal transfer fields, shared by the Internal Transfers screen and the POS
 * transfers posted from the Z-Report (moved here unchanged from InternalTransferEntry.jsx).
 */
import { buildTransactionPayload } from "./transactionContract";

export function transferNeedsBankAccount(transferType) {
  return [
    "CASH_TO_BANK",
    "BANK_TO_CASH",
    "BANK_TO_BANK",
    "BANK_TO_PETTI",
    "PETTI_TO_BANK",
  ].includes(transferType);
}

export function isLockerTransfer(transferType) {
  return transferType === "CASH_TO_LOCKER" || transferType === "LOCKER_TO_CASH";
}

export function transferDocPaymentMode(transferType) {
  if (transferNeedsBankAccount(transferType)) return "BANK";
  if (isLockerTransfer(transferType)) return "LOCKER";
  return "PETTI";
}

export function buildTransferTxnFields({
  activeClientId,
  businessDate,
  transferType,
  amount,
  note,
  shiftId,
  transferId,
  bankAccountId = "",
  bankAccountName = "",
  destinationBankAccountId = "",
  destinationBankAccountName = "",
}) {
  const bankLabel = bankAccountName ? ` (${bankAccountName})` : "";
  const destLabel = destinationBankAccountName
    ? ` (${destinationBankAccountName})`
    : "";

  const descriptions = {
    CASH_TO_BANK: `Cash to Bank${bankLabel}`,
    BANK_TO_CASH: `Bank${bankLabel} to Cash`,
    BANK_TO_BANK: `Bank${bankLabel} → Bank${destLabel}`,
    CASH_TO_PETTI: "Cash to Petti",
    PETTI_TO_CASH: "Petti to Cash",
    BANK_TO_PETTI: `Bank${bankLabel} to Petti`,
    PETTI_TO_BANK: `Petti to Bank${bankLabel}`,
    CASH_TO_LOCKER: "Cash to Locker",
    LOCKER_TO_CASH: "Locker to Cash",
  };

  const description =
    String(note || "").trim() || descriptions[transferType] || "Internal transfer";

  // Cash drawer movement only when cash is a leg of the transfer.
  // Locker moves previous/floating cash only — never today's drawer sales cash.
  const cashOutTypes = new Set(["CASH_TO_BANK", "CASH_TO_PETTI"]);
  const cashInTypes = new Set(["BANK_TO_CASH", "PETTI_TO_CASH"]);
  const bankRailTypes = new Set([
    "BANK_TO_BANK",
    "BANK_TO_PETTI",
    "PETTI_TO_BANK",
  ]);
  const lockerTypes = new Set(["CASH_TO_LOCKER", "LOCKER_TO_CASH"]);

  const sourceModeByType = {
    CASH_TO_BANK: "cash",
    BANK_TO_CASH: "bank_transfer",
    BANK_TO_BANK: "bank_transfer",
    CASH_TO_PETTI: "cash",
    PETTI_TO_CASH: "petti",
    BANK_TO_PETTI: "bank_transfer",
    PETTI_TO_BANK: "petti",
    CASH_TO_LOCKER: "cash",
    LOCKER_TO_CASH: "locker",
  };
  const destinationModeByType = {
    CASH_TO_BANK: "bank_transfer",
    BANK_TO_CASH: "cash",
    BANK_TO_BANK: "bank_transfer",
    CASH_TO_PETTI: "petti",
    PETTI_TO_CASH: "cash",
    BANK_TO_PETTI: "petti",
    PETTI_TO_BANK: "bank_transfer",
    CASH_TO_LOCKER: "locker",
    LOCKER_TO_CASH: "cash",
  };

  return {
    ...buildTransactionPayload({
      clientId: activeClientId,
      date: businessDate,
      type: "transfer",
      category: transferType,
      mode: bankRailTypes.has(transferType)
        ? "bank_transfer"
        : lockerTypes.has(transferType)
          ? "locker"
          : "cash",
      partyType: "Internal",
      partyId: null,
      partyName: "Internal Transfer",
      description,
      amountBeforeTax: amount,
      totalAmount: amount,
      amountIn: cashInTypes.has(transferType) ? amount : 0,
      amountOut: cashOutTypes.has(transferType) ? amount : 0,
      status: "POSTED",
      source: "internal_transfer",
      refType: "internal_transfer",
      refId: transferId,
      shiftId,
      internalTransfer: true,
      sourceMode: sourceModeByType[transferType] || "cash",
      destinationMode: destinationModeByType[transferType] || "cash",
      transferType,
      bankAccountId,
      bankAccountName,
      destinationBankAccountId,
      destinationBankAccountName,
    }),
  };
}
