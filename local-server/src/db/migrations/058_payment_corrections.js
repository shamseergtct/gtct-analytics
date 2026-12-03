/**
 * Edit payment: when a cashier/admin changes how an order was paid
 * (e.g. Cash -> Bank or Credit), the replaced payment rows are kept here
 * (never lost) and the new payment is recorded as a normal allocation.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS order_payment_corrections (
      correction_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      old_payment_json TEXT NOT NULL,
      new_payment_json TEXT NOT NULL DEFAULT '{}',
      new_submission_id TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL,
      created_by_user_id TEXT NOT NULL,
      created_by_role TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_payment_corrections_order
      ON order_payment_corrections (shop_id, order_id, created_at);
  `);
}
