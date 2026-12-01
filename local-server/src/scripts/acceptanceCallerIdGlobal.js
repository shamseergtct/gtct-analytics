/**
 * Caller ID matching for local and international callers (global shops).
 * Run: GTCT_OPERATING_MODE=TEST node src/scripts/acceptanceCallerIdGlobal.js
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, ensureDataDirs } from "../config.js";
import { openDatabase, closeDatabase, runMigrations, getDb } from "../db/db.js";
import { seedSampleData } from "../seed/sampleData.js";
import { initLogger } from "../util/logger.js";
import { createCustomer, findCustomerByPhone, phoneVariants } from "../services/customers.js";
import { recordIncomingCaller } from "../services/callerId.js";
import { updateShopSettings, getShopSettings } from "../services/shopSettings.js";

function must(ok, msg) { if (!ok) throw new Error(`FAIL: ${msg}`); console.log(`PASS ${msg}`); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gtct-callerid-"));
process.env.GTCT_LOCAL_DATA_DIR = tmp;
const config = loadConfig({ mode: "http" });
ensureDataDirs(config);
initLogger(config.logDir);
openDatabase(config.dbPath);
await runMigrations(getDb());
seedSampleData(config);
const shop = config.testTenantId;
const name = (c) => c?.name || null;
try {
  updateShopSettings(shop, { phoneCountryCode: "+973" });
  must(getShopSettings(shop).phoneCountryCode === "973", "setting saved as 973 (+ removed)");
  createCustomer(shop, { name: "Local Saved", phone: "3612 3456", blockNumber: "1", roadNumber: "1", buildingNumber: "1" });
  createCustomer(shop, { name: "Intl Saved", phone: "+973 3698 7654", blockNumber: "1", roadNumber: "1", buildingNumber: "1" });
  createCustomer(shop, { name: "UAE Customer", phone: "+971 50 123 4567", blockNumber: "1", roadNumber: "1", buildingNumber: "1" });
  createCustomer(shop, { name: "UK Customer", phone: "+44 20 7946 0958", blockNumber: "1", roadNumber: "1", buildingNumber: "1" });
  createCustomer(shop, { name: "India Local Style", phone: "0091 98765 43210", blockNumber: "1", roadNumber: "1", buildingNumber: "1" });

  must(name(findCustomerByPhone(shop, "36123456")) === "Local Saved", "local call, local saved");
  must(name(findCustomerByPhone(shop, "+97336123456")) === "Local Saved", "+973 call finds locally saved customer");
  must(name(findCustomerByPhone(shop, "0097336123456")) === "Local Saved", "00973 call finds locally saved customer");
  must(name(findCustomerByPhone(shop, "36987654")) === "Intl Saved", "local call finds +973 saved customer");
  must(name(findCustomerByPhone(shop, "00971501234567")) === "UAE Customer", "UAE caller (00971...)");
  must(name(findCustomerByPhone(shop, "+971501234567")) === "UAE Customer", "UAE caller (+971...)");
  must(name(findCustomerByPhone(shop, "971501234567")) === "UAE Customer", "UAE caller with + lost by the line");
  must(name(findCustomerByPhone(shop, "00442079460958")) === "UK Customer", "UK caller");
  must(name(findCustomerByPhone(shop, "+919876543210")) === "India Local Style", "India caller");
  must(findCustomerByPhone(shop, "+442036123456") === null, "foreign number with same last digits is NOT the Bahrain customer");
  must(findCustomerByPhone(shop, "+97136123456") === null, "other country, same local digits -> no match");
  must(findCustomerByPhone(shop, "39999999") === null, "unknown caller -> new");

  const r1 = recordIncomingCaller(shop, { phone: "00971501234567", source: "test" });
  must(r1.call.international === true && r1.call.e164 === "+971501234567" && r1.customer?.name === "UAE Customer", "popup: international flag + full number");
  const r2 = recordIncomingCaller(shop, { phone: "36123456", source: "test" });
  must(r2.call.international === false && r2.call.e164 === "+97336123456", "popup: local caller not international");

  // A UAE shop: local 050 numbers (trunk 0)
  updateShopSettings(shop, { phoneCountryCode: "971" });
  must(name(findCustomerByPhone(shop, "0501234567")) === "UAE Customer", "UAE shop: local 050... finds +971 customer");
  must(phoneVariants("0501234567", "971").includes("971501234567"), "trunk 0 removed");
  let threw = false;
  try { updateShopSettings(shop, { phoneCountryCode: "97a" }); } catch { threw = true; }
  must(threw, "bad country code refused");
  console.log(JSON.stringify({ ok: true }));
} finally {
  closeDatabase();
}
