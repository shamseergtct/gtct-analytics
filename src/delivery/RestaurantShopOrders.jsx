import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  collection,
  onSnapshot,
  query,
  where,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "../firebase";
import {
  calculateDeliveryCommission,
  dailyTargetTierFor,
  resolveDeliveryBoyCommission,
} from "../utils/externalSales.js";
import {
  formatMoney,
  parseMoneyInput,
  roundMoney,
  toMinorUnits,
} from "../utils/money.js";
import {
  PAYMENT_STATUS,
  POOL_STATUS,
  RESTAURANT_DELIVERY_ORDERS,
  formatPoolMoney,
  orderCurrencyDecimals,
  paymentStatusLabel,
  poolStatusLabel,
} from "../utils/restaurantDeliveryOrders.js";
import { readDeliveryNav, writeDeliveryNav } from "./deliveryNavMemory.js";

const acceptOrderFn = httpsCallable(functions, "acceptRestaurantDeliveryOrder");
const updateStatusFn = httpsCallable(functions, "updateRestaurantDeliveryStatus");
const reportPaymentFn = httpsCallable(functions, "reportRestaurantDeliveryPayment");
const requestReleaseFn = httpsCallable(functions, "requestReleaseRestaurantDeliveryOrder");
const requestUndoFn = httpsCallable(functions, "requestUndoDeliveredRestaurantDeliveryOrder");
const UNDO_REASONS = ["Pressed by mistake", "Customer not reached", "Wrong bill"];
const RELEASE_REASONS = ["Too far / busy", "Bike problem", "Customer not answering", "Wrong rider"];

const TABS = [
  { id: "new", label: "New" },
  { id: "view", label: "View" },
  { id: "delivered", label: "Delivered" },
];

const PAYMENT_OPTIONS = [
  { value: PAYMENT_STATUS.CASH_WITH_BOY, label: "Cash collected by me" },
  { value: PAYMENT_STATUS.SHOP_PAID_REPORTED, label: "Paid at shop" },
  { value: PAYMENT_STATUS.CREDIT_REPORTED, label: "Customer credit" },
];

/**
 * Status words on the rider's card. Labels only:
 * - the shop gave the order to the rider → "Assigned by shop" (the rider did not accept it)
 * - the shop marked it delivered → "Delivered · by shop"
 */
function riderStatusLabel(order, tab) {
  const status = String(order?.status || "");
  const byShop = Boolean(order?.posAssignedByShop || order?.assignedByShop);
  if (tab !== "new" && status === "CLAIMED" && byShop) return "Assigned by shop";
  if (status === "DELIVERED" && String(order?.deliveryLifecycle?.by || "").toUpperCase() === "SHOP") {
    return "Delivered · by shop";
  }
  return poolStatusLabel(status);
}

function tokenLabel(order) {
  const raw = order?.tokenNumber ?? order?.token_number ?? order?.token;
  const n = Number(raw);
  if (!Number.isFinite(n) || String(raw).trim() === "") return null;
  return `TOKEN ${String(Math.trunc(n)).padStart(3, "0")}`;
}

function normalizeAddressPart(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^block\s+/i, "")
    .replace(/^road\s+/i, "")
    .replace(/\s+/g, "");
}

function matchesAddressFilter(order, blockFilter, roadFilter) {
  const blockQ = normalizeAddressPart(blockFilter);
  const roadQ = normalizeAddressPart(roadFilter);
  if (!blockQ && !roadQ) return true;
  const block = normalizeAddressPart(order?.blockNumber);
  const road = normalizeAddressPart(order?.roadNumber);
  if (blockQ && !block.includes(blockQ)) return false;
  if (roadQ && !road.includes(roadQ)) return false;
  return true;
}

function sameBlock(order, blockValue) {
  const target = normalizeAddressPart(blockValue);
  if (!target) return false;
  return normalizeAddressPart(order?.blockNumber) === target;
}

function sameRoad(order, roadValue) {
  const target = normalizeAddressPart(roadValue);
  if (!target) return false;
  return normalizeAddressPart(order?.roadNumber) === target;
}

function compareByRoadNumber(a, b) {
  const roadA = Number(a?.roadNumber);
  const roadB = Number(b?.roadNumber);
  if (Number.isFinite(roadA) && Number.isFinite(roadB) && roadA !== roadB) {
    return roadA - roadB;
  }
  return String(a?.roadNumber || "").localeCompare(
    String(b?.roadNumber || ""),
    undefined,
    { numeric: true, sensitivity: "base" }
  );
}

function addressLine(order) {
  return [
    order.blockNumber && `Block ${order.blockNumber}`,
    order.roadNumber && `Road ${order.roadNumber}`,
    order.buildingNumber && `Building ${order.buildingNumber}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Customer name, tap-to-call phone and full address (shown before and after accept). */
function CustomerDetails({ order }) {
  const phone = String(order.customerPhone || "").trim();
  const telHref = phone ? `tel:${phone.replace(/[^0-9+]/g, "")}` : "";
  const address = addressLine(order);
  return (
    <div className="mt-3 space-y-1.5 rounded-2xl bg-white/[0.03] px-3 py-2.5 ring-1 ring-white/10">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">
            Customer
          </div>
          <div className="truncate text-sm font-semibold text-white">
            {order.customerName || "—"}
          </div>
        </div>
        {phone ? (
          <a
            href={telHref}
            className="shrink-0 rounded-xl bg-teal-500/15 px-3 py-2 text-sm font-semibold tabular-nums text-teal-100 ring-1 ring-teal-400/30"
          >
            📞 {phone}
          </a>
        ) : (
          <span className="shrink-0 text-xs text-slate-500">No phone</span>
        )}
      </div>
      <div>
        <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">
          Address
        </div>
        <div className="text-sm text-slate-200">{address || "Address not entered"}</div>
        {order.addressNote ? (
          <div className="text-xs text-amber-200/90">{order.addressNote}</div>
        ) : null}
      </div>
      {order.orderNote ? (
        <div className="rounded-xl bg-amber-400/10 px-2.5 py-1.5 ring-1 ring-amber-300/30">
          <div className="text-[10px] font-medium uppercase tracking-wide text-amber-200/80">
            Order note
          </div>
          <div className="text-sm font-semibold text-amber-100">📝 {order.orderNote}</div>
        </div>
      ) : null}
    </div>
  );
}

/** POS stores split as "Order N" in instructions when the cart is split. */
function lineSplitNo(line) {
  const direct = Number(line?.splitNo);
  if (Number.isFinite(direct) && direct >= 1) return Math.trunc(direct);
  for (const raw of line?.instructions || []) {
    const match = String(raw || "").trim().match(/^Order\s+(\d+)$/i);
    if (match) return Number(match[1]);
  }
  return null;
}

function lineDisplayInstructions(line) {
  return (line?.instructions || []).filter(
    (raw) => !/^Order\s+\d+$/i.test(String(raw || "").trim())
  );
}

/** Group bill lines like POS Review Order: Order 1 / Order 2 with subtotals. */
function groupBillLines(lines) {
  const list = Array.isArray(lines) ? lines : [];
  const splitNos = [
    ...new Set(list.map((line) => lineSplitNo(line)).filter((n) => n != null)),
  ].sort((a, b) => a - b);
  if (splitNos.length < 2) {
    return [{ splitNo: null, lines: list, subtotalCents: null }];
  }
  return splitNos.map((splitNo) => {
    const groupLines = list.filter((line) => lineSplitNo(line) === splitNo);
    const subtotalCents = groupLines.reduce(
      (sum, line) => sum + Number(line.lineTotalCents || 0),
      0
    );
    return { splitNo, lines: groupLines, subtotalCents };
  });
}

function orderAmount(order) {
  const decimals = orderCurrencyDecimals(order);
  return Number(order?.totalCents || 0) / 10 ** decimals;
}

function orderDeliveryCharge(order) {
  const decimals = orderCurrencyDecimals(order);
  return Number(order?.deliveryChargeCents || 0) / 10 ** decimals;
}

function orderCommission(order, deliveryBoy) {
  // The rider's GTCT Analytics commission (also used by the POS rider settlement).
  // Daily target pays 0 per order; it is added once per day in summarizeShopOrders.
  const setting = resolveDeliveryBoyCommission(deliveryBoy);
  return calculateDeliveryCommission({
    saleType: "DELIVERY",
    deliveryCharge: orderDeliveryCharge(order),
    billAmount: orderAmount(order),
    commissionEnabled: setting.enabled,
    commissionRate: setting.rate,
    commissionType: setting.type,
    commissionTiers: setting.tiers,
    decimals: orderCurrencyDecimals(order),
  }).commissionAmount;
}

/** Daily target commission: highest range reached per business day, summed. */
function dailyTargetTotal(orders, deliveryBoy) {
  const setting = resolveDeliveryBoyCommission(deliveryBoy);
  if (!setting.enabled || setting.type !== "DAILY_TARGET") return 0;
  const byDay = new Map();
  for (const order of orders) {
    const day = String(order?.businessDate || "").slice(0, 10);
    byDay.set(day, (byDay.get(day) || 0) + orderAmount(order));
  }
  let total = 0;
  for (const dayTotal of byDay.values()) {
    total += dailyTargetTierFor(dayTotal, setting.tiers)?.amount || 0;
  }
  return total;
}

function commissionLabel(setting) {
  if (setting.type === "DAILY_TARGET") return "daily target";
  if (setting.type === "BILL_TOTAL") return `${setting.rate}% of bill`;
  return `${setting.rate}% of delivery`;
}

function paymentBucket(status) {
  switch (String(status || "")) {
    case PAYMENT_STATUS.CASH_WITH_BOY:
      return "collection";
    case PAYMENT_STATUS.SHOP_PAID_REPORTED:
    case PAYMENT_STATUS.PAID_CONFIRMED:
    case PAYMENT_STATUS.PARTIAL_SHOP:
      return "shopPaid";
    case PAYMENT_STATUS.CREDIT_REPORTED:
    case PAYMENT_STATUS.CREDIT_APPROVED:
      return "credit";
    default:
      return "unmarked";
  }
}

function paymentChip(status) {
  const bucket = paymentBucket(status);
  if (bucket === "collection") {
    return { label: "Collection", className: "bg-teal-500/15 text-teal-200 ring-1 ring-teal-500/30" };
  }
  if (bucket === "shopPaid") {
    return { label: "Shop paid", className: "bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-500/30" };
  }
  if (bucket === "credit") {
    return { label: "Credit", className: "bg-orange-500/15 text-orange-200 ring-1 ring-orange-500/30" };
  }
  return { label: paymentStatusLabel(status), className: "bg-white/5 text-slate-300 ring-1 ring-white/10" };
}

/** Shop cashier settlement mirrored from POS (cash / bank / credit). */
function resolveShopPayment(order) {
  const shop = order?.shopPayment || {};
  const status = String(
    shop.status || order?.paymentStatus || order?.shopPaymentStatus || ""
  ).toUpperCase();
  const cashCents = Number(shop.cashCents || 0);
  const bankCents = Number(shop.bankCents || 0);
  const creditCents = Number(shop.creditCents || 0);
  const report = String(order?.paymentReport?.status || "").toUpperCase();

  if (status === "PAID" || report === PAYMENT_STATUS.PAID_CONFIRMED) {
    const parts = [];
    if (cashCents > 0) parts.push("Cash");
    if (bankCents > 0) parts.push("Bank");
    if (!parts.length) parts.push("Paid");
    return {
      settled: true,
      kind: "PAID",
      label: parts.length === 1 ? `Paid · ${parts[0]}` : `Paid · ${parts.join(" + ")}`,
      reportType: PAYMENT_STATUS.SHOP_PAID_REPORTED,
      cashCents,
      bankCents,
      creditCents,
    };
  }
  if (status === "CREDIT" || report === PAYMENT_STATUS.CREDIT_APPROVED) {
    return {
      settled: true,
      kind: "CREDIT",
      label: "Paid · Credit",
      reportType: PAYMENT_STATUS.CREDIT_REPORTED,
      cashCents,
      bankCents,
      creditCents,
    };
  }
  if (status === "PARTIAL") {
    const parts = [];
    if (cashCents > 0) parts.push("Cash");
    if (bankCents > 0) parts.push("Bank");
    if (creditCents > 0) parts.push("Credit");
    return {
      settled: false,
      kind: "PARTIAL",
      label: parts.length ? `Partial · ${parts.join(" + ")}` : "Partial at shop",
      reportType: PAYMENT_STATUS.PARTIAL_SHOP,
      cashCents,
      bankCents,
      creditCents,
    };
  }
  return {
    settled: false,
    kind: "UNPAID",
    label: "",
    reportType: "",
    cashCents,
    bankCents,
    creditCents,
  };
}

const SPLIT_PART_TEXT = {
  cash: {
    WITH_RIDER: ["With you · hand over to shop", "text-teal-200 bg-teal-500/10 ring-teal-400/25"],
    HANDED_OVER: ["Handed over ✓", "text-emerald-200 bg-emerald-500/10 ring-emerald-400/25"],
  },
  shopPaid: {
    PENDING: ["Waiting for cashier", "text-amber-200 bg-amber-500/10 ring-amber-400/25"],
    CONFIRMED: ["Confirmed by shop ✓", "text-emerald-200 bg-emerald-500/10 ring-emerald-400/25"],
  },
  credit: {
    PENDING: ["Waiting for approval", "text-amber-200 bg-amber-500/10 ring-amber-400/25"],
    APPROVED: ["Approved ✓", "text-emerald-200 bg-emerald-500/10 ring-emerald-400/25"],
    REJECTED: ["Rejected · change the payment", "text-rose-200 bg-rose-500/10 ring-rose-400/30"],
  },
};

/** Shop's review of a multiple payment: one line per part (cash / shop paid / credit). */
function SplitReviewStatus({ order }) {
  const review = order?.splitReview;
  const report = order?.paymentReport || {};
  const status = String(report.status || "").toUpperCase();
  const total = Number(order?.totalCents || 0);
  // What the rider reported now, as parts (single mode = the whole bill in one part).
  const multi = report.multi === true || status === PAYMENT_STATUS.PARTIAL_SHOP;
  const expected = multi
    ? { cashCents: report.cashCents, shopPaidCents: report.shopPaidCents, creditCents: report.creditCents }
    : status === PAYMENT_STATUS.SHOP_PAID_REPORTED
      ? { cashCents: 0, shopPaidCents: total, creditCents: 0 }
      : status === PAYMENT_STATUS.CREDIT_REPORTED
        ? { cashCents: 0, shopPaidCents: 0, creditCents: total }
        : null;
  // Show the shop's review only while it is about what the rider reported now.
  const same = (k) => Number(review?.[k] || 0) === Number(expected?.[k] || 0);
  if (!review || !expected || !same("cashCents") || !same("shopPaidCents") || !same("creditCents")) return null;
  const rows = [
    ["Cash", "cash", review.cashCents],
    ["Shop paid", "shopPaid", review.shopPaidCents],
    ["Credit", "credit", review.creditCents],
  ].filter(([, key]) => review[key] && review[key] !== "NONE");
  if (!rows.length) return null;
  return (
    <div className="mt-3 space-y-1.5 rounded-2xl border border-white/10 bg-white/[0.03] p-3">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
        {multi ? "Multiple payment · shop review" : "Shop review"}
      </div>
      {rows.map(([label, key, cents]) => {
        const [text, cls] = SPLIT_PART_TEXT[key]?.[review[key]] || [review[key], "text-slate-300 bg-white/5 ring-white/10"];
        return (
          <div key={key} className="flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-300">
              {label} <span className="tabular-nums text-slate-400">{formatPoolMoney(order, Number(cents || 0))}</span>
            </span>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${cls}`}>{text}</span>
          </div>
        );
      })}
      {review.credit === "REJECTED" && review.creditRejectNote ? (
        <p className="text-[11px] text-rose-200/90">Shop: {review.creditRejectNote}</p>
      ) : null}
    </div>
  );
}

