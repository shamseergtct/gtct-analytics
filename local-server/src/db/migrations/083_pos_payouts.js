/**
 * Money paid out at the shop (Admin): Quick payout now; office completes the
 * details (supplier, category, bill no.) later. One payout can be paid from
 * several accounts (drawer cash, petty cash, operational bank accounts).
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pos_payouts (
      payout_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      payout_no INTEGER NOT NULL,
      business_date TEXT NOT NULL,
      shift_id TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('PURCHASE', 'EXPENSE', 'SALARY', 'OTHER')),
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      currency_code TEXT,
      note TEXT NOT NULL DEFAULT '',
      doc_id TEXT,
      source TEXT NOT NULL DEFAULT 'POS' CHECK (source IN ('POS', 'OFFICE')),
      details_status TEXT NOT NULL DEFAULT 'NEEDS_DETAILS' CHECK (details_status IN ('NEEDS_DETAILS', 'COMPLETE')),
      party_name TEXT NOT NULL DEFAULT '',
      party_ref TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      bill_no TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
      cancel_reason TEXT,
      cancelled_by_user_id TEXT,
      cancelled_at TEXT,
      submission_id TEXT,
      created_by_user_id TEXT,
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (shop_id, payout_no)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pos_payouts_submission ON pos_payouts (shop_id, submission_id) WHERE submission_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_pos_payouts_date ON pos_payouts (shop_id, business_date);
    CREATE TABLE IF NOT EXISTS pos_payout_parts (
      payout_id TEXT NOT NULL REFERENCES pos_payouts (payout_id),
      line_no INTEGER NOT NULL,
      account TEXT NOT NULL CHECK (account IN ('CASH', 'PETTY', 'BANK')),
      bank_account_id TEXT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      PRIMARY KEY (payout_id, line_no)
    );
  `);
}
