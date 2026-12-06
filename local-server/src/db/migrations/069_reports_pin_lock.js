/**
 * Reports PIN lock (Shop Settings, admin): on/off + salted scrypt hash of the 4-digit PIN.
 */
function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

export function up(db) {
  if (!hasColumn(db, "shop_settings", "reports_lock_enabled")) {
    db.exec(`ALTER TABLE shop_settings ADD COLUMN reports_lock_enabled INTEGER NOT NULL DEFAULT 0 CHECK (reports_lock_enabled IN (0, 1))`);
  }
  if (!hasColumn(db, "shop_settings", "reports_pin_hash")) db.exec(`ALTER TABLE shop_settings ADD COLUMN reports_pin_hash TEXT`);
  if (!hasColumn(db, "shop_settings", "reports_pin_salt")) db.exec(`ALTER TABLE shop_settings ADD COLUMN reports_pin_salt TEXT`);
}
