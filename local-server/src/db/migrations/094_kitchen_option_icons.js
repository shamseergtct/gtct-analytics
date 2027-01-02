/**
 * Optional icon (one emoji) on each kitchen option so staff spot it fast on the sales screen:
 * kitchen_modifiers ("What change?"), kitchen_targets ("More of what?"), kitchen_standalone (Quick notes).
 */
function ensureColumn(db, table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (cols.length && !cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

export function up(db) {
  ensureColumn(db, "kitchen_modifiers", "icon", "icon TEXT");
  ensureColumn(db, "kitchen_targets", "icon", "icon TEXT");
  ensureColumn(db, "kitchen_standalone", "icon", "icon TEXT");
}
