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

/** Customer-page words in each language (English when a language is not listed). */
export const UI_WORDS = {
  en: { scan: "Scan for the menu", search: "Search the menu", prices: "Prices in", from: "from", soldOut: "Not available today", tap: "Tap an item for the photo and all sizes", order: "Order at the counter.", close: "Close", lang: "Language", phone: "Your phone's language", nothing: "Nothing matches your search.", offTitle: "Menu not available", offText: "Please ask the staff for the menu.", updated: "Updated" },
  ar: { scan: "امسح لعرض القائمة", search: "ابحث في القائمة", prices: "الأسعار بـ", from: "من", soldOut: "غير متوفر اليوم", tap: "اضغط على الصنف لرؤية الصورة وكل الأحجام", order: "اطلب من الكاشير.", close: "إغلاق", lang: "اللغة", phone: "لغة هاتفك", nothing: "لا توجد نتائج.", offTitle: "القائمة غير متاحة", offText: "يرجى طلب القائمة من الموظفين.", updated: "آخر تحديث" },
  ml: { scan: "മെനു കാണാൻ സ്കാൻ ചെയ്യുക", search: "മെനുവിൽ തിരയുക", prices: "വില", from: "മുതൽ", soldOut: "ഇന്ന് ലഭ്യമല്ല", tap: "ഫോട്ടോയും എല്ലാ സൈസുകളും കാണാൻ ഐറ്റത്തിൽ തൊടുക", order: "കൗണ്ടറിൽ ഓർഡർ ചെയ്യുക.", close: "അടയ്ക്കുക", lang: "ഭാഷ", phone: "നിങ്ങളുടെ ഫോണിന്റെ ഭാഷ", nothing: "ഒന്നും കണ്ടെത്തിയില്ല.", offTitle: "മെനു ലഭ്യമല്ല", offText: "സ്റ്റാഫിനോട് മെനു ചോദിക്കുക.", updated: "അപ്ഡേറ്റ്" },
  hi: { scan: "मेनू देखने के लिए स्कैन करें", search: "मेनू में खोजें", prices: "कीमतें", from: "से", soldOut: "आज उपलब्ध नहीं", tap: "फ़ोटो और सभी साइज़ देखने के लिए आइटम पर टैप करें", order: "काउंटर पर ऑर्डर करें।", close: "बंद करें", lang: "भाषा", phone: "आपके फ़ोन की भाषा", nothing: "कुछ नहीं मिला।", offTitle: "मेनू उपलब्ध नहीं", offText: "कृपया स्टाफ़ से मेनू माँगें।", updated: "अपडेट" },
  ur: { scan: "مینو دیکھنے کے لیے اسکین کریں", search: "مینو میں تلاش کریں", prices: "قیمتیں", from: "سے", soldOut: "آج دستیاب نہیں", tap: "تصویر اور تمام سائز دیکھنے کے لیے آئٹم پر ٹیپ کریں", order: "کاؤنٹر پر آرڈر کریں۔", close: "بند کریں", lang: "زبان", phone: "آپ کے فون کی زبان", nothing: "کچھ نہیں ملا۔", offTitle: "مینو دستیاب نہیں", offText: "براہ کرم عملے سے مینو مانگیں۔", updated: "اپ ڈیٹ" },
};
export function words(lang) {
  return UI_WORDS[baseLang(lang)] || UI_WORDS.en;
}
