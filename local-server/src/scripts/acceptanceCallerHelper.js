/**
 * Caller ID from the shop's Android phone (GTCT Calls): pairing, signed calls, Wi-Fi door.
 * Run: GTCT_OPERATING_MODE=TEST node src/scripts/acceptanceCallerHelper.js
 */
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, ensureDataDirs } from "../config.js";
import { openDatabase, closeDatabase, runMigrations, getDb } from "../db/db.js";
import { seedSampleData } from "../seed/sampleData.js";
import { initLogger } from "../util/logger.js";
import { createCustomer } from "../services/customers.js";
import { listCalls } from "../services/callerId.js";
import { updateShopSettings } from "../services/shopSettings.js";

function must(ok, msg) { if (!ok) throw new Error(`FAIL: ${msg}`); console.log(`PASS ${msg}`); }

const PORT = 18000 + Math.floor(Math.random() * 2000);
process.env.GTCT_CALLER_HELPER_PORT = String(PORT);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gtct-helper-"));
process.env.GTCT_LOCAL_DATA_DIR = tmp;
const config = loadConfig({ mode: "http" });
ensureDataDirs(config);
initLogger(config.logDir);
openDatabase(config.dbPath);
await runMigrations(getDb());
seedSampleData(config);
const shop = config.testTenantId;
const H = await import("../services/callerHelper.js");
const base = `http://127.0.0.1:${PORT}`;

async function post(p, body, sig) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const res = await fetch(base + p, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(sig ? { "X-GTCT-Sig": sig } : {}) },
    body: raw,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
async function isOpen() {
  try {
    const r = await fetch(`${base}/gtct-calls/hello`);
    return r.ok;
  } catch {
    return false;
  }
}
const sign = (secret, raw) => crypto.createHmac("sha256", secret).update(raw).digest("hex");
async function signedCall(dev, fields) {
  const raw = JSON.stringify({ deviceId: dev.deviceId, ts: Date.now(), nonce: crypto.randomUUID(), ...fields });
  return { raw, sig: sign(dev.secret, raw), res: await post("/gtct-calls/call", raw, sign(dev.secret, raw)) };
}

try {
  updateShopSettings(shop, { phoneCountryCode: "973", displayName: "Tab Test Cafe" });
  createCustomer(shop, { name: "Ahmed", phone: "3333 4444", blockNumber: "338", roadNumber: "1", buildingNumber: "1" });

  await H.startCallerHelper(config);
  must(!(await isOpen()), "no phone paired: the Wi-Fi door stays closed");

  const st = await H.startPairing();
  must(/^\d{6}$/.test(st.pairing.code), "Add phone gives a 6-digit code");
  must(await isOpen(), "door opens while a code waits");
  const hello = await (await fetch(`${base}/gtct-calls/hello`)).json();
  must(hello.app === "gtct-pos" && hello.shopName === "Tab Test Cafe" && hello.pairing === true, "phone can see the shop name");

  // UDP finder (phone looks for the POS when the Wi-Fi address changed)
  const found = await new Promise((resolve) => {
    const s = dgram.createSocket("udp4");
    const t = setTimeout(() => { s.close(); resolve(null); }, 2000);
    s.on("message", (m) => { clearTimeout(t); s.close(); resolve(JSON.parse(String(m))); });
    s.send(Buffer.from("GTCT-CALLS-DISCOVER"), PORT + 1, "127.0.0.1");
  });
  must(found?.shopName === "Tab Test Cafe" && found?.port === PORT, "UDP finder answers with shop name + port");

  const wrong = st.pairing.code === "000000" ? "111111" : "000000";
  let r = await post("/gtct-calls/pair", { code: wrong, name: "Pixel" });
  must(r.status === 403 && r.json.code === "PAIR_WRONG", "wrong code refused");
  r = await post("/gtct-calls/pair", { code: st.pairing.code, name: "Shop Pixel 7" });
  must(r.status === 200 && r.json.deviceId && r.json.secret?.length >= 40, "right code pairs the phone, gives its own key");
  const dev = r.json;
  r = await post("/gtct-calls/pair", { code: st.pairing.code, name: "Other" });
  must(r.status === 403, "a code works only once");
  must(H.callerHelperStatus().devices.length === 1 && !("secret" in H.callerHelperStatus().devices[0]), "status lists the phone, never its key");

  // Signed calls
  let c = await signedCall(dev, { phone: "33334444", source: "whatsapp" });
  must(c.res.status === 200 && c.res.json.matched === true, "WhatsApp call for a saved customer -> matched");
  c = await signedCall(dev, { phone: "36661212", source: "mobile" });
  must(c.res.status === 200, "mobile call accepted");
  const replay = await post("/gtct-calls/call", c.raw, c.sig);
  must(replay.status === 409, "same signed call sent twice is refused");
  const bad = await post("/gtct-calls/call", JSON.stringify({ deviceId: dev.deviceId, ts: Date.now(), phone: "39999999", source: "mobile" }), "00".repeat(32));
  must(bad.status === 401, "wrong signature refused");
  const oldRaw = JSON.stringify({ deviceId: dev.deviceId, ts: Date.now() - 10 * 60 * 1000, phone: "39999998", source: "mobile" });
  must((await post("/gtct-calls/call", oldRaw, sign(dev.secret, oldRaw))).status === 401, "old timestamp (wrong phone clock) refused");
  const unknownRaw = JSON.stringify({ deviceId: "ph_nope", ts: Date.now(), phone: "39999997" });
  must((await post("/gtct-calls/call", unknownRaw, sign(dev.secret, unknownRaw))).status === 401, "unknown phone refused");
  c = await signedCall(dev, { label: "Fatima Home", source: "whatsapp" });
  must(c.res.status === 200, "WhatsApp name-only call accepted");
  c = await signedCall(dev, { test: true });
  must(c.res.status === 200 && c.res.json.test === true, "test call from the phone");

  const active = listCalls(shop).active;
  must(active.some((p) => p.call.label === "Fatima Home" && !p.call.phone && p.customer === null), "name-only card shows the name, no number");
  must(active.some((p) => p.call.phone === "33334444" && p.call.sources.includes("whatsapp") && p.customer?.name === "Ahmed"), "WhatsApp card matched Ahmed");
  must(active.some((p) => p.call.label === "Test call from Shop Pixel 7" && p.call.sources[0] === "helper-test"), "test call card names the phone");
  must(H.callerHelperStatus().devices[0].lastCallAt, "phone's last call time saved");

  // Pairing lock after 5 wrong codes
  const st2 = await H.startPairing();
  for (let i = 0; i < 5; i++) r = await post("/gtct-calls/pair", { code: st2.pairing.code === "123456" ? "654321" : "123456", name: "x" });
  must(r.json.code === "PAIR_LOCKED" && H.callerHelperStatus().pairing === null, "5 wrong codes cancel the code");

  // Remove phone: its calls stop, and the door closes when no phone is left.
  await H.removeDevice(dev.deviceId);
  must(H.callerHelperStatus().devices.length === 0, "phone removed");
  must(!(await isOpen()), "no phone left: door closed again");

  // Turned off completely
  process.env.GTCT_CALLER_HELPER = "off";
  let threw = false;
  try { await H.startPairing(); } catch (err) { threw = err.code === "HELPER_OFF"; }
  must(threw, "GTCT_CALLER_HELPER=off: no pairing");
  delete process.env.GTCT_CALLER_HELPER;
  console.log(JSON.stringify({ ok: true }));
} finally {
  await H.stopCallerHelper();
  closeDatabase();
}
