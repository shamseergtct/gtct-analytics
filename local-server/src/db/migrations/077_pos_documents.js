/**
 * Documents (bills, statements) scanned at the shop for the GTCT office.
 * Pages are kept as files in <data>/documents/<doc_id>/ until they reach the
 * cloud (Analytics Documents inbox); the row then holds the cloud id.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pos_documents (
      doc_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('PURCHASE', 'EXPENSE', 'BANK', 'SALARY', 'OTHER')),
      note TEXT NOT NULL DEFAULT '',
      pages_json TEXT NOT NULL,
      created_by_user_id TEXT,
      created_by_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      next_at TEXT,
      cloud_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      sent_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_pos_documents_shop ON pos_documents (shop_id, status, created_at);
  `);
}
