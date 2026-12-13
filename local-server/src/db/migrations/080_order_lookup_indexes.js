/**
 * Speed for big (multi-year) databases. Same results, fewer rows read.
 *
 * - orders.payment_settled = 1 when nothing is left to settle on the order:
 *     its balance row says paid, OR cash + bank + credit + advance (+ an old
 *     single settlement) covers the total — the same rule the order board uses
 *     (readAllocationSummary). 0 otherwise. It is only a pre-filter: the board
 *     still runs its full check on every unsettled order.
 *   Kept by triggers on payments, balances, old settlements and total changes,
 *   so every payment path (bill, edit, delivery, void...) keeps it right.
 * - Indexes: order type ("in use" check), address label (orders filter list),
 *   customer (customer statement), business date as reports filter it.
 */
const settledFor = (shop, order) => `CASE WHEN
    EXISTS (SELECT 1 FROM order_payment_balances b WHERE b.shop_id = ${shop} AND b.order_id = ${order}
            AND NOT (b.payment_status != 'PAID' AND b.balance_cents > 0))
    OR COALESCE((SELECT SUM(a.cash_cents + a.bank_cents + a.credit_cents + a.advance_cents)
                 FROM order_payment_allocations a WHERE a.shop_id = ${shop} AND a.order_id = ${order}), 0)
     + COALESCE((SELECT SUM(s.amount_cents) FROM order_settlements s
                 WHERE s.shop_id = ${shop} AND s.order_id = ${order} AND s.tender IN ('CASH', 'BANK')), 0)
     >= orders.total_cents
  THEN 1 ELSE 0 END`;
const refresh = (shop, order) =>
  `UPDATE orders SET payment_settled = ${settledFor(shop, order)} WHERE order_id = ${order} AND tenant_id = ${shop};`;

export function up(db) {
  const cols = new Set(db.prepare(`PRAGMA table_info(orders)`).all().map((c) => c.name));
  if (!cols.has("payment_settled")) {
    db.exec(`ALTER TABLE orders ADD COLUMN payment_settled INTEGER NOT NULL DEFAULT 0`);
  }
  const triggers = [];
  for (const [table, shopCol] of [["order_payment_balances", "shop_id"], ["order_payment_allocations", "shop_id"], ["order_settlements", "shop_id"]]) {
    triggers.push(`
      DROP TRIGGER IF EXISTS trg_settled_${table}_ins;
      DROP TRIGGER IF EXISTS trg_settled_${table}_upd;
      DROP TRIGGER IF EXISTS trg_settled_${table}_del;
      CREATE TRIGGER trg_settled_${table}_ins AFTER INSERT ON ${table}
      BEGIN ${refresh(`NEW.${shopCol}`, "NEW.order_id")} END;
      CREATE TRIGGER trg_settled_${table}_upd AFTER UPDATE ON ${table}
      BEGIN ${refresh(`OLD.${shopCol}`, "OLD.order_id")} ${refresh(`NEW.${shopCol}`, "NEW.order_id")} END;
      CREATE TRIGGER trg_settled_${table}_del AFTER DELETE ON ${table}
      BEGIN ${refresh(`OLD.${shopCol}`, "OLD.order_id")} END;`);
  }
  db.exec(`
    ${triggers.join("\n")}
    DROP TRIGGER IF EXISTS trg_settled_order_total;
    CREATE TRIGGER trg_settled_order_total AFTER UPDATE OF total_cents ON orders
    BEGIN ${refresh("NEW.tenant_id", "NEW.order_id")} END;

    UPDATE orders SET payment_settled = ${settledFor("orders.tenant_id", "orders.order_id")};

    CREATE INDEX IF NOT EXISTS idx_orders_unsettled ON orders (tenant_id, created_at) WHERE payment_settled = 0;
    CREATE INDEX IF NOT EXISTS idx_orders_order_type ON orders (tenant_id, order_type);
    CREATE INDEX IF NOT EXISTS idx_orders_address_label ON orders (tenant_id, address_label) WHERE address_label IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders (customer_id) WHERE customer_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_orders_report_date
      ON orders (tenant_id, COALESCE(NULLIF(business_date, ''), substr(created_at, 1, 10)));
  `);
}
