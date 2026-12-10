/**
 * Things the POS must send to GTCT Analytics and retries until they arrive:
 * DAY    = day summary + day file for a business date (sent when a shift closes)
 * BACKUP = weekly encrypted full backup (ref = ISO week, e.g. 2026-W50)
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cloud_outbox (
      item_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('DAY', 'BACKUP')),
      ref TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DONE')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      next_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      done_at TEXT,
      UNIQUE (shop_id, kind, ref)
    );
  `);
}
