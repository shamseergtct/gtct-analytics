function ensureColumn(db, table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((col) => col.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

/** Flat number + optional contact number per saved address (and order snapshot). */
export function up(db) {
  ensureColumn(db, "shop_customer_addresses", "flat_number", "flat_number TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "shop_customer_addresses", "phone", "phone TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "shop_customers", "flat_number", "flat_number TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "orders", "flat_number", "flat_number TEXT");
  ensureColumn(db, "orders", "address_phone", "address_phone TEXT");
}
