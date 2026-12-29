/**
 * Caller ID calls list: landline, mobile and WhatsApp ringing together.
 * Run: GTCT_OPERATING_MODE=TEST node src/scripts/acceptanceCallerIdCalls.js
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, ensureDataDirs } from "../config.js";
import { openDatabase, closeDatabase, runMigrations, getDb } from "../db/db.js";
import { seedSampleData } from "../seed/sampleData.js";
import { initLogger } from "../util/logger.js";
import { createCustomer } from "../services/customers.js";
import {
  CALL_ACTIVE_MS,
  clearLatestCaller,
  getLatestCaller,
  listCalls,
  markCall,
  recordIncomingCaller,
} from "../services/callerId.js";
import { updateShopSettings } from "../services/shopSettings.js";

function must(ok, msg) { if (!ok) throw new Error(`FAIL: ${msg}`); console.log(`PASS ${msg}`); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gtct-calls-"));
process.env.GTCT_LOCAL_DATA_DIR = tmp;
const config = loadConfig({ mode: "http" });
ensureDataDirs(config);
initLogger(config.logDir);
openDatabase(config.dbPath);
await runMigrations(getDb());
seedSampleData(config);
const shop = config.testTenantId;
try {
  updateShopSettings(shop, { phoneCountryCode: "973" });
  createCustomer(shop, { name: "Ahmed", phone: "3333 4444", blockNumber: "338", roadNumber: "1", buildingNumber: "1" });

  must(listCalls(shop).active.length === 0, "no calls at start");
  const land = recordIncomingCaller(shop, { phone: "17551234", source: "usb-modem" });
  const mob = recordIncomingCaller(shop, { phone: "36661212", source: "mobile" });
  const wa = recordIncomingCaller(shop, { phone: "+973 3333 4444", source: "whatsapp" });
  let l = listCalls(shop);
  must(l.active.length === 3, "three lines ringing together -> three cards");
  must(l.active[0].call.callId === wa.call.callId, "newest call on top");
  must(l.active[0].customer?.name === "Ahmed", "WhatsApp +973 number matched the saved customer");
  must(l.active[2].call.sources[0] === "usb-modem", "landline card keeps its line");

  // Same person on a second line: one card, both lines.
  const again = recordIncomingCaller(shop, { phone: "33334444", source: "mobile" });
  l = listCalls(shop);
  must(l.active.length === 3, "same caller on mobile + WhatsApp stays one card");
  must(again.call.callId === wa.call.callId, "same card id");
  must(l.active[0].call.sources.join(",") === "whatsapp,mobile", "card shows both lines");

  // Use one, close one.
  markCall(shop, mob.call.callId, "used");
  markCall(shop, land.call.callId, "dismissed");
  l = listCalls(shop, { recent: true });
  must(l.active.length === 1 && l.active[0].call.callId === wa.call.callId, "used + closed cards gone");
  must(l.recent.length === 3, "recent calls keeps all three");
  const st = Object.fromEntries(l.recent.map((r) => [r.call.callId, r.call.status]));
  must(st[mob.call.callId] === "used" && st[land.call.callId] === "dismissed", "recent shows used / closed");

  // A closed call used later from Recent calls becomes "used".
  markCall(shop, land.call.callId, "used");
  must(listCalls(shop, { recent: true }).recent.find((r) => r.call.callId === land.call.callId).call.status === "used", "missed call used from Recent -> used");

  // Old ringing calls go quiet after a few minutes; the newest stays.
  const later = Date.now() + CALL_ACTIVE_MS + 60000;
  recordIncomingCaller(shop, { phone: "39990001", source: "usb-modem" });
  must(listCalls(shop, { now: later }).active.length === 1, "older ringing card goes to Recent after a few minutes, newest stays");

  // Old screens: clear without an id closes the newest ringing card and the latest caller.
  must(getLatestCaller(shop).call?.phone === "39990001", "latest caller still works");
  clearLatestCaller(shop);
  must(getLatestCaller(shop).call === null, "old clear empties latest");
  must(!listCalls(shop).active.some((p) => p.call.phone === "39990001"), "old clear closes newest card");

  // Only the last 20 are kept.
  for (let i = 0; i < 25; i++) recordIncomingCaller(shop, { phone: `3900${String(1000 + i)}`, source: "mobile" });
  must(listCalls(shop, { recent: true }).recent.length === 20, "keeps the last 20 calls");

  let threw = false;
  try { markCall(shop, "call_missing", "used"); } catch (err) { threw = err.status === 404; }
  must(threw, "unknown call id -> 404");
  console.log(JSON.stringify({ ok: true }));
} finally {
  closeDatabase();
}
