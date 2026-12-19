import { formatMoney, numMoney } from "./money.js";
import { INVENTORY_CATEGORIES } from "./inventoryBulk.js";
import { normalizeSubCategory } from "./inventorySubCategory.js";

/**
 * Simple inventory sheet: add and edit items with the minimum.
 *   Code, Name, Unit, Cost, Price, Opening stock   (+ optional columns)
 * - Matched by Code: an existing code updates that item, a new code creates one.
 * - A blank cell keeps what is there (only filled cells change).
 * - Opening stock is used for new items only (stock of existing items: Stock Update).
 * - Paste from Excel (tab separated) or a CSV / text file; column order does not matter;
 *   unknown columns (Item ID, Current Stock, …) are ignored.
 */

export const SIMPLE_HEADERS = ["Code", "Name", "Unit", "Cost", "Price", "Opening stock"];

// Sheet column → field. Old full-export headers are understood too.
const FIELDS = {
  code: "code", itemcode: "code", sku: "code",
  name: "name", itemname: "name", item: "name",
  unit: "unit", baseunit: "unit", usageunit: "unit", stockunit: "unit",
  cost: "cost", costprice: "cost",
  price: "price", sellingprice: "price", sellprice: "price", saleprice: "price",
  openingstock: "openingStock", openingqty: "openingStock", opening: "openingStock",
  subcategory: "subCategory", subcat: "subCategory",
  category: "category",
  minstock: "minStock", reorderlevel: "minStock",
  purchaseunit: "purchaseUnit", packunit: "purchaseUnit",
  packqty: "subQty", subqty: "subQty", packsize: "subQty", unitsperpurchase: "subQty",
  active: "active", isactive: "active",
  directsale: "directSale",
  barcode: "barcode",
  attentionlowqty: "attentionLowQty", lowqty: "attentionLowQty",
  attentionurgentqty: "attentionUrgentQty", urgentqty: "attentionUrgentQty",
  attentionveryurgentqty: "attentionVeryUrgentQty", veryurgentqty: "attentionVeryUrgentQty",
  unitspercarton: "unitsPerCarton",
  wholesaleprice: "wholesalePrice",
  recipenotes: "recipeNotes", recipe: "recipeNotes",
};

// Which Firestore field each sheet field writes, and what kind of value it is.
export const FIELD_INFO = {
  name: { key: "itemName", label: "Name", kind: "text" },
  unit: { key: "baseUnit", label: "Unit", kind: "text" },
  cost: { key: "cost", label: "Cost", kind: "money" },
  price: { key: "sellingPrice", label: "Price", kind: "money" },
  subCategory: { key: "subCategory", label: "Sub category", kind: "text" },
  category: { key: "category", label: "Category", kind: "category" },
  minStock: { key: "minStock", label: "Min stock", kind: "qty" },
  purchaseUnit: { key: "purchaseUnit", label: "Purchase unit", kind: "text" },
  subQty: { key: "subQty", label: "Pack qty", kind: "qty" },
  active: { key: "isActive", label: "Active", kind: "bool" },
  directSale: { key: "directSale", label: "Direct sale", kind: "bool" },
  barcode: { key: "barcode", label: "Barcode", kind: "text" },
  attentionLowQty: { key: "attentionLowQty", label: "Low qty", kind: "qty" },
  attentionUrgentQty: { key: "attentionUrgentQty", label: "Urgent qty", kind: "qty" },
  attentionVeryUrgentQty: { key: "attentionVeryUrgentQty", label: "Very urgent qty", kind: "qty" },
  unitsPerCarton: { key: "unitsPerCarton", label: "Units per carton", kind: "qtyMin1" },
  wholesalePrice: { key: "wholesalePrice", label: "Wholesale price", kind: "money" },
  recipeNotes: { key: "recipeNotes", label: "Recipe notes", kind: "text" },
};

const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const headerKey = (v) => clean(v).toLowerCase().replace(/[\s_\-./()]+/g, "");

function splitLine(line, sep) {
  if (sep === "\t") return line.split("\t");
  const cells = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (q) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i += 1; } else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { cells.push(cur); cur = ""; } else cur += ch;
  }
  cells.push(cur);
  return cells;
}

