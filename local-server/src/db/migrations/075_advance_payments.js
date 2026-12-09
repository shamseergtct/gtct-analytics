/**
 * Advance given back to customers = PAYMENTS (P-00001 …), like receipts (R-…).
 * A payment can be cancelled by Admin (money goes back to the customer's advance).
 */
export function up(db) {
  const cols = new Set(db.prepare(`PRAGMA table_info(customer_advances)`).all().map((c) => c.name));
  const add = (name, ddl) => {
    if (!cols.has(name)) db.exec(`ALTER TABLE customer_advances ADD COLUMN ${ddl}`);
  };
  add("payment_no", "payment_no INTEGER");
  add("status", "status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED'))");
  add("cancelled_by_user_id", "cancelled_by_user_id TEXT");
  add("cancelled_at", "cancelled_at TEXT");
  add("cancel_reason", "cancel_reason TEXT");
  // Number the give-backs already made, oldest first.
  const shops = db.prepare(`SELECT DISTINCT shop_id FROM customer_advances WHERE kind = 'RETURN' AND payment_no IS NULL`).all();
  for (const { shop_id: shopId } of shops) {
    let n = Number(db.prepare(`SELECT COALESCE(MAX(payment_no), 0) AS n FROM customer_advances WHERE shop_id = ?`).get(shopId).n);
    for (const r of db.prepare(`SELECT advance_id FROM customer_advances WHERE shop_id = ? AND kind = 'RETURN' AND payment_no IS NULL
        ORDER BY created_at, advance_id`).all(shopId)) {
      n += 1;
      db.prepare(`UPDATE customer_advances SET payment_no = ? WHERE advance_id = ?`).run(n, r.advance_id);
    }
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_advances_payment_no
    ON customer_advances (shop_id, payment_no) WHERE payment_no IS NOT NULL`);
}
