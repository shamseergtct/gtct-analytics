// Date, time-zone, number and sorting support for the Android tablet engine.
//
// nodejs-mobile (Node 18 for Android) is built WITHOUT ICU: there is no `Intl`, and
// Date#toLocale*String / Number#toLocaleString / String#localeCompare ignore their options.
// The POS uses these for the shop's business day (time zones), report hours, ticket times,
// money thousands separators and "order 9 before order 10" sorting.
//
// This file provides exactly that subset, with the real world time-zone rules
// (tz database from moment-timezone, including summer time). It is loaded only when the
// engine has no Intl; on the PC (full Node) it is never used.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

// ---------- time-zone database (moment-timezone "packed" format) ----------
function charCodeToInt(c) {
  if (c > 96) return c - 87;
  if (c > 64) return c - 29;
  return c - 48;
}
function unpackBase60(s) {
  let i = 0;
  let sign = 1;
  const [whole, fractional = ""] = s.split(".");
  if (s.charCodeAt(0) === 45) { i = 1; sign = -1; }
  let out = 0;
  for (; i < whole.length; i++) out = 60 * out + charCodeToInt(whole.charCodeAt(i));
  let mult = 1;
  for (let k = 0; k < fractional.length; k++) { mult /= 60; out += charCodeToInt(fractional.charCodeAt(k)) * mult; }
  return out * sign;
}
function unpackZone(packed) {
  const data = packed.split("|");
  const offsets = data[2].split(" ").map(unpackBase60);
  const indices = data[3].split("").map(unpackBase60);
  const untilsRaw = data[4] ? data[4].split(" ").map(unpackBase60) : [];
  const untils = [];
  for (let i = 0; i < indices.length; i++) untils[i] = Math.round((untils[i - 1] || 0) + (untilsRaw[i] || 0) * 60000);
  untils[indices.length - 1] = Infinity;
  return { name: data[0], offsets: indices.map((i) => offsets[i]), untils };
}

const zoneSource = new Map(); // lower-case name -> { name, packed | zone }
{
  const file = path.join(here, "tzdata.json");
  const db = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const packed of db.zones) {
    const name = packed.slice(0, packed.indexOf("|"));
    zoneSource.set(name.toLowerCase(), { name, packed });
  }
  for (const link of db.links) {
    const [target, alias] = link.split("|");
    const t = zoneSource.get(target.toLowerCase());
    if (t && !zoneSource.has(alias.toLowerCase())) zoneSource.set(alias.toLowerCase(), { name: alias, target: t });
  }
  for (const n of ["UTC", "GMT", "Etc/UTC", "Etc/GMT"]) {
    if (!zoneSource.has(n.toLowerCase())) zoneSource.set(n.toLowerCase(), { name: n, zone: { name: n, offsets: [0], untils: [Infinity] } });
  }
}

function lookupZone(name) {
  const entry = zoneSource.get(String(name).toLowerCase());
  if (!entry) return null;
  const base = entry.target || entry;
  if (!base.zone) base.zone = unpackZone(base.packed);
  return { name: entry.name, zone: base.zone };
}

/** Minutes to ADD to UTC to get local time in the zone at the instant ts (ms). */
function offsetMinutes(zone, ts) {
  const { untils, offsets } = zone;
  for (let i = 0; i < untils.length; i++) if (ts < untils[i]) return -offsets[i];
  return -offsets[offsets.length - 1];
}

function deviceZoneName() {
  const env = process.env.GTCT_DEVICE_TIMEZONE || process.env.TZ || "";
  return env && lookupZone(env) ? lookupZone(env).name : "UTC";
}

// ---------- formatting ----------
const pad2 = (n) => String(n).padStart(2, "0");
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function firstLocale(locales) {
  const l = Array.isArray(locales) ? locales[0] : locales;
  return typeof l === "string" && l ? l : "en-US";
}
function localeStyle(locale) {
  const l = locale.toLowerCase();
  if (l === "en-ca" || l === "sv" || l.startsWith("sv-") || l === "en-ca-u-ca-gregory") return "ymd";
  if (l === "en-us" || l === "en") return "mdy";
  return "dmy";
}
function defaultHour12(locale) {
  const l = locale.toLowerCase();
  return l === "en-us" || l === "en" || l === "en-ca" || l.startsWith("ar") || l.startsWith("hi") || l === "en-in";
}

const FIELD_KEYS = ["weekday", "year", "month", "day", "hour", "minute", "second"];

