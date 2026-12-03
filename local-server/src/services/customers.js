import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { normalizeBlockNumber } from "./orderSetup.js";

function fail(status, message, extra = {}) {
  throw Object.assign(new Error(message), { status, ...extra });
}

function clipText(value, max, label) {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  if (text.length > max) fail(400, `${label} is too long.`);
  return text;
}

/**
 * Keep the display form, including leading zeros and a leading +.
 * The key is digits only, with an international 00 prefix removed, for
 * search and duplicate detection inside one shop.
 */
export function parsePhone(value) {
  const phone = clipText(value, 30, "Contact number");
  if (!phone) fail(400, "Enter a contact number.");
  if (!/^[0-9+().\-\s]+$/.test(phone)) fail(400, "Enter a valid contact number.");
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 5 || digits.length > 20) fail(400, "Enter a valid contact number.");
  const phoneKey = digits.startsWith("00") ? digits.slice(2) : digits;
  if (phoneKey.length < 5) fail(400, "Enter a valid contact number.");
  return { phone, phoneKey };
}

function likeContains(value) {
  const escaped = String(value).replace(/[\\%_]/g, (ch) => `\\${ch}`);
  return `%${escaped}%`;
}

function parseOptionalPhone(value, label = "Address contact number") {
  const phone = clipText(value, 30, label);
  if (!phone) return "";
  // Reuse contact validation without requiring uniqueness at address level.
  return parsePhone(phone).phone;
}

/**
 * Caller ID on a saved address contact number. Returns the customer with
 * matchedBy "address" and matchedAddressId so Sales opens that address.
 */
function findCustomerByAddressPhone(shopId, phone, key, cc) {
  const tail = String(key || "").slice(-7);
  if (tail.length < 7) return null;
  const rows = getDb()
    .prepare(
      `SELECT a.address_id, a.customer_id, a.phone
       FROM shop_customer_addresses a
       JOIN shop_customers c ON c.shop_id = a.shop_id AND c.customer_id = a.customer_id
       WHERE a.shop_id = ? AND a.is_active = 1 AND a.phone != ''
         AND replace(replace(replace(replace(replace(a.phone, ' ', ''), '-', ''), '+', ''), '(', ''), ')', '') LIKE ?
       ORDER BY a.updated_at DESC
       LIMIT 20`
    )
    .all(shopId, `%${tail}`);
  if (!rows.length) return null;
  const incoming = new Set(phoneVariants(phone, cc));
  const hit = rows.find((r) => {
    const digits = String(r.phone || "").replace(/\D/g, "").replace(/^00/, "");
    if (digits === key) return true;
    if (cc) return phoneVariants(r.phone, cc).some((v) => incoming.has(v));
    const a = digits.replace(/^0+/, "");
    const b = String(key).replace(/^0+/, "");
    const shorter = a.length <= b.length ? a : b;
    return shorter.length >= 7 && (a.endsWith(b) || b.endsWith(a));
  });
  if (!hit) return null;
  const row = customerRow(shopId, hit.customer_id);
  if (!row) return null;
  return {
    ...mapCustomer(row, listAddressRows(shopId, row.customer_id)),
    matchedBy: "address",
    matchedAddressId: hit.address_id,
    matchedPhone: hit.phone,
  };
}

function mapAddress(row) {
  if (!row) return null;
  return {
    addressId: row.address_id,
    customerId: row.customer_id,
    label: row.label || "Home",
    buildingNumber: row.building_number || "",
    roadNumber: row.road_number || "",
    flatNumber: row.flat_number || "",
    blockNumber: row.block_number || "",
    addressNote: row.address_note || "",
    phone: row.phone || "",
    isDefault: Boolean(row.is_default),
    isActive: Boolean(row.is_active),
  };
}

/** Permanent customer number as shown to staff: 12 -> "C-00012". */
export function formatCustomerCode(no) {
  const n = Number(no);
  return Number.isInteger(n) && n > 0 ? `C-${String(n).padStart(5, "0")}` : "";
}

/** "C-00012", "c12", "12" -> 12 (null when the text is not a customer number). */
export function parseCustomerCode(value) {
  const m = String(value ?? "").trim().match(/^(?:c\s*-?\s*)?0*(\d{1,9})$/i);
  return m ? Number(m[1]) : null;
}

/** Customer number for a saved customer id ("" when none). Numbers never change. */
export function customerCodeFor(shopId, customerId) {
  const id = String(customerId || "").trim();
  if (!id) return "";
  const row = getDb()
    .prepare(`SELECT customer_no FROM shop_customers WHERE shop_id = ? AND customer_id = ?`)
    .get(shopId, id);
  return formatCustomerCode(row?.customer_no);
}

