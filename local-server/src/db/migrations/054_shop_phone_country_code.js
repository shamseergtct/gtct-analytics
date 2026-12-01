/**
 * Shop's international dialling code (e.g. 973 Bahrain, 971 UAE, 91 India).
 * Used to match caller ID / customer numbers written locally ("3612 3456",
 * "050 123 4567") with the same number written internationally ("+973 3612 3456").
 * Empty = not set (old behaviour, guessed from the shop currency).
 */
export function up(db) {
  const cols = db.prepare(`PRAGMA table_info(shop_settings)`).all();
  if (!cols.some((c) => c.name === "phone_country_code")) {
    db.exec(`ALTER TABLE shop_settings ADD COLUMN phone_country_code TEXT NOT NULL DEFAULT ''`);
  }
}