function number(raw) {
  const t = clean(raw).replace(/,/g, "").replace(/[^\d.-]/g, "");
  if (t === "" || t === "-" || t === ".") return NaN;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

function bool(raw) {
  const k = clean(raw).toLowerCase();
  if (["1", "true", "yes", "y", "on", "active"].includes(k)) return true;
  if (["0", "false", "no", "n", "off", "inactive"].includes(k)) return false;
  return null;
}

/** Read pasted Excel cells or a CSV / text file. Returns { rows, errors, columns }. */
export function parseSimpleSheet(text) {
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => clean(l));
  if (!lines.length) return { rows: [], errors: ["Nothing to read. Paste the rows with the header row, or choose a file."], columns: [] };
  const first = lines[0];
  const sep = first.includes("\t") ? "\t" : (first.split(";").length > first.split(",").length ? ";" : ",");
  const head = splitLine(first, sep).map(headerKey);
  const index = {};
  head.forEach((h, i) => {
    const f = FIELDS[h];
    if (f && index[f] == null) index[f] = i;
  });
  if (index.code == null || index.name == null) {
    return { rows: [], errors: ["The first row must be the header with at least Code and Name (for example: Code, Name, Unit, Cost, Price, Opening stock)."], columns: [] };
  }
  const columns = Object.keys(index);
  const rows = [];
  const errors = [];
  const seen = new Map();
  for (let i = 1; i < lines.length; i += 1) {
    const line = i + 1;
    const cells = splitLine(lines[i], sep);
    const get = (f) => (index[f] == null ? "" : clean(cells[index[f]]));
    const code = get("code");
    const name = get("name");
    if (!code && !name && cells.every((c) => !clean(c))) continue;
    if (!code) { errors.push(`Line ${line}: Code is missing.`); continue; }
    const key = code.toLowerCase();
    if (seen.has(key)) { errors.push(`Line ${line}: Code ${code} is already on line ${seen.get(key)}.`); continue; }
    const row = { line, code, name, values: {} };
    let bad = "";
    for (const f of Object.keys(FIELD_INFO)) {
      if (f === "name" || index[f] == null) continue;
      const raw = get(f);
      if (raw === "") continue; // blank = keep
      const info = FIELD_INFO[f];
      if (info.kind === "money" || info.kind === "qty" || info.kind === "qtyMin1") {
        const n = number(raw);
        if (!Number.isFinite(n) || n < 0 || (info.kind === "qtyMin1" && n < 1)) { bad = `${info.label} "${raw}" is not a valid number`; break; }
        row.values[f] = n;
      } else if (info.kind === "bool") {
        const b = bool(raw);
        if (b == null) { bad = `${info.label} must be yes or no`; break; }
        row.values[f] = b;
      } else if (info.kind === "category") {
        const c = INVENTORY_CATEGORIES.find((x) => x.toLowerCase() === raw.toLowerCase() || `${x.toLowerCase()}s` === raw.toLowerCase()
          || x.toLowerCase() === `${raw.toLowerCase()}s`);
        if (!c) { bad = `Category must be ${INVENTORY_CATEGORIES.join(", ")}`; break; }
        row.values[f] = c;
      } else {
        row.values[f] = f === "subCategory" ? normalizeSubCategory(raw) : raw.slice(0, f === "purchaseUnit" || f === "unit" ? 40 : 200);
      }
    }
    if (!bad && index.openingStock != null && get("openingStock") !== "") {
      const n = number(get("openingStock"));
      if (!Number.isFinite(n) || n < 0) bad = `Opening stock "${get("openingStock")}" is not a valid number`;
      else row.openingStock = n;
    }
    if (bad) { errors.push(`Line ${line}: ${bad}.`); continue; }
    seen.set(key, line);
    rows.push(row);
  }
  if (!rows.length && !errors.length) errors.push("No item rows under the header.");
  return { rows, errors, columns };
}