function DeliveredTotals({ summary, currencyDecimals, currencyCode, posSyncAt = 0 }) {
  const money = (value) => {
    const formatted = formatMoney(value, currencyDecimals);
    return currencyCode ? `${formatted} ${currencyCode}` : formatted;
  };
  // How fresh the shop's figures are (POS sync heartbeat, about once a minute).
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);
  const syncAgeMs = posSyncAt ? nowMs - Number(posSyncAt) : Infinity;
  const stale = !summary.fromShop || syncAgeMs > 150000;
  const syncTime = posSyncAt
    ? new Date(Number(posSyncAt)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "";
  const countMismatch = summary.fromShop && summary.count !== summary.phoneCount;
  const rows = summary.fromShop
    ? [
        { label: "Order total", value: summary.all },
        { label: "Cash collection", value: summary.collection },
        { label: "Paid at shop", value: summary.shopPaid },
        { label: "Customer credit", value: summary.credit },
        ...(summary.unmarked > 0 ? [{ label: "Payment not set (ask the shop)", value: summary.unmarked }] : []),
        ...(summary.alreadyCollected > 0
          ? [{ label: "Already collected by shop", value: summary.alreadyCollected }]
          : []),
        { label: "Commission to deduct", value: summary.commission },
        ...(summary.commissionPaid > 0
          ? [{ label: "Commission already deducted", value: summary.commissionPaid }]
          : []),
      ]
    : [
    { label: "Order total", value: summary.all },
    { label: "Cash collection", value: summary.collection },
    { label: "Paid at shop", value: summary.shopPaid },
    { label: "Customer credit", value: summary.credit },
    ...(summary.unmarked > 0 ? [{ label: "Payment not marked", value: summary.unmarked }] : []),
    { label: "Commission", value: summary.commission },
    ...(summary.commissionPaid > 0
      ? [{ label: "Commission paid", value: summary.commissionPaid }]
      : []),
    ...(summary.alreadySettled > 0
      ? [{ label: "Already settled with shop", value: summary.alreadySettled }]
      : []),
      ];
  const shopOwesRider = summary.balanceToShop < 0;
  return (
    <section className="space-y-4">
      <div className="rounded-3xl border border-white/10 bg-gradient-to-br from-slate-900 via-slate-900 to-teal-950/40 p-5 shadow-[0_20px_50px_rgba(0,0,0,0.35)]">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-teal-300/80">
          Settlement overview
        </p>
        <p className="mt-3 text-sm text-slate-400">
          {summary.count
            ? `${summary.count} delivered order${summary.count === 1 ? "" : "s"}`
            : "No delivered orders yet"}
        </p>
        <p
          className={`mt-1 text-xs font-semibold ${
            stale ? "text-amber-300" : "text-emerald-300/90"
          }`}
        >
          {!summary.fromShop
            ? "Estimate — the shop's figures have not arrived yet"
            : stale
              ? `Not up to date${syncTime ? ` (shop last updated ${syncTime})` : ""} — figures may change`
              : `Shop figures · updated ${syncTime}`}
        </p>
        {countMismatch ? (
          <p className="mt-1 text-xs font-semibold text-amber-300">
            The shop has {summary.count} delivered bill{summary.count === 1 ? "" : "s"}; this phone shows{" "}
            {summary.phoneCount}. The totals above are the shop's.
          </p>
        ) : null}
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-2xl bg-teal-500/10 px-4 py-4 ring-1 ring-teal-400/25">
            <div className="text-[11px] font-medium uppercase tracking-wide text-teal-200/80">
              Collection
            </div>
            <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-white">
              {money(summary.collection)}
            </div>
          </div>
          <div className="rounded-2xl bg-orange-500/10 px-4 py-4 ring-1 ring-orange-400/25">
            <div className="text-[11px] font-medium uppercase tracking-wide text-orange-200/80">
              {shopOwesRider ? "Shop owes you" : "Balance to shop"}
            </div>
            <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-white">
              {money(Math.abs(summary.balanceToShop))}
            </div>
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-3xl border border-white/10 bg-slate-950/70">
        <div className="border-b border-white/10 px-4 py-3">
          <h3 className="text-sm font-semibold text-white">Breakdown</h3>
        </div>
        <ul className="divide-y divide-white/5">
          {rows.map((row) => (
            <li
              key={row.label}
              className="flex items-center justify-between gap-3 px-4 py-3.5 text-sm"
            >
              <span className="text-slate-400">{row.label}</span>
              <span className="font-semibold tabular-nums text-slate-100">
                {money(row.value)}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/**
 * How one delivered order's money splits, in minor units. Both sources are used:
 * - the shop's own records from the POS (authoritative for what the shop received:
 *   counter cash/bank, credit, and cash the rider already handed in), and
 * - the rider's report (authoritative for the cash he collected himself).
 * Anything neither source explains is "not yet marked".
 */
export function splitDeliveredOrder(order) {
  // The shop POS is the source of truth for money: use its exact split when it sent one.
  const pm = order?.posMoney;
  if (pm && Number(pm.v) === 1) {
    const collected = Math.max(0, Number(pm.collectedCents || 0));
    return {
      total: Math.max(0, Number(pm.totalCents || 0)),
      riderCash: Math.max(0, Number(pm.riderCashCents || 0)),
      riderHanded: collected,
      riderShopCash: collected,
      commissionOffset: 0,
      shopPaid: Math.max(0, Number(pm.shopPaidCents || 0)),
      credit: Math.max(0, Number(pm.creditCents || 0)),
      unmarked: Math.max(0, Number(pm.notSetCents || 0)),
      fromShop: true,
    };
  }
  const total = Math.max(0, Math.round(Number(order?.totalCents || 0)));
  const shop = order?.shopPayment || {};
  const posCredit = Math.max(0, Number(shop.creditCents || 0));
  const hasSource = shop.counterCents != null;
  // Older POS versions do not say which recorded cash came from the rider.
  const counter = Math.max(
    0,
    hasSource ? Number(shop.counterCents || 0) : Number(shop.cashCents || 0) + Number(shop.bankCents || 0)
  );
  // Gross custody cleared via rider (invoice allocation). May include commission offset.
  const riderHandedGross = hasSource ? Math.max(0, Number(shop.riderCashCents || 0)) : 0;
  // Physical cash/bank the shop received. Falls back to gross for older snapshots.
  const riderShopCashRaw =
    hasSource && shop.riderShopCashCents != null
      ? Math.max(0, Number(shop.riderShopCashCents || 0))
      : riderHandedGross;
  const riderCommissionOffsetRaw =
    hasSource && shop.riderCommissionOffsetCents != null
      ? Math.max(0, Number(shop.riderCommissionOffsetCents || 0))
      : Math.max(0, riderHandedGross - riderShopCashRaw);
  const report = order?.paymentReport || {};
  const status = String(report.status || "").toUpperCase();
  const hasSplit =
    (report.multi === true || status === PAYMENT_STATUS.PARTIAL_SHOP) &&
    ["cashCents", "shopPaidCents", "creditCents"].some((k) => report[k] != null);

  let riderCash = 0;
  let shopPaid = counter;
  let credit = posCredit;
  if (hasSplit) {
    riderCash = Math.max(0, Number(report.cashCents || 0));
    if (!counter) shopPaid = Math.max(0, Number(report.shopPaidCents || 0));
    if (!posCredit) credit = Math.max(0, Number(report.creditCents || 0));
  } else if (status === PAYMENT_STATUS.CASH_WITH_BOY) {
    riderCash = Math.max(0, total - counter - posCredit);
  } else if (status === PAYMENT_STATUS.SHOP_PAID_REPORTED || status === PAYMENT_STATUS.PAID_CONFIRMED) {
    if (!counter && !riderHandedGross) shopPaid = Math.max(0, total - posCredit);
  } else if (status === PAYMENT_STATUS.CREDIT_REPORTED || status === PAYMENT_STATUS.CREDIT_APPROVED) {
    if (!posCredit) credit = Math.max(0, total - counter);
  }
  // Gross handed (or rider report) is proof of what he collected from the customer.
  riderCash = Math.max(riderCash, riderHandedGross);
  // The shop's records win: never count more than the order total.
  riderCash = Math.min(riderCash, Math.max(0, total - shopPaid - credit));
  const handed = Math.min(riderHandedGross, riderCash);
  const handedShopCash = Math.min(riderShopCashRaw, handed);
  const commissionOffset = Math.min(
    riderCommissionOffsetRaw,
    Math.max(0, handed - handedShopCash)
  );
  const unmarked = Math.max(0, total - riderCash - shopPaid - credit);
  return {
    total,
    riderCash,
    riderHanded: handed,
    riderShopCash: handedShopCash,
    commissionOffset,
    shopPaid,
    credit,
    unmarked,
  };
}

/**
 * Day totals straight from the shop POS (Rider cash → Balance to pay) for this
 * rider and shift date. null when the POS has not sent them (older POS / offline).
 */
function shopDayTotals(orders, businessDate, deliveredCount = orders.length) {
  const day = String(businessDate || "").slice(0, 10);
  let best = null;
  let bestRev = -1;
  let bestAt = -1;
  for (const o of orders) {
    const d = o?.posRiderDay;
    if (!d || Number(d.v) !== 1 || String(d.businessDate || "") !== day) continue;
    // Newest totals win: the POS stamps each version ("rev"); older POS builds
    // have none, then the most recently updated order decides.
    const rev = Number(d.rev || 0);
    const at = Number(o.updatedAt || o.publishedAt || 0);
    if (rev > bestRev || (rev === bestRev && at > bestAt)) {
      best = d;
      bestRev = rev;
      bestAt = at;
    }
  }
  if (!best) return null;
  const decimals = best.currencyDecimals != null ? Number(best.currencyDecimals) : orderCurrencyDecimals(orders[0]);
  const scale = 10 ** decimals;
  const m = (cents) => roundMoney(Number(cents || 0) / scale, decimals);
  return {
    fromShop: true,
    count: Number(best.billCount || 0),
    phoneCount: deliveredCount,
    all: m(best.totalCents),
    collection: m(best.riderCashCents),
    alreadyCollected: m(best.collectedCents),
    alreadySettled: m(best.collectedCents),
    shopPaid: m(best.shopPaidCents),
    credit: m(best.creditCents),
    unmarked: m(best.notSetCents),
    commission: m(best.commissionDueCents),
    commissionPaid: m(best.commissionDeductedCents),
    balanceToShop: m(best.balanceCents),
  };
}

function summarizeShopOrders(orders, deliveryBoy) {
  let collection = 0;
  let alreadySettled = 0;
  let commissionPaid = 0;
  let shopPaid = 0;
  let credit = 0;
  let unmarked = 0;
  let commission = 0;
  let all = 0;
  let decimals = 2;
  for (const order of orders) {
    decimals = orderCurrencyDecimals(order);
    const scale = 10 ** decimals;
    const parts = splitDeliveredOrder(order);
    all += parts.total / scale;
    collection += parts.riderCash / scale;
    // Physical shop cash only — commission deduct is tracked separately.
    alreadySettled += parts.riderShopCash / scale;
    commissionPaid += parts.commissionOffset / scale;
    shopPaid += parts.shopPaid / scale;
    credit += parts.credit / scale;
    unmarked += parts.unmarked / scale;
    commission += orderCommission(order, deliveryBoy);
  }
  commission += dailyTargetTotal(orders, deliveryBoy);
  collection = roundMoney(collection, decimals);
  alreadySettled = roundMoney(alreadySettled, decimals);
  commissionPaid = roundMoney(commissionPaid, decimals);
  shopPaid = roundMoney(shopPaid, decimals);
  credit = roundMoney(credit, decimals);
  unmarked = roundMoney(unmarked, decimals);
  commission = roundMoney(commission, decimals);
  all = roundMoney(all, decimals);
  // alreadySettled is physical shop cash (net of commission deduct).
  // Always subtract earned commission so paid deduct settles to 0, and unpaid
  // commission still shows as "shop owes you".
  const balanceToShop = roundMoney(
    collection - alreadySettled - commission,
    decimals
  );
  return {
    count: orders.length,
    collection,
    alreadySettled,
    commissionPaid,
    shopPaid,
    credit,
    unmarked,
    commission,
    all,
    // Negative = the shop owes the rider (e.g. unpaid commission).
    balanceToShop,
  };
}

function buildPaymentPayload(order, form) {
  const decimals = orderCurrencyDecimals(order);
  const totalCents = Number(order.totalCents || 0);

  if (form.multi) {
    const cashCents = toMinorUnits(parseMoneyInput(form.cashAmount, decimals), decimals);
    const shopPaidCents = toMinorUnits(
      parseMoneyInput(form.shopPaidAmount, decimals),
      decimals
    );
    const creditCents = toMinorUnits(
      parseMoneyInput(form.creditAmount, decimals),
      decimals
    );
    const sum = cashCents + shopPaidCents + creditCents;
    if (cashCents < 0 || shopPaidCents < 0 || creditCents < 0) {
      return { error: "Payment amounts cannot be negative." };
    }
    if (sum <= 0) {
      return { error: "Enter at least one payment amount." };
    }
    if (sum !== totalCents) {
      return {
        error: `Split amounts must equal ${formatPoolMoney(order)}.`,
      };
    }
    const used = [cashCents > 0, shopPaidCents > 0, creditCents > 0].filter(Boolean)
      .length;
    if (used < 2) {
      return { error: "Multiple payment needs at least two modes." };
    }
    return {
      reportType: PAYMENT_STATUS.PARTIAL_SHOP,
      multi: true,
      cashCents,
      shopPaidCents,
      creditCents,
    };
  }

  if (!form.mode) {
    return { error: "Select a payment mode." };
  }
  return {
    reportType: form.mode,
    multi: false,
    cashCents: form.mode === PAYMENT_STATUS.CASH_WITH_BOY ? totalCents : 0,
    shopPaidCents:
      form.mode === PAYMENT_STATUS.SHOP_PAID_REPORTED ? totalCents : 0,
    creditCents: form.mode === PAYMENT_STATUS.CREDIT_REPORTED ? totalCents : 0,
  };
}

const OrderCard = memo(function OrderCard({
  order,
  tab,
  busy,
  deliveryBoy,
  onAccept,
  onDeliver,
  onSavePayment,
  onRequestRelease,
  onRequestUndo,
  expanded,
  onToggleBill,
  currencyDecimals,
}) {
  const payment = order.paymentReport || { status: PAYMENT_STATUS.UNMARKED };
  const shopPay = resolveShopPayment(order);
  const lines = Array.isArray(order.lines) ? order.lines : [];
  const chip = shopPay.settled
    ? {
        label: shopPay.label,
        className:
          shopPay.kind === "CREDIT"
            ? "bg-orange-500/15 text-orange-200 ring-1 ring-orange-500/30"
            : "bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-500/30",
      }
    : paymentChip(payment.status);
  const commissionAmount = orderCommission(order, deliveryBoy);
  const commissionSetting = resolveDeliveryBoyCommission(deliveryBoy);
  const commissionEnabled = commissionSetting.enabled;
  const commissionRate = commissionSetting.rate;
  const token = tokenLabel(order);
  const canMarkDelivered = tab === "view" && order.status === POOL_STATUS.CLAIMED;
  const lockedPayment =
    shopPay.settled ||
    [
      PAYMENT_STATUS.PAID_CONFIRMED,
      PAYMENT_STATUS.CREDIT_APPROVED,
    ].includes(payment.status);
  const paymentEditable =
    !lockedPayment && order.status !== POOL_STATUS.CANCELLED;

  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState(PAYMENT_STATUS.CASH_WITH_BOY);
  const [multi, setMulti] = useState(false);
  const [cashAmount, setCashAmount] = useState("");
  const [shopPaidAmount, setShopPaidAmount] = useState("");
  const [creditAmount, setCreditAmount] = useState("");
  const [localError, setLocalError] = useState("");

  // View tab always shows payment (needed to mark delivered) unless shop already paid.
  // Delivered tab only shows payment after Edit.
  // Before accept the rider sees only customer + address (no amount / bill).
  const showMoney = tab !== "new";
  const release = order.releaseRequest || null;
  const releasePending = release?.status === "PENDING";
  const releaseRefused =
    release?.status === "REJECTED" &&
    String(release.deliveryBoyId || "") === String(deliveryBoy?.id || order.claimedByDeliveryBoyId || "");
  const canRequestRelease =
    tab === "view" &&
    order.status === POOL_STATUS.CLAIMED &&
    (order.deliveryLifecycle?.status || "PENDING") === "PENDING" &&
    Number(order.shopPayment?.riderCashCents || 0) <= 0 &&
    !releasePending;
  const [releaseReason, setReleaseReason] = useState("");
  // Delivered by mistake: ask the shop to undo (until the cash was handed over).
  const undo = order.undoRequest || null;
  const mineUndo =
    String(undo?.deliveryBoyId || "") === String(deliveryBoy?.id || order.claimedByDeliveryBoyId || "");
  const undoPending = undo?.status === "PENDING";
  const isDelivered =
    String(order.status || "") === POOL_STATUS.DELIVERED ||
    String(order.deliveryLifecycle?.status || "") === "DELIVERED";
  const canRequestUndo =
    tab === "delivered" &&
    isDelivered &&
    !undoPending &&
    Number(order.shopPayment?.riderCashCents || 0) <= 0 &&
    String(order.claimedByDeliveryBoyId || "") === String(deliveryBoy?.id || order.claimedByDeliveryBoyId || "");
  const [undoOpen, setUndoOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [undoReason, setUndoReason] = useState("");
  const showPaymentForm =
    paymentEditable &&
    !releasePending &&
    (tab === "view" || (tab === "delivered" && editing));

  const paymentForm = {
    mode,
    multi,
    cashAmount,
    shopPaidAmount,
    creditAmount,
  };

  function resolvePaymentOrAlert() {
    const payload = buildPaymentPayload(order, paymentForm);
    if (payload.error) {
      setLocalError(payload.error);
      return null;
    }
    setLocalError("");
    return payload;
  }

  const paymentStatusChip = shopPay.settled ? (
    <span className="rounded-full bg-emerald-400 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-950">
      {shopPay.label || "Paid"}
    </span>
  ) : shopPay.kind === "PARTIAL" ? (
    <span className="rounded-full bg-amber-400/90 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-950">
      {shopPay.label}
    </span>
  ) : tab !== "new" ? (
    <span
      className={`rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${chip.className}`}
    >
      {chip.label || "Not marked"}
    </span>
  ) : null;

  const billDetails = expanded ? (
    <div className="mt-3 space-y-3 rounded-xl border border-slate-700 bg-slate-950/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
          Bill details
        </span>
        <span className="text-sm font-semibold tabular-nums text-white">
          {formatPoolMoney(order)}
        </span>
      </div>
      {lines.length ? (
        groupBillLines(lines).map((group, groupIndex) => (
          <div
            key={`${order.id}-split-${group.splitNo ?? "all"}`}
            className={
              group.splitNo != null
                ? "overflow-hidden rounded-xl ring-1 ring-sky-500/35"
                : "space-y-2"
            }
          >
            {group.splitNo != null ? (
              <div className="flex items-center justify-between gap-2 bg-sky-600 px-3 py-2 text-sm font-bold text-white">
                <span>Order {group.splitNo}</span>
                <span>{formatPoolMoney(order, group.subtotalCents)}</span>
              </div>
            ) : null}
            <div
              className={
                group.splitNo != null ? "space-y-2 px-3 py-2.5" : "space-y-2"
              }
            >
              {group.lines.map((line, index) => {
                const notes = lineDisplayInstructions(line);
                return (
                  <div
                    key={`${order.id}-g${groupIndex}-line-${index}`}
                    className="text-sm text-slate-200"
                  >
                    <div className="flex justify-between gap-2 font-semibold">
                      <span>
                        {line.quantity}× {line.name}
                        {line.variantName ? ` — ${line.variantName}` : ""}
                      </span>
                      <span>
                        {formatPoolMoney(order, line.lineTotalCents)}
                      </span>
                    </div>
                    {notes.length ? (
                      <div className="text-xs text-amber-300/90">
                        {notes.join(" · ")}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ))
      ) : (
        <div className="text-sm text-slate-400">No line items.</div>
      )}
      <div className="border-t border-slate-700 pt-2 text-sm text-slate-300">
        <div className="flex justify-between">
          <span>Items</span>
          <span>{formatPoolMoney(order, order.goodsCents)}</span>
        </div>
        {Number(order.deliveryChargeCents) > 0 ? (
          <div className="flex justify-between">
            <span>Delivery</span>
            <span>{formatPoolMoney(order, order.deliveryChargeCents)}</span>
          </div>
        ) : null}
        {Number(order.taxCents) > 0 ? (
          <div className="flex justify-between">
            <span>{order.taxName || "Tax"}</span>
            <span>{formatPoolMoney(order, order.taxCents)}</span>
          </div>
        ) : null}
        {commissionEnabled ? (
          <div className="flex justify-between">
            <span>
              Commission
              {commissionSetting.type === "DAILY_TARGET" || commissionRate > 0
                ? ` (${commissionLabel(commissionSetting)})`
                : ""}
            </span>
            <span>
              {commissionSetting.type === "DAILY_TARGET"
                ? "In day total"
                : formatMoney(commissionAmount, currencyDecimals)}
            </span>
          </div>
        ) : null}
        {shopPay.settled || shopPay.kind === "PARTIAL" ? (
          <div className="mt-1 flex justify-between text-emerald-200">
            <span>Shop payment</span>
            <span>{shopPay.label}</span>
          </div>
        ) : null}
        <div className="mt-1 flex justify-between font-bold text-white">
          <span>Total</span>
          <span>{formatPoolMoney(order)}</span>
        </div>
      </div>
    </div>
  ) : null;

  const paymentFormEl = showPaymentForm ? (
        <div className="mt-3.5 space-y-3 rounded-2xl border border-teal-400/25 bg-teal-500/5 p-3.5 ring-1 ring-teal-400/20">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wide text-teal-200/80">
                Collect
              </div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums text-white">
                {formatPoolMoney(order)}
              </div>
              {commissionEnabled && commissionAmount > 0 ? (
                <div className="mt-1 text-[11px] text-cyan-200/90">
                  Commission {formatMoney(commissionAmount, currencyDecimals)}
                  {commissionSetting.type === "DELIVERY_CHARGE" &&
                  Number(order.deliveryChargeCents) > 0
                    ? ` · from delivery ${formatPoolMoney(order, order.deliveryChargeCents)}`
                    : commissionRate > 0
                      ? ` · ${commissionRate}%`
                      : ""}
                </div>
              ) : null}
            </div>
            <span className="text-xs text-slate-400">
              {paymentStatusLabel(payment.status)}
            </span>
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={multi}
              disabled={busy}
              onChange={(e) => {
                setMulti(e.target.checked);
                setLocalError("");
                if (e.target.checked) setMode("");
                else setMode(PAYMENT_STATUS.CASH_WITH_BOY);
              }}
              className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-teal-400"
            />
            Multiple payment modes
          </label>

          {!multi ? (
            <div>
              <label className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-slate-500">
                Payment mode
              </label>
              <select
                value={mode}
                disabled={busy}
                onChange={(e) => {
                  setMode(e.target.value);
                  setLocalError("");
                }}
                className="min-h-[52px] w-full rounded-2xl border border-white/10 bg-slate-950 px-3 py-3.5 text-base text-white outline-none focus:ring-2 focus:ring-teal-400/60"
              >
                {PAYMENT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="grid gap-2">
              {[
                ["Cash", cashAmount, setCashAmount],
                ["Shop paid", shopPaidAmount, setShopPaidAmount],
                ["Credit", creditAmount, setCreditAmount],
              ].map(([label, value, setter]) => (
                <div key={label}>
                  <label className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-slate-500">
                    {label}
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={value}
                    disabled={busy}
                    placeholder="0.000"
                    onChange={(e) => {
                      setter(e.target.value);
                      setLocalError("");
                    }}
                    className="w-full rounded-2xl border border-white/10 bg-slate-950 px-3 py-2.5 text-sm tabular-nums text-white outline-none focus:ring-2 focus:ring-teal-400/60"
                  />
                </div>
              ))}
              <p className="text-[11px] text-slate-500">
                Split must equal {formatPoolMoney(order)}.
              </p>
            </div>
          )}

          {localError ? (
            <p className="rounded-xl border border-rose-900/50 bg-rose-950/40 px-2.5 py-2 text-xs text-rose-100">
              {localError}
            </p>
          ) : null}

          {canMarkDelivered ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                const payload = resolvePaymentOrAlert();
                if (!payload) return;
                onDeliver(order, payload);
              }}
              className="w-full rounded-2xl bg-emerald-400 px-3 py-3.5 text-sm font-bold text-slate-950 transition hover:bg-emerald-300 disabled:opacity-60"
            >
              {busy ? "Saving…" : "Mark delivered"}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                const payload = resolvePaymentOrAlert();
                if (!payload) return;
                onSavePayment(order, payload, () => {
                  setEditing(false);
                  setEditOpen(false);
                });
              }}
              className="w-full rounded-2xl border border-teal-400/30 bg-teal-500/10 px-3 py-2.5 text-sm font-semibold text-teal-100 disabled:opacity-60"
            >
              {busy ? "Saving…" : "Save payment"}
            </button>
          )}
        </div>
  ) : null;

  return (
    <article
      id={`shop-order-${order.id}`}
      className="overflow-hidden rounded-3xl border border-white/10 bg-slate-950/80 shadow-[0_12px_30px_rgba(0,0,0,0.28)]"
    >
      <div className="h-1 w-full bg-gradient-to-r from-teal-400 via-cyan-400 to-emerald-400" />
      <div className="p-4">
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <span className="text-[15px] font-semibold tracking-tight text-white">
              {order.orderNumber}
            </span>
            <span className="rounded-lg bg-teal-500/15 px-2 py-0.5 text-[11px] font-bold tracking-wide text-teal-200 ring-1 ring-teal-400/30">
              {token || "TOKEN —"}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="rounded-full bg-white/5 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-300 ring-1 ring-white/10">
            {riderStatusLabel(order, tab)}
          </span>
          {tab !== "new" &&
          (order.posAssignedByShop || order.assignedByShop) &&
          String(order.status || "") !== "CLAIMED" ? (
            <span className="rounded-full bg-sky-500/15 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-sky-200 ring-1 ring-sky-500/30">
              Assigned by shop
            </span>
          ) : null}
          {order.calledBackByShop && ["CLAIMED", "AVAILABLE"].includes(String(order.status || "")) ? (
            <span className="rounded-full bg-amber-500/15 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-amber-200 ring-1 ring-amber-400/30">
              Called back by shop
            </span>
          ) : null}
        </div>
      </header>

      <CustomerDetails order={order} />

      {showMoney && paymentStatusChip ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {paymentStatusChip}
        </div>
      ) : null}
      {showMoney ? <SplitReviewStatus order={order} /> : null}

      {releasePending ? (
        <div className="mt-3.5 rounded-2xl border border-amber-400/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-100">
          Release requested — waiting for the shop to allow it.
        </div>
      ) : releaseRefused && order.status === POOL_STATUS.CLAIMED ? (
        <div className="mt-3.5 rounded-2xl border border-rose-400/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-100">
          Shop refused the release. Please deliver this order.
          {release.note ? ` (${release.note})` : ""}
        </div>
      ) : null}

      {undoPending && mineUndo ? (
        <div className="mt-3.5 rounded-2xl border border-amber-400/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-100">
          Undo delivered requested — waiting for the shop.
        </div>
      ) : undo?.status === "REJECTED" && mineUndo && isDelivered ? (
        <div className="mt-3.5 rounded-2xl border border-rose-400/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-100">
          Shop refused the undo: it stays delivered.
          {undo.note ? ` (${undo.note})` : ""}
        </div>
      ) : null}

      {tab === "new" ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => onAccept(order)}
          className="mt-3.5 w-full rounded-2xl bg-teal-400 px-3 py-3 text-sm font-bold text-slate-950 transition hover:bg-teal-300 disabled:opacity-60"
        >
          {busy ? "Accepting…" : "Accept delivery"}
        </button>
      ) : null}

      {/* Payment + Mark delivered come first for active deliveries. */}
      {canMarkDelivered && shopPay.settled && !releasePending ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            const totalCents = Number(order.totalCents || 0);
            onDeliver(order, {
              reportType: shopPay.reportType,
              multi: false,
              cashCents: 0,
              shopPaidCents:
                shopPay.kind === "PAID" ? totalCents : Number(shopPay.bankCents || 0),
              creditCents: shopPay.kind === "CREDIT" ? totalCents : 0,
              shopAlreadyPaid: true,
            });
          }}
          className="mt-3.5 w-full rounded-2xl bg-emerald-400 px-3 py-3 text-sm font-bold text-slate-950 transition hover:bg-emerald-300 disabled:opacity-60"
        >
          {busy ? "Saving…" : "Mark delivered"}
        </button>
      ) : null}

      {tab !== "delivered" ? paymentFormEl : null}

      {showMoney ? (
        <div
          className={`mt-3.5 grid gap-2 ${
            tab === "delivered" || tab === "view" ? "grid-cols-2" : "grid-cols-1"
          }`}
        >
          <button
            type="button"
            onClick={() => onToggleBill(order.id)}
            className="w-full rounded-2xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-white/[0.06]"
          >
            {expanded ? "Hide bill" : "View bill"}
          </button>
          {tab === "delivered" || tab === "view" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setReleaseReason("");
                setEditOpen((open) => !open);
                setEditing(false);
                setUndoOpen(false);
                setLocalError("");
              }}
              className={`w-full rounded-2xl border px-3 py-2.5 text-sm font-semibold transition disabled:opacity-60 ${
                editOpen
                  ? "border-teal-300 bg-teal-400/20 text-white"
                  : "border-teal-400/30 bg-teal-500/10 text-teal-100 hover:bg-teal-500/15"
              }`}
            >
              {editOpen ? "Close" : "✎ Edit"}
            </button>
          ) : null}
        </div>
      ) : null}

      {tab === "delivered" && editOpen ? (
        <div className="mt-3 space-y-3 rounded-2xl border border-teal-400/25 bg-teal-500/5 p-3 ring-1 ring-teal-400/15">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-teal-200/80">
            What do you want to change?
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy || !paymentEditable}
              title={paymentEditable ? "" : "Payment locked: the shop already confirmed it"}
              onClick={() => {
                setEditing(true);
                setUndoOpen(false);
                setLocalError("");
              }}
              className={`rounded-xl px-3 py-2.5 text-left text-sm font-semibold transition disabled:opacity-45 ${
                editing ? "bg-teal-400/20 text-white ring-2 ring-teal-300" : "bg-white/[0.03] text-slate-100 ring-1 ring-white/10"
              }`}
            >
              💵 Payment
              <span className="block text-[11px] font-normal text-slate-400">
                {paymentEditable ? "Cash, shop paid, credit" : "Locked: shop confirmed"}
              </span>
            </button>
            <button
              type="button"
              disabled={busy || !canRequestUndo}
              title={canRequestUndo ? "" : undoPending ? "Already asked: waiting for the shop" : "Cash already handed over: ask the shop"}
              onClick={() => {
                setUndoOpen(true);
                setUndoReason("");
                setEditing(false);
              }}
              className={`rounded-xl px-3 py-2.5 text-left text-sm font-semibold transition disabled:opacity-45 ${
                undoOpen ? "bg-amber-400/20 text-white ring-2 ring-amber-300" : "bg-white/[0.03] text-slate-100 ring-1 ring-white/10"
              }`}
            >
              ↩ Undo delivered
              <span className="block text-[11px] font-normal text-slate-400">
                {canRequestUndo ? "Ask the shop" : undoPending ? "Waiting for the shop" : "Cash handed over"}
              </span>
            </button>
          </div>
          {editing ? paymentFormEl : null}
          {undoOpen && canRequestUndo ? (
        <div className="mt-3 space-y-2.5 rounded-2xl border border-amber-400/30 bg-amber-500/5 p-3">
          <div className="text-sm font-semibold text-amber-100">Ask the shop to undo “Delivered”</div>
          <div className="flex flex-wrap gap-1.5">
            {UNDO_REASONS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setUndoReason(r)}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold ring-1 transition ${
                  undoReason === r
                    ? "bg-amber-400 text-slate-950 ring-amber-300"
                    : "bg-white/[0.03] text-amber-100 ring-amber-400/30 hover:bg-amber-500/10"
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={undoReason}
            maxLength={200}
            onChange={(e) => setUndoReason(e.target.value)}
            placeholder="Reason"
            className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500"
          />
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setEditOpen(false)}
              className="rounded-2xl border border-white/10 px-3 py-2.5 text-sm font-semibold text-slate-200 hover:bg-white/[0.06] disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || undoReason.trim().length < 3}
              onClick={() => {
                onRequestUndo(order, undoReason.trim());
                setUndoOpen(false);
                setEditOpen(false);
              }}
              className="rounded-2xl bg-amber-400 px-3 py-2.5 text-sm font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-60"
            >
              {busy ? "Sending…" : "Send to shop"}
            </button>
          </div>
        </div>
          ) : null}
        </div>
      ) : null}

      {tab === "view" && editOpen ? (
        <div className="mt-3 space-y-3 rounded-2xl border border-teal-400/25 bg-teal-500/5 p-3 ring-1 ring-teal-400/15">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-teal-200/80">
            What do you want to change?
          </div>
          <div className="grid grid-cols-1 gap-2">
            <div
              className={`rounded-xl px-3 py-2.5 text-sm font-semibold ${
                canRequestRelease
                  ? "bg-rose-500/10 text-white ring-2 ring-rose-300/60"
                  : "bg-white/[0.03] text-slate-400 ring-1 ring-white/10"
              }`}
            >
              🛵 Give back to shop
              <span className="block text-[11px] font-normal text-slate-400">
                {canRequestRelease
                  ? "The shop allows it, then the order goes to another rider"
                  : releasePending
                    ? "Already asked: waiting for the shop"
                    : "Cash already handed over: ask the shop"}
              </span>
            </div>
          </div>
          {canRequestRelease ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap gap-1.5">
                {RELEASE_REASONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setReleaseReason(r)}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold ring-1 transition ${
                      releaseReason === r
                        ? "bg-rose-300 text-slate-950 ring-rose-200"
                        : "bg-white/[0.03] text-rose-100 ring-rose-400/30 hover:bg-rose-500/10"
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={releaseReason}
                maxLength={200}
                onChange={(e) => setReleaseReason(e.target.value)}
                placeholder="Reason"
                className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500"
              />
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditOpen(false)}
                  className="rounded-2xl border border-white/10 px-3 py-2.5 text-sm font-semibold text-slate-200 hover:bg-white/[0.06] disabled:opacity-60"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy || releaseReason.trim().length < 3}
                  onClick={() => {
                    onRequestRelease(order, releaseReason.trim());
                    setEditOpen(false);
                  }}
                  className="rounded-2xl bg-rose-300 px-3 py-2.5 text-sm font-bold text-slate-950 hover:bg-rose-200 disabled:opacity-60"
                >
                  {busy ? "Sending…" : "Send to shop"}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {showMoney ? billDetails : null}
      </div>
    </article>
  );
});

