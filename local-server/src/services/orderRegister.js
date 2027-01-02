import { getDb } from "../db/db.js";
import { getShopSettings } from "./shopSettings.js";
import { listOrderTypes } from "./orderSetup.js";
import { getOrder } from "./orders.js";
import { getOrderPayment } from "./settlements.js";
import { readOrderOperationalState } from "./orderOperationalState.js";
import { getBusinessShift } from "./businessShifts.js";
import { customerCodeFor, parseCustomerCode } from "./customers.js";
import { LETTER } from "../util/unicodeText.js";

const BEHAVIORS = new Set(["COUNTER", "TAKEAWAY", "DELIVERY", "TABLE", "CAR_HOP"]);
const DEFAULT_PAGE_SIZE = 40;
const MAX_PAGE_SIZE = 80;


/** Short bank account names used on an order ("Benefit", "Al salam") for Paid chips. */
function orderBankShortNames(db, shopId, orderId) {
  try {
    const rows = db
      .prepare(
        `SELECT b.display_name, b.bank_name FROM order_payment_allocations a
         JOIN shop_bank_accounts b ON b.account_id = a.bank_account_id
         WHERE a.shop_id = ? AND a.order_id = ? AND a.bank_cents > 0
         UNION ALL
         SELECT b.display_name, b.bank_name FROM order_settlements s
         JOIN shop_bank_accounts b ON b.account_id = s.bank_account_id
         WHERE s.shop_id = ? AND s.order_id = ? AND s.tender = 'BANK'`
      )
      .all(shopId, orderId, shopId, orderId);
    const names = rows.map((r) => {
      const n = String(r.bank_name || r.display_name || "Bank").trim();
      return n.length > 12 ? `${n.slice(0, 11)}…` : n;
    });
    return [...new Set(names)];
  } catch {
    return [];
  }
}

/* ---------- Payment filter (Orders list + board) ----------
 * pay=UNPAID,PARTIAL,CREDIT,CASH,BANK,BANK:<accountId>,MULTI,ADVANCE,VOID  (any of them = OR).
 * A split bill counts under every way it was paid (Cash + Benefit → CASH, BANK, BANK:benefit, MULTI).
 */
export const PAY_KEYS = new Set(["UNPAID", "PARTIAL", "CREDIT", "CASH", "BANK", "MULTI", "ADVANCE", "VOID"]);
const PAY_SCAN_MAX = 5000;

