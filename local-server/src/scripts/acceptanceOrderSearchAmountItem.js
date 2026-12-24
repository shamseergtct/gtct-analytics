/**
 * Orders search by bill amount and item name — isolated TEST-only regression.
 * Disposable SQLite DB and HTTP listener; no live data, no money or settlement actions.
 *  - Text WITH a dot ("2.500", "BD 2.5") searches the exact bill total.
 *  - Whole numbers stay token / invoice / phone search ("1" is never 1.000).
 *  - Words also search item names and sizes on the bill ("burger", "chicken shaw").
 *  - Each result says why it matched (order.matched.text).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, ensureDataDirs } from "../config.js";
import { openDatabase, runMigrations, getDb, closeDatabase } from "../db/db.js";
import { initLogger } from "../util/logger.js";
import { seedSampleData } from "../seed/sampleData.js";
import { createServer } from "../http/server.js";
import { httpJson, openRoleSessions } from "./testHttp.js";

const PORT = 19047;
let passed = 0;
function check(condition, name) {
  if (!condition) throw new Error(`FAIL ${name}`);
  passed += 1;
  console.log(`PASS ${name}`);
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "gtct-amount-item-search-"));
  process.env.GTCT_LOCAL_DATA_DIR = temp;
  process.env.GTCT_LOCAL_HOST = "127.0.0.1";
  process.env.GTCT_LOCAL_PORT = String(PORT);
  for (const k of [
    "GTCT_TLS_CERT_FILE", "GTCT_TLS_KEY_FILE", "GTCT_ALLOW_LAN_BIND",
    "GTCT_ENABLE_LAN_LISTENER", "GTCT_LAN_BIND_ADDRESS",
    "GTCT_ENABLE_PHYSICAL_PRINT", "GTCT_LOCAL_OPERATING_MODE",
    "GTCT_TEST_BACKUP_DIR", "GTCT_ENABLE_TEST_AUTO_BACKUP",
  ]) delete process.env[k];
  const config = loadConfig({ mode: "http" });
  check(config.operatingMode === "TEST" && config.loopback && !config.physicalPrintEnabled &&
    path.resolve(config.dbPath).startsWith(path.resolve(temp) + path.sep), "disposable-test-only");
  ensureDataDirs(config);
  initLogger(config.logDir);
  let server;
  try {
    openDatabase(config.dbPath);
    await runMigrations(getDb());
    seedSampleData(config);
    server = createServer(config);
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.port, config.host, resolve);
    });
    const { admin, device } = await openRoleSessions(PORT, config.testTenantId);

    let seq = 0;
    async function createOrder(submission, lines) {
      const result = await httpJson(PORT, "POST", "/v1/test-orders", device, {
        orderNumber: `SEARCH-NO-${++seq}`,
        submissionId: submission,
        orderType: "TAKEAWAY",
        lines,
      });
      if (result.status !== 201) throw new Error(`Create ${submission}: ${result.json?.error}`);
      return result.json.order;
    }
    async function find(q) {
      const result = await httpJson(PORT, "GET", `/v1/order-register?q=${encodeURIComponent(q)}`, admin);
      if (result.status !== 200) throw new Error(`Search ${q}: ${result.json?.error}`);
      return result.json.orders;
    }
    const ids = (rows) => rows.map((r) => r.orderId).sort().join();

    const juice = await createOrder("search-a1", [{ itemId: "item_orange_juice", quantity: 1 }]);
    const burger = await createOrder("search-b1", [{ itemId: "item_chicken_burger", quantity: 2 }]);
    const shawarma = await createOrder("search-c1", [{ itemId: "item_chicken_shawarma", quantity: 1 }]);
    const dec = Number(burger.currency_decimals ?? 3);
    const fmt = (cents) => (Number(cents) / 10 ** dec).toFixed(dec);
    check(new Set([juice.total_cents, burger.total_cents, shawarma.total_cents].map(Number)).size === 3, "three-different-totals");

    // Amount: exact total, written with the shop's decimals.
    const byAmount = await find(fmt(burger.total_cents));
    check(ids(byAmount) === burger.order_id, "amount-with-dot-finds-that-bill");
    check(byAmount[0].matched?.kind === "total" && byAmount[0].matched.text === `Total ${fmt(burger.total_cents)}`, "amount-tag-says-total");
    // Same amount with fewer decimals and with "BD".
    const short = fmt(burger.total_cents).replace(/0+$/, "").replace(/\.$/, ".");
    check(ids(await find(short)) === burger.order_id, `short-amount-${short}`);
    check(ids(await find(`BD ${fmt(burger.total_cents)}`)) === burger.order_id, "bd-prefix-amount");
    check((await find("999.990")).length === 0, "unknown-amount-finds-nothing");
    check((await find("1.2345")).length === 0 || dec >= 4, "too-many-decimals-is-not-an-amount");

    // Whole numbers keep their old meaning (token), never an amount.
    const tokenOne = await find("1");
    check(tokenOne.some((r) => r.orderId === juice.order_id && r.matched?.kind === "token"), "whole-number-is-still-the-token");
    check(!tokenOne.some((r) => r.matched?.kind === "total"), "whole-number-is-never-an-amount");

    // Item names (and words in order).
    const byItem = await find("burger");
    check(ids(byItem) === burger.order_id, "item-word-finds-the-bill");
    check(/^Item: /.test(byItem[0].matched?.text || "") && /burger/i.test(byItem[0].matched.text), "item-tag-names-the-item");
    check(ids(await find("chicken shaw")) === shawarma.order_id, "two-words-in-order");
    check(ids(await find("CHICKEN")) === [burger.order_id, shawarma.order_id].sort().join(), "item-search-ignores-case");
    check((await find("pizza")).length === 0, "unknown-item-finds-nothing");

    // Old searches unchanged.
    const byInvoice = await find(juice.order_number);
    check(byInvoice.some((r) => r.orderId === juice.order_id && r.matched?.kind === "invoice"), "invoice-search-unchanged");

    const totals = getDb().prepare("SELECT COUNT(*) AS n FROM order_settlements").get();
    check(totals.n === 0, "no-settlement-writes");
    const pub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public");
    check(fs.readFileSync(path.join(pub, "orders.js"), "utf8").includes('class="order-match"'), "ui-shows-why-it-matched");
    check(fs.readFileSync(path.join(pub, "orders.html"), "utf8").includes("item, amount 2.500"), "ui-hint-mentions-item-and-amount");
    console.log(`Amount and item search ${passed} passed (temporary TEST SQLite only, no financial changes)`);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    closeDatabase();
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
