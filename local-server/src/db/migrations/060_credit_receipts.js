/**
 * Credit receipts: money a credit customer pays later against bills that were
 * put on credit. The original bills keep their credit allocation (it was a
 * credit sale on that day); a receipt line records how much of each bill's
 * credit has been collected, and when / how (cash or bank account).
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS credit_receipts (
      receipt_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      receipt_no INTEGER NOT NULL,
      customer_id TEXT NOT NULL,
      business_date TEXT NOT NULL,
      business_shift_id TEXT,
      currency_code TEXT NOT NULL,
      cash_cents INTEGER NOT NULL CHECK (cash_cents >= 0),
      bank_cents INTEGER NOT NULL CHECK (bank_cents >= 0),
      bank_account_id TEXT,
      total_cents INTEGER NOT NULL CHECK (total_cents > 0 AND total_cents = cash_cents + bank_cents),
      note TEXT NOT NULL DEFAULT '',
      submission_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
      created_by_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      cancelled_by_user_id TEXT,
      cancelled_at TEXT,
      cancel_reason TEXT,
      CHECK ((bank_cents = 0 AND bank_account_id IS NULL) OR (bank_cents > 0 AND bank_account_id IS NOT NULL)),
      UNIQUE (shop_id, receipt_no),
      UNIQUE (shop_id, submission_id)
    );
    CREATE INDEX IF NOT EXISTS idx_credit_receipts_customer ON credit_receipts (shop_id, customer_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_credit_receipts_date ON credit_receipts (shop_id, business_date);
    CREATE TABLE IF NOT EXISTS credit_receipt_lines (
      receipt_id TEXT NOT NULL REFERENCES credit_receipts(receipt_id) ON DELETE RESTRICT,
      order_id TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      PRIMARY KEY (receipt_id, order_id)
    );
    CREATE INDEX IF NOT EXISTS idx_credit_receipt_lines_order ON credit_receipt_lines (order_id);
  `);
}
