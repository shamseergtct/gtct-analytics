/**
 * Credit receipts paid (fully or partly) from the customer's advance.
 * total_cents stays "money received now" (cash + bank) and may be 0 when the
 * whole receipt is paid from advance. Rebuilds the table to relax that CHECK;
 * every row and column is copied unchanged.
 */
export function up(db) {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='credit_receipts'`).get();
  if (!row || !/total_cents > 0 AND total_cents = cash_cents \+ bank_cents/.test(row.sql)) return;
  const cols = db.prepare(`PRAGMA table_info(credit_receipts)`).all().map((c) => c.name);
  if (!cols.includes("advance_cents")) {
    db.exec(`ALTER TABLE credit_receipts ADD COLUMN advance_cents INTEGER NOT NULL DEFAULT 0 CHECK (advance_cents >= 0)`);
  }
  const fk = db.pragma("foreign_keys", { simple: true });
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(`DROP TABLE IF EXISTS credit_receipts_next`);
      db.exec(`
        CREATE TABLE credit_receipts_next (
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
          total_cents INTEGER NOT NULL CHECK (total_cents >= 0 AND total_cents = cash_cents + bank_cents),
          note TEXT NOT NULL DEFAULT '',
          submission_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
          created_by_user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          cancelled_by_user_id TEXT,
          cancelled_at TEXT,
          cancel_reason TEXT,
          advance_cents INTEGER NOT NULL DEFAULT 0 CHECK (advance_cents >= 0),
          CHECK (total_cents + advance_cents > 0),
          CHECK ((bank_cents = 0 AND bank_account_id IS NULL) OR (bank_cents > 0 AND bank_account_id IS NOT NULL)),
          UNIQUE (shop_id, receipt_no),
          UNIQUE (shop_id, submission_id)
        );
        INSERT INTO credit_receipts_next
          (receipt_id, shop_id, receipt_no, customer_id, business_date, business_shift_id, currency_code,
           cash_cents, bank_cents, bank_account_id, total_cents, note, submission_id, status,
           created_by_user_id, created_at, cancelled_by_user_id, cancelled_at, cancel_reason, advance_cents)
        SELECT receipt_id, shop_id, receipt_no, customer_id, business_date, business_shift_id, currency_code,
           cash_cents, bank_cents, bank_account_id, total_cents, note, submission_id, status,
           created_by_user_id, created_at, cancelled_by_user_id, cancelled_at, cancel_reason, advance_cents
        FROM credit_receipts;
        DROP TABLE credit_receipts;
        ALTER TABLE credit_receipts_next RENAME TO credit_receipts;
        CREATE INDEX IF NOT EXISTS idx_credit_receipts_customer ON credit_receipts (shop_id, customer_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_credit_receipts_date ON credit_receipts (shop_id, business_date);
      `);
      const bad = db.prepare(`PRAGMA foreign_key_check(credit_receipt_lines)`).all();
      if (bad.length) throw new Error(`credit_receipt_lines lost its receipts (${bad.length})`);
    })();
  } finally {
    if (fk) db.pragma("foreign_keys = ON");
  }
}
