/**
 * Office money-count questions, answered at the shop (Admin, only for a shift the office asked about):
 *  - count_corrections: closing count changed later (old and new amounts kept, with the reason)
 *  - count_differences: a difference accepted with a type and reason (expected = counted for that account)
 *  - count_reply_outbox: answers to the office waiting for the internet
 *  - added_later_at on pay outs / transfers: entered later into a closed shift
 */
function ensureColumn(db, table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (cols.length && !cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS count_corrections (
      correction_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      shift_id TEXT NOT NULL,
      business_date TEXT NOT NULL,
      old_json TEXT NOT NULL,
      new_json TEXT NOT NULL,
      reason TEXT NOT NULL,
      by_user_id TEXT,
      by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_count_corrections_shift ON count_corrections(shift_id);
    CREATE TABLE IF NOT EXISTS count_differences (
      diff_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      shift_id TEXT NOT NULL,
      business_date TEXT NOT NULL,
      account_key TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL,
      diff_type TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      by_user_id TEXT,
      by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_count_differences_shift ON count_differences(shift_id, status);
    CREATE TABLE IF NOT EXISTS count_reply_outbox (
      reply_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      shift_id TEXT NOT NULL,
      text TEXT NOT NULL,
      by_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  ensureColumn(db, "pos_payouts", "added_later_at", "added_later_at TEXT");
  ensureColumn(db, "pos_transfers", "added_later_at", "added_later_at TEXT");
}
