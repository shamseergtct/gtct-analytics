/**
 * A bill may be paid wholly from the customer's advance. The old rule on
 * order_payment_allocations (cash + bank + credit > 0) predates advance and
 * refused such a payment; it becomes cash + bank + credit + advance > 0.
 * The table is rebuilt from its own definition: every column, row, index and
 * trigger is kept as it was; only that one rule changes.
 */
const OLD_RULE = /CHECK\s*\(\s*cash_cents\s*\+\s*bank_cents\s*\+\s*credit_cents\s*>\s*0\s*\)/i;

export function up(db) {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'order_payment_allocations'`).get();
  if (!row || !OLD_RULE.test(row.sql)) return;
  const createNext = row.sql
    .replace(/^CREATE TABLE\s+("?)order_payment_allocations\1/i, "CREATE TABLE order_payment_allocations_next")
    .replace(OLD_RULE, "CHECK(cash_cents + bank_cents + credit_cents + advance_cents > 0)");
  if (!/^CREATE TABLE order_payment_allocations_next/.test(createNext)) throw new Error("Could not read the payments table definition.");
  const cols = db.prepare(`PRAGMA table_info(order_payment_allocations)`).all().map((c) => `"${c.name}"`).join(", ");
  // Indexes and triggers of this table, re-created after the swap exactly as they were.
  const extras = db.prepare(`SELECT type, name, sql FROM sqlite_master
    WHERE tbl_name = 'order_payment_allocations' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all();
  const before = db.prepare(`SELECT COUNT(*) n FROM order_payment_allocations`).get().n;
  const fk = db.pragma("foreign_keys", { simple: true });
  const legacy = db.pragma("legacy_alter_table", { simple: true });
  db.pragma("foreign_keys = OFF");
  db.pragma("legacy_alter_table = ON"); // other tables' triggers name this table; keep them as they are
  try {
    db.transaction(() => {
      db.exec(`DROP TABLE IF EXISTS order_payment_allocations_next`);
      db.exec(createNext);
      db.exec(`INSERT INTO order_payment_allocations_next (${cols}) SELECT ${cols} FROM order_payment_allocations`);
      const after = db.prepare(`SELECT COUNT(*) n FROM order_payment_allocations_next`).get().n;
      if (after !== before) throw new Error(`Payments copy mismatch (${after} vs ${before}); stopped.`);
      db.exec(`DROP TABLE order_payment_allocations`);
      db.exec(`ALTER TABLE order_payment_allocations_next RENAME TO order_payment_allocations`);
      for (const x of extras) db.exec(x.sql);
      for (const t of ["delivery_cash_handovers", "delivery_rider_net_settlement_orders"]) {
        const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(t);
        if (exists && db.prepare(`PRAGMA foreign_key_check(${t})`).all().length) throw new Error(`${t} lost its payments`);
      }
    })();
  } finally {
    db.pragma(`legacy_alter_table = ${legacy ? "ON" : "OFF"}`);
    if (fk) db.pragma("foreign_keys = ON");
  }
}