function nextCustomerNo(db, shopId) {
  db.prepare(
    `INSERT INTO shop_customer_counters (shop_id, last_no)
     VALUES (?, (SELECT COALESCE(MAX(customer_no), 0) FROM shop_customers WHERE shop_id = ?))
     ON CONFLICT(shop_id) DO NOTHING`
  ).run(shopId, shopId);
  db.prepare(`UPDATE shop_customer_counters SET last_no = last_no + 1 WHERE shop_id = ?`).run(shopId);
  return db.prepare(`SELECT last_no FROM shop_customer_counters WHERE shop_id = ?`).get(shopId).last_no;
}

/**
 * Give a permanent number to every customer that has none yet (oldest first).
 * Runs at server start: covers customers added while an older version was
 * running, and restored or imported databases. Existing numbers never change.
 */
export function assignMissingCustomerNumbers() {
  const db = getDb();
  let assigned = 0;
  db.transaction(() => {
    const rows = db
      .prepare(
        `SELECT shop_id, customer_id FROM shop_customers
         WHERE customer_no IS NULL ORDER BY shop_id, created_at, customer_id`
      )
      .all();
    const setNo = db.prepare(
      `UPDATE shop_customers SET customer_no = ? WHERE shop_id = ? AND customer_id = ? AND customer_no IS NULL`
    );
    for (const row of rows) {
      setNo.run(nextCustomerNo(db, row.shop_id), row.shop_id, row.customer_id);
      assigned += 1;
    }
  })();
  return assigned;
}

function mapCustomer(row, addresses = []) {
  if (!row) return null;
  const active = addresses.filter((item) => item.isActive);
  const preferred = active.find((item) => item.isDefault) || active[0] || null;
  return {
    customerId: row.customer_id,
    customerNo: row.customer_no ?? null,
    customerCode: formatCustomerCode(row.customer_no),
    name: row.name,
    phone: row.phone,
    buildingNumber: preferred ? preferred.buildingNumber : row.building_number || "",
    roadNumber: preferred ? preferred.roadNumber : row.road_number || "",
    flatNumber: preferred ? preferred.flatNumber : row.flat_number || "",
    blockNumber: preferred ? preferred.blockNumber : row.block_number || "",
    addressNote: preferred ? preferred.addressNote : row.address_note || "",
    addressPhone: preferred ? preferred.phone : "",
    addressId: preferred ? preferred.addressId : "",
    addresses: active,
    updatedAt: row.updated_at || "",
    createdAt: row.created_at || "",
  };
}

function listAddressRows(shopId, customerId) {
  return getDb()
    .prepare(
      `SELECT * FROM shop_customer_addresses
       WHERE shop_id = ? AND customer_id = ? AND is_active = 1
       ORDER BY is_default DESC, created_at, address_id`
    )
    .all(shopId, customerId)
    .map(mapAddress);
}

function addressesByCustomer(shopId, customerIds) {
  const grouped = new Map();
  if (!customerIds.length) return grouped;
  const marks = customerIds.map(() => "?").join(", ");
  const rows = getDb()
    .prepare(
      `SELECT * FROM shop_customer_addresses
       WHERE shop_id = ? AND customer_id IN (${marks}) AND is_active = 1
       ORDER BY is_default DESC, created_at, address_id`
    )
    .all(shopId, ...customerIds);
  for (const row of rows) {
    const mapped = mapAddress(row);
    const list = grouped.get(row.customer_id) || [];
    list.push(mapped);
    grouped.set(row.customer_id, list);
  }
  return grouped;
}

function customerRow(shopId, customerId) {
  const id = String(customerId || "").trim();
  if (!id) return null;
  return getDb()
    .prepare(`SELECT * FROM shop_customers WHERE shop_id = ? AND customer_id = ?`)
    .get(shopId, id);
}

export function getCustomer(shopId, customerId) {
  const row = customerRow(shopId, customerId);
  if (!row) return null;
  return mapCustomer(row, listAddressRows(shopId, row.customer_id));
}

export function getCustomerAddress(shopId, customerId, addressId) {
  const id = String(addressId || "").trim();
  if (!id) return null;
  const row = getDb()
    .prepare(
      `SELECT * FROM shop_customer_addresses
       WHERE shop_id = ? AND customer_id = ? AND address_id = ? AND is_active = 1`
    )
    .get(shopId, String(customerId || "").trim(), id);
  return mapAddress(row);
}

