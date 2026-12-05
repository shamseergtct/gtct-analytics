/**
 * Admin "Call back" on a delivery order:
 *   UNDO_DELIVERED  delivered → back to out for delivery (same rider)
 *   RECALL          rider removed → back to ready for delivery
 * One row per call back (history for reports, and the id the rider app uses
 * to reopen a delivered order exactly once).
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS delivery_callbacks (
      callback_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('UNDO_DELIVERED', 'RECALL')),
      rider_user_id TEXT NOT NULL DEFAULT '',
      rider_name TEXT NOT NULL DEFAULT '',
      from_status TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL,
      by_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_delivery_callbacks_order ON delivery_callbacks (shop_id, order_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_delivery_callbacks_created ON delivery_callbacks (shop_id, created_at);
  `);
}
