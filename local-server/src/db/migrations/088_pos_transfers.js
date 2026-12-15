/**
 * Transfers between the shop's own accounts (Admin): drawer, locker, petty cash, banks.
 * Posted to Analytics Internal Transfers once, when the office sends the day back
 * (office_posted). Also: office entries remember the POS day they were pulled for
 * (cash posted on the office's open shift can carry another date).
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pos_transfers (
      transfer_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      transfer_no INTEGER NOT NULL,
      business_date TEXT NOT NULL,
      shift_id TEXT,
      from_account TEXT NOT NULL CHECK (from_account IN ('DRAWER', 'LOCKER', 'PETTY', 'BANK')),
      from_bank_id TEXT,
      to_account TEXT NOT NULL CHECK (to_account IN ('DRAWER', 'LOCKER', 'PETTY', 'BANK')),
      to_bank_id TEXT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency_code TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      doc_id TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
      cancel_reason TEXT,
      cancelled_by_user_id TEXT,
      cancelled_at TEXT,
      office_posted INTEGER NOT NULL DEFAULT 0,
      submission_id TEXT,
      created_by_user_id TEXT,
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (shop_id, transfer_no)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pos_transfers_submission ON pos_transfers(shop_id, submission_id) WHERE submission_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_pos_transfers_day ON pos_transfers(shop_id, business_date);
  `);
  const cols = db.prepare(`PRAGMA table_info(office_entries)`).all().map((c) => c.name);
  if (cols.length && !cols.includes("pull_day")) {
    db.exec(`ALTER TABLE office_entries ADD COLUMN pull_day TEXT NOT NULL DEFAULT '';
      UPDATE office_entries SET pull_day = business_date WHERE pull_day = '';
      CREATE INDEX IF NOT EXISTS idx_office_entries_pull ON office_entries(shop_id, pull_day);`);
  }
}