export function searchCustomers(shopId, query, { by = "" } = {}) {
  const q = String(query ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  if (!q) return [];
  if (by === "phone" || by === "name") return searchCustomersBy(shopId, q, by);
  const codeNo = parseCustomerCode(q) ?? -1;
  const digits = q.replace(/\D/g, "");
  const key = digits.startsWith("00") ? digits.slice(2) : digits;
  const rows = getDb()
    .prepare(
      `SELECT * FROM shop_customers
       WHERE shop_id = ?
         AND (
           name LIKE ? ESCAPE '\\'
           OR phone LIKE ? ESCAPE '\\'
           OR (? != '' AND phone_key LIKE ? ESCAPE '\\')
           OR customer_no = ?
         )
       ORDER BY (customer_no = ?) DESC, name COLLATE NOCASE
       LIMIT 15`
    )
    .all(shopId, likeContains(q), likeContains(q), key, key ? likeContains(key) : "", codeNo, codeNo);
  const grouped = addressesByCustomer(
    shopId,
    rows.map((row) => row.customer_id)
  );
  return rows.map((row) => mapCustomer(row, grouped.get(row.customer_id) || []));
}

/**
 * Sales search with two boxes. "phone": main number, an address contact number
 * (second number) or the C-number. "name": the name only (many names are
 * building numbers, so a number typed here must not match phones).
 */
function searchCustomersBy(shopId, q, by) {
  const db = getDb();
  let rows;
  if (by === "name") {
    // Name only — customer number and phone are searched in the phone box.
    rows = db
      .prepare(
        `SELECT * FROM shop_customers WHERE shop_id = ? AND name LIKE ? ESCAPE '\\'
         ORDER BY (lower(name) = lower(?)) DESC, (name LIKE ? ESCAPE '\\') DESC, name COLLATE NOCASE
         LIMIT 15`
      )
      .all(shopId, likeContains(q), q, `${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
    // Building number (exact), optionally narrowed by block: "1930" or "1930 363".
    const bm = q.match(/^\s*(\d+[a-z]?)(?:\s*[\s,\/]\s*(\d+))?\s*$/i);
    if (bm) {
      const building = bm[1].toLowerCase();
      const block = bm[2] || "";
      const hits = db
        .prepare(
          `SELECT a.customer_id, a.address_id FROM shop_customer_addresses a
           JOIN shop_customers c ON c.shop_id = a.shop_id AND c.customer_id = a.customer_id
           WHERE a.shop_id = ? AND a.is_active = 1
             AND lower(trim(a.building_number)) = ?
             AND (? = '' OR ltrim(trim(a.block_number), '0') = ltrim(?, '0'))
           ORDER BY c.updated_at DESC
           LIMIT 30`
        )
        .all(shopId, building, block, block);
      if (hits.length) {
        const byName = new Map(rows.map((row) => [row.customer_id, row]));
        const out = [];
        const seen = new Set();
        const custStmt = db.prepare(`SELECT * FROM shop_customers WHERE shop_id = ? AND customer_id = ?`);
        // Name matches first, then building matches (one row per matching address).
        for (const row of rows) {
          if (!hits.some((h) => h.customer_id === row.customer_id)) {
            out.push({ row, matchedAddressId: "" });
            seen.add(row.customer_id);
          }
        }
        for (const h of hits) {
          const key = `${h.customer_id}|${h.address_id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const row = byName.get(h.customer_id) || custStmt.get(shopId, h.customer_id);
          if (row) out.push({ row, matchedAddressId: h.address_id });
        }
        const picked = out.slice(0, 20);
        const grouped = addressesByCustomer(shopId, [...new Set(picked.map((p) => p.row.customer_id))]);
        return picked.map(({ row, matchedAddressId }) => {
          const addrs = grouped.get(row.customer_id) || [];
          const customer = mapCustomer(row, addrs);
          if (!matchedAddressId) return customer;
          const a = customer.addresses.find((x) => x.addressId === matchedAddressId);
          if (!a) return customer;
          return {
            ...customer,
            matchedBy: "building",
            matchedAddressId,
            buildingNumber: a.buildingNumber,
            roadNumber: a.roadNumber,
            flatNumber: a.flatNumber,
            blockNumber: a.blockNumber,
            addressNote: a.addressNote,
            addressPhone: a.phone,
            addressId: a.addressId,
          };
        });
      }
    }
  } else {
    const codeNo = parseCustomerCode(q) ?? -1;
    // "C-00072" is a customer number, not part of a phone.
    const digits = /^c/i.test(q) ? "" : q.replace(/\D/g, "");
    const key = digits.startsWith("00") ? digits.slice(2) : digits;
    if (!key && codeNo < 0) return [];
    const like = key ? `%${key}%` : "";
    rows = db
      .prepare(
        `SELECT * FROM shop_customers c
         WHERE c.shop_id = ?
           AND (
             c.customer_no = ?
             OR (? != '' AND c.phone_key LIKE ?)
             OR (? != '' AND EXISTS (
               SELECT 1 FROM shop_customer_addresses a
               WHERE a.shop_id = c.shop_id AND a.customer_id = c.customer_id AND a.is_active = 1
                 AND a.phone != ''
                 AND replace(replace(replace(replace(replace(a.phone, ' ', ''), '-', ''), '+', ''), '(', ''), ')', '') LIKE ?))
           )
         ORDER BY (c.customer_no = ?) DESC, (c.phone_key = ?) DESC, (c.phone_key LIKE ?) DESC, c.updated_at DESC
         LIMIT 15`
      )
      .all(shopId, codeNo, key, like, key, like, codeNo, key, key ? `${key}%` : "");
  }
  const grouped = addressesByCustomer(shopId, rows.map((row) => row.customer_id));
  return rows.map((row) => mapCustomer(row, grouped.get(row.customer_id) || []));
}

