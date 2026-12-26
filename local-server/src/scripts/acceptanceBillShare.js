/**
 * Send bill to customer — isolated TEST-only regression.
 * Disposable SQLite DB and HTTP listener; no live data. Read-only endpoint: nothing changes.
 *  - The shared bill is the cashier receipt text (same builder as the printer).
 *  - Unpaid bill gets an "AMOUNT DUE" line; a paid bill does not.
 *  - Phone becomes a WhatsApp number (8 digits → 973…).
 *  - Voided bill is refused; sign-in required; nothing is written.
 *  - A voided bill sits with Done on the Orders board, not Pending.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, ensureDataDirs } from "../config.js";
import { openDatabase, runMigrations, getDb } from "../db/db.js";
import { initLogger } from "../util/logger.js";
import { seedSampleData } from "../seed/sampleData.js";
import { createServer } from "../http/server.js";
import { httpJson, openRoleSessions } from "./testHttp.js";
import { whatsappDigits } from "../services/billShare.js";

const PORT = 19048;
let passed = 0;
function check(condition, name) {
  if (!condition) throw new Error(`FAIL ${name}`);
  passed += 1;
  console.log(`PASS ${name}`);
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "gtct-bill-share-"));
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
    const db = getDb();

    // Phone → WhatsApp number.
    check(whatsappDigits("3345 0414") === "97333450414", "8-digit-gets-973");
    check(whatsappDigits("+973 3345-0414") === "97333450414", "plus-973-kept");
    check(whatsappDigits("0097333450414") === "97333450414", "00-prefix-dropped");
    check(whatsappDigits("12") === "" && whatsappDigits("") === "", "too-short-is-empty");

    async function createOrder(submission, lines) {
      const r = await httpJson(PORT, "POST", "/v1/test-orders", device, {
        orderNumber: `SHARE-${submission}`, submissionId: submission, orderType: "TAKEAWAY", lines,
      });
      if (r.status !== 201) throw new Error(`Create ${submission}: ${r.json?.error}`);
      return r.json.order;
    }
    const share = (id, who = admin) => httpJson(PORT, "GET", `/v1/orders/${encodeURIComponent(id)}/bill-share`, who);

    const unpaid = await createOrder("share-unpaid-1", [{ itemId: "item_chicken_burger", quantity: 2 }]);
    const dec = Number(unpaid.currency_decimals ?? 3);
    const fmt = (c) => (Number(c) / 10 ** dec).toFixed(dec);
    db.prepare("UPDATE orders SET customer_phone = ? WHERE order_id = ?").run("3345 0414", unpaid.order_id);
    const before = db.prepare("SELECT updated_at FROM orders WHERE order_id = ?").get(unpaid.order_id).updated_at;
    const jobsBefore = db.prepare("SELECT COUNT(*) n FROM print_jobs").get().n;

    check((await share(unpaid.order_id, null)).status === 401, "sign-in-required");
    const a = await share(unpaid.order_id);
    check(a.status === 200, "unpaid-bill-share-ok");
    check(a.json.orderNumber === unpaid.order_number && a.json.whatsapp === "97333450414", "number-and-whatsapp");
    check(/TOTAL/.test(a.json.text) && a.json.text.includes(fmt(unpaid.total_cents)), "receipt-has-total");
    check(/Chicken Burger/i.test(a.json.text), "receipt-has-item");
    check(a.json.text.includes(`AMOUNT DUE`) && a.json.paymentStatus === "UNPAID", "unpaid-shows-amount-due");
    check(a.json.caption.includes(unpaid.order_number) && a.json.caption.includes(fmt(unpaid.total_cents)), "caption");
    check(db.prepare("SELECT updated_at FROM orders WHERE order_id = ?").get(unpaid.order_id).updated_at === before &&
      db.prepare("SELECT COUNT(*) n FROM print_jobs").get().n === jobsBefore, "nothing-written");

    // Same text as the cashier printer would print (bill body identical apart from the added due line).
    const paid = await createOrder("share-paid-01", [{ itemId: "item_orange_juice", quantity: 1 }]);
    const pay = await httpJson(PORT, "POST", `/v1/orders/${paid.order_id}/settlements`, device, {
      submissionId: "share-pay-cash-1", tender: "CASH", amountCents: paid.total_cents, currencyCode: paid.currency_code,
    });
    check(pay.status === 201, "cash-payment-recorded");
    const b = await share(paid.order_id);
    check(b.status === 200 && b.json.paymentStatus === "PAID", "paid-bill-share-ok");
    check(!b.json.text.includes("AMOUNT DUE"), "paid-has-no-amount-due");
    check(/PAID/.test(b.json.text), "paid-receipt-says-paid");
    check(b.json.whatsapp === "", "no-phone-no-whatsapp");

    // Designed customer copy: same total as the receipt, navy by default, nothing local unless set.
    const inv = a.json.invoice;
    check(inv && inv.total === a.json.totalFormatted && a.json.text.includes(inv.total), "invoice-total-matches-receipt");
    check(inv.color === "#0f3d5e" && inv.shop.localTitle === "" && inv.localThanks === "", "default-navy-no-local-lines");
    check(inv.items.length === 1 && inv.items[0].qty === 2 && /Chicken Burger/i.test(inv.items[0].name), "invoice-items");
    check(inv.status.kind === "due" && b.json.invoice.status.kind === "paid" && /Cash/.test(b.json.invoice.status.detail), "invoice-status-paid-or-due");
    check(inv.logoUrl === "", "no-logo-when-none-uploaded");
    // Settings: colour + local lines (any language), saved by admin only.
    const bad = await httpJson(PORT, "PUT", "/v1/shop-settings", admin, { customerCopy: { color: "red" } });
    check(bad.status === 400, "bad-colour-refused");
    const put = await httpJson(PORT, "PUT", "/v1/shop-settings", admin, {
      customerCopy: { color: "#7A1F2B", localTitle: "ടാക്സ് ഇൻവോയ്സ്", localThanks: "നന്ദി\nvisit" },
    });
    check(put.status === 200 && put.json.shop?.customerCopy?.color === "#7a1f2b", "copy-settings-saved");
    check((await httpJson(PORT, "PUT", "/v1/shop-settings", device, { customerCopy: { color: "#14532d" } })).status === 403, "cashier-cannot-change-copy");
    const c2 = (await share(paid.order_id)).json.invoice;
    check(c2.color === "#7a1f2b" && c2.shop.localTitle === "ടാക്സ് ഇൻവോയ്സ്" && c2.localThanks === "നന്ദി visit", "bill-uses-copy-settings");
    const other = await httpJson(PORT, "PUT", "/v1/shop-settings", admin, { receipt: { footer: "Come again" } });
    check(other.status === 200 && other.json.shop.customerCopy.color === "#7a1f2b", "other-saves-keep-copy-settings");

    // VAT shop (included and added): VAT line and total match the printed receipt.
    for (const mode of ["inclusive", "exclusive"]) {
      const t = await httpJson(PORT, "PUT", "/v1/shop-settings", admin, { taxEnabled: true, taxName: "VAT", taxRatePercent: "10", taxMode: mode, taxRegistrationNumber: "220016728600002" });
      check(t.status === 200 && t.json.shop.taxEnabled, `vat-${mode}-on`);
      const o = await createOrder(`share-vat-${mode}`, [{ itemId: "item_chicken_burger", quantity: 1 }, { itemId: "item_orange_juice", quantity: 2 }]);
      const r = (await share(o.order_id)).json;
      const vat = r.invoice.sums.find((x) => /^VAT 10%/.test(x.label));
      check(r.invoice.shop.title === "TAX INVOICE" && r.invoice.shop.regs.some((x) => x.includes("220016728600002")), `vat-${mode}-title-and-number`);
      check(vat && r.text.includes(vat.value) && r.text.includes(r.invoice.total) && Number(o.tax_cents) > 0, `vat-${mode}-matches-receipt`);
    }

    check((await share("no-such-order")).status === 404, "unknown-order-404");
    db.prepare("UPDATE orders SET status = 'VOID' WHERE order_id = ?").run(unpaid.order_id);
    const v = await share(unpaid.order_id);
    check(v.status === 409 && v.json.code === "ORDER_VOID", "void-refused");

    // A voided bill is finished business: Orders board counts it with Done, never Pending.
    const board = await httpJson(PORT, "GET", "/v1/order-monitor?period=all&lane=pending", admin);
    check(board.status === 200 && !board.json.orders.some((o) => o.orderId === unpaid.order_id), "void-not-in-pending");
    const done = await httpJson(PORT, "GET", "/v1/order-monitor?period=all&lane=done", admin);
    check(done.json.orders.some((o) => o.orderId === unpaid.order_id && o.boardLane === "done"), "void-counted-as-done");

    console.log(`\nacceptanceBillShare: ${passed} checks passed`);
  } finally {
    if (server) await new Promise((r) => server.close(r));
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err.stack || err.message);
  process.exit(1);
});
