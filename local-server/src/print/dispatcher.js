import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { log } from "../util/logger.js";
import { renderTicketText } from "./ticketFormat.js";
import { applyCashierCategories, rebuildCashierPayload, rebuildKitchenPayload } from "../services/printQueue.js";
import { readAllocationSummary, changeOnOrder } from "../services/paymentAllocations.js";
import {
  getPrintSettings,
  isPhysicalPrintEffectivelyEnabled,
} from "../services/printSettings.js";
import { dispatchMock } from "./adapters/mockAdapter.js";
import { dispatchNetworkTcp } from "./adapters/networkTcpAdapter.js";
import { dispatchWindowsSpooler } from "./adapters/windowsSpoolerAdapter.js";

const ALLOWED_TRANSITIONS = {
  PENDING: ["DISPATCHING"],
  DISPATCHING: ["DISPATCHED", "FAILED", "UNKNOWN", "NEEDS_REVIEW"],
  DISPATCHED: ["CONFIRMED", "NEEDS_REVIEW"],
  // CONFIRMED from FAILED = operator settled/ignored (no successful physical print).
  FAILED: ["PENDING", "NEEDS_REVIEW", "CONFIRMED"],
  UNKNOWN: ["NEEDS_REVIEW", "CONFIRMED"],
  NEEDS_REVIEW: ["PENDING", "CONFIRMED"],
  CONFIRMED: [],
};

function canTransition(from, to) {
  return (ALLOWED_TRANSITIONS[from] || []).includes(to);
}