function normalizePhoneKey(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  return digits.startsWith("00") ? digits.slice(2) : digits;
}

/** Shop dialling code: the setting, else a guess from the shop currency. */
const CURRENCY_DIAL_CODE = {
  BHD: "973", SAR: "966", AED: "971", KWD: "965", OMR: "968", QAR: "974",
  INR: "91", PKR: "92", LKR: "94", BDT: "880", NPR: "977", PHP: "63",
  EGP: "20", JOD: "962", LBP: "961", GBP: "44", USD: "1", CAD: "1",
  AUD: "61", MYR: "60", SGD: "65", IDR: "62", TRY: "90",
};
export function shopDialCode(shopId) {
  try {
    const row = getDb()
      .prepare(`SELECT * FROM shop_settings WHERE shop_id = ?`)
      .get(shopId);
    const set = String(row?.phone_country_code || "").replace(/\D/g, "");
    if (set) return set;
    return CURRENCY_DIAL_CODE[String(row?.currency_code || "").toUpperCase()] || "";
  } catch {
    return "";
  }
}

/**
 * Every full international form a written number could mean.
 *  "+971 50 123 4567" / "00971501234567"  -> 971501234567 (dialled from abroad)
 *  "050 123 4567" in a 971 shop             -> 971501234567 (local, trunk 0 removed)
 *  "3612 3456" in a 973 shop                -> 97336123456  (local, no trunk 0)
 *  "971501234567" (prefix lost by the line) -> kept as-is too
 */
export function phoneVariants(value, dialCode = "") {
  const raw = String(value || "").trim();
  let digits = raw.replace(/\D/g, "");
  if (!digits) return [];
  const out = new Set();
  if (raw.startsWith("+")) {
    out.add(digits);
    return [...out];
  }
  if (digits.startsWith("00")) {
    out.add(digits.slice(2));
    return [...out];
  }
  const cc = String(dialCode || "").replace(/\D/g, "");
  if (cc) {
    const national = digits.replace(/^0+/, "");
    if (national) out.add(cc + national);
    if (digits.startsWith(cc) && digits.length >= cc.length + 7) out.add(digits);
  }
  // Long number without + / 00: may already be international.
  if (!cc || digits.length >= 10) out.add(digits);
  if (!cc) out.add(digits.replace(/^0+/, ""));
  return [...out].filter((v) => v.length >= 5);
}

/** True when the caller is dialling from another country than the shop. */
export function isInternationalCaller(value, dialCode = "") {
  const cc = String(dialCode || "").replace(/\D/g, "");
  if (!cc) return false;
  const raw = String(value || "").trim();
  const digits = raw.replace(/\D/g, "");
  const intl = raw.startsWith("+") ? digits : digits.startsWith("00") ? digits.slice(2) : "";
  return Boolean(intl) && !intl.startsWith(cc);
}

/** "+<digits>" for display when the number is (or becomes) international. */
export function phoneE164(value, dialCode = "") {
  const v = phoneVariants(value, dialCode);
  return v.length ? `+${v[0]}` : "";
}

/**
 * Caller ID screen-pop match, for local and international callers.
 * Two numbers match when one of their full international forms is the same,
 * so "+973 3612 3456", "0097336123456" and "36123456" (in a 973 shop) all
 * find one customer, while "+44 20 3612 3456" does not.
 */
export function findCustomerByPhone(shopId, phone) {
  const key = normalizePhoneKey(phone);
  if (key.length < 5) return null;
  const db = getDb();
  const byExact = db
    .prepare(
      `SELECT * FROM shop_customers WHERE shop_id = ? AND phone_key = ? LIMIT 1`
    )
    .get(shopId, key);
  if (byExact) {
    return mapCustomer(byExact, listAddressRows(shopId, byExact.customer_id));
  }
  const cc = shopDialCode(shopId);
  const incoming = new Set(phoneVariants(phone, cc));
  if (!incoming.size) return null;
  // Narrow by the last 7 digits (every variant shares them), then compare fully.
  const tail = key.slice(-7);
  const rows = db
    .prepare(
      `SELECT * FROM shop_customers
       WHERE shop_id = ? AND phone_key LIKE ?
       ORDER BY updated_at DESC
       LIMIT 50`
    )
    .all(shopId, `%${tail}`);
  const matches = rows.filter((row) =>
    phoneVariants(row.phone || row.phone_key, cc).some((v) => incoming.has(v))
  );
  if (matches.length >= 1) {
    // Same person saved twice: the most recently updated customer wins.
    const row = matches[0];
    return mapCustomer(row, listAddressRows(shopId, row.customer_id));
  }
  // Not a customer's main number: maybe the contact number of one of their
  // saved addresses (second number, other house / office).
  const viaAddress = findCustomerByAddressPhone(shopId, phone, key, cc);
  if (viaAddress) return viaAddress;
  if (cc) return null;
  // No dialling code known: old suffix rule (shorter number of 7+ digits at the end).
  const loose = rows.filter((row) => {
    const a = row.phone_key.replace(/^0+/, "");
    const b = key.replace(/^0+/, "");
    const shorter = a.length <= b.length ? a : b;
    return shorter.length >= 7 && (a.endsWith(b) || b.endsWith(a));
  });
  if (loose.length !== 1) return null;
  return mapCustomer(loose[0], listAddressRows(shopId, loose[0].customer_id));
}

