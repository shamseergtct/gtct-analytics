import { roundMoney, numMoney } from "./money.js";
import {
  orderCurrencyDecimals,
  POOL_STATUS,
} from "./restaurantDeliveryOrders.js";

/** External bill sale types (centralized). */
export const EXTERNAL_SALE_TYPES = [
  { value: "DELIVERY", label: "Delivery" },
  { value: "DINE_IN", label: "Dine In" },
  { value: "PICK_UP", label: "Pick Up" },
];

const SALE_TYPE_SET = new Set(EXTERNAL_SALE_TYPES.map((item) => item.value));

export const DEFAULT_DELIVERY_COMMISSION = {
  enabled: false,
  rate: 0,
  type: "DELIVERY_CHARGE",
  tiers: [],
};

/**
 * Commission types (one per delivery boy):
 *  DELIVERY_CHARGE — % of the delivery charge, per bill (original; default for old docs)
 *  BILL_TOTAL      — % of the full bill amount (delivery charge included), per bill
 *  DAILY_TARGET    — fixed amount by the boy's delivered total for the business day;
 *                    the highest range reached is paid (not added up)
 */
export const COMMISSION_TYPE_DELIVERY_CHARGE = "DELIVERY_CHARGE";
export const COMMISSION_TYPE_BILL_TOTAL = "BILL_TOTAL";
export const COMMISSION_TYPE_DAILY_TARGET = "DAILY_TARGET";
export const COMMISSION_TYPES = [
  COMMISSION_TYPE_DELIVERY_CHARGE,
  COMMISSION_TYPE_BILL_TOTAL,
  COMMISSION_TYPE_DAILY_TARGET,
];
export const MAX_COMMISSION_TIERS = 20; // same limit as the POS

export function normalizeCommissionType(value) {
  const type = String(value || "").trim().toUpperCase();
  return COMMISSION_TYPES.includes(type) ? type : COMMISSION_TYPE_DELIVERY_CHARGE;
}

/** Valid ranges only, sorted by "from" amount; duplicate "from" keeps the last one. */
export function normalizeCommissionTiers(raw) {
  if (!Array.isArray(raw)) return [];
  const byFrom = new Map();
  for (const tier of raw.slice(0, MAX_COMMISSION_TIERS)) {
    const fromAmount = numMoney(tier?.fromAmount);
    const amount = numMoney(tier?.amount);
    if (!(fromAmount > 0) || !(amount >= 0)) continue;
    byFrom.set(fromAmount, { fromAmount, amount });
  }
  return [...byFrom.values()].sort((a, b) => a.fromAmount - b.fromAmount);
}

/** Highest range reached by `total`, or null. */
export function dailyTargetTierFor(total, tiers) {
  let reached = null;
  for (const tier of normalizeCommissionTiers(tiers)) {
    if (numMoney(total) + 1e-9 >= tier.fromAmount) reached = tier;
  }
  return reached;
}

export function normalizeExternalSaleType(value) {
  const key = String(value || "")
    .trim()
    .toUpperCase()
    .replaceAll(" ", "_")
    .replaceAll("-", "_");
  if (key === "DINEIN") return "DINE_IN";
  if (key === "PICKUP" || key === "TAKEAWAY") return "PICK_UP";
  return SALE_TYPE_SET.has(key) ? key : "";
}

export function externalSaleTypeLabel(value) {
  const key = normalizeExternalSaleType(value);
  return EXTERNAL_SALE_TYPES.find((item) => item.value === key)?.label || key || "—";
}

export function isDeliverySaleType(value) {
  return normalizeExternalSaleType(value) === "DELIVERY";
}

/**
 * Bill numbers are whole integers only: digits, no decimals, letters, or spaces.
 * Non-digits are stripped; leading zeros are removed (e.g. "001" → "1").
 */
export function normalizeBillNumber(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  const stripped = digits.replace(/^0+/, "");
  return stripped || "";
}

/** Keep only digit characters while typing (does not strip leading zeros yet). */
export function sanitizeBillNumberInput(value) {
  return String(value || "").replace(/\D/g, "");
}

export function isValidBillNumber(value) {
  const normalized = normalizeBillNumber(value);
  return Boolean(normalized) && /^\d+$/.test(normalized) && normalized.length <= 12;
}

/** Screen order for billing terminal cards (Setup ↑↓). */
export function compareBillingTerminals(a, b) {
  const orderA = Number(a?.sortOrder);
  const orderB = Number(b?.sortOrder);
  const hasA = Number.isFinite(orderA);
  const hasB = Number.isFinite(orderB);
  if (hasA && hasB && orderA !== orderB) return orderA - orderB;
  if (hasA && !hasB) return -1;
  if (!hasA && hasB) return 1;
  return String(a?.name || "").localeCompare(String(b?.name || ""));
}

export function sortBillingTerminals(terminals = []) {
  return [...terminals].sort(compareBillingTerminals);
}

/**
 * Persistent terminal color identity for Bill Entry theming.
 * Stored on billing_terminals.color as a palette id (e.g. "green").
 * Presentation tokens only — no business/calculation impact.
 */
