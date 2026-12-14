/**
 * Money counts per shift (Admin): CLOSE = blind count at shift close, OPEN = opening
 * amounts at shift open (filled from the last close; a changed amount needs a note).
 * One line per account: DRAWER, LOCKER, PETTY, BANK:<account_id>. Expected amounts
 * are worked out only for GTCT Analytics, never shown at the POS.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shift_counts (
      count_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      shift_id TEXT NOT NULL,
      business_date TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('OPEN', 'CLOSE')),
      source TEXT NOT NULL DEFAULT 'ADMIN' CHECK (source IN ('ADMIN', 'AUTO')),
      note TEXT NOT NULL DEFAULT '',
      counted_by_user_id TEXT,
      counted_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (shift_id, kind)
    );
    CREATE INDEX IF NOT EXISTS idx_shift_counts_day ON shift_counts(shop_id, business_date);
    CREATE TABLE IF NOT EXISTS shift_count_lines (
      count_id TEXT NOT NULL,
      account_key TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      last_close_cents INTEGER,
      note TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (count_id, account_key)
    );
  `);
}
