/**
 * QR menu (office): load and save menu_settings/{clientId}, copy to public_menus/{slug},
 * photos (made small in the browser) and the names list for Excel.
 */
import { deleteDoc, doc, getDoc, serverTimestamp, writeBatch } from "firebase/firestore";
import { deleteObject, getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { db, storage } from "../firebase";
import { DEFAULT_COLOR, INFO_MAX, LAYOUTS, MAX_POPULAR, ORDER_TYPES, englishLangName, isDarkColor, sizeKey } from "../menu/menuShared.js";

export const MENU_HOST = "gtctdaily.com";
export function menuUrl(slug) {
  return `https://${MENU_HOST}/m/${slug}`;
}

/** Languages offered in "Add a language" (any other code can be typed). */
export const LANG_CHOICES = [
  "ar", "ml", "hi", "ur", "ta", "te", "kn", "bn", "ne", "si", "fil", "id", "ms", "fa", "tr", "ru", "fr", "de",
  "es", "it", "pt", "zh", "ja", "ko", "th", "vi", "sw", "am", "so", "ps", "pa", "gu", "mr", "uk", "pl",
].map((code) => ({ code, label: englishLangName(code) })).sort((a, b) => a.label.localeCompare(b.label));

export function cleanSlug(raw) {
  return String(raw || "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 30);
}

export function emptySettings(clientId) {
  return { clientId, slug: "", enabled: false, langs: [], hiddenCats: [], names: {}, info: {}, photos: {}, look: {} };
}

/** Look settings: layout, colour, logo/cover, order, popular, shop title and contacts, WhatsApp orders. */
export function cleanLook(raw, langs) {
  const l = raw && typeof raw === "object" ? raw : {};
  const str = (v, n) => String(v == null ? "" : v).trim().slice(0, n);
  const url = (v) => (/^https:\/\//i.test(String(v || "")) ? str(v, 600) : "");
  const perLang = (obj) => {
    const out = {};
    for (const k of ["en", ...(langs || [])]) { const t = str(obj?.[k], 80); if (t) out[k] = t; }
    return out;
  };
  const shop = l.shop || {};
  const order = l.order || {};
  return {
    layout: LAYOUTS.includes(l.layout) ? l.layout : "list",
    color: isDarkColor(l.color) ? String(l.color).toLowerCase() : DEFAULT_COLOR,
    logo: url(l.logo),
    cover: url(l.cover),
    catOrder: (Array.isArray(l.catOrder) ? l.catOrder : []).map((x) => str(x, 80)).filter(Boolean).slice(0, 200),
    popular: [...new Set((Array.isArray(l.popular) ? l.popular : []).map((x) => str(x, 80)).filter(Boolean))].slice(0, MAX_POPULAR),
    shop: {
      name: perLang(shop.name),
      tagline: perLang(shop.tagline),
      phone: str(shop.phone, 30),
      whatsapp: str(shop.whatsapp, 30),
      map: url(shop.map),
      instagram: str(shop.instagram, 80),
      hours: str(shop.hours, 120),
      address: str(shop.address, 160),
    },
    order: {
      on: Boolean(order.on),
      types: (Array.isArray(order.types) ? order.types : ["pickup"]).filter((t) => ORDER_TYPES.includes(t)),
      itemNote: order.itemNote !== false,
    },
  };
}

export async function loadQrMenu(clientId) {
  const [s, m] = await Promise.all([
    getDoc(doc(db, "menu_settings", clientId)),
    getDoc(doc(db, "pos_menus", clientId)),
  ]);
  const settings = { ...emptySettings(clientId), ...(s.exists() ? s.data() : {}) };
  const pos = m.exists() ? m.data() : null;
  return { settings, posMenu: pos?.menu || null, posMenuAt: pos?.receivedAt || 0 };
}

/** Drop empty texts so the documents stay small. */
export function compactSettings(settings) {
  const names = {};
  for (const lang of settings.langs || []) {
    const n = settings.names?.[lang] || {};
    const part = {};
    for (const key of ["items", "cats", "subs", "sizes"]) {
      const out = {};
      for (const [id, text] of Object.entries(n[key] || {})) {
        const t = String(text || "").trim().slice(0, 120);
        if (t) out[id] = t;
      }
      if (Object.keys(out).length) part[key] = out;
    }
    if (Object.keys(part).length) names[lang] = part;
  }
  const info = {};
  for (const lang of ["en", ...(settings.langs || [])]) {
    const out = {};
    for (const [id, text] of Object.entries(settings.info?.[lang] || {})) {
      const t = String(text || "").trim().slice(0, INFO_MAX);
      if (t) out[id] = t;
    }
    if (Object.keys(out).length) info[lang] = out;
  }
  const photos = {};
  for (const [id, url] of Object.entries(settings.photos || {})) if (url) photos[id] = url;
  return {
    clientId: settings.clientId,
    slug: settings.slug || "",
    enabled: Boolean(settings.enabled),
    langs: [...new Set(settings.langs || [])],
    hiddenCats: [...new Set(settings.hiddenCats || [])],
    names, info, photos,
    look: cleanLook(settings.look, settings.langs),
  };
}

/**
 * Save settings and the public copy. A new or changed link creates public_menus/{slug}
 * (refused by the rules if another shop already uses it) and removes the old one.
 */
export async function saveQrMenu({ settings, previousSlug, posMenu, shopName, currency, userUid }) {
  const clean = compactSettings(settings);
  const slug = clean.slug;
  if (slug && slug.length < 2) throw new Error("The menu link needs at least 2 letters or numbers.");
  if (slug && slug !== previousSlug) {
    let taken = true;
    try { taken = (await getDoc(doc(db, "public_menus", slug))).exists(); } catch { taken = true; }
    if (taken) throw new Error(`The link ${MENU_HOST}/m/${slug} is already used. Try another.`);
  }
  const batch = writeBatch(db);
  batch.set(doc(db, "menu_settings", clean.clientId), { ...clean, updatedAt: serverTimestamp(), updatedBy: userUid || "" });
  if (slug) {
    const fields = ["clientId", "enabled", "shopName", "currency", "langs", "hiddenCats", "names", "info", "photos", "look", "settingsAt"];
    if (posMenu) fields.push("menu");
    batch.set(doc(db, "public_menus", slug), {
      clientId: clean.clientId,
      enabled: clean.enabled,
      shopName: String(shopName || "").slice(0, 80),
      currency: String(currency || "").slice(0, 8),
      langs: clean.langs,
      hiddenCats: clean.hiddenCats,
      names: clean.names,
      info: clean.info,
      photos: clean.photos,
      look: clean.look,
      ...(posMenu ? { menu: posMenu } : {}),
      settingsAt: Date.now(),
    }, { mergeFields: fields });
  }
  await batch.commit();
  if (previousSlug && previousSlug !== slug) {
    await deleteDoc(doc(db, "public_menus", previousSlug)).catch(() => {});
  }
  return clean;
}

/* ------------------------------- photos ---------------------------------- */

/** Make a photo small (longest side 640 px, WebP or JPEG about 40 KB) before upload. */
export async function shrinkPhoto(file, maxSide = 640) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("This file is not a photo the browser can open."));
      el.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").drawImage(img, 0, 0, w, h);
    const toBlob = (type, q) => new Promise((resolve) => canvas.toBlob(resolve, type, q));
    let blob = await toBlob("image/webp", 0.72);
    if (!blob || blob.type !== "image/webp") blob = await toBlob("image/jpeg", 0.75);
    if (!blob) throw new Error("Could not prepare the photo.");
    if (blob.size > 380 * 1024) blob = (await toBlob("image/jpeg", 0.55)) || blob;
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function uploadMenuPhoto(clientId, itemId, file, maxSide = 640) {
  const blob = await shrinkPhoto(file, maxSide);
  const ext = blob.type === "image/webp" ? "webp" : "jpg";
  const safeId = String(itemId).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60);
  const r = ref(storage, `menu_photos/${clientId}/${safeId}_${Date.now()}.${ext}`);
  await uploadBytes(r, blob, { contentType: blob.type, cacheControl: "public, max-age=31536000, immutable" });
  return getDownloadURL(r);
}

/** Remove an old photo file (best effort: the menu no longer points to it anyway). */
export async function removeMenuPhoto(url) {
  if (!url) return;
  try { await deleteObject(ref(storage, url)); } catch { /* already gone */ }
}

/* --------------------------- names list (Excel) --------------------------- */

function csvCell(v) {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Distinct size names of the menu, in menu order. */
export function sizeNames(posMenu) {
  const seen = new Map();
  for (const it of posMenu?.items || []) for (const s of it.s || []) {
    const k = sizeKey(s.n);
    if (k && !seen.has(k)) seen.set(k, s.n);
  }
  return [...seen.entries()].map(([key, label]) => ({ key, label }));
}

/** CSV with a BOM so Excel shows Arabic and other scripts correctly. */
export function namesCsv(settings, posMenu) {
  const langs = settings.langs || [];
  const head = ["Type", "ID", "Code", "English (from the POS)", ...langs.map((l) => `Name ${l} (${englishLangName(l)})`),
    "Info en", ...langs.map((l) => `Info ${l}`)];
  const rows = [head];
  for (const c of posMenu?.cats || []) {
    rows.push(["category", c.id, "", c.n, ...langs.map((l) => settings.names?.[l]?.cats?.[c.id] || ""), "", ...langs.map(() => "")]);
  }
  for (const c of posMenu?.cats || []) for (const sub of c.s || []) {
    rows.push(["sub", sub.id, "", `${c.n} › ${sub.n}`, ...langs.map((l) => settings.names?.[l]?.subs?.[sub.id] || ""), "", ...langs.map(() => "")]);
  }
  for (const s of sizeNames(posMenu)) {
    rows.push(["size", s.key, "", s.label, ...langs.map((l) => settings.names?.[l]?.sizes?.[s.key] || ""), "", ...langs.map(() => "")]);
  }
  for (const it of posMenu?.items || []) {
    rows.push(["item", it.id, it.k || "", it.n, ...langs.map((l) => settings.names?.[l]?.items?.[it.id] || ""),
      settings.info?.en?.[it.id] || "", ...langs.map((l) => settings.info?.[l]?.[it.id] || "")]);
  }
  return "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
}

export function parseCsv(text) {
  const s = String(text || "").replace(/^\uFEFF/, "");
  const firstLine = s.split(/\r?\n/, 1)[0] || "";
  const sep = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";"
    : (firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length ? "\t" : ",";
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i += 1;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

/**
 * Read a filled list back. Columns are found by their heading ("Name ar …", "Info ml"),
 * so the order may change. Only languages already on the menu are read.
 */
export function applyNamesCsv(settings, text) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error("The list is empty.");
  const head = rows[0].map((h) => String(h).trim());
  const typeCol = head.findIndex((h) => /^type$/i.test(h));
  const idCol = head.findIndex((h) => /^id$/i.test(h));
  if (typeCol < 0 || idCol < 0) throw new Error("This is not the downloaded list (Type and ID columns are missing).");
  const nameCols = [];
  const infoCols = [];
  head.forEach((h, i) => {
    let m = /^name\s+([a-z]{2,3})\b/i.exec(h);
    if (m) nameCols.push({ i, lang: m[1].toLowerCase() });
    m = /^info\s+([a-z]{2,3})\b/i.exec(h);
    if (m) infoCols.push({ i, lang: m[1].toLowerCase() });
  });
  const langs = new Set(settings.langs || []);
  const names = structuredClone(settings.names || {});
  const info = structuredClone(settings.info || {});
  let changed = 0;
  const setText = (obj, path, value) => {
    let o = obj;
    for (const p of path.slice(0, -1)) { o[p] = o[p] || {}; o = o[p]; }
    const last = path[path.length - 1];
    const v = String(value || "").trim();
    if ((o[last] || "") !== v) { changed += 1; if (v) o[last] = v; else delete o[last]; }
  };
  for (const r of rows.slice(1)) {
    const type = String(r[typeCol] || "").trim().toLowerCase();
    const id = String(r[idCol] || "").trim();
    if (!id) continue;
    const key = type === "category" ? "cats" : type === "sub" ? "subs" : type === "size" ? "sizes" : type === "item" ? "items" : "";
    if (!key) continue;
    for (const { i, lang } of nameCols) if (langs.has(lang)) setText(names, [lang, key, id], r[i]);
    if (key === "items") {
      for (const { i, lang } of infoCols) if (lang === "en" || langs.has(lang)) setText(info, [lang, id], String(r[i] || "").slice(0, INFO_MAX));
    }
  }
  return { names, info, changed };
}

/** How many items have a name in a language. */
export function countNamed(settings, lang, posMenu) {
  const n = settings.names?.[lang]?.items || {};
  return (posMenu?.items || []).filter((it) => n[it.id]).length;
}
