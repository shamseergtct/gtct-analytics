/** Money count alerts from the office (open ones), replaced on each office check; the shop admin replies. */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS count_alerts (
      shift_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      business_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '',
      lines_json TEXT NOT NULL DEFAULT '[]',
      thread_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );
  `);
}
