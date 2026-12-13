/**
 * Rider said "paid at shop" but the bill was already paid at the counter (any
 * way: cash, bank, credit, split): the shop just confirms it. One row per
 * report version (a new rider report needs a new confirmation).
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS delivery_shop_paid_acks (
      shop_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      report_version INTEGER NOT NULL,
      acked_by_user_id TEXT NOT NULL,
      acked_at TEXT NOT NULL,
      PRIMARY KEY (shop_id, order_id, report_version)
    );
  `);
}
