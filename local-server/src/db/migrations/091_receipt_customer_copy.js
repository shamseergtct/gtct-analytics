/**
 * Customer copy of the bill (WhatsApp picture / PDF): colour and optional local-language lines.
 * Empty local lines = nothing extra shown. Printer receipts are not affected.
 */

function ensureColumn(db, table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

export function up(db) {
  ensureColumn(db, "shop_settings", "receipt_copy_color", "receipt_copy_color TEXT NOT NULL DEFAULT '#0f3d5e'");
  ensureColumn(db, "shop_settings", "receipt_local_title", "receipt_local_title TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "shop_settings", "receipt_local_thanks", "receipt_local_thanks TEXT NOT NULL DEFAULT ''");
}
