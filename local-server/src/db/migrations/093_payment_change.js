/**
 * Customer paid more than the bill by bank (or by cash) and got the extra back the other way:
 * the bill keeps only its own part, and the change is a linked transfer (Drawer → Bank or Bank → Drawer).
 *  order_payment_allocations: change_cents, change_from ('CASH' = given from the drawer, 'BANK' = sent back by bank),
 *                             change_note, change_transfer_id
 *  pos_transfers: order_id, allocation_id (the bill this change belongs to)
 */
function ensureColumn(db, table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (cols.length && !cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

export function up(db) {
  ensureColumn(db, "order_payment_allocations", "change_cents", "change_cents INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "order_payment_allocations", "change_from", "change_from TEXT");
  ensureColumn(db, "order_payment_allocations", "change_note", "change_note TEXT");
  ensureColumn(db, "order_payment_allocations", "change_transfer_id", "change_transfer_id TEXT");
  ensureColumn(db, "pos_transfers", "order_id", "order_id TEXT");
  ensureColumn(db, "pos_transfers", "allocation_id", "allocation_id TEXT");
}
