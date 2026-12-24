/**
 * QR menu helpers shared by the customer page (menu.html) and the office screens.
 * Keep this file free of Firebase and React so the customer page stays small.
 *
 * Public menu document (public_menus/{slug}):
 *   { clientId, enabled, shopName, langs: ["ar", ...], hiddenCats: [catId],
 *     names: { [lang]: { items: {[itemId]: text}, cats: {[catId]: text}, sizes: {[size name, lower case]: text} } },
 *     info:  { en: {[itemId]: text}, [lang]: {[itemId]: text} },
 *     photos: { [itemId]: url },
 *     menu: { decimals, cats: [{id, n}], items: [{id, c, n, k?, p, s?: [{id, n, p, so?}], so?}] } }
 */

export const RTL_LANGS = new Set(["ar", "ur", "fa", "he", "ps", "ckb", "dv", "yi", "sd", "ug"]);
export const INFO_MAX = 120;

export function baseLang(code) {
  return String(code || "").trim().toLowerCase().split(/[-_]/)[0];
}

export function isRtl(lang) {
  return RTL_LANGS.has(baseLang(lang));
}

/** The phone's language if the shop has it, else English. */
export function pickLang(phoneLangs, shopLangs) {
  const have = new Set((shopLangs || []).map(baseLang));
  for (const l of phoneLangs || []) {
    const b = baseLang(l);
    if (b === "en") return "en";
    if (have.has(b)) return b;
  }
  return "en";
}

/** Name of a language in that language (e.g. "ar" → "العربية"). */
export function nativeLangName(code) {
  const b = baseLang(code);
  if (b === "en") return "English";
  try {
    const n = new Intl.DisplayNames([b], { type: "language" }).of(b);
    if (n && n.toLowerCase() !== b) return n.charAt(0).toLocaleUpperCase(b) + n.slice(1);
  } catch { /* old browser */ }
  return b.toUpperCase();
}

/** English name of a language (office screens). */
export function englishLangName(code) {
  const b = baseLang(code);
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(b) || b; } catch { return b; }
}

export function formatPrice(cents, decimals = 3) {
  const d = Number.isFinite(Number(decimals)) ? Number(decimals) : 3;
  return (Number(cents || 0) / 10 ** d).toFixed(d);
}

export function sizeKey(name) {
  return String(name || "").trim().toLowerCase();
}

/** Text for the chosen language; falls back to English (the POS name). */
export function itemName(doc, lang, item) {
  return (lang !== "en" && doc?.names?.[lang]?.items?.[item.id]) || item.n;
}
export function catName(doc, lang, cat) {
  return (lang !== "en" && doc?.names?.[lang]?.cats?.[cat.id]) || cat.n;
}
export function subName(doc, lang, sub) {
  return (lang !== "en" && doc?.names?.[lang]?.subs?.[sub.id]) || sub.n;
}
export function sizeName(doc, lang, size) {
  return (lang !== "en" && doc?.names?.[lang]?.sizes?.[sizeKey(size.n)]) || size.n;
}
/** Short info: chosen language, else English, else nothing. */
export function itemInfo(doc, lang, item) {
  return (doc?.info?.[lang]?.[item.id]) || (doc?.info?.en?.[item.id]) || "";
}

/** Lowest price of an item (its own price, or its cheapest size that is not sold out). */
export function fromPrice(item) {
  if (!Array.isArray(item.s) || !item.s.length) return { cents: item.p, from: false };
  const open = item.s.filter((s) => !s.so);
  const list = open.length ? open : item.s;
  return { cents: Math.min(...list.map((s) => s.p)), from: list.length > 1 || item.s.length > 1 };
}

/* --------------------------------- look ----------------------------------- */

export const DEFAULT_COLOR = "#14532d";
export const LAYOUTS = ["list", "grid", "text"];
export const ORDER_TYPES = ["pickup", "delivery", "table"];
export const MAX_POPULAR = 8;

/** Dark enough for white text (contrast about 4.5:1 or better). */
export function isDarkColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return (1.05) / (L + 0.05) >= 4.5;
}

export function lookOf(doc) {
  const l = doc?.look || {};
  return {
    layout: LAYOUTS.includes(l.layout) ? l.layout : "list",
    color: isDarkColor(l.color) ? l.color : DEFAULT_COLOR,
    logo: l.logo || "",
    cover: l.cover || "",
    catOrder: Array.isArray(l.catOrder) ? l.catOrder : [],
    popular: Array.isArray(l.popular) ? l.popular.slice(0, MAX_POPULAR) : [],
    shop: l.shop || {},
    order: l.order || {},
  };
}

