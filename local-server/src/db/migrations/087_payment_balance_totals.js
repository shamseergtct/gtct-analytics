/**
 * Repair: payment rows whose bill total was left from before an edit (a payment saved
 * before the bill changed). The live payment math was right; the delivery and
 * settlement screens read this table. Total, balance and status follow the bill now.
 */
export function up(db) {
  const has = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'order_payment_balances'`).get();
  if (!has) return;
  db.exec(`
    UPDATE order_payment_balances
       SET order_total_cents = (SELECT o.total_cents FROM orders o WHERE o.order_id = order_payment_balances.order_id),
           balance_cents = MAX(0, (SELECT o.total_cents FROM orders o WHERE o.order_id = order_payment_balances.order_id) - paid_cents),
           payment_status = CASE WHEN paid_cents >= (SELECT o.total_cents FROM orders o WHERE o.order_id = order_payment_balances.order_id)
                                 THEN 'PAID' ELSE 'UNPAID' END
     WHERE EXISTS (SELECT 1 FROM orders o WHERE o.order_id = order_payment_balances.order_id
                     AND o.status = 'OPEN' AND o.total_cents <> order_payment_balances.order_total_cents);
  `);
}
