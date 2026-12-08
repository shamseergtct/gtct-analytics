/**
 * "Remember me on this PC" for cashier / staff accounts (never admin).
 * Only a hash of the device key is stored; the password is never stored.
 * password_stamp: a fingerprint of the password hash when remembered, so a
 * password change or reset ends every remembered sign-in of that user.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_remembered_logins (
      remember_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      password_stamp TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_staff_remembered_user
      ON staff_remembered_logins (shop_id, user_id);
  `);
}
