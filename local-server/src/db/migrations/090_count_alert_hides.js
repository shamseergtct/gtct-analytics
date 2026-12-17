/**
 * Office alert about a money count hidden by the shop Admin on this POS (Money window).
 * Kept apart from count_alerts (which is replaced on every office check). It shows again
 * when the office writes after the time it was hidden.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS count_alert_hides (
      shop_id TEXT NOT NULL,
      shift_id TEXT NOT NULL,
      office_upto INTEGER NOT NULL DEFAULT 0,
      hidden_by_user_id TEXT,
      hidden_at TEXT NOT NULL,
      PRIMARY KEY (shop_id, shift_id)
    );
  `);
}