/**
 * Compare the sheet with the shop's items (a fresh list). Returns
 * { plan: [{ line, kind: "new"|"update"|"same", code, name, item?, patch, changes, openingStock, stockNote }], errors }.
 */
export function planSimpleImport(rows, items) {
  const byCode = new Map();
  for (const item of items) {
    const k = String(item.itemCode || "").trim().toLowerCase();
    if (!k) continue;
    if (!byCode.has(k)) byCode.set(k, []);
    byCode.get(k).push(item);
  }
  const plan = [];
  const errors = [];
  for (const row of rows) {
    const found = byCode.get(row.code.toLowerCase()) || [];
    if (found.length > 1) {
      errors.push(`Line ${row.line}: Code ${row.code} is used by ${found.length} items in this shop (${found.map((x) => x.itemName).join(", ")}). Give one of them another code first.`);
      continue;
    }
    if (!found.length) {
      if (!row.name) { errors.push(`Line ${row.line}: Name is missing for the new item ${row.code}.`); continue; }
      const patch = {};
      for (const [f, v] of Object.entries(row.values)) patch[FIELD_INFO[f].key] = v;
      plan.push({ line: row.line, kind: "new", code: row.code, name: row.name, patch, changes: [], openingStock: row.openingStock || 0 });
      continue;
    }
    const item = found[0];
    const patch = {};
    const changes = [];
    const fields = { ...(row.name ? { name: row.name } : {}), ...row.values };
    for (const [f, v] of Object.entries(fields)) {
      const info = FIELD_INFO[f];
      const cur = item[info.key];
      const same = info.kind === "money" || info.kind === "qty" || info.kind === "qtyMin1"
        ? Math.abs(numMoney(cur) - v) < 0.0000001
        : info.kind === "bool" ? (info.key === "isActive" ? cur !== false : Boolean(cur)) === v
          : String(cur ?? "") === String(v);
      if (same) continue;
      patch[info.key] = v;
      changes.push({ label: info.label, from: cur, to: v, kind: info.kind });
    }
    // Existing items: opening stock is not applied (use Stock Update).
    const stockNote = row.openingStock != null && Math.abs(numMoney(item.currentStock) - row.openingStock) > 0.0000001
      ? "Opening stock is only for new items — use Stock Update to change stock." : "";
    plan.push({ line: row.line, kind: changes.length ? "update" : "same", code: row.code, name: row.name || item.itemName, item, patch, changes, openingStock: 0, stockNote });
  }
  return { plan, errors };
}

/**
 * "Make items not in this file inactive": active items of the shop whose code is not in the sheet
 * (items without a code too). They are only made inactive — history, stock and links stay.
 */
export function itemsNotInSheet(rows, items) {
  const codes = new Set(rows.map((r) => String(r.code || "").trim().toLowerCase()).filter(Boolean));
  return items.filter((item) => item.isActive !== false && !codes.has(String(item.itemCode || "").trim().toLowerCase()));
}

const csvCell = (v) => {
  const t = String(v ?? "");
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

/** Short sheet for editing: Code, Name, Unit, Cost, Price, Stock (reference only). */
export function exportSimpleCsv({ items = [], shopName = "" } = {}) {
  const lines = [["Code", "Name", "Unit", "Cost", "Price", "Stock (not imported)"].join(",")];
  const sorted = [...items].sort((a, b) => String(a.itemName || "").localeCompare(String(b.itemName || "")));
  for (const item of sorted) {
    lines.push([item.itemCode || "", item.itemName || "", item.baseUnit || "pcs", formatMoney(item.cost), formatMoney(item.sellingPrice),
      formatMoney(item.currentStock ?? 0)].map(csvCell).join(","));
  }
  const blob = new Blob([`\uFEFF${lines.join("\n")}\n`], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const name = String(shopName || "inventory").replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "_").toLowerCase() || "inventory";
  a.download = `${name}_items_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Template text (also shown in the paste box). */
export const SIMPLE_EXAMPLE = "Code\tName\tUnit\tCost\tPrice\tOpening stock\nKF16\tbeef burger saudi\tpcs\t0.450\t\t\nKF20\tchicken wings\tkg\t1.800\t\t10";