export function parsePayFilter(raw) {
  const keys = String(raw || "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k) => (k.toUpperCase().startsWith("BANK:") ? `BANK:${k.slice(5)}` : k.toUpperCase()))
    .filter((k) => PAY_KEYS.has(k) || (k.startsWith("BANK:") && k.length > 5 && k.length <= 80));
  return keys.length ? new Set(keys.slice(0, 30)) : null;
}

/** Bank amount per account on a bill (allocations + older single-tender settlements). */
function orderBankByAccount(db, shopId, orderId) {
  const out = {};
  try {
    for (const r of db
      .prepare(
        `SELECT bank_account_id AS id, SUM(bank_cents) AS c FROM order_payment_allocations
         WHERE shop_id = ? AND order_id = ? AND bank_cents > 0 AND bank_account_id IS NOT NULL GROUP BY bank_account_id
         UNION ALL
         SELECT bank_account_id AS id, SUM(amount_cents) AS c FROM order_settlements
         WHERE shop_id = ? AND order_id = ? AND tender = 'BANK' AND bank_account_id IS NOT NULL GROUP BY bank_account_id`
      )
      .all(shopId, orderId, shopId, orderId)) {
      if (r.id) out[r.id] = (out[r.id] || 0) + Number(r.c || 0);
    }
  } catch {
    /* older database: no per-account split */
  }
  return out;
}

/** Which payment filters a bill belongs to, and how much went each way. */
export function paymentWaysFor(db, shopId, row, payment) {
  const keys = new Set();
  const cents = {};
  if (String(row.status || "") === "VOID") {
    keys.add("VOID");
    return { keys, cents };
  }
  const status = String(payment.paymentStatus || "UNPAID").toUpperCase();
  const due = Number(payment.unallocatedCents ?? 0);
  const cash = Number(payment.cashCents || 0);
  const bank = Number(payment.bankCents || 0);
  const credit = Number(payment.creditCents || 0);
  const advance = Number(payment.advanceCents || 0);
  if (status === "UNPAID" && cash + bank + credit + advance <= 0) keys.add("UNPAID");
  else if (status !== "PAID" && due > 0) keys.add("PARTIAL");
  let ways = 0;
  if (cash > 0) { keys.add("CASH"); cents.CASH = cash; ways += 1; }
  if (bank > 0) {
    keys.add("BANK");
    cents.BANK = bank;
    const byAcc = orderBankByAccount(db, shopId, row.order_id);
    const ids = Object.keys(byAcc);
    for (const id of ids) { keys.add(`BANK:${id}`); cents[`BANK:${id}`] = byAcc[id]; }
    ways += Math.max(1, ids.length);
  }
  if (credit > 0 || status === "CREDIT") { keys.add("CREDIT"); cents.CREDIT = credit; ways += 1; }
  if (advance > 0) { keys.add("ADVANCE"); cents.ADVANCE = advance; ways += 1; }
  if (ways >= 2) keys.add("MULTI");
  return { keys, cents };
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function clean(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

function likePattern(value) {
  return `%${clean(value, 80).replace(/[\\%_]/g, "\\$&")}%`;
}

/**
 * Bill amount search: only text WITH a dot ("2.500", "2.5", ".750", "BD 2.5").
 * Whole numbers stay token / invoice / phone search, so "5" never means 5.000.
 * Returns the amount in the shop's minor units (fils for BHD), or null.
 */
function amountSearch(query, decimals) {
  const m = /^(?:bd|bhd)?\s*(\d*\.\d+|\d+\.)$/i.exec(clean(query, 40));
  if (!m) return null;
  const d = Number.isInteger(decimals) && decimals >= 0 && decimals <= 3 ? decimals : 3;
  const [whole, frac = ""] = m[1].split(".");
  if (frac.length > d) return null; // more decimals than the currency has: not an amount
  const cents = Number(whole || "0") * 10 ** d + Number((frac + "000").slice(0, d) || "0");
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

/** Words for item search: "burger large" → "%burger%large%" (order kept, any text between). */
function wordsPattern(value) {
  const words = clean(value, 80).split(/\s+/).filter(Boolean).map((w) => w.replace(/[\\%_]/g, "\\$&"));
  return words.length ? `%${words.join("%")}%` : null;
}

function hasLetters(value) {
  return LETTER.test(String(value || ""));
}

/**
 * Tokens reset per business shift and are stored as integers. UI displays 001,
 * while SQLite stores 1; CAST(token_number AS TEXT) LIKE '%001%' misses it.
 * An explicit "Token 001" / "#001" query searches only the token field.
 * A bare "001" also matches the exact token, alongside existing text search.
 */
function tokenSearch(query) {
  const q = clean(query, 80);
  const tagged = /^(?:token(?:\s*(?:number|no\.?))?\s*[:#-]?\s*|#)(\d+)$/i.exec(q);
  const bare = /^\d+$/.test(q);
  if (!tagged && !bare) return { explicit: false, number: null };
  const digits = tagged ? tagged[1] : q;
  // Reject invalid/unsafe numbers instead of silently rounding a token.
  const number = Number(digits);
  return {
    explicit: !!tagged,
    number: Number.isSafeInteger(number) && number > 0 ? number : null,
  };
}

function dayRange(dateStr, timeZone) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) fail(400, "Choose a valid date.");
  const zone = timeZone || "UTC";
  const start = zonedInstant(dateStr, "00:00:00", zone);
  const next = new Date(`${dateStr}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const end = zonedInstant(next.toISOString().slice(0, 10), "00:00:00", zone);
  return { start, end };
}

function zonedInstant(dateStr, time, timeZone) {
  const utc = new Date(`${dateStr}T${time}Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(utc)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );
  const hour = parts.hour === "24" ? 0 : Number(parts.hour);
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    hour,
    Number(parts.minute),
    Number(parts.second)
  );
  return new Date(utc.getTime() - (asUtc - utc.getTime())).toISOString();
}

function numericRank(column) {
  const value = `TRIM(COALESCE(${column}, ''))`;
  return `
    CASE WHEN ${value} = '' THEN 1 ELSE 0 END,
    CASE WHEN ${value} GLOB '[0-9]*' THEN CAST(${column} AS INTEGER) ELSE 2147483647 END,
    LOWER(${value})
  `;
}

function summary(row) {
  return {
    orderId: row.order_id,
    orderNumber: row.order_number,
    // Existing unique shop sequence is the permanent TEST invoice reference.
    invoiceNumber: row.order_number,
    businessDate: row.business_date || "",
    businessShiftId: row.business_shift_id || "",
    tokenNumber: row.token_number == null ? null : Number(row.token_number),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    orderTypeName: row.order_type_name || row.order_type || "",
    orderTypeCode: row.order_type || "",
    fulfillmentBehavior: row.fulfillment_behavior || "",
    fulfillmentStatus: row.status || "",
    customerName: row.customer_name || "",
    customerId: row.customer_id || "",
    customerCode: customerCodeFor(row.tenant_id, row.customer_id),
    customerPhone: row.customer_phone || "",
    totalCents: Number(row.total_cents || 0),
    currencyCode: row.currency_code || "",
    currencyLabel: row.currency_label || row.currency_code || "",
    currencyDecimals: Number(row.currency_decimals != null ? row.currency_decimals : 2),
    paymentStatus: row.payment_status || "UNPAID",
    paymentTender: row.tender || "",
    bankAccountLabel: row.bank_account_label || "",
    createdByName: row.created_by_name || "",
    blockNumber: row.block_number || "",
    roadNumber: row.road_number || "",
    buildingNumber: row.building_number || "",
    addressNote: row.address_note || "",
    addressLabel: row.address_label || "",
    orderNote: row.order_note || "",
    tableNumber: row.table_number || "",
    vehicleNumber: row.vehicle_number || "",
    parkingLocation: row.parking_location || "",
    deliveryChargeCents: Number(row.delivery_charge_cents || 0),
  };
}

/** Latest token first (descending). */
function compareTokenAsc(a, b) {
  const tokenA = Number(a.tokenNumber);
  const tokenB = Number(b.tokenNumber);
  const aOk = Number.isFinite(tokenA) && a.tokenNumber != null;
  const bOk = Number.isFinite(tokenB) && b.tokenNumber != null;
  if (aOk && bOk && tokenA !== tokenB) return tokenB - tokenA;
  if (aOk && !bOk) return -1;
  if (!aOk && bOk) return 1;
  return String(b.orderNumber || "").localeCompare(String(a.orderNumber || ""), undefined, {
    numeric: true,
  });
}

function compareLocaleNumeric(a, b) {
  return String(a || "").localeCompare(String(b || ""), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

function groupDelivery(orders) {
  const blocks = [];
  const incomplete = [];
  const byBlock = new Map();
  for (const order of orders) {
    if (!order.blockNumber) {
      incomplete.push(order);
      continue;
    }
    let block = byBlock.get(order.blockNumber);
    if (!block) {
      block = { blockNumber: order.blockNumber, roads: [], byRoad: new Map() };
      byBlock.set(order.blockNumber, block);
      blocks.push(block);
    }
    const roadKey = order.roadNumber || "";
    let road = block.byRoad.get(roadKey);
    if (!road) {
      road = { roadNumber: order.roadNumber, buildings: [], byBuilding: new Map() };
      block.byRoad.set(roadKey, road);
      block.roads.push(road);
    }
    const buildingKey = order.buildingNumber || "";
    let building = road.byBuilding.get(buildingKey);
    if (!building) {
      building = { buildingNumber: order.buildingNumber, orders: [] };
      road.byBuilding.set(buildingKey, building);
      road.buildings.push(building);
    }
    building.orders.push(order);
  }
  blocks.sort((a, b) => compareLocaleNumeric(a.blockNumber, b.blockNumber));
  for (const block of blocks) {
    block.roads.sort((a, b) => compareLocaleNumeric(a.roadNumber, b.roadNumber));
    for (const road of block.roads) {
      road.buildings.sort((a, b) =>
        compareLocaleNumeric(a.buildingNumber, b.buildingNumber)
      );
      for (const building of road.buildings) {
        building.orders.sort(compareTokenAsc);
      }
    }
  }
  incomplete.sort(compareTokenAsc);
  return {
    blocks: blocks.map(({ blockNumber, roads }) => ({
      blockNumber,
      roads: roads.map(({ roadNumber, buildings }) => ({
        roadNumber,
        buildings,
      })),
    })),
    incomplete,
  };
}

function filtersFrom(shopId, query) {
  const behavior = clean(query.get("behavior"), 20).toUpperCase();
  if (behavior && !BEHAVIORS.has(behavior)) fail(400, "Unknown order type.");
  const page = Math.max(1, Number(query.get("page")) || 1);
  const requestedSize = Number(query.get("pageSize")) || DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(requestedSize) || requestedSize < 1) {
    fail(400, "Page size is invalid.");
  }
  const pageSize = Math.min(requestedSize, MAX_PAGE_SIZE);
  const shop = getShopSettings(shopId);
  const periodRaw = clean(query.get("period"), 20).toLowerCase();
  const date = clean(query.get("date"), 10);
  const dateFrom = clean(query.get("dateFrom"), 10);
  const dateTo = clean(query.get("dateTo"), 10);
  // Default to the open business shift when the client does not pick a period.
  let period = "shift";
  if (periodRaw === "day" || periodRaw === "range" || periodRaw === "all") {
    period = periodRaw;
  } else if (periodRaw === "shift" || periodRaw === "") {
    period = "shift";
  }
  // Legacy clients that only send `date` are treated as a single-day filter.
  if (!periodRaw && date) period = "day";

  let range = null;
  let businessDate = "";
  let dateFromValue = "";
  let dateToValue = "";
  let shiftId = "";
  let emptyResult = false;

  if (period === "shift") {
    const active = getBusinessShift(shopId).active;
    if (active?.shiftId) {
      shiftId = active.shiftId;
      businessDate = active.businessDate || "";
    } else {
      emptyResult = true;
    }
  } else if (period === "day") {
    const day = date || dateFrom;
    if (day) {
      range = dayRange(day, shop.timezone);
      businessDate = day;
    } else {
      emptyResult = true;
    }
  } else if (period === "range") {
    const from = dateFrom || date;
    const to = dateTo || dateFrom || date;
    if (from && to) {
      if (from > to) fail(400, "From date must be on or before the to date.");
      const start = dayRange(from, shop.timezone);
      const end = dayRange(to, shop.timezone);
      range = { start: start.start, end: end.end };
      dateFromValue = from;
      dateToValue = to;
    } else {
      emptyResult = true;
    }
  }

  const sortRaw = clean(query.get("sort"), 20).toLowerCase();
  let sort = "token";
  if (behavior === "DELIVERY") {
    sort = sortRaw === "token" ? "token" : "block-road";
  } else if (sortRaw === "block-road") {
    sort = "block-road";
  }
  // Exact token filter (Token box): "6" and "006" both mean token 6; anything else matches nothing.
  const tokenRaw = clean(query.get("token"), 12);
  let token = null;
  let tokenInvalid = false;
  if (tokenRaw) {
    const digits = tokenRaw.replace(/^#/, "");
    const n = /^\d{1,9}$/.test(digits) ? Number(digits) : NaN;
    if (Number.isSafeInteger(n) && n > 0) token = n;
    else tokenInvalid = true;
  }
  return {
    token,
    tokenInvalid,
    behavior,
    orderTypeId: clean(query.get("orderTypeId"), 80),
    q: clean(query.get("q"), 80),
    // "2.500" / "BD 2.5" → exact bill total in minor units (null when the text is not an amount).
    amountCents: amountSearch(query.get("q"), Number(shop?.currencyDecimals ?? 3)),
    block: clean(query.get("block"), 20),
    road: clean(query.get("road"), 20),
    building: clean(query.get("building"), 20),
    addressLabel: clean(query.get("addressLabel"), 40),
    sort,
    period,
    shiftId,
    emptyResult,
    page,
    pageSize,
    range,
    businessDate,
    dateFrom: dateFromValue,
    dateTo: dateToValue,
  };
}

function whereClause(shopId, filters) {
  const clauses = ["o.tenant_id = ?"];
  const params = [shopId];
  if (filters.behavior) {
    clauses.push("o.fulfillment_behavior = ?");
    params.push(filters.behavior);
  }
  if (filters.orderTypeId) {
    clauses.push("o.order_type_id = ?");
    params.push(filters.orderTypeId);
  }
  if (filters.tokenInvalid) {
    clauses.push("1 = 0");
  } else if (filters.token != null) {
    clauses.push("o.token_number = ?");
    params.push(filters.token);
  }
  if (filters.block) {
    clauses.push("o.block_number = ?");
    params.push(filters.block);
  }
  if (filters.road) {
    clauses.push("o.road_number = ?");
    params.push(filters.road);
  }
  if (filters.building) {
    clauses.push("o.building_number = ?");
    params.push(filters.building);
  }
  if (filters.addressLabel) {
    clauses.push("LOWER(COALESCE(o.address_label, '')) = LOWER(?)");
    params.push(filters.addressLabel);
  }
  if (filters.emptyResult) {
    clauses.push("1 = 0");
  } else if (filters.shiftId) {
    clauses.push("o.business_shift_id = ?");
    params.push(filters.shiftId);
  } else if (filters.period === "range" && filters.dateFrom && filters.dateTo && filters.range) {
    // Inclusive business-date window; legacy rows without a business date use created_at.
    clauses.push(`(
      (o.business_date IS NOT NULL AND o.business_date >= ? AND o.business_date <= ?)
      OR (o.business_date IS NULL AND o.created_at >= ? AND o.created_at < ?)
    )`);
    params.push(
      filters.dateFrom,
      filters.dateTo,
      filters.range.start,
      filters.range.end
    );
  } else if (filters.range) {
    // New orders belong to the opening shift business date even after midnight.
    // Historical pre-shift orders remain searchable by their creation date.
    clauses.push("(o.business_date = ? OR (o.business_date IS NULL AND o.created_at >= ? AND o.created_at < ?))");
    const shiftBusinessDate = filters.businessDate;
    params.push(shiftBusinessDate, filters.range.start, filters.range.end);
  }
  if (filters.q && filters.amountCents != null) {
    // Bill amount: exact bill total (amounts always have a dot, see amountSearch).
    clauses.push("o.total_cents = ?");
    params.push(filters.amountCents);
  } else if (filters.q) {
    const token = tokenSearch(filters.q);
    if (token.explicit) {
      // Exact shift token search, including padded input such as "Token 001".
      clauses.push(token.number == null ? "1 = 0" : "o.token_number = ?");
      if (token.number != null) params.push(token.number);
    } else {
      // Keep invoice/customer/phone/address search intact. Bare digits also
      // match the EXACT token; "001" correctly finds token_number = 1.
      const pattern = likePattern(filters.q);
      const textMatch = `(
        o.order_number LIKE ? ESCAPE '\\' OR
        o.customer_name LIKE ? ESCAPE '\\' OR
        o.customer_phone LIKE ? ESCAPE '\\' OR
        o.block_number LIKE ? ESCAPE '\\' OR
        o.road_number LIKE ? ESCAPE '\\' OR
        o.building_number LIKE ? ESCAPE '\\'
      )`;
      // "C-00004" finds that customer's orders by permanent customer number.
      const customerNo = /^c/i.test(filters.q) ? parseCustomerCode(filters.q) : null;
      const customerMatch = customerNo
        ? " OR o.customer_id IN (SELECT customer_id FROM shop_customers WHERE shop_id = o.tenant_id AND customer_no = ?)"
        : "";
      // Words also search the item names (and sizes) on the bill: "shawarma", "burger large".
      const itemPattern = hasLetters(filters.q) ? wordsPattern(filters.q) : null;
      const itemMatch = itemPattern
        ? " OR o.order_id IN (SELECT l.order_id FROM order_lines l WHERE (l.item_name || ' ' || COALESCE(l.variant_name, '')) LIKE ? ESCAPE '\\')"
        : "";
      if (token.number != null) {
        clauses.push(`(o.token_number = ? OR ${textMatch}${customerMatch}${itemMatch})`);
        params.push(token.number);
      } else {
        clauses.push(`(${textMatch}${customerMatch}${itemMatch})`);
      }
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
      if (customerNo) params.push(customerNo);
      if (itemPattern) params.push(itemPattern);
    }
  }
  return { sql: clauses.join(" AND "), params };
}

const LIST_FROM = `
  FROM orders o
  LEFT JOIN staff_users u
    ON u.user_id = o.created_by_user_id AND u.shop_id = o.tenant_id
  LEFT JOIN order_payment_balances b
    ON b.shop_id = o.tenant_id AND b.order_id = o.order_id
  LEFT JOIN order_settlements s
    ON s.shop_id = o.tenant_id AND s.order_id = o.order_id
  LEFT JOIN shop_bank_accounts a
    ON a.account_id = s.bank_account_id AND a.shop_id = o.tenant_id
`;

const LIST_SELECT = `
  SELECT o.*,
         u.full_name AS created_by_name,
         b.payment_status AS payment_status,
         s.tender AS tender,
         CASE
           WHEN a.account_id IS NULL THEN ''
           ELSE a.display_name || ' · ' || a.bank_name || ' ' || a.masked_reference
         END AS bank_account_label
`;

/**
 * Why a row is in the search results, shown as a small tag ("Total 2.500", "Item: Shawarma (Large)").
 * Checked in this order so the tag names the most likely reason. Only runs for the rows on this page.
 */
function matchReason(db, row, filters) {
  const q = filters.q;
  if (!q) return null;
  const dec = Number(row.currency_decimals != null ? row.currency_decimals : 3);
  if (filters.amountCents != null) {
    return { kind: "total", text: `Total ${(Number(row.total_cents || 0) / 10 ** dec).toFixed(dec)}` };
  }
  const low = q.toLowerCase();
  const has = (value) => String(value || "").toLowerCase().includes(low);
  const token = tokenSearch(q);
  if (token.number != null && Number(row.token_number) === token.number) {
    return { kind: "token", text: `Token ${String(token.number).padStart(3, "0")}` };
  }
  if (has(row.order_number)) return { kind: "invoice", text: "Invoice" };
  if (/^c/i.test(q) && parseCustomerCode(q) != null) return { kind: "customer", text: "Customer number" };
  if (has(row.customer_name)) return { kind: "customer", text: `Customer: ${row.customer_name}` };
  if (has(row.customer_phone)) return { kind: "phone", text: "Phone" };
  if (has(row.block_number) || has(row.road_number) || has(row.building_number)) return { kind: "address", text: "Address" };
  const pattern = hasLetters(q) ? wordsPattern(q) : null;
  if (pattern) {
    const line = db.prepare(`SELECT item_name, variant_name FROM order_lines WHERE order_id = ?
        AND (item_name || ' ' || COALESCE(variant_name, '')) LIKE ? ESCAPE '\\' ORDER BY line_index LIMIT 1`).get(row.order_id, pattern);
    if (line) return { kind: "item", text: `Item: ${line.item_name}${line.variant_name ? ` (${line.variant_name})` : ""}` };
  }
  return null;
}

export function listOrderRegister(shopId, query) {
  const filters = filtersFrom(shopId, query);
  const db = getDb();
  const where = whereClause(shopId, filters);
  const totalAll = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM orders o WHERE ${where.sql}`).get(...where.params).n
  );
  const tokenOrder = `${numericRank("o.token_number")}, o.created_at ASC, o.order_number ASC`;
  const typeThenToken = `o.fulfillment_behavior ASC, ${tokenOrder}`;
  const blockThenRoad = `${numericRank("o.block_number")}, ${numericRank("o.road_number")}, ${numericRank("o.building_number")}, ${tokenOrder}`;
  let orderBy = typeThenToken;
  if (filters.behavior === "DELIVERY") {
    orderBy = filters.sort === "token" ? tokenOrder : blockThenRoad;
  } else if (filters.behavior) {
    orderBy = tokenOrder;
  }
  const offset = (filters.page - 1) * filters.pageSize;
  const payFilter = parsePayFilter(query.get("pay"));
  const wantPayCounts = query.get("payCounts") === "1";
  let total = totalAll;
  let pageRows;
  let payTotals = null;
  let payCounts = null;
  const payments = new Map();
  if (payFilter || wantPayCounts) {
    // Payment state is worked out per bill, so scan the period (same filters), then page.
    const scanned = db
      .prepare(`${LIST_SELECT} ${LIST_FROM} WHERE ${where.sql} ORDER BY ${orderBy} LIMIT ?`)
      .all(...where.params, PAY_SCAN_MAX);
    const kept = [];
    if (wantPayCounts) payCounts = {};
    payTotals = { orders: 0, billCents: 0, wayCents: 0 };
    for (const row of scanned) {
      const payment = getOrderPayment(row.order_id, shopId);
      const ways = paymentWaysFor(db, shopId, row, payment);
      if (payCounts) for (const k of ways.keys) payCounts[k] = (payCounts[k] || 0) + 1;
      if (payFilter && ![...ways.keys].some((k) => payFilter.has(k))) continue;
      payments.set(row.order_id, payment);
      kept.push(row);
      payTotals.orders += 1;
      payTotals.billCents += row.status === "VOID" ? 0 : Number(row.total_cents || 0);
      // Money that came in the chosen way(s): Cash + Benefit picked → cash part + Benefit part.
      if (payFilter) {
        let way = 0;
        const bankPicked = payFilter.has("BANK");
        for (const [k, c] of Object.entries(ways.cents)) {
          if (k === "BANK") { if (bankPicked) way += c; continue; }
          if (k.startsWith("BANK:")) { if (!bankPicked && payFilter.has(k)) way += c; continue; }
          if (payFilter.has(k)) way += c;
        }
        payTotals.wayCents += way;
      }
    }
    if (payFilter) {
      total = kept.length;
      pageRows = kept.slice(offset, offset + filters.pageSize);
    } else {
      payTotals = null;
    }
    payTotals && (payTotals.capped = scanned.length >= PAY_SCAN_MAX);
  }
  if (!pageRows) {
    pageRows = db
      .prepare(`${LIST_SELECT} ${LIST_FROM} WHERE ${where.sql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
      .all(...where.params, filters.pageSize, offset);
  }
  const rows = pageRows
    .map((row) => {
      const stage = readOrderOperationalState(db, shopId, row);
      const payment = payments.get(row.order_id) || getOrderPayment(row.order_id,shopId);
      return { ...summary(row), paymentStatus:payment.paymentStatus,
        cashCents:payment.cashCents, bankCents:payment.bankCents,
        bankNames: payment.bankCents > 0 ? orderBankShortNames(db, shopId, row.order_id) : [],
        creditCents:payment.creditCents, advanceCents:payment.advanceCents || 0, unallocatedCents:payment.unallocatedCents,
        hasAllocations:payment.hasAllocations, operationalStatus: stage.operationalStatus,
        kitchenStatus: stage.kitchenStatus, dispatchStatus: stage.dispatchStatus,
        deliveryBoyName: stage.deliveryBoyName, deliveryPaymentReport: stage.deliveryPaymentReport,
        matched: matchReason(db, row, filters) };
    });
  // Distinct labels by jumping through the label index (one seek per label, not one row per order).
  const labels = db
    .prepare(
      `WITH RECURSIVE l(x) AS (
         SELECT MIN(address_label) FROM orders WHERE tenant_id = ? AND address_label > ''
         UNION ALL
         SELECT (SELECT MIN(address_label) FROM orders WHERE tenant_id = ? AND address_label > l.x)
         FROM l WHERE l.x IS NOT NULL
       )
       SELECT x AS label FROM l WHERE x IS NOT NULL AND TRIM(x) != ''
       ORDER BY LOWER(x)`
    )
    .all(shopId, shopId)
    .map((row) => row.label);
  const types = listOrderTypes(shopId)
    .filter((type) => type.isActive)
    .map((type) => ({
      orderTypeId: type.orderTypeId,
      code: type.code,
      name: type.name,
      behavior: type.behavior,
    }));
  return {
    page: filters.page,
    pageSize: filters.pageSize,
    total,
    sort: filters.sort,
    period: filters.period,
    businessDate: filters.businessDate || "",
    dateFrom: filters.dateFrom || "",
    dateTo: filters.dateTo || "",
    shiftId: filters.shiftId || "",
    orderTypes: types,
    addressLabels: labels,
    orders: rows,
    pay: payFilter ? [...payFilter] : [],
    payTotals,
    payCounts,
    bankAccounts: wantPayCounts ? listPayBankAccounts(db, shopId) : undefined,
    deliveryGroups:
      filters.behavior === "DELIVERY" && filters.sort === "block-road"
        ? groupDelivery(rows)
        : null,
  };
}

/** Bank accounts for the Payment filter (active ones, plus any old one still on bills). */
function listPayBankAccounts(db, shopId) {
  try {
    return db
      .prepare(
        `SELECT account_id, display_name, bank_name, is_active FROM shop_bank_accounts
         WHERE shop_id = ? ORDER BY is_active DESC, display_name COLLATE NOCASE`
      )
      .all(shopId)
      .map((r) => ({ accountId: r.account_id, name: String(r.display_name || r.bank_name || "Bank"), isActive: Boolean(r.is_active) }));
  } catch {
    return [];
  }
}

export function getOrderRegisterDetail(shopId, orderId) {
  const db = getDb();
  const row = db
    .prepare(
      `${LIST_SELECT} ${LIST_FROM} WHERE o.tenant_id = ? AND o.order_id = ?`
    )
    .get(shopId, String(orderId || "").trim());
  if (!row) fail(404, "Order not found.");
  const order = getOrder(row.order_id);
  const payment = getOrderPayment(row.order_id, shopId);
  return {
    ...summary(row),
    ...(() => {
      const stage = readOrderOperationalState(db, shopId, row);
      return { operationalStatus: stage.operationalStatus, kitchenStatus: stage.kitchenStatus,
        dispatchStatus: stage.dispatchStatus, deliveryBoyName: stage.deliveryBoyName, deliveryPaymentReport: stage.deliveryPaymentReport };
    })(),
    goodsCents: Number(order.goods_cents || 0),
    taxCents: Number(order.tax_cents || 0),
    taxName: order.tax_name || "",
    discountCents: Number(order.discount_cents || 0),
    discountType: order.discount_type || "",
    discountValue: Number(order.discount_value || 0),
    discountReason: order.discount_reason || "",
    discountNote: order.discount_note || "",
    destination: order.destination || "",
    paymentStatus: payment.paymentStatus,
    paidCents: payment.paidCents,
    balanceCents: payment.balanceCents,
    cashCents: payment.cashCents,
    bankCents: payment.bankCents,
    creditCents: payment.creditCents,
    advanceCents: payment.advanceCents || 0,
    unallocatedCents: payment.unallocatedCents,
    hasAllocations: payment.hasAllocations,
    paymentTender: payment.settlement?.tender || "",
    bankAccountLabel: payment.settlement?.bankAccountLabel || "",
    bankNames: payment.bankCents > 0 ? orderBankShortNames(db, shopId, row.order_id) : [],
    lines: (order.lines || []).map((line) => ({
      itemName: line.item_name,
      quantity: line.quantity,
      variantName: line.variant_name || "",
      instructions: line.instructions || [],
      addons: (line.addons || []).map((addon) => ({
        name: addon.name,
        quantity: addon.quantity,
      })),
      unitTotalCents: Number(line.unit_total_cents || 0),
      lineTotalCents: Number(line.line_total_cents || 0),
    })),
  };
}


/**
 * Order counts per order type for the same period / search / token (type tabs).
 * Read-only; ignores the selected type so every tab can show its own count.
 */
export function countOrdersByType(shopId, query) {
  const q = new URLSearchParams(query);
  q.delete("behavior");
  q.delete("orderTypeId");
  q.delete("block");
  q.delete("road");
  q.delete("building");
  q.delete("addressLabel");
  const filters = filtersFrom(shopId, q);
  const where = whereClause(shopId, filters);
  const rows = getDb()
    .prepare(
      `SELECT COALESCE(o.order_type_id, '') AS order_type_id, COALESCE(o.fulfillment_behavior, '') AS behavior,
              COUNT(*) AS n
       FROM orders o WHERE ${where.sql} GROUP BY o.order_type_id, o.fulfillment_behavior`
    )
    .all(...where.params);
  let all = 0;
  const byType = {};
  const byBehavior = {};
  for (const row of rows) {
    const n = Number(row.n || 0);
    all += n;
    if (row.order_type_id) byType[row.order_type_id] = (byType[row.order_type_id] || 0) + n;
    if (row.behavior) byBehavior[row.behavior] = (byBehavior[row.behavior] || 0) + n;
  }
  return { all, byType, byBehavior };
}