function phoneOwner(shopId, phoneKey, exceptCustomerId = "") {
  return getDb()
    .prepare(
      `SELECT * FROM shop_customers
       WHERE shop_id = ? AND phone_key = ? AND customer_id != ?`
    )
    .get(shopId, phoneKey, exceptCustomerId || "");
}

function duplicatePhone(row) {
  const customer = getCustomer(row.shop_id, row.customer_id);
  fail(409, "Customer already exists. Select existing customer.", {
    code: "CUSTOMER_PHONE_EXISTS",
    customer,
  });
}

function mirrorDefaultAddress(shopId, customerId) {
  const address = getDb()
    .prepare(
      `SELECT * FROM shop_customer_addresses
       WHERE shop_id = ? AND customer_id = ? AND is_active = 1
       ORDER BY is_default DESC, created_at, address_id
       LIMIT 1`
    )
    .get(shopId, customerId);
  if (!address) return;
  getDb()
    .prepare(
      `UPDATE shop_customers SET
        building_number = ?,
        road_number = ?,
        flat_number = ?,
        block_number = ?,
        address_note = ?,
        updated_at = ?
       WHERE shop_id = ? AND customer_id = ?`
    )
    .run(
      address.building_number || "",
      address.road_number || "",
      address.flat_number || "",
      address.block_number || "",
      address.address_note || "",
      nowIso(),
      shopId,
      customerId
    );
}

function clearDefault(shopId, customerId) {
  getDb()
    .prepare(
      `UPDATE shop_customer_addresses
       SET is_default = 0, updated_at = ?
       WHERE shop_id = ? AND customer_id = ?`
    )
    .run(nowIso(), shopId, customerId);
}

function readAddressInput(input, { labelFallback = "Home", allowPhoneField = true } = {}) {
  const buildingNumber = clipText(input.buildingNumber, 20, "Building");
  const roadNumber = clipText(input.roadNumber, 20, "Road");
  const flatNumber = clipText(input.flatNumber, 20, "Flat number");
  const addressNote = clipText(input.addressNote, 120, "Address");
  // Prefer addressPhone. On address-only APIs, `phone` means the address contact.
  const rawAddressPhone = allowPhoneField
    ? input.addressPhone ?? input.addressContactPhone ?? input.phone ?? ""
    : input.addressPhone ?? input.addressContactPhone ?? "";
  const phone = parseOptionalPhone(rawAddressPhone, "Address contact number");
  // Block is optional on a saved address (older addresses, imported lists): Sales asks
  // for it when a delivery uses the address. When given, it must be a valid block.
  const blockNumber = String(input.blockNumber ?? "").trim() ? normalizeBlockNumber(input.blockNumber) : "";
  let label = clipText(input.label, 40, "Address label");
  if (!label) label = labelFallback;
  return { label, buildingNumber, roadNumber, flatNumber, blockNumber, addressNote, phone };
}

function nextLabel(shopId, customerId) {
  const count = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM shop_customer_addresses
       WHERE shop_id = ? AND customer_id = ? AND is_active = 1`
    )
    .get(shopId, customerId).n;
  if (count === 0) return "Home";
  if (count === 1) return "Office";
  return `Address ${count + 1}`;
}

function addressProvided(input) {
  return ["label", "buildingNumber", "roadNumber", "flatNumber", "blockNumber", "addressNote", "phone", "addressPhone"].some(
    (key) => String(input?.[key] ?? "").trim()
  );
}

function insertAddress(shopId, customerId, fields, { isDefault }) {
  const addressId = newId("addr");
  const now = nowIso();
  if (isDefault) clearDefault(shopId, customerId);
  getDb()
    .prepare(
      `INSERT INTO shop_customer_addresses (
        address_id, customer_id, shop_id, label,
        building_number, road_number, flat_number, block_number, address_note, phone,
        is_default, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    )
    .run(
      addressId,
      customerId,
      shopId,
      fields.label,
      fields.buildingNumber,
      fields.roadNumber,
      fields.flatNumber,
      fields.blockNumber,
      fields.addressNote,
      fields.phone,
      isDefault ? 1 : 0,
      now,
      now
    );
  return addressId;
}

