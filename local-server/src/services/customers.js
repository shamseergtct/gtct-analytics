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

function mapCustomer(row, addresses = []) {
  if (!row) return null;
  const active = addresses.filter((item) => item.isActive);
  const preferred = active.find((item) => item.isDefault) || active[0] || null;
  return {
    customerId: row.customer_id,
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

export function searchCustomers(shopId, query) {
  const q = String(query ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  if (!q) return [];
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
         )
       ORDER BY name COLLATE NOCASE
       LIMIT 15`
    )
    .all(shopId, likeContains(q), likeContains(q), key, key ? likeContains(key) : "");
  const grouped = addressesByCustomer(
    shopId,
    rows.map((row) => row.customer_id)
  );
  return rows.map((row) => mapCustomer(row, grouped.get(row.customer_id) || []));
}

function normalizePhoneKey(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  return digits.startsWith("00") ? digits.slice(2) : digits;
}

/**
 * Exact/suffix phone match for caller ID screen-pop.
 * Tries full key, then last 8 digits (common local mobile length).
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
  const candidates = [];
  if (key.length > 8) candidates.push(key.slice(-8));
  // Incoming local number may be shorter than a stored international key.
  const rows = db
    .prepare(
      `SELECT * FROM shop_customers
       WHERE shop_id = ?
         AND (
           phone_key = ?
           OR (? != '' AND phone_key LIKE ?)
           OR (? != '' AND ? LIKE '%' || phone_key)
         )
       ORDER BY length(phone_key) DESC
       LIMIT 5`
    )
    .all(
      shopId,
      key,
      candidates[0] || "",
      candidates[0] ? `%${candidates[0]}` : "",
      key,
      key
    );
  if (!rows.length) return null;
  // Prefer unique strong matches only when ambiguous.
  const strong = rows.filter(
    (row) =>
      row.phone_key === key ||
      row.phone_key.endsWith(key) ||
      key.endsWith(row.phone_key)
  );
  const row = (strong.length === 1 ? strong[0] : rows.length === 1 ? rows[0] : null);
  if (!row) return null;
  return mapCustomer(row, listAddressRows(shopId, row.customer_id));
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
  const blockNumber = normalizeBlockNumber(input.blockNumber);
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
  const withAddress = addressProvided(input);
  // Do not treat customer `phone` as the address contact on create.
  const fields = withAddress
    ? readAddressInput(input, { labelFallback: "Home", allowPhoneField: false })
    : null;

  const customerId = newId("cust");
  const now = nowIso();
  const db = getDb();
  const tx = db.transaction(() => {
    const raced = phoneOwner(shopId, phoneKey);
    if (raced) duplicatePhone(raced);
    db.prepare(
      `INSERT INTO shop_customers (
        customer_id, shop_id, name, phone, phone_key,
        building_number, road_number, block_number, address_note,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, '', '', '', '', ?, ?)`
    ).run(customerId, shopId, name, phone, phoneKey, now, now);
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
    const digits = query.replace(/\D/g, "");
    const key = digits.startsWith("00") ? digits.slice(2) : digits;
    total = db
      .prepare(
        `SELECT COUNT(*) AS n FROM shop_customers
         WHERE shop_id = ?
           AND (
             name LIKE ? ESCAPE '\\'
             OR phone LIKE ? ESCAPE '\\'
             OR (? != '' AND phone_key LIKE ? ESCAPE '\\')
           )`
      )
      .get(shopId, likeContains(query), likeContains(query), key, key ? likeContains(key) : "").n;
    rows = db
      .prepare(
        `SELECT * FROM shop_customers
         WHERE shop_id = ?
           AND (
             name LIKE ? ESCAPE '\\'
             OR phone LIKE ? ESCAPE '\\'
             OR (? != '' AND phone_key LIKE ? ESCAPE '\\')
           )
         ORDER BY name COLLATE NOCASE, customer_id
         LIMIT ? OFFSET ?`
      )
      .all(
        shopId,
        likeContains(query),
        likeContains(query),
        key,
        key ? likeContains(key) : "",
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
      const existing = phoneOwner(shopId, phoneKey);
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
