/**
 * Call back window (Orders → Details → ↩ Call back) now also records:
 *   CHANGE_RIDER    taken from the rider and given to another rider
 *   EDIT_ORDER      taken from the rider and back to Pending to edit
 *   CHANGE_PAYMENT  how the bill was paid was changed (rider stays)
 * The kind CHECK on delivery_callbacks is widened (table rebuilt, rows kept).
 */
export function up(db) {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'delivery_callbacks'`).get();
  if (!row || /CHANGE_PAYMENT/.test(row.sql || "")) return;
  const before = db.prepare(`SELECT COUNT(*) AS n FROM delivery_callbacks`).get().n;
  db.exec(`
    CREATE TABLE delivery_callbacks_v2 (
      callback_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('UNDO_DELIVERED', 'RECALL', 'CHANGE_RIDER', 'EDIT_ORDER', 'CHANGE_PAYMENT')),
      rider_user_id TEXT NOT NULL DEFAULT '',
      rider_name TEXT NOT NULL DEFAULT '',
      from_status TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL,
      by_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      new_rider_user_id TEXT NOT NULL DEFAULT '',
      new_rider_name TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE CASCADE
    );
    INSERT INTO delivery_callbacks_v2
      (callback_id, shop_id, order_id, kind, rider_user_id, rider_name, from_status, reason, by_user_id, created_at)
      SELECT callback_id, shop_id, order_id, kind, rider_user_id, rider_name, from_status, reason, by_user_id, created_at
      FROM delivery_callbacks;
  `);
  const after = db.prepare(`SELECT COUNT(*) AS n FROM delivery_callbacks_v2`).get().n;
  if (after !== before) throw new Error(`Call back copy mismatch (${after} vs ${before}); migration stopped.`);
  db.exec(`
    DROP TABLE delivery_callbacks;
    ALTER TABLE delivery_callbacks_v2 RENAME TO delivery_callbacks;
    CREATE INDEX IF NOT EXISTS idx_delivery_callbacks_order ON delivery_callbacks (shop_id, order_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_delivery_callbacks_created ON delivery_callbacks (shop_id, created_at);
  `);
}
