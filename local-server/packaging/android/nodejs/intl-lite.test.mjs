// Compares intl-lite with real ICU (run with full Node): node intl-lite.test.mjs
// Needs tzdata.json beside intl-lite.mjs (copy moment-timezone data/packed/latest.json), then run with full Node.
const Real = globalThis.Intl;
const realDate = { s: Date.prototype.toLocaleString, d: Date.prototype.toLocaleDateString, t: Date.prototype.toLocaleTimeString };
const realNum = Number.prototype.toLocaleString;
const realCmp = String.prototype.localeCompare;
const { default: Lite } = await import("./intl-lite.mjs");
const liteDate = { s: Date.prototype.toLocaleString, d: Date.prototype.toLocaleDateString, t: Date.prototype.toLocaleTimeString };
let bad = 0, n = 0;
const norm = (s) => String(s).replace(/[\u202f\u00a0]/g, " ");
function check(label, a, b) { n++; if (norm(a) !== norm(b)) { bad++; if (bad < 25) console.log("DIFF", label, "| real:", JSON.stringify(a), "| lite:", JSON.stringify(b)); } }
const zones = ["Asia/Bahrain", "Asia/Riyadh", "Asia/Dubai", "Asia/Kolkata", "Asia/Karachi", "Africa/Cairo", "Europe/London", "America/New_York", "Australia/Sydney", "Asia/Kathmandu", "UTC", "Asia/Beirut"];
const opts = [
  ["en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }],
  ["en-US", { hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }],
  ["en-GB", { hour: "2-digit", hour12: false }],
  ["en-GB", {}],
];
const stamps = [];
for (let t = Date.UTC(2023, 0, 1); t < Date.UTC(2027, 0, 1); t += 37 * 3600e3 + 1234567) stamps.push(t);
stamps.push(Date.UTC(2026, 2, 29, 0, 59, 59), Date.UTC(2026, 2, 29, 1, 0, 0), Date.UTC(2026, 9, 25, 0, 59, 59), Date.UTC(2026, 9, 25, 1, 0, 1), Date.UTC(2026, 11, 27, 21, 0, 0), Date.UTC(2026, 11, 27, 20, 59, 59));
for (const z of zones) for (const [loc, o] of opts) {
  const r = new Real.DateTimeFormat(loc, { ...o, timeZone: z }); const l = new Lite.DateTimeFormat(loc, { ...o, timeZone: z });
  for (const t of stamps) {
    check(`${z} ${loc} ${JSON.stringify(o)} ${new Date(t).toISOString()}`, r.format(t), l.format(t));
    const rp = r.formatToParts(t).filter((p) => p.type !== "literal").map((p) => p.type + "=" + p.value).join(",");
    const lp = l.formatToParts(t).filter((p) => p.type !== "literal").map((p) => p.type + "=" + p.value).join(",");
    check(`parts ${z} ${loc} ${new Date(t).toISOString()}`, rp, lp);
  }
}
// ticket formats (Asia/Bahrain)
for (const t of stamps.slice(0, 200)) {
  const d = new Date(t);
  check("toLocaleDateString en-GB", realDate.d.call(d, "en-GB", { timeZone: "Asia/Bahrain" }), liteDate.d.call(d, "en-GB", { timeZone: "Asia/Bahrain" }));
  check("toLocaleTimeString en-GB hm", realDate.t.call(d, "en-GB", { timeZone: "Asia/Bahrain", hour: "2-digit", minute: "2-digit" }), liteDate.t.call(d, "en-GB", { timeZone: "Asia/Bahrain", hour: "2-digit", minute: "2-digit" }));
  check("toLocaleTimeString en-US", realDate.t.call(d, "en-US", { timeZone: "Asia/Bahrain" }), liteDate.t.call(d, "en-US", { timeZone: "Asia/Bahrain" }));
  check("toLocaleString en-GB h24 (Bahrain device)", realDate.s.call(d, "en-GB", { hour12: false, timeZone: "Asia/Bahrain" }), liteDate.s.call(d, "en-GB", { hour12: false, timeZone: "Asia/Bahrain" }));
}
// numbers
for (const x of [0, 7, 999, 1000, 12345, 1234567, 987654321]) check("num " + x, realNum.call(x, "en-US"), x.toLocaleString("en-US"));
// sorting
const words = ["10", "9", "A-10", "A-9", "a-2", "B", "b", "apple", "Banana", "ORD-100", "ORD-99", "ord-5", "2026-12-01", "2026-11-30"];
const sortR = [...words].sort((a, b) => realCmp.call(a, b, undefined, { numeric: true }));
const sortL = [...words].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
check("numeric sort", sortR.join(" "), sortL.join(" "));
const sR = [...words].sort((a, b) => realCmp.call(a, b)); const sL = [...words].sort((a, b) => a.localeCompare(b));
check("plain sort", sR.join(" "), sL.join(" "));
// time zone validation
let threw = false; try { new Lite.DateTimeFormat("en-GB", { timeZone: "Mars/Base" }); } catch (e) { threw = e instanceof RangeError; }
check("unknown zone throws RangeError", true, threw);
check("Bahrain known", "Asia/Bahrain", new Lite.DateTimeFormat("en-GB", { timeZone: "asia/bahrain" }).resolvedOptions().timeZone);
process.env.GTCT_DEVICE_TIMEZONE = "Asia/Bahrain";
check("device zone", "Asia/Bahrain", Lite.DateTimeFormat().resolvedOptions().timeZone);
console.log(`${n - bad}/${n} matched real ICU`);
process.exit(bad ? 1 : 0);