/** Categories in the office's order; categories not in the list keep the POS order after them. */
export function orderedCats(cats, catOrder) {
  const pos = new Map((catOrder || []).map((id, i) => [id, i]));
  return [...(cats || [])].map((c, i) => ({ c, i })).sort((a, b) => {
    const pa = pos.has(a.c.id) ? pos.get(a.c.id) : 1000 + a.i;
    const pb = pos.has(b.c.id) ? pos.get(b.c.id) : 1000 + b.i;
    return pa - pb;
  }).map((x) => x.c);
}

export function shopName(doc, lang) {
  const n = lookOf(doc).shop.name || {};
  return (lang !== "en" && n[lang]) || n.en || doc?.shopName || "Menu";
}
/** A second name under the title: English when another language is shown, else the first other language. */
export function shopSubName(doc, lang) {
  const n = lookOf(doc).shop.name || {};
  const main = shopName(doc, lang);
  if (lang !== "en") return n.en && n.en !== main ? n.en : "";
  for (const l of doc?.langs || []) if (n[l] && n[l] !== main) return n[l];
  return "";
}
export function shopTagline(doc, lang) {
  const t = lookOf(doc).shop.tagline || {};
  return (lang !== "en" && t[lang]) || t.en || "";
}

export function digitsOnly(phone) {
  return String(phone || "").replace(/[^0-9]/g, "");
}
export function waLink(phone, text = "") {
  const d = digitsOnly(phone);
  return d ? `https://wa.me/${d}${text ? `?text=${encodeURIComponent(text)}` : ""}` : "";
}
export function telLink(phone) {
  const p = String(phone || "").replace(/[^0-9+]/g, "");
  return p ? `tel:${p}` : "";
}
export function instagramLink(handle) {
  const h = String(handle || "").trim();
  if (!h) return "";
  if (/^https?:\/\//i.test(h)) return h;
  return `https://instagram.com/${h.replace(/^@/, "")}`;
}
export function safeUrl(url) {
  const u = String(url || "").trim();
  return /^https:\/\//i.test(u) ? u : "";
}

/** Ordering is on only when the office turned it on and gave a WhatsApp number. */
export function orderingOn(doc) {
  const l = lookOf(doc);
  return Boolean(l.order.on && digitsOnly(l.shop.whatsapp).length >= 7);
}
export function orderTypes(doc) {
  const t = (lookOf(doc).order.types || []).filter((x) => ORDER_TYPES.includes(x));
  return t.length ? t : ["pickup"];
}

/** Basket line key: item + size + note, so the same item with another note is its own line. */
export function lineKey(line) {
  return `${line.itemId}|${line.sizeId || ""}|${String(line.note || "").trim().toLowerCase()}`;
}

/**
 * The WhatsApp message. Always in English with the POS names and codes,
 * so staff can bill it in the POS straight away.
 */
export function orderMessage(doc, lines, form) {
  const dec = doc?.menu?.decimals ?? 3;
  const cur = doc?.currency || "";
  const label = { pickup: "Pickup", delivery: "Delivery", table: "At the table" }[form.type] || "Pickup";
  const out = [`*New order · ${shopName(doc, "en")} menu*`];
  const who = [label, form.name ? String(form.name).trim() : ""].filter(Boolean).join(" · ");
  out.push(who);
  if (form.type === "table" && form.table) out.push(`Table: ${String(form.table).trim()}`);
  if (form.type === "delivery" && form.address) out.push(`Address: ${String(form.address).trim()}`);
  if (form.type === "delivery" && form.loc && Number.isFinite(form.loc.lat) && Number.isFinite(form.loc.lng)) {
    out.push(`Location: https://maps.google.com/?q=${form.loc.lat.toFixed(6)},${form.loc.lng.toFixed(6)}`);
  }
  out.push("");
  let total = 0;
  for (const l of lines) {
    const amount = l.priceCents * l.qty;
    total += amount;
    const size = l.sizeName ? ` (${l.sizeName})` : "";
    const code = l.code ? ` [${l.code}]` : "";
    out.push(`${l.qty} × ${l.name}${size}${code} · ${formatPrice(amount, dec)}`);
    if (l.note) out.push(`   Note: ${String(l.note).trim()}`);
  }
  out.push("");
  out.push(`*Total ${formatPrice(total, dec)}${cur ? ` ${cur}` : ""}*${form.type === "delivery" ? " + delivery charge (on the invoice)" : ""}`);
  if (form.note) out.push(`Order note: ${String(form.note).trim()}`);
  return out.join("\n");
}

/** Customer-page words in each language (English when a language is not listed). */
export const UI_WORDS = {
  en: { all: "All", inOrder: "In your order", deliveryCharge: "A delivery charge will be added. It will be shown on your invoice.", shareLoc: "Share my location", locBusy: "Finding your location…", locAdded: "Location added", locRemove: "Remove", locDenied: "Location not allowed. Please type the address.", locFail: "Could not get the location. Please type the address.",
    scan: "Scan for the menu", search: "Search the menu", prices: "Prices in", from: "from", soldOut: "Not available today", tap: "Tap an item for the photo and all sizes", order: "Order at the counter.", close: "Close", lang: "Language", phone: "Your phone's language", nothing: "Nothing matches your search.", offTitle: "Menu not available", offText: "Please ask the staff for the menu.", updated: "Updated",
    popular: "Popular", call: "Call", whatsapp: "WhatsApp", map: "Map", instagram: "Instagram", hours: "Opening hours", address: "Address",
    add: "Add", addTo: "Add", items: "items", item: "item", viewBasket: "View basket", basket: "Your order", total: "Total", size: "Size",
    prepNote: "Preparation note", optional: "optional", prepHint: "e.g. less spicy, no onions", pickup: "Pickup", delivery: "Delivery", table: "At the table",
    yourName: "Your name", tableNo: "Table number", deliveryAddress: "Delivery address", orderNote: "Note for the whole order", send: "Send order on WhatsApp",
    sendHint: "WhatsApp opens with your order typed in. The shop confirms the price and time there.", clear: "Clear basket", share: "Share", copied: "Link copied", remove: "Remove", less: "One less", more: "One more", inBasket: "in basket", empty: "Your basket is empty." },
  ar: { all: "الكل", inOrder: "في طلبك", deliveryCharge: "ستُضاف رسوم التوصيل وستظهر في الفاتورة.", shareLoc: "مشاركة موقعي", locBusy: "جارٍ تحديد موقعك…", locAdded: "تمت إضافة الموقع", locRemove: "حذف", locDenied: "لم يُسمح بالموقع. يرجى كتابة العنوان.", locFail: "تعذّر تحديد الموقع. يرجى كتابة العنوان.",
    scan: "امسح لعرض القائمة", search: "ابحث في القائمة", prices: "الأسعار بـ", from: "من", soldOut: "غير متوفر اليوم", tap: "اضغط على الصنف لرؤية الصورة وكل الأحجام", order: "اطلب من الكاشير.", close: "إغلاق", lang: "اللغة", phone: "لغة هاتفك", nothing: "لا توجد نتائج.", offTitle: "القائمة غير متاحة", offText: "يرجى طلب القائمة من الموظفين.", updated: "آخر تحديث",
    popular: "الأكثر طلباً", call: "اتصال", whatsapp: "واتساب", map: "الموقع", instagram: "إنستغرام", hours: "أوقات العمل", address: "العنوان",
    add: "إضافة", addTo: "أضف", items: "أصناف", item: "صنف", viewBasket: "عرض السلة", basket: "طلبك", total: "المجموع", size: "الحجم",
    prepNote: "ملاحظة التحضير", optional: "اختياري", prepHint: "مثلاً: حار أقل، بدون بصل", pickup: "استلام", delivery: "توصيل", table: "على الطاولة",
    yourName: "اسمك", tableNo: "رقم الطاولة", deliveryAddress: "عنوان التوصيل", orderNote: "ملاحظة للطلب كله", send: "أرسل الطلب عبر واتساب",
    sendHint: "يفتح واتساب وطلبك مكتوب. يؤكد المطعم السعر والوقت هناك.", clear: "إفراغ السلة", share: "مشاركة", copied: "تم نسخ الرابط", remove: "حذف", less: "أقل", more: "أكثر", inBasket: "في السلة", empty: "سلتك فارغة." },
  ml: { all: "എല്ലാം", inOrder: "നിങ്ങളുടെ ഓർഡറിൽ", deliveryCharge: "ഡെലിവറി ചാർജ് ചേർക്കും. അത് ഇൻവോയ്സിൽ കാണിക്കും.", shareLoc: "എന്റെ ലൊക്കേഷൻ അയയ്ക്കുക", locBusy: "ലൊക്കേഷൻ കണ്ടെത്തുന്നു…", locAdded: "ലൊക്കേഷൻ ചേർത്തു", locRemove: "നീക്കുക", locDenied: "ലൊക്കേഷൻ അനുവദിച്ചില്ല. വിലാസം ടൈപ്പ് ചെയ്യുക.", locFail: "ലൊക്കേഷൻ കിട്ടിയില്ല. വിലാസം ടൈപ്പ് ചെയ്യുക.",
    scan: "മെനു കാണാൻ സ്കാൻ ചെയ്യുക", search: "മെനുവിൽ തിരയുക", prices: "വില", from: "മുതൽ", soldOut: "ഇന്ന് ലഭ്യമല്ല", tap: "ഫോട്ടോയും എല്ലാ സൈസുകളും കാണാൻ ഐറ്റത്തിൽ തൊടുക", order: "കൗണ്ടറിൽ ഓർഡർ ചെയ്യുക.", close: "അടയ്ക്കുക", lang: "ഭാഷ", phone: "നിങ്ങളുടെ ഫോണിന്റെ ഭാഷ", nothing: "ഒന്നും കണ്ടെത്തിയില്ല.", offTitle: "മെനു ലഭ്യമല്ല", offText: "സ്റ്റാഫിനോട് മെനു ചോദിക്കുക.", updated: "അപ്ഡേറ്റ്",
    popular: "ജനപ്രിയം", call: "വിളിക്കുക", whatsapp: "വാട്സ്ആപ്പ്", map: "മാപ്പ്", instagram: "ഇൻസ്റ്റാഗ്രാം", hours: "പ്രവർത്തന സമയം", address: "വിലാസം",
    add: "ചേർക്കുക", addTo: "ചേർക്കുക", items: "ഐറ്റങ്ങൾ", item: "ഐറ്റം", viewBasket: "ബാസ്കറ്റ് കാണുക", basket: "നിങ്ങളുടെ ഓർഡർ", total: "ആകെ", size: "സൈസ്",
    prepNote: "തയ്യാറാക്കൽ കുറിപ്പ്", optional: "ഐച്ഛികം", prepHint: "ഉദാ: എരിവ് കുറച്ച്, ഉള്ളി വേണ്ട", pickup: "പിക്കപ്പ്", delivery: "ഡെലിവറി", table: "ടേബിളിൽ",
    yourName: "നിങ്ങളുടെ പേര്", tableNo: "ടേബിൾ നമ്പർ", deliveryAddress: "ഡെലിവറി വിലാസം", orderNote: "മുഴുവൻ ഓർഡറിനുള്ള കുറിപ്പ്", send: "വാട്സ്ആപ്പിൽ ഓർഡർ അയയ്ക്കുക",
    sendHint: "നിങ്ങളുടെ ഓർഡർ ടൈപ്പ് ചെയ്ത് വാട്സ്ആപ്പ് തുറക്കും. വിലയും സമയവും ഷോപ്പ് അവിടെ ഉറപ്പിക്കും.", clear: "ബാസ്കറ്റ് കാലിയാക്കുക", share: "ഷെയർ", copied: "ലിങ്ക് കോപ്പി ചെയ്തു", remove: "നീക്കുക", less: "ഒന്ന് കുറയ്ക്കുക", more: "ഒന്ന് കൂട്ടുക", inBasket: "ബാസ്കറ്റിൽ", empty: "ബാസ്കറ്റ് കാലിയാണ്." },
  hi: { all: "सभी", inOrder: "आपके ऑर्डर में", deliveryCharge: "डिलीवरी चार्ज जोड़ा जाएगा। यह आपके इनवॉइस में दिखेगा।", shareLoc: "मेरी लोकेशन भेजें", locBusy: "आपकी लोकेशन ढूँढ रहे हैं…", locAdded: "लोकेशन जोड़ी गई", locRemove: "हटाएँ", locDenied: "लोकेशन की अनुमति नहीं मिली। कृपया पता लिखें।", locFail: "लोकेशन नहीं मिली। कृपया पता लिखें।",
    scan: "मेनू देखने के लिए स्कैन करें", search: "मेनू में खोजें", prices: "कीमतें", from: "से", soldOut: "आज उपलब्ध नहीं", tap: "फ़ोटो और सभी साइज़ देखने के लिए आइटम पर टैप करें", order: "काउंटर पर ऑर्डर करें।", close: "बंद करें", lang: "भाषा", phone: "आपके फ़ोन की भाषा", nothing: "कुछ नहीं मिला।", offTitle: "मेनू उपलब्ध नहीं", offText: "कृपया स्टाफ़ से मेनू माँगें।", updated: "अपडेट",
    popular: "लोकप्रिय", call: "कॉल", whatsapp: "व्हाट्सऐप", map: "मैप", instagram: "इंस्टाग्राम", hours: "खुलने का समय", address: "पता",
    add: "जोड़ें", addTo: "जोड़ें", items: "आइटम", item: "आइटम", viewBasket: "बास्केट देखें", basket: "आपका ऑर्डर", total: "कुल", size: "साइज़",
    prepNote: "बनाने के लिए नोट", optional: "वैकल्पिक", prepHint: "जैसे: कम तीखा, बिना प्याज़", pickup: "पिकअप", delivery: "डिलीवरी", table: "टेबल पर",
    yourName: "आपका नाम", tableNo: "टेबल नंबर", deliveryAddress: "डिलीवरी पता", orderNote: "पूरे ऑर्डर के लिए नोट", send: "व्हाट्सऐप पर ऑर्डर भेजें",
    sendHint: "व्हाट्सऐप आपका ऑर्डर लिखा हुआ खोलेगा। दुकान वहीं कीमत और समय पक्का करेगी।", clear: "बास्केट खाली करें", share: "शेयर", copied: "लिंक कॉपी हुआ", remove: "हटाएँ", less: "एक कम", more: "एक और", inBasket: "बास्केट में", empty: "आपकी बास्केट खाली है।" },
  ur: { all: "سب", inOrder: "آپ کے آرڈر میں", deliveryCharge: "ڈیلیوری چارج شامل کیا جائے گا۔ یہ آپ کے انوائس میں دکھایا جائے گا۔", shareLoc: "میرا مقام بھیجیں", locBusy: "آپ کا مقام تلاش ہو رہا ہے…", locAdded: "مقام شامل ہو گیا", locRemove: "ہٹائیں", locDenied: "مقام کی اجازت نہیں ملی۔ براہ کرم پتہ لکھیں۔", locFail: "مقام نہیں مل سکا۔ براہ کرم پتہ لکھیں۔",
    scan: "مینو دیکھنے کے لیے اسکین کریں", search: "مینو میں تلاش کریں", prices: "قیمتیں", from: "سے", soldOut: "آج دستیاب نہیں", tap: "تصویر اور تمام سائز دیکھنے کے لیے آئٹم پر ٹیپ کریں", order: "کاؤنٹر پر آرڈر کریں۔", close: "بند کریں", lang: "زبان", phone: "آپ کے فون کی زبان", nothing: "کچھ نہیں ملا۔", offTitle: "مینو دستیاب نہیں", offText: "براہ کرم عملے سے مینو مانگیں۔", updated: "اپ ڈیٹ",
    popular: "مقبول", call: "کال", whatsapp: "واٹس ایپ", map: "نقشہ", instagram: "انسٹاگرام", hours: "اوقاتِ کار", address: "پتہ",
    add: "شامل کریں", addTo: "شامل کریں", items: "آئٹم", item: "آئٹم", viewBasket: "ٹوکری دیکھیں", basket: "آپ کا آرڈر", total: "کل", size: "سائز",
    prepNote: "تیاری کا نوٹ", optional: "اختیاری", prepHint: "مثلاً: کم مرچ، پیاز کے بغیر", pickup: "پک اپ", delivery: "ڈیلیوری", table: "میز پر",
    yourName: "آپ کا نام", tableNo: "میز نمبر", deliveryAddress: "ڈیلیوری کا پتہ", orderNote: "پورے آرڈر کے لیے نوٹ", send: "واٹس ایپ پر آرڈر بھیجیں",
    sendHint: "واٹس ایپ آپ کا آرڈر لکھا ہوا کھولے گا۔ دکان وہیں قیمت اور وقت کی تصدیق کرے گی۔", clear: "ٹوکری خالی کریں", share: "شیئر", copied: "لنک کاپی ہو گیا", remove: "ہٹائیں", less: "ایک کم", more: "ایک اور", inBasket: "ٹوکری میں", empty: "آپ کی ٹوکری خالی ہے۔" },
};
export function words(lang) {
  const w = UI_WORDS[baseLang(lang)];
  return w ? { ...UI_WORDS.en, ...w } : UI_WORDS.en;
}
