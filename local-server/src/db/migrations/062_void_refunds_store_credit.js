/**
 * Paid-invoice void: record how shop money is returned (cash / bank / store credit),
 * and keep a customer store-credit balance that can be redeemed later.
 */
export function up(db) {
  const cols = new Set(
    db.prepare(`PRAGMA table_info(order_void_events)`).all().map((c) => c.name)
  );
  const add = (name, ddl) => {
    if (!cols.has(name)) db.exec(`ALTER TABLE order_void_events ADD COLUMN ${ddl}`);
  };
  add("paid_cash_cents", "paid_cash_cents INTEGER NOT NULL DEFAULT 0");
  add("paid_bank_cents", "paid_bank_cents INTEGER NOT NULL DEFAULT 0");
  add("paid_credit_cents", "paid_credit_cents INTEGER NOT NULL DEFAULT 0");
  add("refund_cash_cents", "refund_cash_cents INTEGER NOT NULL DEFAULT 0");
  add("refund_bank_cents", "refund_bank_cents INTEGER NOT NULL DEFAULT 0");
  add("refund_bank_account_id", "refund_bank_account_id TEXT");
  add("refund_store_credit_cents", "refund_store_credit_cents INTEGER NOT NULL DEFAULT 0");
  add("refund_customer_id", "refund_customer_id TEXT");

  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_store_credits (
      credit_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('VOID_REFUND')),
      source_order_id TEXT,
      currency_code TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      remaining_cents INTEGER NOT NULL CHECK (remaining_cents >= 0 AND remaining_cents <= amount_cents),
      note TEXT NOT NULL DEFAULT '',
      created_by_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_store_credits_customer
      ON customer_store_credits (shop_id, customer_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_store_credits_order
      ON customer_store_credits (shop_id, source_order_id);
  `);
}