export const TERMINAL_COLOR_PALETTE = [
  {
    id: "blue",
    label: "Blue",
    accent: "#3b82f6",
    accentSoft: "rgba(59, 130, 246, 0.22)",
    tint: "rgba(37, 99, 235, 0.12)",
    border: "rgba(59, 130, 246, 0.45)",
    ring: "rgba(59, 130, 246, 0.35)",
    chip: "rgba(59, 130, 246, 0.18)",
  },
  {
    id: "green",
    label: "Green",
    accent: "#22c55e",
    accentSoft: "rgba(34, 197, 94, 0.22)",
    tint: "rgba(22, 163, 74, 0.12)",
    border: "rgba(34, 197, 94, 0.45)",
    ring: "rgba(34, 197, 94, 0.35)",
    chip: "rgba(34, 197, 94, 0.18)",
  },
  {
    id: "purple",
    label: "Purple",
    accent: "#a855f7",
    accentSoft: "rgba(168, 85, 247, 0.22)",
    tint: "rgba(147, 51, 234, 0.12)",
    border: "rgba(168, 85, 247, 0.45)",
    ring: "rgba(168, 85, 247, 0.35)",
    chip: "rgba(168, 85, 247, 0.18)",
  },
  {
    id: "orange",
    label: "Orange",
    accent: "#f97316",
    accentSoft: "rgba(249, 115, 22, 0.22)",
    tint: "rgba(234, 88, 12, 0.12)",
    border: "rgba(249, 115, 22, 0.45)",
    ring: "rgba(249, 115, 22, 0.35)",
    chip: "rgba(249, 115, 22, 0.18)",
  },
  {
    id: "teal",
    label: "Teal",
    accent: "#14b8a6",
    accentSoft: "rgba(20, 184, 166, 0.22)",
    tint: "rgba(13, 148, 136, 0.12)",
    border: "rgba(20, 184, 166, 0.45)",
    ring: "rgba(20, 184, 166, 0.35)",
    chip: "rgba(20, 184, 166, 0.18)",
  },
  {
    id: "rose",
    label: "Rose",
    accent: "#f43f5e",
    accentSoft: "rgba(244, 63, 94, 0.22)",
    tint: "rgba(225, 29, 72, 0.12)",
    border: "rgba(244, 63, 94, 0.45)",
    ring: "rgba(244, 63, 94, 0.35)",
    chip: "rgba(244, 63, 94, 0.18)",
  },
  {
    id: "amber",
    label: "Amber",
    accent: "#f59e0b",
    accentSoft: "rgba(245, 158, 11, 0.22)",
    tint: "rgba(217, 119, 6, 0.12)",
    border: "rgba(245, 158, 11, 0.45)",
    ring: "rgba(245, 158, 11, 0.35)",
    chip: "rgba(245, 158, 11, 0.18)",
  },
  {
    id: "cyan",
    label: "Cyan",
    accent: "#06b6d4",
    accentSoft: "rgba(6, 182, 212, 0.22)",
    tint: "rgba(8, 145, 178, 0.12)",
    border: "rgba(6, 182, 212, 0.45)",
    ring: "rgba(6, 182, 212, 0.35)",
    chip: "rgba(6, 182, 212, 0.18)",
  },
];

const TERMINAL_COLOR_BY_ID = new Map(
  TERMINAL_COLOR_PALETTE.map((entry) => [entry.id, entry])
);

export function isValidTerminalColorId(value) {
  return TERMINAL_COLOR_BY_ID.has(String(value || "").trim().toLowerCase());
}

export function normalizeTerminalColorId(value) {
  const key = String(value || "").trim().toLowerCase();
  return TERMINAL_COLOR_BY_ID.has(key) ? key : "";
}

/** First unused palette id; cycles predictably when all are taken. */
export function pickNextTerminalColorId(existingTerminals = []) {
  const used = new Set(
    existingTerminals
      .map((row) => normalizeTerminalColorId(row?.color))
      .filter(Boolean)
  );
  const unused = TERMINAL_COLOR_PALETTE.find((entry) => !used.has(entry.id));
  if (unused) return unused.id;
  const index = existingTerminals.length % TERMINAL_COLOR_PALETTE.length;
  return TERMINAL_COLOR_PALETTE[index].id;
}

/**
 * Resolve theme tokens for a terminal.
 * Uses stored color when valid; otherwise a stable fallback from sort index
 * (does not mutate — persistence is handled separately).
 */
export function getTerminalTheme(terminal, fallbackIndex = 0) {
  const stored = normalizeTerminalColorId(terminal?.color);
  const id =
    stored ||
    TERMINAL_COLOR_PALETTE[
      Math.abs(Number(fallbackIndex) || 0) % TERMINAL_COLOR_PALETTE.length
    ].id;
  return TERMINAL_COLOR_BY_ID.get(id) || TERMINAL_COLOR_PALETTE[0];
}

/**
 * Parse a bill number as a whole-number sequence (digits only).
 * Used for start/end range checks and missing-bill detection.
 */
export function parseBillSequence(value) {
  const normalized = normalizeBillNumber(value);
  if (!/^\d+$/.test(normalized)) return null;
  const n = Number(normalized);
  return Number.isSafeInteger(n) ? n : null;
}

const MAX_BILL_RANGE_SPAN = 5000;

/**
 * Find missing whole-number bill sequences between start and end
 * for the given entered bills (voided bills do not count as present).
 */
export function findMissingBillNumbers({
  startBillNumber,
  endBillNumber,
  bills = [],
}) {
  const start = parseBillSequence(startBillNumber);
  const end = parseBillSequence(endBillNumber);
  if (start == null || end == null) {
    throw new Error("Start and last bill numbers must be whole numbers (digits only).");
  }
  if (end < start) {
    throw new Error("Last bill number must be greater than or equal to the starting bill number.");
  }
  if (end - start + 1 > MAX_BILL_RANGE_SPAN) {
    throw new Error(
      `Bill range is too large (max ${MAX_BILL_RANGE_SPAN} bills). Narrow the start/last numbers.`
    );
  }

  const present = new Set();
  for (const bill of bills) {
    if (bill?.voided === true) continue;
    const seq = parseBillSequence(bill?.billNumber);
    if (seq != null && seq >= start && seq <= end) {
      present.add(seq);
    }
  }

  const missing = [];
  for (let seq = start; seq <= end; seq += 1) {
    if (!present.has(seq)) missing.push(String(seq));
  }

  return {
    start,
    end,
    expectedCount: end - start + 1,
    enteredCount: present.size,
    missingCount: missing.length,
    missing,
  };
}

/** Deterministic doc id for per-terminal daily bill range. */
export function externalTerminalBillRangeDocId({
  clientId,
  businessDate,
  terminalId,
}) {
  return [
    slugPart(clientId),
    slugPart(businessDate),
    slugPart(terminalId),
  ].join("__");
}

/** Safe Firestore doc id fragment. */
function slugPart(value) {
  return String(value || "")
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
}

/**
 * Deterministic unique key:
 * client + businessDate + terminal + billNumber
 * (same bill no on different terminals is allowed)
 */