class DTF {
  constructor(locales, options = {}, defaults = "date") {
    this._locale = firstLocale(locales);
    const opts = options || {};
    let tz;
    if (opts.timeZone !== undefined) {
      const found = lookupZone(opts.timeZone);
      if (!found) throw new RangeError(`Invalid time zone specified: ${opts.timeZone}`);
      tz = found;
    } else {
      tz = lookupZone(deviceZoneName());
    }
    this._tz = tz;
    const o = {};
    for (const k of FIELD_KEYS) if (opts[k] !== undefined) o[k] = opts[k];
    if (!FIELD_KEYS.some((k) => o[k] !== undefined)) {
      if (defaults === "date" || defaults === "all") Object.assign(o, { year: "numeric", month: "numeric", day: "numeric" });
      if (defaults === "time" || defaults === "all") Object.assign(o, { hour: "numeric", minute: "2-digit", second: "2-digit" });
    }
    if (opts.dateStyle || opts.timeStyle) {
      if (opts.dateStyle) Object.assign(o, { year: "numeric", month: opts.dateStyle === "short" ? "numeric" : "short", day: "numeric" });
      if (opts.timeStyle) Object.assign(o, { hour: "numeric", minute: "2-digit" }, opts.timeStyle === "short" ? {} : { second: "2-digit" });
    }
    let hour12;
    if (opts.hour12 !== undefined) hour12 = Boolean(opts.hour12);
    else if (opts.hourCycle) hour12 = opts.hourCycle === "h11" || opts.hourCycle === "h12";
    else hour12 = defaultHour12(this._locale);
    this._hour12 = hour12;
    this._opts = o;
  }

  formatToParts(date) {
    const d = date === undefined ? new Date() : date instanceof Date ? date : new Date(date);
    const ts = d.getTime();
    if (!Number.isFinite(ts)) throw new RangeError("Invalid time value");
    const local = new Date(ts + offsetMinutes(this._tz.zone, ts) * 60000);
    const v = {
      year: local.getUTCFullYear(),
      month: local.getUTCMonth() + 1,
      day: local.getUTCDate(),
      hour: local.getUTCHours(),
      minute: local.getUTCMinutes(),
      second: local.getUTCSeconds(),
      weekday: local.getUTCDay(),
    };
    const o = this._opts;
    const style = localeStyle(this._locale);
    const padDate = style !== "mdy";
    const parts = [];
    const lit = (value) => parts.push({ type: "literal", value });
    const dateParts = [];
    if (o.year !== undefined) dateParts.push({ type: "year", value: o.year === "2-digit" ? pad2(v.year % 100) : String(v.year) });
    if (o.month !== undefined) {
      let m;
      if (o.month === "short") m = MONTH_SHORT[v.month - 1];
      else if (o.month === "long") m = MONTH_LONG[v.month - 1];
      else if (o.month === "narrow") m = MONTH_LONG[v.month - 1][0];
      else m = o.month === "2-digit" || padDate ? pad2(v.month) : String(v.month);
      dateParts.push({ type: "month", value: m });
    }
    if (o.day !== undefined) dateParts.push({ type: "day", value: o.day === "2-digit" || padDate ? pad2(v.day) : String(v.day) });
    const wordMonth = o.month === "short" || o.month === "long" || o.month === "narrow";

    if (o.weekday !== undefined) {
      parts.push({ type: "weekday", value: o.weekday === "long" ? WEEKDAY_LONG[v.weekday] : WEEKDAY_SHORT[v.weekday] });
      if (dateParts.length || o.hour !== undefined) lit(", ");
    }
    if (dateParts.length) {
      const by = Object.fromEntries(dateParts.map((p) => [p.type, p]));
      let order;
      let sep;
      if (wordMonth) {
        order = style === "mdy" ? ["month", "day", "year"] : ["day", "month", "year"];
        sep = " ";
      } else if (style === "ymd") { order = ["year", "month", "day"]; sep = "-"; }
      else if (style === "mdy") { order = ["month", "day", "year"]; sep = "/"; }
      else { order = ["day", "month", "year"]; sep = "/"; }
      const present = order.filter((k) => by[k]);
      present.forEach((k, i) => {
        if (i) lit(wordMonth && style === "mdy" && k === "year" ? ", " : sep);
        parts.push(by[k]);
      });
    }
    if (o.hour !== undefined || o.minute !== undefined || o.second !== undefined) {
      if (parts.length) lit(", ");
      const timeParts = [];
      if (o.hour !== undefined) {
        let h = v.hour;
        if (this._hour12) h = h % 12 === 0 ? 12 : h % 12;
        const padHour = o.hour === "2-digit" || (!this._hour12 && padDate);
        timeParts.push({ type: "hour", value: padHour ? pad2(h) : String(h) });
      }
      if (o.minute !== undefined) timeParts.push({ type: "minute", value: o.hour !== undefined || o.minute === "2-digit" ? pad2(v.minute) : String(v.minute) });
      if (o.second !== undefined) timeParts.push({ type: "second", value: o.minute !== undefined || o.second === "2-digit" ? pad2(v.second) : String(v.second) });
      timeParts.forEach((p, i) => { if (i) lit(":"); parts.push(p); });
      if (this._hour12 && o.hour !== undefined) {
        lit(" ");
        parts.push({ type: "dayPeriod", value: v.hour < 12 ? "AM" : "PM" });
      }
    }
    return parts;
  }

