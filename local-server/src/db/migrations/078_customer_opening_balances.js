/**
 * Customer opening balance (as in GTCT Analytics parties):
 *   COLLECT = the customer owes the shop (old credit) → part of credit due,
 *             collected by credit receipts (receipt line order_id 'OB:<customer_id>')
 *   PAY     = the shop owes the customer → part of the customer's advance
 * Not sales and not cash. One row per customer; changes are audited.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_opening_balances (
      shop_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('COLLECT', 'PAY')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      as_of_date TEXT NOT NULL,
      currency_code TEXT,
      note TEXT NOT NULL DEFAULT '',
      updated_by_user_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (shop_id, customer_id)
    );
  `);
}