export function externalSalesBillDocId({
  clientId,
  businessDate,
  terminalId,
  billNumber,
}) {
  const bill = normalizeBillNumber(billNumber);
  return [
    slugPart(clientId),
    slugPart(businessDate),
    slugPart(terminalId),
    slugPart(bill) || "bill",
  ].join("__");
}

/**
 * Per-delivery-boy commission settings.
 * Prefer top-level commissionEnabled / commissionRate on the delivery boy doc.
 * Falls back to nested deliveryCommission for older docs.
 */
export function resolveDeliveryBoyCommission(deliveryBoy) {
  if (!deliveryBoy || typeof deliveryBoy !== "object") {
    return { ...DEFAULT_DELIVERY_COMMISSION };
  }
  const nested = deliveryBoy.deliveryCommission;
  const enabled =
    deliveryBoy.commissionEnabled != null
      ? Boolean(deliveryBoy.commissionEnabled)
      : Boolean(nested?.enabled);
  const rawRate =
    deliveryBoy.commissionRate != null
      ? deliveryBoy.commissionRate
      : nested?.rate;
  const rate = Math.max(0, numMoney(rawRate));
  return {
    enabled,
    rate: Number.isFinite(rate) ? rate : 0,
    type: normalizeCommissionType(deliveryBoy.commissionType),
    tiers: normalizeCommissionTiers(deliveryBoy.commissionTiers),
  };
}

/** Short label for lists, e.g. "10% of delivery", "1% of bill", "Daily target (3)". */
export function describeDeliveryBoyCommission(deliveryBoy) {
  const c = resolveDeliveryBoyCommission(deliveryBoy);
  if (!c.enabled) return "Off";
  if (c.type === COMMISSION_TYPE_BILL_TOTAL) return `${c.rate}% of bill`;
  if (c.type === COMMISSION_TYPE_DAILY_TARGET) {
    return `Daily target (${c.tiers.length} range${c.tiers.length === 1 ? "" : "s"})`;
  }
  return `${c.rate}% of delivery`;
}

/** @deprecated Use resolveDeliveryBoyCommission — shop-level commission removed. */
export function resolveDeliveryCommissionSettings(settingsOrBoy) {
  if (settingsOrBoy?.deliveryCommission && settingsOrBoy.commissionEnabled == null) {
    const raw = settingsOrBoy.deliveryCommission;
    return {
      enabled: Boolean(raw?.enabled),
      rate: Math.max(0, numMoney(raw?.rate)) || 0,
    };
  }
  return resolveDeliveryBoyCommission(settingsOrBoy);
}

export const EXTERNAL_SALES_SOURCE = "EXTERNAL_BILL_ENTRY";
export const EXTERNAL_ENTRY_SOURCE_MANUAL = "MANUAL";
/** Bills entered from GTCT Delivery Entry (offline-first PWA). */
export const EXTERNAL_ENTRY_SOURCE_DELIVERY_APP = "DELIVERY_APP";

export const EXTERNAL_PAYMENT_MODES = [
  "CASH",
  "BANK",
  "CREDIT",
  "DELIVERY_ACCOUNT",
  "SPLIT",
];
export const DELIVERY_ACCOUNT_PAYMENT = "DELIVERY_ACCOUNT";
export const SPLIT_PAYMENT = "SPLIT";

/**
 * Payment options a delivery boy may use in Delivery Entry.
 * Values: DELIVERY_ACCOUNT | CASH | BANK:<accountId>
 *
 * @param {{ includeInactiveBanks?: boolean, includeReserveBanks?: boolean }} [options]
 * Edit UI should pass includeInactiveBanks / includeReserveBanks true to list all accounts.
 * Delivery Entry runtime should leave both false (active operational only).
 */
export function buildDeliveryBoyPaymentModeChoices({
  deliveryBoyName = "",
  bankAccounts = [],
  includeInactiveBanks = false,
  includeReserveBanks = false,
} = {}) {
  const boyLabel = String(deliveryBoyName || "").trim() || "Delivery account";
  const banks = (Array.isArray(bankAccounts) ? bankAccounts : [])
    .filter((row) => row?.id)
    .filter((row) => (includeInactiveBanks ? true : row.isActive !== false))
    .filter((row) => {
      if (includeReserveBanks) return true;
      const type = String(row.accountType || "")
        .trim()
        .toUpperCase();
      return type !== "RESERVE";
    })
    .sort((a, b) =>
      String(a.accountName || a.bankName || "").localeCompare(
        String(b.accountName || b.bankName || "")
      )
    )
    .map((row) => {
      const type = String(row.accountType || "")
        .trim()
        .toUpperCase();
      const isReserve = type === "RESERVE";
      const inactive = row.isActive === false;
      return {
        value: `BANK:${row.id}`,
        label: String(row.accountName || row.bankName || row.id).trim(),
        kind: "bank",
        bankAccountId: String(row.id),
        isReserve,
        inactive,
        // Only active operational banks can be used for Delivery Entry payments.
        canAssign: !isReserve && !inactive,
      };
    });

  return [
    {
      value: DELIVERY_ACCOUNT_PAYMENT,
      label: boyLabel,
      kind: "delivery",
      canAssign: true,
    },
    {
      value: "CASH",
      label: "Cash",
      kind: "cash",
      canAssign: true,
    },
    ...banks,
  ];
}

/**
 * Resolve enabled payment mode values for a delivery boy.
 * Missing / empty assignedPaymentModes → all choices enabled (legacy).
 * Legacy assignedPaymentAccountIds → delivery + cash + those banks.
 */
