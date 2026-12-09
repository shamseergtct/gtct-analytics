/**
 * Customer advance (money the customer left with the shop for later).
 *
 * - customer_advances: money IN (extra paid on a bill) and money RETURNED (given back).
 * - order_payment_allocations.advance_cents: part of a bill paid from the advance.
 * - credit_receipts.advance_cents: part of a credit receipt paid from the advance.
 *
 * Balance = IN + void-refund store credit − used on bills (not voided) − used on
 * active receipts − returned. Cancelling a receipt / voiding a bill gives the
 * used advance back automatically.
 *
 * Also adds a last-line lock: a bill can never hold more payment than its total.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_advances (
      advance_id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('IN', 'RETURN')),
      currency_code TEXT NOT NULL,
      cash_cents INTEGER NOT NULL DEFAULT 0 CHECK (cash_cents >= 0),
      bank_cents INTEGER NOT NULL DEFAULT 0 CHECK (bank_cents >= 0),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0 AND amount_cents = cash_cents + bank_cents),
      bank_account_id TEXT,
      source_order_id TEXT,
      allocation_id TEXT,
      business_date TEXT,
      business_shift_id TEXT,
      note TEXT NOT NULL DEFAULT '',
      submission_id TEXT,
      created_by_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_customer_advances_customer
      ON customer_advances (shop_id, customer_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_customer_advances_date
      ON customer_advances (shop_id, business_date);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_advances_submission
      ON customer_advances (shop_id, submission_id) WHERE submission_id IS NOT NULL;
  `);

  const allocCols = new Set(db.prepare(`PRAGMA table_info(order_payment_allocations)`).all().map((c) => c.name));
  if (!allocCols.has("advance_cents")) {
    db.exec(`ALTER TABLE order_payment_allocations ADD COLUMN advance_cents INTEGER NOT NULL DEFAULT 0 CHECK (advance_cents >= 0)`);
  }
  if (!allocCols.has("advance_customer_id")) {
    db.exec(`ALTER TABLE order_payment_allocations ADD COLUMN advance_customer_id TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_alloc_advance_customer
    ON order_payment_allocations (shop_id, advance_customer_id) WHERE advance_cents > 0`);

  const rcptCols = new Set(db.prepare(`PRAGMA table_info(credit_receipts)`).all().map((c) => c.name));
  if (!rcptCols.has("advance_cents")) {
    db.exec(`ALTER TABLE credit_receipts ADD COLUMN advance_cents INTEGER NOT NULL DEFAULT 0 CHECK (advance_cents >= 0)`);
  }

  // Last-line lock: whatever screen tries it, a payment that would take a bill
  // above its total is refused. (Screens check first and show a clear message.)
  db.exec(`
    DROP TRIGGER IF EXISTS trg_alloc_not_over_total;
    CREATE TRIGGER trg_alloc_not_over_total
    AFTER INSERT ON order_payment_allocations
    BEGIN
      SELECT RAISE(ABORT, 'LEDGER_OVERALLOCATED: payment is more than the bill total')
      WHERE (
        SELECT COALESCE(SUM(a.cash_cents + a.bank_cents + a.credit_cents + a.advance_cents), 0)
        FROM order_payment_allocations a
        WHERE a.shop_id = NEW.shop_id AND a.order_id = NEW.order_id
      ) + COALESCE((
        SELECT s.amount_cents FROM order_settlements s
        WHERE s.shop_id = NEW.shop_id AND s.order_id = NEW.order_id
      ), 0) > (
        SELECT o.total_cents FROM orders o WHERE o.order_id = NEW.order_id
      );
    END;

    DROP TRIGGER IF EXISTS trg_order_total_not_below_paid;
    CREATE TRIGGER trg_order_total_not_below_paid
    AFTER UPDATE OF total_cents ON orders
    WHEN NEW.total_cents < OLD.total_cents
    BEGIN
      SELECT RAISE(ABORT, 'LEDGER_OVERALLOCATED: the new total is less than what is already paid')
      WHERE (
        SELECT COALESCE(SUM(a.cash_cents + a.bank_cents + a.credit_cents + a.advance_cents), 0)
        FROM order_payment_allocations a
        WHERE a.shop_id = NEW.tenant_id AND a.order_id = NEW.order_id
      ) + COALESCE((
        SELECT s.amount_cents FROM order_settlements s
        WHERE s.shop_id = NEW.tenant_id AND s.order_id = NEW.order_id
      ), 0) > NEW.total_cents;
    END;
  `);
}
