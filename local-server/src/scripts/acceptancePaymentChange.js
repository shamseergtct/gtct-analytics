/**
 * Customer paid more than the bill by bank and got the extra back in cash (or the other way):
 * the bill keeps its own part, the change is a linked transfer, a note is required. TEST only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { httpJson, openRoleSessions } from './testHttp.js';
import { getShopReports } from '../services/reports.js';
import { buildDayFile } from '../services/cloudDayClose.js';
import { renderTicketText } from '../print/ticketFormat.js';

process.env.GTCT_LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-chg-'));
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19161';
for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config = loadConfig({ mode: 'http' });
let server; let passed = 0; let seq = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }
const api = (m, e, c, b) => httpJson(config.port, m, e, c, b);
const sid = (t) => `chg-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config); initLogger(config.logDir); openDatabase(config.dbPath);
  await runMigrations(getDb()); seedSampleData(config);
  server = createServer(config);
  await new Promise((y, n) => { server.once('error', n); server.listen(config.port, config.host, y); });
  const { admin, device: cashier } = await openRoleSessions(config.port, config.testTenantId);
  const db = getDb(); const shop = config.testTenantId;
  const bank = (await api('POST', '/v1/bank-accounts', admin, { displayName: 'Benefit', bankName: 'B', accountType: 'OPERATIONAL', isActive: true })).json.account.accountId;
  const newOrder = async () => (await api('POST', '/v1/test-orders', admin, { submissionId: sid('o'), orderType: 'TAKEAWAY', lines: [{ itemId: 'item_chicken_burger', quantity: 1 }] })).json.order;
  const pay = (o, who, body) => api('POST', `/v1/orders/${o.order_id}/payment-allocations`, who, { submissionId: sid('p'), creditCents: 0, currencyCode: o.currency_code, printCashier: false, ...body });

  // ---- Paid by bank 50.00 for the bill, change given in cash.
  const o1 = await newOrder();
  const T = o1.total_cents; const X = 3200; // extra given back
  let r = await pay(o1, cashier, { cashCents: 0, bankCents: T, bankAccountId: bank, changeCents: X, changeFrom: 'CASH', changeNote: '' });
  must(r.status === 400 && r.json.code === 'CHANGE_NOTE_REQUIRED', 'note required ' + JSON.stringify(r.json));
  r = await pay(o1, cashier, { cashCents: T, bankCents: 0, changeCents: X, changeFrom: 'CASH', changeNote: 'paid by bank' });
  must(r.status === 400 && r.json.code === 'CHANGE_INVALID', 'cash change needs a bank payment');
  r = await pay(o1, cashier, { cashCents: 0, bankCents: T, bankAccountId: bank, changeCents: X, changeFrom: 'CASH', changeNote: 'x', advanceInBankCents: 100, advanceInCustomerId: 'c1' });
  must(r.status === 400, 'not with advance');
  pass('rules');

  const submissionId = sid('ok');
  const body = { submissionId, cashCents: 0, bankCents: T, bankAccountId: bank, creditCents: 0, currencyCode: o1.currency_code, printCashier: false,
    changeCents: X, changeFrom: 'CASH', changeNote: 'Paid by Benefit, change in cash' };
  r = await api('POST', `/v1/orders/${o1.order_id}/payment-allocations`, cashier, body);
  must(r.status < 300, 'cashier can take it ' + JSON.stringify(r.json));
  const again = await api('POST', `/v1/orders/${o1.order_id}/payment-allocations`, cashier, body);
  must(again.status < 300, 'same request again is fine');
  const trs = db.prepare(`SELECT * FROM pos_transfers WHERE order_id = ?`).all(o1.order_id);
  must(trs.length === 1 && trs[0].from_account === 'DRAWER' && trs[0].to_account === 'BANK' && trs[0].to_bank_id === bank && trs[0].amount_cents === X,
    'one linked Drawer → Bank transfer ' + JSON.stringify(trs));
  must(trs[0].note.includes('Change for bill') && trs[0].note.includes('Paid by Benefit'), 'transfer note explains');
  const list = (await api('GET', `/v1/orders/${o1.order_id}/payment-allocations`, admin)).json;
  must(list.summary.paymentStatus === 'PAID' && list.summary.bankCents === T && list.allocations[0].changeCents === X && list.allocations[0].changeFrom === 'CASH',
    'bill paid by its own part, change shown ' + JSON.stringify(list.allocations[0]));
  pass('bank-paid-cash-change');

  // Money: drawer −X, bank +T+X.
  const rep = getShopReports(shop, {});
  const bankRow = (rep.bankAccounts || []).find((b) => b.accountId === bank);
  must(rep.cashInHand.transfersCents === -X, 'drawer shows the change out ' + rep.cashInHand.transfersCents);
  must(Number(bankRow.totalCents || 0) + Number(bankRow.transferCents || 0) === T + X, `bank shows ${T + X} in (${bankRow.totalCents}+${bankRow.transferCents})`);
  pass('drawer-and-bank-right');

  // Receipt: real payment, then the change.
  const text = renderTicketText('CASHIER', { orderNumber: '001', lines: [], totalCents: T, currencyCode: 'QAR', currencyDecimals: 2,
    paymentConfirmed: true, paymentSummary: { paymentStatus: 'PAID', paidCents: T, cashCents: 0, bankCents: T, creditCents: 0, changeCashCents: X, changeBankCents: 0 } });
  must(/Bank\s+\S*\s*[\d.]*/.test(text) && text.includes('Change given (cash)'), 'receipt shows change\n' + text);
  must(text.includes(((T + X) / 100).toFixed(2)), 'receipt shows the bank amount really paid');
  pass('receipt');

  // ---- Paid cash, change sent back by bank.
  const o2 = await newOrder();
  r = await pay(o2, admin, { cashCents: o2.total_cents, bankCents: 0, changeCents: 500, changeFrom: 'BANK', changeNote: 'Sent back by Benefit' });
  must(r.status === 400 && r.json.code === 'BANK_REQUIRED', 'bank account needed');
  r = await pay(o2, admin, { cashCents: o2.total_cents, bankCents: 0, changeCents: 500, changeFrom: 'BANK', changeBankAccountId: bank, changeNote: 'Sent back by Benefit' });
  must(r.status < 300, 'cash paid, bank change ' + JSON.stringify(r.json));
  const t2 = db.prepare(`SELECT * FROM pos_transfers WHERE order_id = ?`).get(o2.order_id);
  must(t2.from_account === 'BANK' && t2.from_bank_id === bank && t2.to_account === 'DRAWER' && t2.amount_cents === 500, 'Bank → Drawer transfer');
  pass('cash-paid-bank-change');

  // ---- Void the first bill: the bill part is returned (cash), the change transfer stays (it really happened).
  const upd = db.prepare(`SELECT updated_at FROM orders WHERE order_id = ?`).get(o1.order_id).updated_at;
  r = await api('POST', `/v1/orders/${o1.order_id}/void`, admin, { reason: 'Customer cancelled', confirmWord: 'VOID', expectedUpdatedAt: upd, refundCashCents: T, refundBankCents: 0, refundStoreCreditCents: 0 });
  must(r.status < 300, 'void with refund ' + JSON.stringify(r.json));
  must(db.prepare(`SELECT status FROM pos_transfers WHERE order_id = ?`).get(o1.order_id).status === 'ACTIVE', 'change transfer stays');
  pass('void-keeps-change');

  // ---- Office gets the transfers with their notes (no Analytics change needed).
  const day = db.prepare(`SELECT business_date FROM pos_transfers WHERE order_id = ?`).get(o2.order_id).business_date;
  const file = JSON.stringify(buildDayFile(shop, day));
  must(file.includes('Change for bill') && file.includes('CASH_TO_BANK') && file.includes('BANK_TO_CASH'), 'day file has both change transfers');
  pass('day-file');
  console.log(JSON.stringify({ ok: true, passed }));
} finally {
  server?.close();
}