export function resolveDeliveryBoyAssignedPaymentModes(
  deliveryBoy,
  bankAccounts = []
) {
  const choices = buildDeliveryBoyPaymentModeChoices({
    deliveryBoyName: deliveryBoy?.name,
    bankAccounts,
  });
  const allValues = choices.map((row) => row.value);

  if (deliveryBoy?.assignedPaymentModesConfigured === true) {
    return (Array.isArray(deliveryBoy.assignedPaymentModes)
      ? deliveryBoy.assignedPaymentModes
      : []
    )
      .map((value) => String(value || "").trim())
      .filter((value) => allValues.includes(value));
  }

  if (
    Array.isArray(deliveryBoy?.assignedPaymentModes) &&
    deliveryBoy.assignedPaymentModes.length
  ) {
    return deliveryBoy.assignedPaymentModes
      .map((value) => String(value || "").trim())
      .filter((value) => allValues.includes(value));
  }

  const legacyBanks = Array.isArray(deliveryBoy?.assignedPaymentAccountIds)
    ? deliveryBoy.assignedPaymentAccountIds.map(String).filter(Boolean)
    : [];
  if (legacyBanks.length) {
    return [
      DELIVERY_ACCOUNT_PAYMENT,
      "CASH",
      ...legacyBanks
        .filter((id) => bankAccounts.some((row) => row.id === id))
        .map((id) => `BANK:${id}`),
    ];
  }

  return allValues;
}

export function isDeliveryBoyPaymentModeAllowed(
  deliveryBoy,
  paymentSelection,
  bankAccounts = []
) {
  const allowed = new Set(
    resolveDeliveryBoyAssignedPaymentModes(deliveryBoy, bankAccounts)
  );
  const key = String(paymentSelection || "").trim();
  if (!key) return false;
  if (key === DELIVERY_ACCOUNT_PAYMENT || key === "CASH") {
    return allowed.has(key);
  }
  if (key.toUpperCase().startsWith("BANK:")) {
    return allowed.has(key) || allowed.has(`BANK:${key.slice(5)}`);
  }
  return allowed.has(key);
}

/** Delivery bills owed by the boy (vs paid directly to the shop). */
export function isDeliveryBoyAccountPayment(billOrMode) {
  if (billOrMode && typeof billOrMode === "object") {
    const mode = String(billOrMode.paymentMode || "")
      .trim()
      .toUpperCase();
    // Explicit delivery-boy account payment — do not require saleType
    // (dashboard list rows may omit it).
    if (mode === DELIVERY_ACCOUNT_PAYMENT) return true;
    // Cash / bank / credit / split are shop-collected.
    if (mode) return false;
    // Legacy delivery bills with no mode were on the boy's account.
    return normalizeExternalSaleType(billOrMode.saleType) === "DELIVERY";
  }
  const mode = String(billOrMode || "")
    .trim()
    .toUpperCase();
  return !mode || mode === DELIVERY_ACCOUNT_PAYMENT;
}

export function externalPaymentModeLabel(bill) {
  const mode = String(bill?.paymentMode || "").toUpperCase();
  const deliveryBoyName = String(bill?.deliveryBoyNameSnapshot || "").trim();
  if (mode === "DELIVERY_ACCOUNT" || isDeliveryBoyAccountPayment(bill)) {
    return deliveryBoyName || "Delivery";
  }
  if (mode === SPLIT_PAYMENT || mode === "SPLIT") {
    const cash = numMoney(bill?.paidCash);
    const bank = numMoney(bill?.paidBank);
    const bankName = String(bill?.bankAccountNameSnapshot || "").trim();
    const bankPart = bankName ? `Bank (${bankName}) ${bank}` : `Bank ${bank}`;
    return `Split · Cash ${cash} + ${bankPart}`;
  }
  if (mode === "BANK") {
    return bill?.bankAccountNameSnapshot || "Bank";
  }
  if (mode === "CREDIT") return "Credit";
  if (mode === "CASH" || !mode) {
    return "Cash";
  }
  return mode;
}

/**
 * Amount a delivery boy owes for a day's delivery bills.
 * Bill amount already includes delivery charge — do not add charge again.
 * Payable = boy-account bills − commission on all of that boy's delivery bills
 * (including cash/bank/credit paid to the shop — commission is still earned).
 *
 * Also returns day totals for the Collect summary:
 *   totalAmount = all delivery bills
 *   shopPaidAmount / shopCollectionAmount = cash/bank paid to shop
 *   creditAmount = credit tender
 */
export function deliveryBoyPayableFromBills(
  bills = [],
  deliveryBoyId,
  deliveryBoy = null
) {
  const boyId = String(deliveryBoyId || "").trim();
  let accountGross = 0;
  let totalCommission = 0;
  let accountBillCount = 0;
  let totalAmount = 0;
  let shopPaidAmount = 0;
  let creditAmount = 0;
  let totalBills = 0;
  for (const bill of bills) {
    if (!boyId || bill.voided === true) continue;
    if (normalizeExternalSaleType(bill.saleType) !== "DELIVERY") continue;
    if (bill.deliveryBoyId !== boyId) continue;
    const amount = numMoney(bill.billAmount);
    // Use saved commission, or recompute from delivery charge / bill total.
    const billCommission = effectiveDeliveryBillCommission(
      bill,
      deliveryBoy
    );
    totalBills += 1;
    totalAmount += amount;
    // Match Daily List: commission on every delivery bill for the boy,
    // even when the customer paid the shop (cash/bank/credit).
    totalCommission += billCommission;
    if (isDeliveryBoyAccountPayment(bill)) {
      accountGross += amount;
      accountBillCount += 1;
      continue;
    }
    // Paid directly to shop (cash/bank/credit/split) does not add to boy payable.
    const mode = String(bill.paymentMode || "")
      .trim()
      .toUpperCase();
    if (mode === "CREDIT") creditAmount += amount;
    else shopPaidAmount += amount;
  }
  const grossAmount = roundMoney(accountGross);
  // Daily target commission (fixed amount by day's delivered total), on top of per-bill.
  const targetBonusAmount = dailyTargetCommission(bills, boyId).total;
  totalCommission += targetBonusAmount;
  const totalCommissionAmount = roundMoney(totalCommission);
  const shopCollectionAmount = roundMoney(shopPaidAmount);
  const creditTotal = roundMoney(creditAmount);
  return {
    billCount: accountBillCount,
    totalBills,
    grossAmount,
    totalAmount: roundMoney(totalAmount),
    // Cash + bank paid to shop (excludes credit).
    shopPaidAmount: shopCollectionAmount,
    shopCollectionAmount,
    creditAmount: creditTotal,
    // Back-compat alias: shop cash/bank + credit.
    shopAndCreditPaidAmount: roundMoney(shopCollectionAmount + creditTotal),
    // Display / Daily List alignment (all delivery bills).
    totalCommissionAmount,
    // Part of totalCommissionAmount that comes from daily target ranges.
    targetBonusAmount,
    // Deducted from Collect payable (all delivery bills for the boy).
    commissionAmount: totalCommissionAmount,
    payableAmount: roundMoney(
      Math.max(0, grossAmount - totalCommissionAmount)
    ),
  };
}

