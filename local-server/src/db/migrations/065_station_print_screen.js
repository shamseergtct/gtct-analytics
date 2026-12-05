/**
 * Preparation centres (Menu Setup): separate Print and Screen switches.
 *   print_enabled = 0  → no kitchen tickets for this centre
 *   screen_enabled = 0 → not on the Prep screen; its items count as done
 */
function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

export function up(db) {
  if (!hasColumn(db, "stations", "print_enabled")) {
    db.exec(`ALTER TABLE stations ADD COLUMN print_enabled INTEGER NOT NULL DEFAULT 1 CHECK (print_enabled IN (0, 1))`);
  }
  if (!hasColumn(db, "stations", "screen_enabled")) {
    db.exec(`ALTER TABLE stations ADD COLUMN screen_enabled INTEGER NOT NULL DEFAULT 1 CHECK (screen_enabled IN (0, 1))`);
  }
}
