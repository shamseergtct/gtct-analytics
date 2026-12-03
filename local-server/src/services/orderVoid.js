/**
 * TEST-only irreversible invoice void.
 * Unpaid bills: same as before (admin + reason).
 * Paid bills: allowed until the order is collected (takeaway/counter/car hop)
 * or delivered (delivery). Shop money (cash + bank) must be returned as cash,
 * bank (operational account), both, and/or store credit on the customer.
 * Credit-on-account sales need no cash refund — voiding clears that receivable.
 * Never erases order number/token, lines, payment rows, or print history.
 */
import { getDb } from "../db/db.js";
import { nowIso } from "../util/time.js";
import { newId } from "../util/ids.js";
import { recordAudit } from "./audit.js";
import { readAllocationSummary } from "./paymentAllocations.js";
import { readOrderOperationalState } from "./orderOperationalState.js";

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function cents(n, label) {
  const v = Number(n);
  if (!Number.isSafeInteger(v) || v < 0) {
    fail(400, `${label} must be a non-negative amount.`, "INVALID_REFUND");
  }
  return v;
}

function exists(db, sql, shopId, orderId) {
  return !!db.prepare(sql).get(shopId, orderId);
}

function assertNotCollectedOrDelivered(db, shopId, order) {
  const ops = readOrderOperationalState(db, shopId, order);
  const life = String(ops.deliveryLifecycle?.status || "");
  const behavior = String(order.fulfillment_behavior || "").toUpperCase();
  const isHandoff = ["TAKEAWAY", "COUNTER", "CAR_HOP"].includes(behavior);
  if (life === "DELIVERED" || ops.operationalStatus === "DELIVERY_DELIVERED") {
    fail(409, "Delivered orders cannot be voided.", "VOID_ALREADY_DELIVERED");
  }
  if (isHandoff && (ops.dispatch?.ready || ops.operationalStatus === "COLLECTED")) {
    fail(409, "Collected orders cannot be voided.", "VOID_ALREADY_COLLECTED");
  }
}

/**
 * @deprecated name kept for older imports — use voidTestOrder.
 */
export function voidUnpaidTestOrder(shopId, orderId, input, actor) {
  return voidTestOrder(shopId, orderId, input, actor);
}