/**
 * Per-delivery-boy Collect summary rows for a business date.
 * Columns: total amount, credit/shop paid, commission, balance to collect.
 */
export function summarizeDeliveryBoysForCollection({
  bills = [],
  collections = [],
} = {}) {
  const boyIds = new Set();
  for (const bill of bills) {
    if (bill?.voided === true) continue;
    if (normalizeExternalSaleType(bill.saleType) !== "DELIVERY") continue;
    if (bill.deliveryBoyId) boyIds.add(bill.deliveryBoyId);
  }
  for (const row of collections) {
    if (row?.deliveryBoyId) boyIds.add(row.deliveryBoyId);
  }

  const rows = [];
  for (const deliveryBoyId of boyIds) {
    const outstanding = deliveryBoyOutstandingPayable({
      bills,
      collections,
      deliveryBoyId,
    });
    const nameFromBill =
      bills.find(
        (bill) =>
          bill.deliveryBoyId === deliveryBoyId &&
          bill.voided !== true &&
          normalizeExternalSaleType(bill.saleType) === "DELIVERY"
      )?.deliveryBoyNameSnapshot || "";
    const nameFromCollection =
      collections.find((row) => row.deliveryBoyId === deliveryBoyId)
        ?.deliveryBoyNameSnapshot || "";
    rows.push({
      deliveryBoyId,
      deliveryBoyName: nameFromBill || nameFromCollection || "—",
      bills: outstanding.totalBills,
      totalAmount: outstanding.totalAmount,
      shopPaidAmount: outstanding.shopPaidAmount,
      shopCollectionAmount: outstanding.shopCollectionAmount,
      creditAmount: outstanding.creditAmount,
      // Same total as Daily List Delivery Boy Summary commission.
      commission: outstanding.totalCommissionAmount,
      targetBonus: outstanding.targetBonusAmount || 0,
      balance: outstanding.remainingPayable,
      alreadyCollected: outstanding.alreadyCollected,
    });
  }

  return rows.sort((a, b) =>
    String(a.deliveryBoyName).localeCompare(String(b.deliveryBoyName))
  );
}

/** Non-voided credit-tender bills (for Daily List credit report). */
export function listExternalCreditBills(bills = []) {
  return bills
    .filter((bill) => {
      if (bill?.voided === true) return false;
      return (
        String(bill?.paymentMode || "")
          .trim()
          .toUpperCase() === "CREDIT"
      );
    })
    .sort((a, b) =>
      String(a.billNumber || "").localeCompare(String(b.billNumber || ""), undefined, {
        numeric: true,
        sensitivity: "base",
      })
    );
}

/**
 * Remaining amount still to collect after prior collection rows for the same boy/day.
 * excludeCollectionId: ignore that row (used while editing it).
 */
export function deliveryBoyOutstandingPayable({
  bills = [],
  collections = [],
  deliveryBoyId,
  excludeCollectionId = "",
  deliveryBoy = null,
} = {}) {
  const base = deliveryBoyPayableFromBills(bills, deliveryBoyId, deliveryBoy);
  const boyId = String(deliveryBoyId || "").trim();
  const skipId = String(excludeCollectionId || "").trim();
  let alreadyCollected = 0;
  for (const row of collections) {
    if (!boyId || row.deliveryBoyId !== boyId) continue;
    if (skipId && row.id === skipId) continue;
    alreadyCollected += numMoney(row.paidCash) + numMoney(row.paidBank);
  }
  alreadyCollected = roundMoney(alreadyCollected);
  const remainingPayable = roundMoney(
    Math.max(0, base.payableAmount - alreadyCollected)
  );
  return {
    ...base,
    alreadyCollected,
    remainingPayable,
    // Form default payable is only what is still outstanding
    payableAmount: remainingPayable,
  };
}

/**
 * Commission to use for Collect / summaries.
 * Prefer the amount saved on the bill; if that is 0 but the bill (or boy) has
 * an active % rule and a delivery charge / bill total, recompute from the order.
 */
export function effectiveDeliveryBillCommission(
  bill,
  deliveryBoy = null,
  decimals = 3
) {
  const dec =
    Number.isInteger(Number(bill?.currencyDecimals)) &&
    Number(bill.currencyDecimals) >= 0 &&
    Number(bill.currencyDecimals) <= 4
      ? Number(bill.currencyDecimals)
      : decimals;
  const saved = roundMoney(numMoney(bill?.commissionAmount), dec);
  if (saved > 0) return saved;
  if (!isDeliverySaleType(bill?.saleType)) return 0;
  if (bill?.commissionEnabled === false) return 0;

  const billLooksConfigured =
    bill?.commissionEnabled === true ||
    bill?.commissionRate != null ||
    Boolean(bill?.commissionType);
  let setting = billLooksConfigured
    ? resolveDeliveryBoyCommission(bill)
    : resolveDeliveryBoyCommission(deliveryBoy);
  if (
    (!setting.enabled ||
      (setting.type !== COMMISSION_TYPE_DAILY_TARGET && setting.rate <= 0)) &&
    deliveryBoy
  ) {
    const boySetting = resolveDeliveryBoyCommission(deliveryBoy);
    if (boySetting.enabled) setting = boySetting;
  }
  if (!setting.enabled) return 0;
  // Daily target is summed once per day elsewhere — not per bill.
  if (setting.type === COMMISSION_TYPE_DAILY_TARGET) return 0;

  return calculateDeliveryCommission({
    saleType: bill.saleType || "DELIVERY",
    deliveryCharge: bill.deliveryCharge,
    billAmount: bill.billAmount,
    commissionEnabled: true,
    commissionRate: setting.rate,
    commissionType: setting.type,
    commissionTiers: setting.tiers,
    decimals: dec,
  }).commissionAmount;
}

