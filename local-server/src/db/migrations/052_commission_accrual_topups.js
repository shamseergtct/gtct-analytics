/**
 * Allow more than one commission accrual per rider/business date.
 * When more deliveries happen after a paid accrual, Collect can book a top-up
 * for the remaining earned commission (same day, like external bill entry).
 * Each order may still appear in at most one accrual.
 */
export function up(db) {
  const foreignKeys = db.pragma("foreign_keys", { simple: true });
  db.pragma("foreign_keys = OFF");
  try {
    db.exec(`
      CREATE TABLE delivery_commission_accruals_v2 (
        accrual_id TEXT PRIMARY KEY,
        shop_id TEXT NOT NULL,
        rider_user_id TEXT NOT NULL,
        business_date TEXT NOT NULL CHECK(business_date GLOB '????-??-??'),
        policy_id TEXT NOT NULL,
        policy_version INTEGER NOT NULL CHECK(policy_version>0),
        policy_snapshot_json TEXT NOT NULL,
        eligible_orders_json TEXT NOT NULL,
        facts_hash TEXT NOT NULL CHECK(length(facts_hash)=64),
        submission_id TEXT NOT NULL,
        submission_fingerprint TEXT NOT NULL CHECK(length(submission_fingerprint)=64),
        currency_code TEXT NOT NULL CHECK(length(currency_code)=3),
        currency_decimals INTEGER NOT NULL CHECK(currency_decimals BETWEEN 0 AND 4),
        eligible_delivery_count INTEGER NOT NULL CHECK(eligible_delivery_count>0),
        total_bill_minor INTEGER NOT NULL CHECK(total_bill_minor>=0),
        delivery_charge_minor INTEGER NOT NULL CHECK(delivery_charge_minor>=0),
        amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
        approved_by_user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(policy_id) REFERENCES delivery_commission_policies(policy_id) ON DELETE RESTRICT,
        FOREIGN KEY(rider_user_id,shop_id) REFERENCES staff_users(user_id,shop_id),
        UNIQUE(shop_id,submission_id)
      );
      INSERT INTO delivery_commission_accruals_v2
        SELECT accrual_id,shop_id,rider_user_id,business_date,policy_id,policy_version,
               policy_snapshot_json,eligible_orders_json,facts_hash,submission_id,
               submission_fingerprint,currency_code,currency_decimals,eligible_delivery_count,
               total_bill_minor,delivery_charge_minor,amount_minor,approved_by_user_id,created_at
        FROM delivery_commission_accruals;
      DROP TABLE delivery_commission_accruals;
      ALTER TABLE delivery_commission_accruals_v2 RENAME TO delivery_commission_accruals;
      CREATE INDEX IF NOT EXISTS idx_commission_accrual_rider_date
        ON delivery_commission_accruals(shop_id,rider_user_id,business_date DESC);
      DROP TRIGGER IF EXISTS immutable_delivery_commission_accruals_update;
      DROP TRIGGER IF EXISTS immutable_delivery_commission_accruals_delete;
      CREATE TRIGGER immutable_delivery_commission_accruals_update
        BEFORE UPDATE ON delivery_commission_accruals
        BEGIN SELECT RAISE(ABORT,'Commission accrual records are immutable'); END;
      CREATE TRIGGER immutable_delivery_commission_accruals_delete
        BEFORE DELETE ON delivery_commission_accruals
        BEGIN SELECT RAISE(ABORT,'Commission accrual records are immutable'); END;
    `);
  } finally {
    db.pragma(foreignKeys ? "foreign_keys = ON" : "foreign_keys = OFF");
  }
}
