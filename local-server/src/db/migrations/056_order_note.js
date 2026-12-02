/**
 * Order-level note (delivery note / general instruction for the whole order):
 * shown on Sales review, kitchen ticket, cashier bill, Orders board and the rider app.
 */
export function up(db) {
  const cols = db.prepare(`PRAGMA table_info(orders)`).all();
  if (!cols.some((c) => c.name === "order_note")) {
    db.exec(`ALTER TABLE orders ADD COLUMN order_note TEXT NOT NULL DEFAULT ''`);
  }
}