/**
 * Copy delivery charges from restaurant shop orders onto Analytics bills that
 * were saved without a charge (so Collect can compute % of delivery).
 */
export function enrichExternalBillsWithShopOrderCharges(
  bills = [],
  shopOrders = [],
  { businessDate = "", deliveryBoyId = "" } = {}
) {
  const day = String(businessDate || "").slice(0, 10);
  const boyId = String(deliveryBoyId || "").trim();
  const candidates = [];
  for (const order of shopOrders) {
    if (day && String(order?.businessDate || "").slice(0, 10) !== day) continue;
    if (boyId && String(order?.claimedByDeliveryBoyId || "") !== boyId) continue;
    if (
      order?.status !== POOL_STATUS.DELIVERED &&
      order?.status !== POOL_STATUS.CLAIMED
    ) {
      continue;
    }
    if (!(Number(order?.deliveryChargeCents) > 0)) continue;
    candidates.push(order);
  }
  if (!candidates.length) return bills;

  const used = new Set();
  return bills.map((bill) => {
    if (numMoney(bill?.deliveryCharge) > 0) return bill;
    if (boyId && String(bill?.deliveryBoyId || "") !== boyId) return bill;
    if (normalizeExternalSaleType(bill?.saleType) !== "DELIVERY") return bill;

    const billNo = normalizeBillNumber(bill?.billNumber);
    let match =
      billNo &&
      candidates.find(
        (order) =>
          !used.has(order.id) &&
          normalizeBillNumber(order.orderNumber) === billNo
      );
    if (!match) {
      const amount = numMoney(bill?.billAmount);
      match = candidates.find((order) => {
        if (used.has(order.id)) return false;
        const dec = orderCurrencyDecimals(order);
        const orderAmt = roundMoney(
          Number(order.totalCents || 0) / 10 ** dec,
          dec
        );
        return Math.abs(orderAmt - amount) < 0.5 / 10 ** Math.max(dec, 1);
      });
    }
    if (!match) return bill;
    used.add(match.id);
    const dec = orderCurrencyDecimals(match);
    const charge = roundMoney(
      Number(match.deliveryChargeCents || 0) / 10 ** dec,
      dec
    );
    return {
      ...bill,
      deliveryCharge: charge,
      currencyDecimals:
        bill.currencyDecimals != null ? bill.currencyDecimals : dec,
    };
  });
}

/** Commission from delivered restaurant shop orders (same math as the rider app). */
export function commissionFromRestaurantShopOrders({
  shopOrders = [],
  deliveryBoyId,
  deliveryBoy = null,
  businessDate = "",
  decimals = 3,
} = {}) {
  const boyId = String(deliveryBoyId || "").trim();
  const day = String(businessDate || "").slice(0, 10);
  const setting = resolveDeliveryBoyCommission(deliveryBoy);
  if (!boyId || !setting.enabled) return 0;

  const dayOrders = [];
  for (const order of shopOrders) {
    if (day && String(order?.businessDate || "").slice(0, 10) !== day) continue;
    if (String(order?.claimedByDeliveryBoyId || "") !== boyId) continue;
    if (order?.status !== POOL_STATUS.DELIVERED) continue;
    dayOrders.push(order);
  }
  if (!dayOrders.length) return 0;

  if (setting.type === COMMISSION_TYPE_DAILY_TARGET) {
    const synthetic = dayOrders.map((order) => {
      const dec = orderCurrencyDecimals(order);
      return {
        voided: false,
        saleType: "DELIVERY",
        deliveryBoyId: boyId,
        businessDate: day,
        billAmount: Number(order.totalCents || 0) / 10 ** dec,
        commissionEnabled: true,
        commissionType: COMMISSION_TYPE_DAILY_TARGET,
        commissionTiers: setting.tiers,
        updatedAtMs: Number(order.updatedAtMs || order.deliveredAtMs || 0),
      };
    });
    return dailyTargetCommission(synthetic, boyId).total;
  }

  let total = 0;
  for (const order of dayOrders) {
    const dec = orderCurrencyDecimals(order);
    total += calculateDeliveryCommission({
      saleType: "DELIVERY",
      deliveryCharge: Number(order.deliveryChargeCents || 0) / 10 ** dec,
      billAmount: Number(order.totalCents || 0) / 10 ** dec,
      commissionEnabled: true,
      commissionRate: setting.rate,
      commissionType: setting.type,
      commissionTiers: setting.tiers,
      decimals: dec,
    }).commissionAmount;
  }
  return roundMoney(total, decimals);
}

/**
 * Per-bill commission.
 * DELIVERY_CHARGE (default, unchanged): % of delivery charge.
 * BILL_TOTAL: % of the full bill amount (delivery charge included).
 * DAILY_TARGET: 0 per bill — paid once per day by dailyTargetCommission();
 *   the bill keeps a snapshot of the ranges.
 * Old callers that pass no commissionType get exactly the original result.
 */
export function calculateDeliveryCommission({
  saleType,
  deliveryCharge,
  billAmount,
  commissionEnabled,
  commissionRate,
  commissionType,
  commissionTiers,
  decimals,
}) {
  if (!isDeliverySaleType(saleType) || !commissionEnabled) {
    return {
      commissionEnabled: false,
      commissionRate: 0,
      commissionAmount: 0,
    };
  }
  const type = normalizeCommissionType(commissionType);
  const rate = Math.max(0, numMoney(commissionRate));
  if (type === COMMISSION_TYPE_DAILY_TARGET) {
    return {
      commissionEnabled: true,
      commissionRate: 0,
      commissionAmount: 0,
      commissionType: type,
      commissionTiers: normalizeCommissionTiers(commissionTiers),
    };
  }
  if (type === COMMISSION_TYPE_BILL_TOTAL) {
    const base = Math.max(0, numMoney(billAmount));
    return {
      commissionEnabled: true,
      commissionRate: rate,
      commissionAmount: roundMoney((base * rate) / 100, decimals),
      commissionType: type,
    };
  }
  const charge = Math.max(0, numMoney(deliveryCharge));
  const amount = roundMoney((charge * rate) / 100, decimals);
  const out = {
    commissionEnabled: true,
    commissionRate: rate,
    commissionAmount: amount,
  };
  if (commissionType != null) out.commissionType = type;
  return out;
}