export function voidTestOrder(shopId, orderId, input, actor) {
  if (actor?.role !== "admin" || !actor.userId) {
    fail(403, "Admin login required to void an invoice.", "VOID_ADMIN_ONLY");
  }
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(String(orderId || ""))) {
    fail(404, "Invoice not found.", "ORDER_NOT_FOUND");
  }
  const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 5 || reason.length > 240 || /[\x00-\x08\x0b\x0e-\x1f]/.test(reason)) {
    fail(400, "Enter a reason (5–240 characters).", "VOID_REASON_REQUIRED");
  }
  const expectedUpdatedAt = String(input?.expectedUpdatedAt || "");
  if (!expectedUpdatedAt || expectedUpdatedAt.length > 60) {
    fail(400, "Refresh the invoice before voiding.", "VOID_REFRESH_REQUIRED");
  }

  const db = getDb();
  return db
    .transaction(() => {
      const order = db
        .prepare(`SELECT * FROM orders WHERE tenant_id=? AND order_id=?`)
        .get(shopId, orderId);
      if (!order) fail(404, "Invoice not found.", "ORDER_NOT_FOUND");
      if (Number(order.is_test) !== 1) {
        fail(403, "Only TEST invoices can be voided.", "VOID_TEST_ONLY");
      }
      if (order.status !== "OPEN") {
        fail(409, "Invoice is already closed or voided.", "VOID_NOT_OPEN");
      }
      if (order.updated_at !== expectedUpdatedAt) {
        fail(409, "Invoice changed. Refresh and review.", "VOID_STALE");
      }

      assertNotCollectedOrDelivered(db, shopId, order);

      // Collected credit receipts still hold the customer's cash/bank — cancel those first.
      try {
        const collected = db
          .prepare(
            `SELECT 1 FROM credit_receipt_lines l
             JOIN credit_receipts r ON r.receipt_id = l.receipt_id
             WHERE l.order_id = ? AND r.shop_id = ? AND r.status = 'ACTIVE'`
          )
          .get(orderId, shopId);
        if (collected) {
          fail(
            409,
            "Credit on this bill was already collected (payment receipt). Cancel that receipt first.",
            "VOID_CREDIT_RECEIPT"
          );
        }
      } catch {
        /* older DBs without credit_receipt tables */
      }

      if (
        exists(
          db,
          `SELECT 1 FROM delivery_shop_credit_authorizations WHERE shop_id=? AND order_id=? AND state='APPROVED'`,
          shopId,
          orderId
        ) ||
        exists(
          db,
          `SELECT 1 FROM delivery_credit_reviews WHERE shop_id=? AND order_id=? AND decision='CREDIT_APPROVED'`,
          shopId,
          orderId
        )
      ) {
        fail(
          409,
          "Shop credit is authorized. Reconcile credit before voiding.",
          "VOID_CREDIT_EXISTS"
        );
      }
      if (
        exists(
          db,
          `SELECT 1 FROM delivery_order_payment_reports WHERE shop_id=? AND order_id=?`,
          shopId,
          orderId
        )
      ) {
        fail(
          409,
          "Delivery Boy has a payment report. Verify cash/credit before voiding.",
          "VOID_RIDER_REPORT"
        );
      }

      const claim = db
        .prepare(
          `SELECT driver_user_id FROM order_delivery_claims WHERE shop_id=? AND order_id=?`
        )
        .get(shopId, orderId);
      if (claim) {
        const delivery = db
          .prepare(
            `SELECT status FROM delivery_order_lifecycle WHERE shop_id=? AND order_id=?`
          )
          .get(shopId, orderId);
        if (delivery?.status !== "CANCELLED") {
          fail(
            409,
            "Cancel the assigned delivery and have the shop approve it before voiding.",
            "VOID_DELIVERY_ACTIVE"
          );
        }
      }

      const processing = db
        .prepare(
          `SELECT 1 FROM print_jobs WHERE tenant_id=? AND order_id=? AND status='DISPATCHING'`
        )
        .get(shopId, orderId);
      if (processing) {
        fail(
          409,
          "A print job is processing. Review printer queue before voiding.",
          "VOID_PRINT_PROCESSING"
        );
      }

      const pay = readAllocationSummary(db, shopId, orderId, order.total_cents);
      const paidCash = Number(pay.cashCents || 0);
      const paidBank = Number(pay.bankCents || 0);
      const paidCredit = Number(pay.creditCents || 0);
      const shopMoney = paidCash + paidBank;

      let refundCash = 0;
      let refundBank = 0;
      let refundStore = 0;
      let refundBankAccountId = "";
      let refundCustomerId = "";

      if (shopMoney > 0) {
        refundCash = cents(input?.refundCashCents ?? 0, "Cash refund");
        refundBank = cents(input?.refundBankCents ?? 0, "Bank refund");
        refundStore = cents(input?.refundStoreCreditCents ?? 0, "Store credit");
        refundBankAccountId = refundBank
          ? String(input?.refundBankAccountId || "").trim()
          : "";
        if (refundCash + refundBank + refundStore !== shopMoney) {
          fail(
            400,
            `Return the full shop payment (${shopMoney} minor units) as cash, bank, store credit, or a mix.`,
            "VOID_REFUND_MISMATCH"
          );
        }
        if (refundBank) {
          if (!refundBankAccountId) {
            fail(400, "Select the bank account for the refund.", "BANK_REQUIRED");
          }
          const b = db
            .prepare(
              `SELECT shop_id, account_type, is_active FROM shop_bank_accounts WHERE account_id=?`
            )
            .get(refundBankAccountId);
          if (
            !b ||
            b.shop_id !== shopId ||
            b.account_type !== "OPERATIONAL" ||
            Number(b.is_active) !== 1
          ) {
            fail(
              400,
              "Choose an active operational bank account.",
              "BANK_NOT_OPERATIONAL"
            );
          }
        } else if (input?.refundBankAccountId) {
          fail(400, "Remove bank account if bank refund is zero.", "BANK_NOT_APPLICABLE");
        }
        if (refundStore > 0) {
          refundCustomerId = String(
            input?.refundCustomerId || order.customer_id || ""
          ).trim();
          if (!refundCustomerId) {
            fail(
              400,
              "Choose a customer to keep the balance for later.",
              "VOID_CUSTOMER_REQUIRED"
            );
          }
          const cust = db
            .prepare(
              `SELECT customer_id FROM shop_customers WHERE shop_id=? AND customer_id=?`
            )
            .get(shopId, refundCustomerId);
          if (!cust) {
            fail(400, "Choose a customer from this shop.", "VOID_CUSTOMER_INVALID");
          }
        }
      } else {
        // Unpaid or credit-only: no shop cash/bank to return.
        if (
          Number(input?.refundCashCents || 0) ||
          Number(input?.refundBankCents || 0) ||
          Number(input?.refundStoreCreditCents || 0)
        ) {
          fail(
            400,
            "This invoice has no cash/bank payment to return.",
            "VOID_NO_SHOP_MONEY"
          );
        }
      }

      const at = nowIso();
      const applied = db
        .prepare(
          `UPDATE orders SET status='VOID', updated_at=?
         WHERE tenant_id=? AND order_id=? AND status='OPEN' AND is_test=1 AND updated_at=?`
        )
        .run(at, shopId, orderId, expectedUpdatedAt);
      if (applied.changes !== 1) {
        fail(409, "Invoice changed. Refresh and review.", "VOID_STALE");
      }

      db.prepare(
        `INSERT INTO order_void_events
          (shop_id, order_id, invoice_number, reason, voided_at, voided_by_user_id,
           paid_cash_cents, paid_bank_cents, paid_credit_cents,
           refund_cash_cents, refund_bank_cents, refund_bank_account_id,
           refund_store_credit_cents, refund_customer_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        shopId,
        orderId,
        order.order_number,
        reason,
        at,
        actor.userId,
        paidCash,
        paidBank,
        paidCredit,
        refundCash,
        refundBank,
        refundBankAccountId || null,
        refundStore,
        refundCustomerId || null
      );

      if (refundStore > 0) {
        db.prepare(
          `INSERT INTO customer_store_credits
            (credit_id, shop_id, customer_id, source_type, source_order_id, currency_code,
             amount_cents, remaining_cents, note, created_by_user_id, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`
        ).run(
          newId("scred"),
          shopId,
          refundCustomerId,
          "VOID_REFUND",
          orderId,
          order.currency_code,
          refundStore,
          refundStore,
          `Void ${order.order_number}: ${reason}`.slice(0, 240),
          actor.userId,
          at
        );
      }

      // Clear live balance row so unpaid/paid dashboards do not keep this bill.
      try {
        db.prepare(
          `INSERT INTO order_payment_balances
            (shop_id, order_id, currency_code, order_total_cents, paid_cents, balance_cents, payment_status, updated_at)
           VALUES (?,?,?,?,0,0,'UNPAID',?)
           ON CONFLICT(shop_id, order_id) DO UPDATE SET
             paid_cents=0, balance_cents=0, payment_status='UNPAID', updated_at=excluded.updated_at`
        ).run(shopId, orderId, order.currency_code, Number(order.total_cents), at);
      } catch {
        /* older DBs without balances table */
      }

      const pending = db
        .prepare(
          `SELECT job_id, status FROM print_jobs
           WHERE tenant_id=? AND order_id=? AND status IN ('PENDING','FAILED')`
        )
        .all(shopId, orderId);
      const update = db.prepare(
        `UPDATE print_jobs SET status='NEEDS_REVIEW',
          last_error='Invoice voided; do not dispatch', updated_at=? WHERE job_id=? AND status=?`
      );
      const logEvent = db.prepare(
        `INSERT INTO print_job_events
          (event_id, job_id, from_status, to_status, note, created_at) VALUES (?,?,?,?,?,?)`
      );
      for (const job of pending) {
        const changed = update.run(at, job.job_id, job.status);
        if (changed.changes !== 1) {
          fail(409, "Printer queue changed. Refresh before voiding.", "VOID_PRINT_CHANGED");
        }
        logEvent.run(
          newId("evt"),
          job.job_id,
          job.status,
          "NEEDS_REVIEW",
          "Invoice voided; print suppressed",
          at
        );
      }

      recordAudit({
        actorRole: actor.role,
        actorUserId: actor.userId,
        action: "sales.invoice.void",
        entityType: "order",
        entityId: orderId,
        detail: {
          shopId,
          invoiceNumber: order.order_number,
          reason,
          voidedAt: at,
          printJobsSuppressed: pending.length,
          amountCents: Number(order.total_cents),
          paidCashCents: paidCash,
          paidBankCents: paidBank,
          paidCreditCents: paidCredit,
          refundCashCents: refundCash,
          refundBankCents: refundBank,
          refundBankAccountId: refundBankAccountId || null,
          refundStoreCreditCents: refundStore,
          refundCustomerId: refundCustomerId || null,
        },
      });

      return {
        orderId,
        invoiceNumber: order.order_number,
        status: "VOID",
        voidedAt: at,
        refund: {
          cashCents: refundCash,
          bankCents: refundBank,
          bankAccountId: refundBankAccountId || null,
          storeCreditCents: refundStore,
          customerId: refundCustomerId || null,
        },
      };
    })
    .immediate();
}