export function createCustomer(shopId, input = {}) {
  if (input.shopId && input.shopId !== shopId) {
    fail(403, "shopId is not allowed for this server instance");
  }
  const name = clipText(input.name, 80, "Customer name");
  if (!name) fail(400, "Enter a customer name.");
  const { phone, phoneKey } = parsePhone(input.phone);
  const existing = phoneOwner(shopId, phoneKey);
  if (existing) duplicatePhone(existing);
  // Do not treat customer `phone` as the address contact on create
  // (name + phone only must create a customer without an address).
  const withAddress = addressProvided({ ...input, phone: "" });
  const fields = withAddress
    ? readAddressInput(input, { labelFallback: "Home", allowPhoneField: false })
    : null;

  const customerId = newId("cust");
  const now = nowIso();
  const db = getDb();
  const tx = db.transaction(() => {
    const raced = phoneOwner(shopId, phoneKey);
    if (raced) duplicatePhone(raced);
    const customerNo = nextCustomerNo(db, shopId);
    db.prepare(
      `INSERT INTO shop_customers (
        customer_id, shop_id, name, phone, phone_key,
        building_number, road_number, block_number, address_note,
        created_at, updated_at, customer_no
      ) VALUES (?, ?, ?, ?, ?, '', '', '', '', ?, ?, ?)`
    ).run(customerId, shopId, name, phone, phoneKey, now, now, customerNo);
    if (fields) {
      insertAddress(shopId, customerId, fields, { isDefault: true });
      mirrorDefaultAddress(shopId, customerId);
    }
  });
  try {
    tx();
  } catch (err) {
    if (err?.status) throw err;
    if (/UNIQUE/i.test(String(err?.message || ""))) {
      const raced = phoneOwner(shopId, phoneKey);
      if (raced) duplicatePhone(raced);
    }
    throw err;
  }
  return getCustomer(shopId, customerId);
}

export function updateCustomerProfile(shopId, customerId, input = {}) {
  const row = customerRow(shopId, customerId);
  if (!row) fail(404, "Customer not found.");
  const name = clipText(input.name, 80, "Customer name");
  if (!name) fail(400, "Enter a customer name.");
  const { phone, phoneKey } = parsePhone(input.phone);
  const existing = phoneOwner(shopId, phoneKey, row.customer_id);
  if (existing) duplicatePhone(existing);
  try {
    getDb()
      .prepare(
        `UPDATE shop_customers
         SET name = ?, phone = ?, phone_key = ?, updated_at = ?
         WHERE shop_id = ? AND customer_id = ?`
      )
      .run(name, phone, phoneKey, nowIso(), shopId, row.customer_id);
  } catch (err) {
    if (/UNIQUE/i.test(String(err?.message || ""))) {
      const raced = phoneOwner(shopId, phoneKey, row.customer_id);
      if (raced) duplicatePhone(raced);
    }
    throw err;
  }
  return getCustomer(shopId, row.customer_id);
}

export function addCustomerAddress(shopId, customerId, input = {}) {
  const row = customerRow(shopId, customerId);
  if (!row) fail(404, "Customer not found.");
  const fields = readAddressInput(input, { labelFallback: nextLabel(shopId, row.customer_id) });
  const makeDefault = input.isDefault === true || listAddressRows(shopId, row.customer_id).length === 0;
  const db = getDb();
  db.transaction(() => {
    insertAddress(shopId, row.customer_id, fields, { isDefault: makeDefault });
    mirrorDefaultAddress(shopId, row.customer_id);
  })();
  return getCustomer(shopId, row.customer_id);
}

export function updateCustomerAddressById(shopId, customerId, addressId, input = {}) {
  const row = customerRow(shopId, customerId);
  if (!row) fail(404, "Customer not found.");
  const current = getCustomerAddress(shopId, row.customer_id, addressId);
  if (!current) fail(404, "Address not found.");
  const fields = readAddressInput(input, { labelFallback: current.label || "Home" });
  const makeDefault = input.isDefault === true || current.isDefault;
  const db = getDb();
  db.transaction(() => {
    if (makeDefault) clearDefault(shopId, row.customer_id);
    db.prepare(
      `UPDATE shop_customer_addresses SET
        label = ?,
        building_number = ?,
        road_number = ?,
        flat_number = ?,
        block_number = ?,
        address_note = ?,
        phone = ?,
        is_default = ?,
        updated_at = ?
       WHERE shop_id = ? AND customer_id = ? AND address_id = ?`
    ).run(
      fields.label,
      fields.buildingNumber,
      fields.roadNumber,
      fields.flatNumber,
      fields.blockNumber,
      fields.addressNote,
      fields.phone,
      makeDefault ? 1 : 0,
      nowIso(),
      shopId,
      row.customer_id,
      current.addressId
    );
    mirrorDefaultAddress(shopId, row.customer_id);
  })();
  return getCustomer(shopId, row.customer_id);
}

/**
 * Updates the customer's default saved address. Does not change the phone
 * or any block-rate master, and does not rewrite other addresses.
 */
/**
 * Remove a saved address (kept in the database as inactive: past orders keep
 * their own copy). If it was the default, the next saved address becomes default.
 */
