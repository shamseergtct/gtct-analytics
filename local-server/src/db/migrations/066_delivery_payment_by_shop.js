/**
 * Shop-entered delivery payment (Mark delivered → how was it paid).
 * The rider's cash part is stored as his payment report; these columns say
 * the shop entered it (cleared when the rider changes his own report).
 */
function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

export function up(db) {
  if (!hasColumn(db, "delivery_order_payment_reports", "entered_by_user_id")) {
    db.exec(`ALTER TABLE delivery_order_payment_reports ADD COLUMN entered_by_user_id TEXT`);
  }
  if (!hasColumn(db, "delivery_order_payment_reports", "entered_by_role")) {
    db.exec(`ALTER TABLE delivery_order_payment_reports ADD COLUMN entered_by_role TEXT`);
  }
}