  format(date) {
    return this.formatToParts(date).map((p) => p.value).join("");
  }

  resolvedOptions() {
    return {
      locale: this._locale,
      calendar: "gregory",
      numberingSystem: "latn",
      timeZone: this._tz.name,
      hour12: this._hour12,
      hourCycle: this._hour12 ? "h12" : "h23",
      ...this._opts,
    };
  }

  static supportedLocalesOf(locales) {
    return Array.isArray(locales) ? locales.slice() : locales ? [locales] : [];
  }
}

// Like the real Intl, the constructors also work when called without `new`.
function DateTimeFormat(locales, options, defaults) { return new DTF(locales, options, defaults); }
DateTimeFormat.prototype = DTF.prototype;
DateTimeFormat.supportedLocalesOf = DTF.supportedLocalesOf;

// ---------- numbers ----------
function groupInt(s) {
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
function formatNumber(n, options = {}) {
  const num = Number(n);
  if (!Number.isFinite(num)) return String(num);
  const min = options.minimumFractionDigits ?? 0;
  const max = Math.max(min, options.maximumFractionDigits ?? (options.minimumFractionDigits ?? 3));
  let s = Math.abs(num).toFixed(max);
  if (max > min) s = s.replace(new RegExp(`0{1,${max - min}}$`), "").replace(/\.$/, "");
  const [i, f] = s.split(".");
  const grouped = options.useGrouping === false ? i : groupInt(i);
  return `${num < 0 ? "-" : ""}${grouped}${f ? `.${f}` : ""}`;
}
class NF {
  constructor(locales, options = {}) { this._locale = firstLocale(locales); this._options = options || {}; }
  format(n) { return formatNumber(n, this._options); }
  formatToParts(n) { return [{ type: "integer", value: this.format(n) }]; }
  resolvedOptions() { return { locale: this._locale, numberingSystem: "latn", ...this._options }; }
  static supportedLocalesOf(locales) { return DTF.supportedLocalesOf(locales); }
}

function NumberFormat(locales, options) { return new NF(locales, options); }
NumberFormat.prototype = NF.prototype;
NumberFormat.supportedLocalesOf = NF.supportedLocalesOf;

// ---------- sorting ----------
function compareText(a, b, options = {}) {
  const x = String(a);
  const y = String(b);
  if (options && options.numeric) {
    const re = /(\d+)|(\D+)/g;
    const xs = x.match(re) || [];
    const ys = y.match(re) || [];
    for (let i = 0; i < Math.min(xs.length, ys.length); i++) {
      const p = xs[i];
      const q = ys[i];
      if (/^\d/.test(p) && /^\d/.test(q)) {
        const d = Number(p) - Number(q);
        if (d) return d < 0 ? -1 : 1;
      } else {
        const c = compareText(p, q);
        if (c) return c;
      }
    }
    return xs.length === ys.length ? 0 : xs.length < ys.length ? -1 : 1;
  }
  const lx = x.toLowerCase();
  const ly = y.toLowerCase();
  if (lx !== ly) return lx < ly ? -1 : 1;
  return x === y ? 0 : x < y ? 1 : -1; // lower case before upper case, like ICU
}
class Coll {
  constructor(locales, options = {}) { this._options = options || {}; this.compare = (a, b) => compareText(a, b, this._options); }
  resolvedOptions() { return { locale: "en", ...this._options }; }
  static supportedLocalesOf(locales) { return DTF.supportedLocalesOf(locales); }
}

function Collator(locales, options) { return new Coll(locales, options); }
Collator.prototype = Coll.prototype;
Collator.supportedLocalesOf = Coll.supportedLocalesOf;

// ---------- install ----------
const IntlLite = {
  DateTimeFormat,
  NumberFormat,
  Collator,
  getCanonicalLocales: (l) => DateTimeFormat.supportedLocalesOf(l),
  supportedValuesOf: (key) => (key === "timeZone" ? [...new Set([...zoneSource.values()].map((z) => z.name))].sort() : []),
  __lite: true,
};
Object.defineProperty(globalThis, "Intl", { value: IntlLite, writable: true, configurable: true });

const dateMethod = (defaults) => function (locales, options) {
  return new DateTimeFormat(locales, options, defaults).format(this);
};
Object.defineProperty(Date.prototype, "toLocaleString", { value: dateMethod("all"), writable: true, configurable: true });
Object.defineProperty(Date.prototype, "toLocaleDateString", { value: dateMethod("date"), writable: true, configurable: true });
Object.defineProperty(Date.prototype, "toLocaleTimeString", { value: dateMethod("time"), writable: true, configurable: true });
Object.defineProperty(Number.prototype, "toLocaleString", {
  value: function (locales, options) { return formatNumber(this, options); },
  writable: true,
  configurable: true,
});
Object.defineProperty(String.prototype, "localeCompare", {
  value: function (that, locales, options) { return compareText(this, that, options); },
  writable: true,
  configurable: true,
});

export default IntlLite;