export function removeCustomerAddress(shopId, customerId, addressId) {
  const row = customerRow(shopId, customerId);
  if (!row) fail(404, "Customer not found.");
  const current = getCustomerAddress(shopId, row.customer_id, addressId);
  if (!current) fail(404, "Address not found.");
  const db = getDb();
  db.transaction(() => {
    const ts = nowIso();
    db.prepare(
      `UPDATE shop_customer_addresses SET is_active = 0, is_default = 0, updated_at = ?
       WHERE shop_id = ? AND customer_id = ? AND address_id = ?`
    ).run(ts, shopId, row.customer_id, current.addressId);
    const next = db.prepare(
      `SELECT address_id FROM shop_customer_addresses
       WHERE shop_id = ? AND customer_id = ? AND is_active = 1
       ORDER BY is_default DESC, created_at, address_id LIMIT 1`
    ).get(shopId, row.customer_id);
    if (next) {
      if (current.isDefault) {
        db.prepare(
          `UPDATE shop_customer_addresses SET is_default = 1, updated_at = ?
           WHERE shop_id = ? AND customer_id = ? AND address_id = ?`
        ).run(ts, shopId, row.customer_id, next.address_id);
      }
      mirrorDefaultAddress(shopId, row.customer_id);
    } else {
      // No saved address left: clear the copy kept on the customer row.
      db.prepare(
        `UPDATE shop_customers SET building_number = '', road_number = '', flat_number = '',
           block_number = '', address_note = '', updated_at = ?
         WHERE shop_id = ? AND customer_id = ?`
      ).run(ts, shopId, row.customer_id);
    }
  })();
  return getCustomer(shopId, row.customer_id);
}

export function updateCustomerAddress(shopId, customerId, input = {}) {
  const customer = getCustomer(shopId, customerId);
  if (!customer) fail(404, "Customer not found.");
  const target =
    (input.addressId &&
      customer.addresses.find((item) => item.addressId === String(input.addressId))) ||
    customer.addresses.find((item) => item.isDefault) ||
    customer.addresses[0];
  if (!target) return addCustomerAddress(shopId, customer.customerId, { ...input, isDefault: true });
  return updateCustomerAddressById(shopId, customer.customerId, target.addressId, {
    ...input,
    label: input.label || target.label,
    isDefault: target.isDefault || input.isDefault === true,
  });
}