function matchesActiveShift(order, businessDate) {
  const shiftDay = String(businessDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(shiftDay)) return true;
  return String(order?.businessDate || "").slice(0, 10) === shiftDay;
}

export default function RestaurantShopOrders({
  clientId,
  deliveryBoyId,
  deliveryBoy = null,
  businessDate = "",
  posSyncAt = 0,
}) {
  const [tab, setTab] = useState("new");
  const [deliveredPane, setDeliveredPane] = useState("totals"); // totals | orders
  const [blockFilter, setBlockFilter] = useState("");
  const [roadFilter, setRoadFilter] = useState("");
  const [shopNavRestored, setShopNavRestored] = useState(false);
  // After accept: offer more orders on same block (same road first), then jump to first accepted.
  const [blockSuggest, setBlockSuggest] = useState(null);
  const [focusOrderId, setFocusOrderId] = useState("");
  const [orders, setOrders] = useState([]);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [expandedId, setExpandedId] = useState("");
  const [notice, setNotice] = useState("");
  const activeShiftDate = String(businessDate || "").slice(0, 10);
  // Optimistic patches survive until Firestore catches up (avoids accept flicker/lag).
  const pendingOverridesRef = useRef(new Map());

  useEffect(() => {
    if (!deliveryBoyId) {
      setShopNavRestored(false);
      return;
    }
    const nav = readDeliveryNav(deliveryBoyId);
    if (nav.shopTab === "new" || nav.shopTab === "view" || nav.shopTab === "delivered") {
      setTab(nav.shopTab);
    }
    if (nav.deliveredPane === "totals" || nav.deliveredPane === "orders") {
      setDeliveredPane(nav.deliveredPane);
    }
    if (typeof nav.blockFilter === "string") setBlockFilter(nav.blockFilter);
    if (typeof nav.roadFilter === "string") setRoadFilter(nav.roadFilter);
    setShopNavRestored(true);
  }, [deliveryBoyId]);

  useEffect(() => {
    if (!deliveryBoyId || !shopNavRestored) return;
    writeDeliveryNav(deliveryBoyId, {
      shopTab: tab,
      deliveredPane,
      blockFilter,
      roadFilter,
    });
  }, [deliveryBoyId, shopNavRestored, tab, deliveredPane, blockFilter, roadFilter]);

  useEffect(() => {
    if (!clientId || !deliveryBoyId) {
      setOrders([]);
      return undefined;
    }
    setError("");
    // Only the open shift day (the screen shows nothing else): loading the rider's
    // whole history on every open cost Firestore reads that grew every day.
    const shiftDayFilter = /^\d{4}-\d{2}-\d{2}$/.test(activeShiftDate)
      ? [where("businessDate", "==", activeShiftDate)]
      : [];
    const availableQuery = query(
      collection(db, RESTAURANT_DELIVERY_ORDERS),
      where("clientId", "==", clientId),
      where("status", "==", POOL_STATUS.AVAILABLE),
      ...shiftDayFilter
    );
    const mineQuery = query(
      collection(db, RESTAURANT_DELIVERY_ORDERS),
      where("clientId", "==", clientId),
      where("claimedByDeliveryBoyId", "==", deliveryBoyId),
      ...shiftDayFilter
    );

    let availableRows = [];
    let mineRows = [];
    let lastOrdersFp = "";
    const ordersFingerprint = (rows) => {
      try {
        return JSON.stringify(
          rows.map((o) => [
            o.id,
            o.status,
            o.tokenNumber ?? "",
            o.businessDate || "",
            o.paymentReport?.status || "",
            o.paymentReport?.version ?? "",
            o.shopPayment?.status || "",
            o.deliveryLifecycle?.status || "",
            o.deliveryLifecycle?.by || "",
            o.calledBackByShop?.at || "",
            o.releaseRequest?.status || "",
            o.releaseRequest?.requestId || "",
            o.undoRequest?.status || "",
            o.undoRequest?.requestId || "",
            // Shop money figures (POS) and voids must redraw the totals.
            o.posVoided ? 1 : 0,
            JSON.stringify(o.posMoney || null),
            JSON.stringify(o.posRiderDay || null),
            o.shopPayment ? JSON.stringify(o.shopPayment) : "",
            o.splitReview?.complete ?? "",
            o.totalCents ?? "",
            o.claimedByDeliveryBoyId || "",
            o.orderNote || "",
            o.posAssignedByShop ? 1 : 0,
          ])
        );
      } catch {
        return String(Date.now());
      }
    };
    const publish = () => {
      const byId = new Map();
      for (const row of [...availableRows, ...mineRows]) {
        byId.set(row.id, row);
      }
      // Apply optimistic overrides so stale AVAILABLE snaps don't undo Accept.
      // If the shop released the order, drop CLAIMED overrides so it returns to New orders.
      for (const [id, override] of pendingOverridesRef.current.entries()) {
        const live = byId.get(id);
        if (!live) {
          if (override.order) byId.set(id, override.order);
          continue;
        }
        const liveStatus = String(live.status || "");
        const want = String(override.status || "");
        const rev = String(live.claimRevision || "");
        const shopReleased =
          liveStatus === POOL_STATUS.AVAILABLE &&
          (rev.includes(":released:") ||
            rev.includes(":shop-released:") ||
            (live.lastReleasedByDeliveryBoyId &&
              String(live.lastReleasedByDeliveryBoyId) ===
                String(deliveryBoyId || "")) ||
            live.releaseRequest?.status === "APPROVED");
        if (shopReleased) {
          pendingOverridesRef.current.delete(id);
          byId.set(id, live);
          continue;
        }
        if (
          want === POOL_STATUS.CLAIMED &&
          liveStatus === POOL_STATUS.AVAILABLE
        ) {
          byId.set(id, { ...live, ...override.order, status: want });
        } else if (
          want === POOL_STATUS.DELIVERED &&
          liveStatus !== POOL_STATUS.DELIVERED
        ) {
          byId.set(id, { ...live, ...override.order, status: want });
        } else {
          // Server has caught up (or moved further) — drop the override.
          pendingOverridesRef.current.delete(id);
        }
      }
      const rows = Array.from(byId.values()).filter((row) =>
        matchesActiveShift(row, activeShiftDate)
      );
      rows.sort(
        (a, b) => Number(b.publishedAt || 0) - Number(a.publishedAt || 0)
      );
      const fp = ordersFingerprint(rows);
      if (fp === lastOrdersFp) return;
      lastOrdersFp = fp;
      // Keep taps responsive while live lists refresh from Firestore.
      startTransition(() => setOrders(rows));
    };

    const unsubAvailable = onSnapshot(
      availableQuery,
      (snap) => {
        availableRows = snap.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data(),
        }));
        publish();
      },
      (err) => {
        setError(err?.message || "Could not load shop orders.");
        availableRows = [];
        publish();
      }
    );
    const unsubMine = onSnapshot(
      mineQuery,
      (snap) => {
        mineRows = snap.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data(),
        }));
        publish();
      },
      (err) => {
        setError(err?.message || "Could not load shop orders.");
        mineRows = [];
        publish();
      }
    );
    return () => {
      unsubAvailable();
      unsubMine();
    };
  }, [clientId, deliveryBoyId, activeShiftDate]);

  const newOrders = useMemo(
    () => orders.filter((o) => o.status === POOL_STATUS.AVAILABLE),
    [orders]
  );

  const viewOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          String(o.claimedByDeliveryBoyId || "") === String(deliveryBoyId || "") &&
          [POOL_STATUS.CLAIMED, POOL_STATUS.CANCEL_REQUESTED, POOL_STATUS.CANCELLED].includes(
            o.status
          )
      ),
    [orders, deliveryBoyId]
  );
  const deliveredOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          String(o.claimedByDeliveryBoyId || "") === String(deliveryBoyId || "") &&
          o.status === POOL_STATUS.DELIVERED
      ),
    [orders, deliveryBoyId]
  );

  const filteredNewOrders = useMemo(
    () =>
      newOrders.filter((o) => matchesAddressFilter(o, blockFilter, roadFilter)),
    [newOrders, blockFilter, roadFilter]
  );
  const filteredViewOrders = useMemo(
    () =>
      viewOrders.filter((o) => matchesAddressFilter(o, blockFilter, roadFilter)),
    [viewOrders, blockFilter, roadFilter]
  );
  const filteredDeliveredOrders = useMemo(
    () =>
      deliveredOrders.filter((o) =>
        matchesAddressFilter(o, blockFilter, roadFilter)
      ),
    [deliveredOrders, blockFilter, roadFilter]
  );

  const lists = {
    new: filteredNewOrders,
    view: filteredViewOrders,
    delivered: filteredDeliveredOrders,
  };
  const tabTotals = {
    new: newOrders.length,
    view: viewOrders.length,
    delivered: deliveredOrders.length,
  };
  const list = lists[tab] || [];
  const filterActive = Boolean(
    normalizeAddressPart(blockFilter) || normalizeAddressPart(roadFilter)
  );
  const deliveredSummary = useMemo(
    () => {
      // Whole day (no block / road filter): the shop's own totals, so both sides match.
      const filtering = Boolean(String(blockFilter || "").trim() || String(roadFilter || "").trim());
      // Every one of his bills carries the day totals (also before the first delivery).
      const shop = filtering
        ? null
        : shopDayTotals([...deliveredOrders, ...viewOrders], activeShiftDate, deliveredOrders.length);
      return shop || { ...summarizeShopOrders(filteredDeliveredOrders, deliveryBoy), fromShop: false };
    },
    [filteredDeliveredOrders, deliveredOrders, viewOrders, deliveryBoy, blockFilter, roadFilter, activeShiftDate]
  );
  const currencyDecimals = orderCurrencyDecimals(list[0] || deliveredOrders[0]);

  const sameBlockAvailable = useMemo(() => {
    if (!blockSuggest?.block) return [];
    const accepted = new Set(blockSuggest.acceptedOrderIds || []);
    const sameRoadFirst = [];
    const otherRoads = [];
    for (const o of newOrders) {
      if (accepted.has(o.id)) continue;
      if (!sameBlock(o, blockSuggest.block)) continue;
      if (blockSuggest.road && sameRoad(o, blockSuggest.road)) {
        sameRoadFirst.push(o);
      } else {
        otherRoads.push(o);
      }
    }
    sameRoadFirst.sort(compareByRoadNumber);
    otherRoads.sort(compareByRoadNumber);
    return [...sameRoadFirst, ...otherRoads];
  }, [newOrders, blockSuggest]);

  useEffect(() => {
    if (!focusOrderId || tab !== "view") return undefined;
    const timer = window.setTimeout(() => {
      const el = document.getElementById(`shop-order-${focusOrderId}`);
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.classList.add("ring-2", "ring-teal-400/70");
      window.setTimeout(() => {
        el.classList.remove("ring-2", "ring-teal-400/70");
      }, 1800);
      setFocusOrderId("");
    }, 160);
    return () => window.clearTimeout(timer);
  }, [focusOrderId, tab, viewOrders]);

  function shopActionErrorMessage(err) {
    const code = String(err?.code || "").replace(/^functions\//, "");
    const raw = String(err?.message || "");
    if (/ORDER_RELEASED_BY_SHOP/i.test(raw)) {
      return "This order was released by the shop. It is back in New orders.";
    }
    // Firebase callables format true network failures as "internal [0]" (HTTP status 0).
    if (
      code === "unavailable" ||
      /^internal\s*\[0\]$/i.test(raw.trim()) ||
      (code === "internal" && /\[0\]/.test(raw))
    ) {
      return "Could not reach the server. Check your internet and try again.";
    }
    if (code === "not-found") {
      return "This action is not available yet. Refresh the app, or ask the shop to update the cloud functions.";
    }
    if (code === "internal") {
      return raw && !/^internal$/i.test(raw.trim())
        ? raw
        : "Something went wrong. Try again.";
    }
    return raw || "Action failed.";
  }

  function isReleasedByShopError(err) {
    return /ORDER_RELEASED_BY_SHOP/i.test(String(err?.message || ""));
  }

  async function runAction(orderId, work, successMessage) {
    setBusyId(orderId);
    setError("");
    setNotice("");
    try {
      await work();
      if (successMessage) setNotice(successMessage);
      return true;
    } catch (err) {
      setError(shopActionErrorMessage(err));
      return false;
    } finally {
      setBusyId("");
    }
  }

  function openBlockSuggest(order) {
    const block = String(order?.blockNumber || "").trim();
    if (!block) {
      // No block on the order — go straight to Accepted and open this delivery.
      finishAcceptBatch({
        firstAcceptedOrderId: order.id,
        acceptedCount: 1,
      });
      return;
    }
    const road = String(order?.roadNumber || "").trim();
    setBlockSuggest({
      block,
      road,
      acceptedOrderIds: [order.id],
      firstAcceptedOrderId: order.id,
      acceptedOrderNumber: order.orderNumber || "",
      acceptedCount: 1,
    });
    // Prefill location filter so the New list stays focused on this block/road.
    setBlockFilter(block);
    if (road) setRoadFilter(road);
  }

  function finishAcceptBatch(batch = blockSuggest) {
    const firstId = batch?.firstAcceptedOrderId || "";
    const count = Number(batch?.acceptedCount || batch?.acceptedOrderIds?.length || 0);
    setBlockSuggest(null);
    setExpandedId("");
    // Clear location filters so every accepted order is visible in Accepted.
    setBlockFilter("");
    setRoadFilter("");
    setTab("view");
    if (firstId) setFocusOrderId(firstId);
    if (count > 0) {
      setNotice(
        count === 1
          ? "Order accepted — set payment and mark delivered."
          : `${count} orders accepted — starting with the first one.`
      );
    }
  }

  const accept = useCallback(
    (order, { fromPopup = false } = {}) => {
      const previous = order;
      const optimistic = {
        ...order,
        status: POOL_STATUS.CLAIMED,
        claimedByDeliveryBoyId: deliveryBoyId,
      };
      pendingOverridesRef.current.set(order.id, {
        status: POOL_STATUS.CLAIMED,
        order: optimistic,
      });
      // Optimistic: move to Accepted immediately — don't wait on the cloud call.
      setOrders((prev) => [
        optimistic,
        ...prev.filter((o) => o.id !== order.id),
      ]);
      if (fromPopup) {
        setBlockSuggest((prev) => {
          if (!prev) return prev;
          const ids = prev.acceptedOrderIds?.includes(order.id)
            ? prev.acceptedOrderIds
            : [...(prev.acceptedOrderIds || []), order.id];
          return {
            ...prev,
            acceptedOrderIds: ids,
            acceptedCount: ids.length,
            acceptedOrderNumber: order.orderNumber || prev.acceptedOrderNumber,
          };
        });
      } else {
        openBlockSuggest(order);
      }

      void (async () => {
        setBusyId(order.id);
        setError("");
        try {
          await acceptOrderFn({
            orderDocId: order.id,
            expectedRevision: order.claimRevision || "",
          });
          setNotice(`${order.orderNumber} accepted.`);
        } catch (err) {
          pendingOverridesRef.current.delete(order.id);
          setOrders((prev) => {
            const rolled = {
              ...previous,
              status: POOL_STATUS.AVAILABLE,
              claimedByDeliveryBoyId: "",
            };
            return [rolled, ...prev.filter((o) => o.id !== order.id)];
          });
          if (!fromPopup) setBlockSuggest(null);
          setError(shopActionErrorMessage(err));
        } finally {
          setBusyId("");
        }
      })();
    },
    [deliveryBoyId]
  );

  const requestRelease = useCallback((order, reason) => {
    void runAction(
      order.id,
      () =>
        requestReleaseFn({
          orderDocId: order.id,
          reason: String(reason || "").slice(0, 200),
        }),
      `Give back requested for ${order.orderNumber}. Waiting for the shop.`
    );
  }, []);

  const requestUndo = useCallback((order, reason) => {
    void runAction(
      order.id,
      () =>
        requestUndoFn({
          orderDocId: order.id,
          reason: String(reason || "").slice(0, 200),
        }),
      `Undo requested for ${order.orderNumber}. Waiting for the shop.`
    );
  }, []);

  async function savePaymentReport(order, payload) {
    await reportPaymentFn({
      orderDocId: order.id,
      reportType: payload.reportType,
      expectedVersion: Number(order.paymentReport?.version || 0),
      multi: Boolean(payload.multi),
      cashCents: Number(payload.cashCents || 0),
      shopPaidCents: Number(payload.shopPaidCents || 0),
      creditCents: Number(payload.creditCents || 0),
    });
  }

  const deliver = useCallback(
    (order, payload) => {
      const shopAlreadyPaid = Boolean(payload?.shopAlreadyPaid);
      if (!shopAlreadyPaid && !payload?.reportType) {
        setError("Select a payment mode before marking delivered.");
        return;
      }
      const previous = order;
      const nextVersion = Number(order.paymentReport?.version || 0) + 1;
      const optimisticPayment = shopAlreadyPaid
        ? order.paymentReport
        : {
            ...(order.paymentReport || {}),
            status: payload.reportType,
            multi: Boolean(payload.multi),
            cashCents: Number(payload.cashCents || 0),
            shopPaidCents: Number(payload.shopPaidCents || 0),
            creditCents: Number(payload.creditCents || 0),
            version: nextVersion,
          };
      const optimistic = {
        ...order,
        status: POOL_STATUS.DELIVERED,
        paymentReport: optimisticPayment || order.paymentReport,
        deliveryLifecycle: {
          ...(order.deliveryLifecycle || {}),
          status: "DELIVERED",
          version: Number(order.deliveryLifecycle?.version || 0) + 1,
        },
      };
      pendingOverridesRef.current.set(order.id, {
        status: POOL_STATUS.DELIVERED,
        order: optimistic,
      });
      // Optimistic: leave Accepted list immediately.
      setOrders((prev) =>
        prev.map((o) => (o.id === order.id ? optimistic : o))
      );
      setNotice(
        shopAlreadyPaid
          ? `${order.orderNumber} marked delivered (already paid at shop).`
          : `${order.orderNumber} delivered with payment saved.`
      );

      void (async () => {
        setBusyId(order.id);
        setError("");
        try {
          if (!shopAlreadyPaid) {
            await savePaymentReport(order, payload);
          }
          await updateStatusFn({
            orderDocId: order.id,
            action: "DELIVERED",
            expectedVersion: Number(order.deliveryLifecycle?.version || 0),
          });
        } catch (err) {
          pendingOverridesRef.current.delete(order.id);
          if (isReleasedByShopError(err)) {
            // Shop already released — put it back in New orders (AVAILABLE).
            const released = {
              ...previous,
              status: POOL_STATUS.AVAILABLE,
              claimedByDeliveryBoyId: "",
              claimedByName: "",
              claimedAt: null,
              paymentReport: { status: "UNMARKED", version: 0 },
              deliveryLifecycle: {
                ...(previous.deliveryLifecycle || {}),
                status: "PENDING",
              },
              releaseRequest: {
                ...(previous.releaseRequest || {}),
                status: "APPROVED",
                note: "Shop released rider",
              },
            };
            setOrders((prev) =>
              prev.map((o) => (o.id === order.id ? released : o))
            );
            setTab("new");
            setNotice(
              `${order.orderNumber} was released by the shop — back in New orders.`
            );
            setError("");
          } else {
            setOrders((prev) =>
              prev.map((o) => (o.id === order.id ? previous : o))
            );
            setError(shopActionErrorMessage(err));
            setNotice("");
          }
        } finally {
          setBusyId("");
        }
      })();
    },
    []
  );

  const savePayment = useCallback((order, payload, onDone) => {
    if (!payload?.reportType) {
      setError("Select a payment mode.");
      return;
    }
    const previous = order;
    const optimisticPayment = {
      ...(order.paymentReport || {}),
      status: payload.reportType,
      multi: Boolean(payload.multi),
      cashCents: Number(payload.cashCents || 0),
      shopPaidCents: Number(payload.shopPaidCents || 0),
      creditCents: Number(payload.creditCents || 0),
      version: Number(order.paymentReport?.version || 0) + 1,
    };
    setOrders((prev) =>
      prev.map((o) =>
        o.id === order.id ? { ...o, paymentReport: optimisticPayment } : o
      )
    );
    if (typeof onDone === "function") onDone();

    void (async () => {
      setBusyId(order.id);
      setError("");
      try {
        await savePaymentReport(order, payload);
        setNotice("Payment mark saved.");
      } catch (err) {
        setOrders((prev) =>
          prev.map((o) => (o.id === order.id ? previous : o))
        );
        setError(shopActionErrorMessage(err));
        setNotice("");
      } finally {
        setBusyId("");
      }
    })();
  }, []);

  const onToggleBill = useCallback((id) => {
    setExpandedId((prev) => (prev === id ? "" : id));
  }, []);

  if (!clientId || !deliveryBoyId) {
    return (
      <main className="mx-auto max-w-lg space-y-5 px-4 py-5 pb-28">
        <div className="rounded-2xl border border-amber-800/60 bg-amber-950/30 p-4 text-sm text-amber-100">
          Your delivery login is not linked to a shop yet. Ask admin to assign your
          Delivery Boy profile to a shop, then restaurant orders can appear here.
        </div>
      </main>
    );
  }

  const currencyCode = String(
    list[0]?.currencyCode || deliveredOrders[0]?.currencyCode || ""
  ).trim();
  const showOrderList = tab !== "delivered" || deliveredPane === "orders";

  return (
    <>
      <nav className="mx-auto max-w-lg border-b border-white/10 px-3 py-2.5">
        <div className="grid grid-cols-3 gap-1 rounded-2xl bg-slate-950/80 p-1 ring-1 ring-white/10">
          {TABS.map((item) => {
            const active = tab === item.id;
            const badge = tabTotals[item.id] || 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  if (item.id === "delivered") setDeliveredPane("totals");
                }}
                className={`relative rounded-xl px-2 py-2.5 text-xs font-semibold transition ${
                  active
                    ? "bg-teal-400 text-slate-950 shadow-sm"
                    : "text-slate-400 hover:bg-white/5 hover:text-slate-200"
                }`}
              >
                {item.label}
                {badge > 0 ? (
                  <span
                    className={`ml-1 inline-flex min-w-[1.1rem] justify-center rounded-full px-1 text-[10px] ${
                      active
                        ? "bg-slate-950/15 text-slate-950"
                        : "bg-white/10 text-slate-300"
                    }`}
                  >
                    {badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </nav>

      <main className="mx-auto max-w-lg space-y-4 px-4 py-5 pb-28">
        {error ? (
          <div className="rounded-2xl border border-rose-800/60 bg-rose-950/40 px-3 py-2 text-sm text-rose-100">
            {error}
          </div>
        ) : null}
        {notice ? (
          <div className="rounded-2xl border border-emerald-800/60 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-100">
            {notice}
          </div>
        ) : null}

        <div className="rounded-3xl border border-white/10 bg-slate-950/70 p-3.5">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-teal-300/80">
              Filter by location
            </p>
            {filterActive ? (
              <button
                type="button"
                onClick={() => {
                  setBlockFilter("");
                  setRoadFilter("");
                }}
                className="text-xs font-semibold text-slate-400 hover:text-teal-200"
              >
                Clear
              </button>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-slate-500">
                Block
              </label>
              <input
                type="text"
                inputMode="numeric"
                value={blockFilter}
                placeholder="e.g. 363"
                onChange={(e) => setBlockFilter(e.target.value)}
                className="w-full rounded-2xl border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-600 focus:ring-2 focus:ring-teal-400/60"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-slate-500">
                Road
              </label>
              <input
                type="text"
                inputMode="numeric"
                value={roadFilter}
                placeholder="e.g. 58"
                onChange={(e) => setRoadFilter(e.target.value)}
                className="w-full rounded-2xl border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-600 focus:ring-2 focus:ring-teal-400/60"
              />
            </div>
          </div>
          {filterActive ? (
            <p className="mt-2 text-[11px] text-slate-500">
              Showing {list.length} match
              {list.length === 1 ? "" : "es"}
              {tab === "delivered" && deliveredPane === "totals"
                ? " in totals"
                : ""}
            </p>
          ) : null}
        </div>

        {tab === "delivered" ? (
          <div className="space-y-4">
            <div className="flex items-end justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-white">
                  Delivered
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Active shift
                  {/^\d{4}-\d{2}-\d{2}$/.test(activeShiftDate)
                    ? ` · ${activeShiftDate}`
                    : ""}{" "}
                  · settlement and order history
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1 rounded-2xl bg-slate-950/70 p-1 ring-1 ring-white/10">
              {[
                { id: "totals", label: "Totals" },
                { id: "orders", label: "Orders" },
              ].map((pane) => {
                const active = deliveredPane === pane.id;
                return (
                  <button
                    key={pane.id}
                    type="button"
                    onClick={() => setDeliveredPane(pane.id)}
                    className={`rounded-xl px-3 py-2.5 text-xs font-semibold transition ${
                      active
                        ? "bg-white text-slate-950"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {pane.label}
                    {pane.id === "orders" && deliveredSummary.count
                      ? ` · ${deliveredSummary.count}`
                      : ""}
                  </button>
                );
              })}
            </div>

            {deliveredPane === "totals" ? (
              <DeliveredTotals
                summary={deliveredSummary}
                currencyDecimals={currencyDecimals}
                currencyCode={currencyCode}
                posSyncAt={posSyncAt}
              />
            ) : null}
          </div>
        ) : (
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-white">
              {tab === "new" ? "New orders" : "Accepted orders"}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {/^\d{4}-\d{2}-\d{2}$/.test(activeShiftDate)
                ? `Active shift · ${activeShiftDate} · `
                : ""}
              {tab === "new"
                ? "ready shop deliveries waiting for accept"
                : "orders you accepted · mark delivered when done"}
            </p>
          </div>
        )}

        {showOrderList ? (
          !list.length ? (
            <div className="rounded-3xl border border-dashed border-white/10 bg-slate-950/50 px-4 py-12 text-center text-sm text-slate-500">
              {filterActive
                ? "No orders match this block / road filter."
                : tab === "new"
                  ? /^\d{4}-\d{2}-\d{2}$/.test(activeShiftDate)
                    ? `No new shop deliveries for shift ${activeShiftDate}.`
                    : "No new shop deliveries right now."
                  : tab === "view"
                    ? "No accepted shop deliveries yet."
                    : "No delivered shop orders yet."}
            </div>
          ) : (
            <div className="space-y-3">
              {list.map((order) => (
                <OrderCard
                  key={order.id}
                  order={order}
                  tab={tab}
                  busy={busyId === order.id}
                  deliveryBoy={deliveryBoy}
                  currencyDecimals={currencyDecimals}
                  expanded={expandedId === order.id}
                  onToggleBill={onToggleBill}
                  onAccept={accept}
                  onDeliver={deliver}
                  onSavePayment={savePayment}
                  onRequestRelease={requestRelease}
                  onRequestUndo={requestUndo}
                />
              ))}
            </div>
          )
        ) : null}
      </main>

      {blockSuggest ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/75 p-4 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="block-suggest-title"
        >
          <div className="max-h-[85dvh] w-full max-w-lg overflow-hidden rounded-3xl border border-white/10 bg-slate-950 shadow-[0_25px_80px_rgba(0,0,0,0.55)]">
            <div className="border-b border-white/10 bg-gradient-to-br from-teal-500/15 to-transparent px-4 py-4">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-teal-300/80">
                Same route
              </p>
              <h3
                id="block-suggest-title"
                className="mt-1 text-lg font-semibold tracking-tight text-white"
              >
                Block {blockSuggest.block}
                {blockSuggest.road ? ` · Road ${blockSuggest.road}` : ""}
              </h3>
              <p className="mt-1 text-xs text-slate-400">
                {blockSuggest.acceptedCount
                  ? `${blockSuggest.acceptedCount} accepted. `
                  : ""}
                Same road first, then other roads in this block.
              </p>
            </div>

            <div className="max-h-[50dvh] overflow-y-auto px-4 py-3">
              {!sameBlockAvailable.length ? (
                <div className="rounded-2xl border border-dashed border-white/10 px-4 py-8 text-center text-sm text-slate-500">
                  No more open orders on this block.
                </div>
              ) : (
                <ul className="space-y-2.5">
                  {sameBlockAvailable.map((order) => {
                    const token = tokenLabel(order);
                    const busy = busyId === order.id;
                    const onSameRoad =
                      Boolean(blockSuggest.road) &&
                      sameRoad(order, blockSuggest.road);
                    return (
                      <li
                        key={order.id}
                        className="rounded-2xl border border-white/10 bg-white/[0.03] px-3 py-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-white">
                                {order.orderNumber}
                              </span>
                              <span className="rounded-lg bg-teal-500/15 px-2 py-0.5 text-[11px] font-bold text-teal-200 ring-1 ring-teal-400/30">
                                {token || "TOKEN —"}
                              </span>
                              {onSameRoad ? (
                                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-200 ring-1 ring-emerald-400/30">
                                  Same road
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-1 text-xs text-slate-400">
                              Road {order.roadNumber || "—"}
                              {order.buildingNumber
                                ? ` · Building ${order.buildingNumber}`
                                : ""}
                              {order.customerName
                                ? ` · ${order.customerName}`
                                : ""}
                            </div>
                          </div>
                          {order.customerPhone ? (
                            <a
                              href={`tel:${String(order.customerPhone).replace(/[^0-9+]/g, "")}`}
                              className="shrink-0 text-right text-xs font-semibold tabular-nums text-teal-200"
                            >
                              📞 {order.customerPhone}
                            </a>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => accept(order, { fromPopup: true })}
                          className="mt-3 w-full rounded-2xl bg-teal-400 px-3 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-teal-300 disabled:opacity-60"
                        >
                          {busy ? "Accepting…" : "Accept delivery"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="border-t border-white/10 px-4 py-3">
              <button
                type="button"
                onClick={() => finishAcceptBatch()}
                className="w-full rounded-2xl bg-emerald-400 px-3 py-3 text-sm font-bold text-slate-950 transition hover:bg-emerald-300"
              >
                {sameBlockAvailable.length
                  ? "Done — go to deliveries"
                  : "Go to first order"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