/** Extra bill/submission fields recording the commission type (none when commission is off). */
export function commissionTypeFields(snap) {
  const type = String(snap?.commissionType || "").toUpperCase();
  if (type === COMMISSION_TYPE_BILL_TOTAL) return { commissionType: type };
  if (type === COMMISSION_TYPE_DAILY_TARGET) {
    return { commissionType: type, commissionTiers: normalizeCommissionTiers(snap.commissionTiers) };
  }
  // Explicit original type: clears a type left on a bill edited after the boy's type changed.
  if (type === COMMISSION_TYPE_DELIVERY_CHARGE) {
    return { commissionType: type, commissionTiers: [] };
  }
  return {};
}

/**
 * Daily target commission for one boy, from his saved bills.
 * Per business date: total of his non-voided DELIVERY bills saved as DAILY_TARGET,
 * ranges taken from the latest such bill that day; the highest range reached is paid.
 * Returns { total, days:[{businessDate, deliveredTotal, amount, tier, nextTier}] }.
 */
export function dailyTargetCommission(bills = [], deliveryBoyId) {
  const boyId = String(deliveryBoyId || "").trim();
  const byDate = new Map();
  for (const bill of bills) {
    if (!boyId || bill?.voided === true) continue;
    if (normalizeExternalSaleType(bill.saleType) !== "DELIVERY") continue;
    if (bill.deliveryBoyId !== boyId) continue;
    if (bill.commissionEnabled === false) continue;
    if (String(bill.commissionType || "").toUpperCase() !== COMMISSION_TYPE_DAILY_TARGET) continue;
    const date = String(bill.businessDate || "").slice(0, 10);
    if (!byDate.has(date)) byDate.set(date, { total: 0, tiers: [], at: -Infinity });
    const day = byDate.get(date);
    day.total += numMoney(bill.billAmount);
    const at = Number(bill.updatedAtMs || bill.createdAtMs || 0);
    if (at >= day.at) {
      day.at = at;
      day.tiers = normalizeCommissionTiers(bill.commissionTiers);
    }
  }
  const days = [];
  let total = 0;
  for (const [businessDate, day] of [...byDate.entries()].sort()) {
    const deliveredTotal = roundMoney(day.total);
    const tier = dailyTargetTierFor(deliveredTotal, day.tiers);
    const nextTier = day.tiers.find((t) => t.fromAmount > deliveredTotal + 1e-9) || null;
    const amount = roundMoney(tier ? tier.amount : 0);
    total += amount;
    days.push({ businessDate, deliveredTotal, amount, tier, nextTier });
  }
  return { total: roundMoney(total), days };
}

/**
 * Cash / bank / credit / delivery-boy-account totals for non-voided bills.
 * Shop tenders (cash/bank/credit) are paid at the counter; delivery account
 * is owed by the boy until Collect.
 */
export function summarizeExternalBillTenders(bills = []) {
  const summary = {
    billCount: 0,
    cashTotal: 0,
    bankTotal: 0,
    creditTotal: 0,
    deliveryAccountTotal: 0,
    shopGrossTotal: 0,
    grossTotal: 0,
    bankByAccount: {},
  };

  for (const bill of bills) {
    if (bill?.voided === true) continue;
    const amount = numMoney(bill.billAmount);
    if (amount <= 0) continue;

    summary.billCount += 1;
    summary.grossTotal += amount;

    if (isDeliveryBoyAccountPayment(bill)) {
      summary.deliveryAccountTotal += amount;
      continue;
    }

    const mode = String(bill.paymentMode || "")
      .trim()
      .toUpperCase();

    if (mode === "SPLIT") {
      const cashPart = numMoney(bill.paidCash);
      const bankPart = numMoney(bill.paidBank);
      summary.cashTotal += cashPart;
      summary.bankTotal += bankPart;
      summary.shopGrossTotal += cashPart + bankPart;
      if (bankPart !== 0) {
        const accountId =
          String(bill.bankAccountId || "").trim() || "_unassigned";
        if (!summary.bankByAccount[accountId]) {
          summary.bankByAccount[accountId] = {
            bankAccountId: accountId === "_unassigned" ? "" : accountId,
            bankAccountName: bill.bankAccountNameSnapshot || "Bank",
            amount: 0,
          };
        }
        summary.bankByAccount[accountId].amount += bankPart;
      }
    } else if (mode === "BANK") {
      summary.bankTotal += amount;
      summary.shopGrossTotal += amount;
      const accountId = String(bill.bankAccountId || "").trim() || "_unassigned";
      if (!summary.bankByAccount[accountId]) {
        summary.bankByAccount[accountId] = {
          bankAccountId: accountId === "_unassigned" ? "" : accountId,
          bankAccountName: bill.bankAccountNameSnapshot || "Bank",
          amount: 0,
        };
      }
      summary.bankByAccount[accountId].amount += amount;
    } else if (mode === "CREDIT") {
      summary.creditTotal += amount;
      summary.shopGrossTotal += amount;
    } else {
      // CASH (or blank on non-delivery)
      summary.cashTotal += amount;
      summary.shopGrossTotal += amount;
    }
  }

  summary.cashTotal = roundMoney(summary.cashTotal);
  summary.bankTotal = roundMoney(summary.bankTotal);
  summary.creditTotal = roundMoney(summary.creditTotal);
  summary.deliveryAccountTotal = roundMoney(summary.deliveryAccountTotal);
  summary.shopGrossTotal = roundMoney(summary.shopGrossTotal);
  summary.grossTotal = roundMoney(summary.grossTotal);
  summary.bankByAccount = Object.values(summary.bankByAccount).map((row) => ({
    ...row,
    amount: roundMoney(row.amount),
  }));

  return summary;
}

