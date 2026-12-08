/** Compact customer bill (less paper). On by default; Shop settings → Receipt can turn it off. */
export function up(db) {
  const has = db.prepare(`PRAGMA table_info(shop_settings)`).all().some((c) => c.name === "receipt_compact");
  if (!has) {
    db.exec(`ALTER TABLE shop_settings ADD COLUMN receipt_compact INTEGER NOT NULL DEFAULT 1 CHECK (receipt_compact IN (0, 1))`);
  }
}
