/**
 * Pay out (Admin): supplier dues, staff salary / advance, fixed bills.
 *  - pos_payouts gets who it was paid to (Analytics party id, code, name), the pay type,
 *    the salary / bill month and the fixed bill it paid.
 *  - office_dues: supplier and staff balances the office sends with "Day checked"
 *    (name, code, amount only; no phone or address).
 *  - fixed_bills: rent, electricity, internet… set up on the POS, paid once a month.
 */
export function up(db) {
  const has = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  const add = (table, col, def) => { if (!has(table, col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };
  if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pos_payouts'`).get()) {
    add("pos_payouts", "pay_type", "TEXT NOT NULL DEFAULT ''");
    add("pos_payouts", "pay_party_id", "TEXT NOT NULL DEFAULT ''");
    add("pos_payouts", "pay_party_code", "TEXT NOT NULL DEFAULT ''");
    add("pos_payouts", "pay_party_name", "TEXT NOT NULL DEFAULT ''");
    add("pos_payouts", "pay_month", "TEXT NOT NULL DEFAULT ''");
    add("pos_payouts", "bill_id", "TEXT NOT NULL DEFAULT ''");
    add("pos_payouts", "bill_no_given", "TEXT NOT NULL DEFAULT ''");
    db.exec(`CREATE INDEX IF NOT EXISTS idx_pos_payouts_bill ON pos_payouts(shop_id, bill_id, pay_month)`);
  }
  if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'office_sync_state'`).get()) {
    add("office_sync_state", "dues_version", "INTEGER NOT NULL DEFAULT 0");
    add("office_sync_state", "dues_as_of", "TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS office_dues (
      shop_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('SUPPLIER', 'STAFF')),
      party_id TEXT NOT NULL,
      code TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      balance_cents INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (shop_id, kind, party_id)
    );
    CREATE TABLE IF NOT EXISTS fixed_bills (
      bill_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      name TEXT NOT NULL,
      day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      account TEXT NOT NULL CHECK (account IN ('CASH', 'PETTY', 'BANK')),
      bank_account_id TEXT,
      category TEXT NOT NULL DEFAULT 'OTHER',
      party_id TEXT NOT NULL DEFAULT '',
      party_name TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by_user_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_fixed_bills_shop ON fixed_bills(shop_id, is_active);
  `);
}
