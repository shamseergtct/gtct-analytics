/**
 * Whole-bill discount: % or fixed amount on the goods (not the delivery
 * charge), applied before VAT. Kept on the order so edits keep it.
 *   discount_type  '' | 'PERCENT' | 'AMOUNT'
 *   discount_value basis points for PERCENT (1000 = 10%), minor units for AMOUNT
 *   discount_cents the money taken off the goods
 */
function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

export function up(db) {
  const cols = [
    ["discount_type", "TEXT NOT NULL DEFAULT ''"],
    ["discount_value", "INTEGER NOT NULL DEFAULT 0"],
    ["discount_cents", "INTEGER NOT NULL DEFAULT 0"],
    ["discount_reason", "TEXT NOT NULL DEFAULT ''"],
    ["discount_note", "TEXT NOT NULL DEFAULT ''"],
    ["discount_by_user_id", "TEXT"],
    ["discount_at", "TEXT"],
  ];
  for (const [name, type] of cols) {
    if (!hasColumn(db, "orders", name)) db.exec(`ALTER TABLE orders ADD COLUMN ${name} ${type}`);
  }
}
