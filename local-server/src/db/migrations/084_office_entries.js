/**
 * Office entries from GTCT Analytics (purchases, expenses, payments, receipts),
 * pulled back to the POS: payout completions and money the office recorded for
 * the shop. Kept per Analytics record; the rows of a business date are replaced
 * when the office changes that date. Names and IDs only.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS office_entries (
      entry_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      entry_type TEXT NOT NULL CHECK (entry_type IN ('purchase', 'expense', 'payment', 'receipt')),
      category TEXT NOT NULL DEFAULT '',
      party_name TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL,
      mode TEXT NOT NULL DEFAULT '',
      bank_account_id TEXT NOT NULL DEFAULT '',
      bank_name TEXT NOT NULL DEFAULT '',
      business_date TEXT NOT NULL,
      pos_ref TEXT NOT NULL DEFAULT '',
      pos_payout_id TEXT NOT NULL DEFAULT '',
      bill_no TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'POSTED',
      synced_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_office_entries_day ON office_entries(shop_id, business_date);
    CREATE INDEX IF NOT EXISTS idx_office_entries_payout ON office_entries(shop_id, pos_payout_id) WHERE pos_payout_id <> '';

    CREATE TABLE IF NOT EXISTS office_sync_state (
      shop_id TEXT PRIMARY KEY,
      seen_json TEXT NOT NULL DEFAULT '{}',
      start_date TEXT NOT NULL,
      last_pull_at TEXT,
      last_ok_at TEXT,
      last_error TEXT
    );
  `);
}