function recordEvent(db, jobId, fromStatus, toStatus, note) {
  db.prepare(
    `INSERT INTO print_job_events (event_id, job_id, from_status, to_status, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(newId("evt"), jobId, fromStatus, toStatus, note || "", nowIso());
}

export function updateJobStatus(db, job, toStatus, fields = {}) {
  if (!canTransition(job.status, toStatus)) {
    throw new Error(
      `Invalid status transition ${job.status} → ${toStatus} for job ${job.job_id}`
    );
  }
  const updatedAt = nowIso();
  db.prepare(
    `UPDATE print_jobs
     SET status = ?,
         last_error = COALESCE(?, last_error),
         attempt_count = COALESCE(?, attempt_count),
         dispatched_at = COALESCE(?, dispatched_at),
         confirmed_at = COALESCE(?, confirmed_at),
         updated_at = ?
     WHERE job_id = ?`
  ).run(
    toStatus,
    fields.lastError ?? null,
    fields.attemptCount ?? null,
    fields.dispatchedAt ?? null,
    fields.confirmedAt ?? null,
    updatedAt,
    job.job_id
  );
  recordEvent(db, job.job_id, job.status, toStatus, fields.note || "");
  return { ...job, status: toStatus, updated_at: updatedAt };
}

function printerCapabilities(printer) {
  if (printer?.capabilities && typeof printer.capabilities === "object") {
    return printer.capabilities;
  }
  try {
    return JSON.parse(printer?.capabilities_json || "{}");
  } catch {
    return {};
  }
}

function authorizePhysicalDispatch(job, printer, config) {
  const settings = getPrintSettings();
  const master = isPhysicalPrintEffectivelyEnabled(config);
  const caps = printerCapabilities(printer);
  const printerAllowed = Boolean(caps.physicalDispatchEnabled);
  if (!master) {
    return {
      allowed: false,
      detail:
        "Physical printing is disabled. Enable Automatic physical printing in Printer Settings (or set GTCT_ENABLE_PHYSICAL_PRINT=true).",
    };
  }
  if (!printerAllowed || !printer.is_active) {
    return {
      allowed: false,
      detail:
        "This printer is not authorized for physical dispatch (inactive or physicalDispatchEnabled is off).",
    };
  }
  if (job.job_type === "KITCHEN" && settings.kitchenAutoPrint === false) {
    return {
      allowed: false,
      detail: "Kitchen automatic printing is disabled in print settings.",
    };
  }
  const cashierEnabled =
    settings.cashierAutoPrint !== false && settings.cashierAutoPrintOnPayment !== false;
  if (job.job_type === "CASHIER" && !cashierEnabled) {
    return {
      allowed: false,
      detail: "Cashier receipt printing is disabled in print settings.",
    };
  }
  if (
    settings.autoPhysicalPrintEnabledAt &&
    job.created_at &&
    String(job.created_at) < String(settings.autoPhysicalPrintEnabledAt)
  ) {
    return {
      allowed: false,
      hold: true,
      detail:
        "Held: job was created before automatic physical printing was enabled.",
    };
  }
  return {
    allowed: true,
    format: caps.format || "TEXT",
    confirmedHost: printer.host,
    confirmedPort: printer.port ?? 9100,
  };
}

async function dispatchToAdapter(job, printer, renderedText, config) {
  const type = printer.connection_type;
  if (type === "MOCK") {
    return dispatchMock(job, printer, renderedText, config.printOutputDir);
  }
  if (type === "NETWORK_TCP") {
    const auth = authorizePhysicalDispatch(job, printer, config);
    if (!auth.allowed) {
      return {
        outcome: auth.hold ? "NEEDS_REVIEW" : "FAILED",
        detail: auth.detail,
      };
    }
    // Automatic queue dispatch for authorized printers only.
    // DISPATCHED = socket write finished — not confirmed paper output.
    return dispatchNetworkTcp(job, printer, renderedText, {
      physicalPrintEnabled: true,
      allowPhysicalDispatch: true,
      confirmedHost: auth.confirmedHost,
      confirmedPort: auth.confirmedPort,
      format: auth.format,
    });
  }
  if (type === "WINDOWS_SPOOLER") {
    return dispatchWindowsSpooler(job, printer, renderedText, {
      physicalPrintEnabled: isPhysicalPrintEffectivelyEnabled(config),
    });
  }
  return { outcome: "FAILED", detail: `Unknown connection_type: ${type}` };
}

/** Claim one specific PENDING job (PENDING -> DISPATCHING). Null if someone else took it. */
function claimJobById(db, jobId) {
  const tx = db.transaction(() => {
    const fresh = db.prepare(`SELECT * FROM print_jobs WHERE job_id = ?`).get(jobId);
    if (!fresh || fresh.status !== "PENDING") return null;
    return updateJobStatus(db, fresh, "DISPATCHING", {
      attemptCount: fresh.attempt_count + 1,
      note: "Claimed by dispatcher",
    });
  });
  return tx();
}

function claimNextJob(db) {
  const job = db
    .prepare(
      `SELECT * FROM print_jobs
       WHERE status = 'PENDING'
       ORDER BY created_at ASC
       LIMIT 1`
    )
    .get();
  if (!job) return null;

  const tx = db.transaction(() => {
    const fresh = db
      .prepare(`SELECT * FROM print_jobs WHERE job_id = ?`)
      .get(job.job_id);
    if (!fresh || fresh.status !== "PENDING") return null;
    return updateJobStatus(db, fresh, "DISPATCHING", {
      attemptCount: fresh.attempt_count + 1,
      note: "Claimed by dispatcher",
    });
  });
  return tx();
}

/**
 * Process one PENDING job. Safe to call repeatedly.
 */
export async function processNextJob(config) {
  const db = getDb();
  const claimed = claimNextJob(db);
  if (!claimed) return null;
  return runClaimedJob(db, claimed, config);
}

/** Render and send one claimed (DISPATCHING) job, then record the outcome. */
async function runClaimedJob(db, claimed, config) {
  const printer = db
    .prepare(`SELECT * FROM printers WHERE printer_id = ?`)
    .get(claimed.printer_id);

  if (!printer || !printer.is_active) {
    updateJobStatus(db, claimed, "FAILED", {
      lastError: "Printer missing or inactive",
      note: "Printer resolution failed",
    });
    return { jobId: claimed.job_id, status: "FAILED" };
  }

  let payload;
  try {
    payload = JSON.parse(claimed.payload_snapshot);
  } catch {
    updateJobStatus(db, claimed, "FAILED", {
      lastError: "Invalid payload_snapshot JSON",
      note: "Payload parse failed",
    });
    return { jobId: claimed.job_id, status: "FAILED" };
  }

  if (claimed.job_type === "CASHIER") payload = applyCashierCategories(payload);
  const renderedText = renderTicketText(claimed.job_type, payload, {
    paperWidthMm: printer.paper_width_mm,
  });

  let result;
  try {
    result = await dispatchToAdapter(claimed, printer, renderedText, config);
  } catch (err) {
    log.error("Dispatcher adapter threw", {
      jobId: claimed.job_id,
      error: err.message,
    });
    updateJobStatus(db, claimed, "UNKNOWN", {
      lastError: err.message,
      note: "Adapter exception — outcome uncertain",
    });
    return { jobId: claimed.job_id, status: "UNKNOWN" };
  }

  const outcome = result.outcome || "UNKNOWN";
  if (!canTransition("DISPATCHING", outcome)) {
    updateJobStatus(db, claimed, "NEEDS_REVIEW", {
      lastError: `Adapter returned unexpected outcome: ${outcome}`,
      note: result.detail || "",
    });
    return { jobId: claimed.job_id, status: "NEEDS_REVIEW" };
  }

  const fields = {
    lastError: outcome === "FAILED" || outcome === "UNKNOWN" || outcome === "NEEDS_REVIEW"
      ? result.detail
      : null,
    note: result.detail || "",
  };
  if (outcome === "DISPATCHED") {
    fields.dispatchedAt = nowIso();
  }

  updateJobStatus(db, claimed, outcome, fields);
  log.info("Print job processed", {
    jobId: claimed.job_id,
    status: outcome,
    printerId: printer.printer_id,
  });
  return { jobId: claimed.job_id, status: outcome, detail: result.detail };
}

export async function processAllPending(config, limit = 50) {
  const results = [];
  for (let i = 0; i < limit; i += 1) {
    const r = await processNextJob(config);
    if (!r) break;
    results.push(r);
  }
  return results;
}

/**
 * Print queue loop.
 * - Starts at once when a ticket is queued: a temporary trigger on print_jobs
 *   calls back into this process (every path that queues a ticket — orders,
 *   bills before/after payment, reprints, receipts — wakes it).
 * - Keeps going until the queue is empty (no pause between tickets).
 * - One lane per printer (per host:port for network printers): a slow or
 *   switched-off printer only holds its own tickets. Each lane prints its
 *   tickets one at a time, oldest first, so order per printer is kept.
 * - A check every dispatchIntervalMs stays as a backup.
 */
export function startDispatchLoop(config) {
  let stopped = false;
  let scheduled = false;
  const busy = new Set();
  const wired = new WeakSet();

  const schedule = () => {
    if (stopped || scheduled) return;
    scheduled = true;
    setImmediate(pass);
  };

  // Wake on every queued ticket. Re-wired if the database connection is reopened.
  const wire = (db) => {
    if (wired.has(db)) return;
    try {
      db.function("gtct_print_wake", { deterministic: false }, () => {
        try { schedule(); } catch { /* never break the insert */ }
        return 0;
      });
      db.exec(`
        CREATE TEMP TRIGGER IF NOT EXISTS gtct_print_wake_ins AFTER INSERT ON main.print_jobs
        WHEN NEW.status = 'PENDING' BEGIN SELECT gtct_print_wake(); END;
        CREATE TEMP TRIGGER IF NOT EXISTS gtct_print_wake_upd AFTER UPDATE OF status ON main.print_jobs
        WHEN NEW.status = 'PENDING' BEGIN SELECT gtct_print_wake(); END;`);
      wired.add(db);
    } catch (err) {
      log.warn("Print wake trigger not set; using the timed check only", { error: err.message });
    }
  };

  const laneOf = (job, printers) => {
    const p = printers.get(job.printer_id);
    if (p && p.connection_type === "NETWORK_TCP" && p.host) return `tcp:${p.host}:${p.port ?? 9100}`;
    return `printer:${job.printer_id}`;
  };

  function pass() {
    scheduled = false;
    if (stopped) return;
    try {
      const db = getDb();
      wire(db);
      const pending = db
        .prepare(`SELECT job_id, printer_id FROM print_jobs WHERE status = 'PENDING' ORDER BY created_at ASC LIMIT 200`)
        .all();
      if (!pending.length) return;
      const printers = new Map(
        db.prepare(`SELECT printer_id, connection_type, host, port FROM printers`).all().map((p) => [p.printer_id, p])
      );
      const seen = new Set();
      for (const job of pending) {
        const lane = laneOf(job, printers);
        if (seen.has(lane)) continue; // only the oldest ticket of each printer
        seen.add(lane);
        if (busy.has(lane)) continue;
        const claimed = claimJobById(db, job.job_id);
        if (!claimed) continue;
        busy.add(lane);
        runClaimedJob(db, claimed, config)
          .catch((err) => log.error("Dispatch loop error", { error: err.message, jobId: claimed.job_id }))
          .finally(() => {
            busy.delete(lane);
            schedule();
          });
      }
    } catch (err) {
      log.error("Dispatch loop error", { error: err.message });
    }
  }

  const timer = setInterval(schedule, config.dispatchIntervalMs);
  schedule();

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/**
 * Authorized operator confirmation only — never from printer TCP success alone.
 * Also used to settle/ignore FAILED jobs so the attention badge can clear.
 */
export function confirmJob(jobId, note = "Manually confirmed by operator") {
  const db = getDb();
  const job = db.prepare(`SELECT * FROM print_jobs WHERE job_id = ?`).get(jobId);
  if (!job) throw Object.assign(new Error("Job not found"), { status: 404 });
  if (!canTransition(job.status, "CONFIRMED")) {
    throw Object.assign(
      new Error(`Cannot confirm job in status ${job.status}`),
      { status: 409 }
    );
  }
  return updateJobStatus(db, job, "CONFIRMED", {
    confirmedAt: nowIso(),
    note,
  });
}

/** Settle a failed/unknown job without reprinting (operator acknowledges the issue). */
export function settlePrintJob(
  jobId,
  note = "Settled by operator — print issue ignored (not a physical print)."
) {
  return confirmJob(jobId, note);
}

/**
 * Authorized reprint: creates a new job with is_reprint=1 and new idempotency key.
 */
/** Extra paid on this bill and kept as the customer's advance. */
function advanceKeptOnOrder(db, shopId, orderId) {
  try {
    return Number(db.prepare(`SELECT COALESCE(SUM(amount_cents),0) AS n FROM customer_advances
      WHERE shop_id = ? AND source_order_id = ? AND kind = 'IN'`).get(shopId, orderId).n || 0);
  } catch {
    return 0;
  }
}

function freshCashierPayload(db, job, oldPayload) {
  const order = db
    .prepare(`SELECT tenant_id, total_cents FROM orders WHERE order_id = ? AND tenant_id = ?`)
    .get(job.order_id, job.tenant_id);
  const pay = readAllocationSummary(db, order.tenant_id, job.order_id, order.total_cents, { lenient: true });
  let paymentSummary = null;
  if (pay.paymentStatus === "PAID" || pay.paymentStatus === "CREDIT" ||
      (pay.hasAllocations && Number(pay.unallocatedCents) <= 0)) {
    paymentSummary = {
      paymentStatus: pay.paymentStatus,
      paidCents: pay.paidCents,
      creditCents: pay.creditCents,
      cashCents: pay.cashCents,
      bankCents: pay.bankCents,
      advanceCents: pay.advanceCents || 0,
      advanceInCents: advanceKeptOnOrder(db, order.tenant_id, job.order_id),
      ...(() => { const c = changeOnOrder(db, order.tenant_id, job.order_id); return { changeCashCents: c.cashCents, changeBankCents: c.bankCents }; })(),
    };
  } else if (oldPayload?.paymentConfirmed && oldPayload.paymentSummary) {
    paymentSummary = oldPayload.paymentSummary;
  }
  let riderSlip = null;
  if (oldPayload?.riderSlip) {
    const covered = Number(pay.paidCents || 0) + Number(pay.creditCents || 0);
    riderSlip = {
      ...oldPayload.riderSlip,
      collectCents: Math.max(0, Number(order.total_cents || 0) - covered),
    };
  }
  return rebuildCashierPayload(job.order_id, paymentSummary, { riderSlip });
}

export function requestReprint(jobId) {
  const db = getDb();
  const job = db.prepare(`SELECT * FROM print_jobs WHERE job_id = ?`).get(jobId);
  if (!job) throw Object.assign(new Error("Job not found"), { status: 404 });
  const order = db.prepare(`SELECT status FROM orders WHERE order_id=? AND tenant_id=?`)
    .get(job.order_id, job.tenant_id);
  if (!order || order.status !== 'OPEN') {
    throw Object.assign(new Error('Voided or closed invoices cannot be reprinted.'), { status: 409 });
  }

  if (!["FAILED", "UNKNOWN", "NEEDS_REVIEW", "DISPATCHED", "CONFIRMED"].includes(job.status)) {
    throw Object.assign(
      new Error(`Cannot reprint job in status ${job.status}`),
      { status: 409 }
    );
  }

  if (job.job_type === "KITCHEN" && job.station_id) {
    const st = db.prepare(`SELECT name, print_enabled FROM stations WHERE station_id = ?`).get(job.station_id);
    if (st && Number(st.print_enabled ?? 1) === 0) {
      throw Object.assign(
        new Error(`Printing is switched off for ${st.name || "this preparation center"} (Menu Setup → Preparation Centers).`),
        { status: 409, code: "STATION_PRINT_OFF" }
      );
    }
  }

  let payload = JSON.parse(job.payload_snapshot);
  if (job.job_type === "CASHIER") {
    // Credit payment receipts are not rebuildable from the order — keep the saved copy.
    if (!payload?.creditReceipt && !payload?.advancePayment) {
      // Bill / receipt: print the order as it is now (latest items, note,
      // customer, address, payment), not the copy saved at the first print.
      try {
        payload = freshCashierPayload(db, job, payload);
      } catch (err) {
        log.warn("Reprint: could not rebuild receipt, using saved copy", {
          jobId: job.job_id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  if (job.job_type === "KITCHEN" && job.station_id) {
    // Kitchen ticket as the order is now (items added or changed after the first print included).
    try {
      payload = rebuildKitchenPayload(job.order_id, job.station_id, payload) || payload;
    } catch (err) {
      log.warn("Reprint: could not rebuild kitchen ticket, using saved copy", {
        jobId: job.job_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  payload = {
    ...payload,
    isReprint: true,
    reprintOfJobId: job.job_id,
  };

  const newJobId = newId("job");
  const ts = nowIso();
  const idempotencyKey = `${job.idempotency_key}::reprint::${ts}`;

  db.prepare(
    `INSERT INTO print_jobs (
      job_id, tenant_id, order_id, station_id, printer_id, ticket_revision,
      job_type, idempotency_key, payload_snapshot, status, attempt_count,
      last_error, is_reprint, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, NULL, 1, ?, ?)`
  ).run(
    newJobId,
    job.tenant_id,
    job.order_id,
    job.station_id,
    job.printer_id,
    job.ticket_revision,
    job.job_type,
    idempotencyKey,
    JSON.stringify(payload),
    ts,
    ts
  );
  recordEvent(db, newJobId, null, "PENDING", `Reprint of ${job.job_id}`);
  // A failed ticket that was reprinted is handled: the new job carries the print
  // (and its own failure, if any), so the old one leaves "Needs attention".
  if (["FAILED", "UNKNOWN", "NEEDS_REVIEW"].includes(job.status)) {
    confirmJob(job.job_id, `Replaced by reprint ${newJobId}`);
  }
  return db.prepare(`SELECT * FROM print_jobs WHERE job_id = ?`).get(newJobId);
}