/** Cash/bank received from delivery-boy Collect settlements. */
export function summarizeDeliveryBoyCollections(collections = []) {
  let cashTotal = 0;
  let bankTotal = 0;
  let settledTotal = 0;
  const bankByAccount = {};

  for (const row of collections) {
    const cash = Math.max(0, numMoney(row.paidCash));
    const bank = Math.max(0, numMoney(row.paidBank));
    cashTotal += cash;
    bankTotal += bank;
    settledTotal += cash + bank;
    if (bank > 0) {
      const accountId = String(row.bankAccountId || "").trim() || "_unassigned";
      if (!bankByAccount[accountId]) {
        bankByAccount[accountId] = {
          bankAccountId: accountId === "_unassigned" ? "" : accountId,
          bankAccountName: row.bankAccountNameSnapshot || "Bank",
          amount: 0,
        };
      }
      bankByAccount[accountId].amount += bank;
    }
  }

  return {
    cashTotal: roundMoney(cashTotal),
    bankTotal: roundMoney(bankTotal),
    settledTotal: roundMoney(settledTotal),
    bankByAccount: Object.values(bankByAccount).map((row) => ({
      ...row,
      amount: roundMoney(row.amount),
    })),
  };
}

/**
 * Delivery commission paid via Collect (expense from cash/bank).
 * For Day Summary tally: treat paid commission as collected into the same
 * tender it was paid from (cash or selected bank), matching Net Sale.
 */
export function summarizePaidDeliveryCommissions(collections = []) {
  let cashTotal = 0;
  let bankTotal = 0;
  let paidTotal = 0;
  const bankByAccount = {};

  for (const row of collections) {
    if (row?.commissionPaid !== true) continue;
    const amount = Math.max(0, numMoney(row.commissionPaidAmount));
    if (amount <= 0) continue;
    paidTotal += amount;
    const mode = String(row.commissionPaidMode || "CASH")
      .trim()
      .toUpperCase();
    if (mode === "BANK" || mode.startsWith("BANK")) {
      bankTotal += amount;
      const accountId =
        String(row.commissionPaidBankAccountId || "").trim() || "_unassigned";
      if (!bankByAccount[accountId]) {
        bankByAccount[accountId] = {
          bankAccountId: accountId === "_unassigned" ? "" : accountId,
          bankAccountName: row.commissionPaidBankAccountName || "Bank",
          amount: 0,
        };
      }
      bankByAccount[accountId].amount += amount;
    } else {
      cashTotal += amount;
    }
  }

  return {
    cashTotal: roundMoney(cashTotal),
    bankTotal: roundMoney(bankTotal),
    paidTotal: roundMoney(paidTotal),
    bankByAccount: Object.values(bankByAccount).map((row) => ({
      ...row,
      amount: roundMoney(row.amount),
    })),
  };
}

export function summarizeExternalBills(bills = []) {
  const summary = {
    totalBills: 0,
    totalSales: 0,
    creditSales: 0,
    netSales: 0,
    grossSales: 0,
    deliveryBills: 0,
    dineInBills: 0,
    pickUpBills: 0,
    totalDeliveryCharges: 0,
    totalCommission: 0,
    byTerminal: {},
    byDeliveryBoy: {},
  };

  for (const bill of bills) {
    if (bill?.voided === true) continue;
    const amount = numMoney(bill.billAmount);
    const charge = numMoney(bill.deliveryCharge);
    const commission = numMoney(bill.commissionAmount);
    const type = normalizeExternalSaleType(bill.saleType);
    const mode = String(bill.paymentMode || "")
      .trim()
      .toUpperCase();

    summary.totalBills += 1;
    summary.totalSales += amount;
    summary.totalDeliveryCharges += charge;
    summary.totalCommission += commission;
    // Credit tender only — Delivery Boy Account is not credit.
    if (mode === "CREDIT") summary.creditSales += amount;

    if (type === "DELIVERY") summary.deliveryBills += 1;
    else if (type === "DINE_IN") summary.dineInBills += 1;
    else if (type === "PICK_UP") summary.pickUpBills += 1;

    const terminalKey = bill.terminalId || "unknown";
    if (!summary.byTerminal[terminalKey]) {
      summary.byTerminal[terminalKey] = {
        terminalId: bill.terminalId || "",
        terminalName: bill.terminalNameSnapshot || "—",
        bills: 0,
        sales: 0,
      };
    }
    summary.byTerminal[terminalKey].bills += 1;
    summary.byTerminal[terminalKey].sales += amount;

    if (type === "DELIVERY" && bill.deliveryBoyId) {
      const boyKey = bill.deliveryBoyId;
      if (!summary.byDeliveryBoy[boyKey]) {
        summary.byDeliveryBoy[boyKey] = {
          deliveryBoyId: bill.deliveryBoyId,
          deliveryBoyName: bill.deliveryBoyNameSnapshot || "—",
          bills: 0,
          sales: 0,
          deliveryCharges: 0,
          commission: 0,
        };
      }
      summary.byDeliveryBoy[boyKey].bills += 1;
      summary.byDeliveryBoy[boyKey].sales += amount;
      summary.byDeliveryBoy[boyKey].deliveryCharges += charge;
      summary.byDeliveryBoy[boyKey].commission += commission;
    }
  }

  summary.totalSales = roundMoney(summary.totalSales);
  summary.creditSales = roundMoney(summary.creditSales);
  // Gross includes credit; Net is everything else (cash/bank/delivery account).
  summary.grossSales = summary.totalSales;
  summary.netSales = roundMoney(
    Math.max(0, summary.grossSales - summary.creditSales)
  );
  summary.totalDeliveryCharges = roundMoney(summary.totalDeliveryCharges);
  // Daily target commission per boy (paid once per day, not on any single bill).
  for (const boyKey of Object.keys(summary.byDeliveryBoy)) {
    const bonus = dailyTargetCommission(bills, boyKey).total;
    if (bonus > 0) {
      summary.byDeliveryBoy[boyKey].commission = roundMoney(
        summary.byDeliveryBoy[boyKey].commission + bonus
      );
      summary.byDeliveryBoy[boyKey].targetBonus = bonus;
      summary.totalCommission += bonus;
    }
  }
  summary.totalCommission = roundMoney(summary.totalCommission);

  return summary;
}