export function listCustomers(shopId, { q = "", limit = 100, offset = 0 } = {}) {
  const query = String(q ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  const take = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const skip = Math.max(Number(offset) || 0, 0);
  const db = getDb();
  let rows;
  let total;
  if (query) {
    const codeNo = parseCustomerCode(query) ?? -1;
    // Phone-digit matching only when the search is a number ("s jalal 22" is a name).
    const hasLetters = /[a-z\u0600-\u06ff]/i.test(query);
    const digits = hasLetters ? "" : query.replace(/\D/g, "");
    const key = digits.startsWith("00") ? digits.slice(2) : digits;
    total = db
      .prepare(
        `SELECT COUNT(*) AS n FROM shop_customers
         WHERE shop_id = ?
           AND (
             name LIKE ? ESCAPE '\\'
             OR phone LIKE ? ESCAPE '\\'
             OR (? != '' AND phone_key LIKE ? ESCAPE '\\')
             OR customer_no = ?
           )`
      )
      .get(shopId, likeContains(query), likeContains(query), key, key ? likeContains(key) : "", codeNo).n;
    rows = db
      .prepare(
        `SELECT * FROM shop_customers
         WHERE shop_id = ?
           AND (
             name LIKE ? ESCAPE '\\'
             OR phone LIKE ? ESCAPE '\\'
             OR (? != '' AND phone_key LIKE ? ESCAPE '\\')
             OR customer_no = ?
           )
         ORDER BY CASE WHEN lower(name) = lower(?) THEN 0 WHEN customer_no = ? THEN 0
                       WHEN lower(name) LIKE lower(?) ESCAPE '\\' THEN 1 ELSE 2 END,
                  name COLLATE NOCASE, customer_id
         LIMIT ? OFFSET ?`
      )
      .all(
        shopId,
        likeContains(query),
        likeContains(query),
        key,
        key ? likeContains(key) : "",
        codeNo,
        query,
        codeNo,
        likeContains(query).replace(/^%/, ""),
        take,
        skip
      );
  } else {
    total = db.prepare(`SELECT COUNT(*) AS n FROM shop_customers WHERE shop_id = ?`).get(shopId).n;
    rows = db
      .prepare(
        `SELECT * FROM shop_customers
         WHERE shop_id = ?
         ORDER BY name COLLATE NOCASE, customer_id
         LIMIT ? OFFSET ?`
      )
      .all(shopId, take, skip);
  }
  const grouped = addressesByCustomer(
    shopId,
    rows.map((row) => row.customer_id)
  );
  return {
    customers: rows.map((row) => mapCustomer(row, grouped.get(row.customer_id) || [])),
    total: Number(total) || 0,
    limit: take,
    offset: skip,
  };
}

function csvEscape(value) {
  const text = String(value ?? "");
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function exportCustomersCsv(shopId) {
  const { customers } = listCustomers(shopId, { limit: 5000, offset: 0 });
  const header = [
    "customerNo",
    "name",
    "phone",
    "label",
    "buildingNumber",
    "roadNumber",
    "flatNumber",
    "blockNumber",
    "addressNote",
    "addressPhone",
    "isDefault",
  ];
  const lines = [header.join(",")];
  for (const customer of customers) {
    const addresses = customer.addresses?.length
      ? customer.addresses
      : [
          {
            label: "Home",
            buildingNumber: customer.buildingNumber,
            roadNumber: customer.roadNumber,
            flatNumber: customer.flatNumber,
            blockNumber: customer.blockNumber,
            addressNote: customer.addressNote,
            phone: customer.addressPhone || "",
            isDefault: true,
          },
        ];
    for (const addr of addresses) {
      lines.push(
        [
          customer.customerCode || "",
          customer.name,
          customer.phone,
          addr.label || "",
          addr.buildingNumber || "",
          addr.roadNumber || "",
          addr.flatNumber || "",
          addr.blockNumber || "",
          addr.addressNote || "",
          addr.phone || "",
          addr.isDefault ? "1" : "0",
        ]
          .map(csvEscape)
          .join(",")
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const src = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ",") {
      row.push(field);
      field = "";
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field);
      if (row.some((cell) => String(cell).trim())) rows.push(row);
      row = [];
      field = "";
      continue;
    }
    field += ch;
  }
  if (field.length || row.length) {
    row.push(field);
    if (row.some((cell) => String(cell).trim())) rows.push(row);
  }
  return rows;
}

/**
 * Import customers from CSV text. Matches existing customers by phone.
 * Creates new customers or adds addresses on match.
 */
export function importCustomersCsv(shopId, csvText) {
  const table = parseCsv(csvText);
  if (table.length < 2) fail(400, "CSV needs a header row and at least one customer.");
  const header = table[0].map((cell) => String(cell || "").trim());
  const indexOf = (names) => {
    for (const name of names) {
      const idx = header.findIndex((h) => h.toLowerCase() === name.toLowerCase());
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const col = {
    customerNo: indexOf(["customerNo", "customer_no", "customerCode", "customer_code"]),
    name: indexOf(["name", "customerName", "customer_name"]),
    phone: indexOf(["phone", "customerPhone", "contact", "contactNumber"]),
    label: indexOf(["label", "addressLabel", "address_label"]),
    buildingNumber: indexOf(["buildingNumber", "building", "building_number"]),
    roadNumber: indexOf(["roadNumber", "road", "road_number"]),
    flatNumber: indexOf(["flatNumber", "flat", "flat_number", "apartment"]),
    blockNumber: indexOf(["blockNumber", "block", "block_number"]),
    addressNote: indexOf(["addressNote", "note", "address", "address_note", "landmark"]),
    addressPhone: indexOf(["addressPhone", "address_phone", "addressContact", "phone2"]),
    isDefault: indexOf(["isDefault", "default", "is_default"]),
  };
  if (col.name < 0 || col.phone < 0) {
    fail(400, "CSV must include name and phone columns.");
  }
  const cell = (row, idx) => (idx < 0 ? "" : String(row[idx] ?? "").trim());
  let created = 0;
  let updated = 0;
  let addressesAdded = 0;
  const errors = [];
  for (let i = 1; i < table.length; i += 1) {
    const row = table[i];
    const line = i + 1;
    try {
      const name = cell(row, col.name);
      const phone = cell(row, col.phone);
      const addressFields = {
        label: cell(row, col.label),
        buildingNumber: cell(row, col.buildingNumber),
        roadNumber: cell(row, col.roadNumber),
        flatNumber: cell(row, col.flatNumber),
        blockNumber: cell(row, col.blockNumber),
        addressNote: cell(row, col.addressNote),
        addressPhone: cell(row, col.addressPhone),
        isDefault: ["1", "true", "yes", "y"].includes(cell(row, col.isDefault).toLowerCase()),
      };
      const { phoneKey } = parsePhone(phone);
      // Customer number first (it never changes), then the phone number.
      const no = parseCustomerCode(cell(row, col.customerNo));
      const byNo = no
        ? getDb()
            .prepare(`SELECT * FROM shop_customers WHERE shop_id = ? AND customer_no = ?`)
            .get(shopId, no)
        : null;
      const existing = byNo || phoneOwner(shopId, phoneKey);
      if (!existing) {
        createCustomer(shopId, {
          name,
          phone,
          ...addressFields,
          isDefault: true,
        });
        created += 1;
      } else {
        updateCustomerProfile(shopId, existing.customer_id, { name, phone });
        updated += 1;
        if (addressProvided(addressFields)) {
          addCustomerAddress(shopId, existing.customer_id, addressFields);
          addressesAdded += 1;
        }
      }
    } catch (err) {
      errors.push({ line, error: err.message || "Could not import row." });
      if (errors.length >= 25) break;
    }
  }
  return { created, updated, addressesAdded, errors, totalRows: table.length - 1 };
}
