/**
 * Shop-assigned riders: who in the shop gave the order to the rider
 * (empty when the rider took it from the rider app / delivery pool).
 */
export function up(db) {
  const cols = db.prepare(`PRAGMA table_info(order_delivery_claims)`).all();
  if (!cols.some((c) => c.name === "assigned_by_user_id")) {
    db.exec(`ALTER TABLE order_delivery_claims ADD COLUMN assigned_by_user_id TEXT NOT NULL DEFAULT ''`);
  }
}
