/**
 * Invoice number setup (Shop Settings): prefix, suffix, digits. Defaults keep
 * the old look (TEST-UI-000123). Each order stores its running number
 * (invoice_seq) for the bill barcode and scanning; old orders are filled in
 * from their TEST-UI-000123 numbers.
 */
function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

export function up(db) {
  if (!hasColumn(db, "shop_settings", "invoice_prefix")) db.exec(`ALTER TABLE shop_settings ADD COLUMN invoice_prefix TEXT NOT NULL DEFAULT 'UI-'`);
  if (!hasColumn(db, "shop_settings", "invoice_suffix")) db.exec(`ALTER TABLE shop_settings ADD COLUMN invoice_suffix TEXT NOT NULL DEFAULT ''`);
  if (!hasColumn(db, "shop_settings", "invoice_digits")) db.exec(`ALTER TABLE shop_settings ADD COLUMN invoice_digits INTEGER NOT NULL DEFAULT 6`);
  if (!hasColumn(db, "orders", "invoice_seq")) db.exec(`ALTER TABLE orders ADD COLUMN invoice_seq INTEGER`);
  db.exec(`
    UPDATE orders
    SET invoice_seq = CAST(substr(order_number, 9) AS INTEGER)
    WHERE invoice_seq IS NULL AND order_number GLOB 'TEST-UI-[0-9][0-9][0-9][0-9][0-9][0-9]';
    CREATE INDEX IF NOT EXISTS idx_orders_tenant_invoice_seq ON orders (tenant_id, invoice_seq);
  `);
}
