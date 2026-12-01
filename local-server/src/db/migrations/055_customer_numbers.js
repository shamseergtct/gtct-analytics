/**
 * Permanent customer number per shop (shown as C-00001).
 * Existing customers are numbered once, oldest first. A number is never
 * changed or reused: the per-shop counter only goes up.
 */
export function up(db) {
  db.transaction(() => {
    const cols = db.prepare(`PRAGMA table_info(shop_customers)`).all();
    if (!cols.some((c) => c.name === "customer_no")) {
      db.exec(`ALTER TABLE shop_customers ADD COLUMN customer_no INTEGER`);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS shop_customer_counters (
        shop_id TEXT PRIMARY KEY,
        last_no INTEGER NOT NULL CHECK (last_no >= 0)
      );
    `);
    const shops = db.prepare(`SELECT DISTINCT shop_id FROM shop_customers`).all();
    const setNo = db.prepare(`UPDATE shop_customers SET customer_no = ? WHERE shop_id = ? AND customer_id = ?`);
    for (const { shop_id: shopId } of shops) {
      let last = db.prepare(`SELECT COALESCE(MAX(customer_no), 0) AS n FROM shop_customers WHERE shop_id = ?`).get(shopId).n;
      const missing = db.prepare(
        `SELECT customer_id FROM shop_customers WHERE shop_id = ? AND customer_no IS NULL
         ORDER BY created_at, customer_id`
      ).all(shopId);
      for (const row of missing) setNo.run(++last, shopId, row.customer_id);
      db.prepare(
        `INSERT INTO shop_customer_counters (shop_id, last_no) VALUES (?, ?)
         ON CONFLICT(shop_id) DO UPDATE SET last_no = MAX(last_no, excluded.last_no)`
      ).run(shopId, last);
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_customers_no
      ON shop_customers (shop_id, customer_no) WHERE customer_no IS NOT NULL`);
  })();
}
