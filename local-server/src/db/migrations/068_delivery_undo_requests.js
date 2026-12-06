/**
 * Rider asks the shop to undo "Delivered" (marked by mistake) from the rider app.
 * Stored here from the cloud bridge; the cashier allows (→ Undo delivered) or
 * refuses in the 🔔 rider requests panel; the answer goes back to the rider app.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS delivery_undo_requests (
      shop_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      cloud_doc_id TEXT NOT NULL DEFAULT '',
      driver_user_id TEXT NOT NULL DEFAULT '',
      rider_name TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
      requested_at TEXT NOT NULL,
      decided_by_user_id TEXT,
      decided_at TEXT,
      note TEXT NOT NULL DEFAULT '',
      decision_sent INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (shop_id, request_id),
      FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_delivery_undo_requests_open ON delivery_undo_requests (shop_id, status);
  `);
}
