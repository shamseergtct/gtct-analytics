/**
 * Reports PIN lock (Shop Settings → Reports PIN, admin only).
 *
 * When on, the Reports page asks for the 4-digit PIN every time it is opened
 * (every user, admin included) and the server refuses report data without a
 * fresh unlock token:
 *   - the token lives only in that open page (memory), so a reload asks again
 *   - it expires after 15 minutes without use
 *   - 5 wrong PINs → that user is blocked for 5 minutes (audited)
 * The PIN is stored as a salted scrypt hash, never as digits.
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { getDb } from "../db/db.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";

const IDLE_MS = 15 * 60 * 1000;
const MAX_TRIES = 5;
const BLOCK_MS = 5 * 60 * 1000;
const tokens = new Map(); // token -> { userId, lastUsed }
const tries = new Map(); // userId -> { count, blockedUntil }

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function row(shopId) {
  try {
    return (
      getDb()
        .prepare(`SELECT reports_lock_enabled, reports_pin_hash, reports_pin_salt FROM shop_settings WHERE shop_id = ?`)
        .get(shopId) || null
    );
  } catch {
    return null; // before migration 069
  }
}

function hashPin(pin, salt) {
  return scryptSync(String(pin), salt, 32).toString("hex");
}

export function reportsLockStatus(shopId) {
  const r = row(shopId);
  return { enabled: Boolean(r?.reports_lock_enabled) && Boolean(r?.reports_pin_hash), pinSet: Boolean(r?.reports_pin_hash), idleMinutes: IDLE_MS / 60000 };
}

/** input: { enabled, pin? } — pin (4 digits) required the first time and to change it. */
export function updateReportsLock(shopId, input, actor) {
  if (!actor?.userId || actor.role !== "admin") fail(403, "Only an admin can change the Reports PIN.", "REPORTS_LOCK_FORBIDDEN");
  const enabled = Boolean(input?.enabled);
  const pin = input?.pin == null ? "" : String(input.pin);
  if (pin && !/^\d{4}$/.test(pin)) fail(400, "The PIN must be exactly 4 digits.", "PIN_FORMAT");
  const current = row(shopId);
  if (enabled && !pin && !current?.reports_pin_hash) fail(400, "Set a 4-digit PIN first.", "PIN_REQUIRED");
  const db = getDb();
  if (pin) {
    const salt = randomBytes(16).toString("hex");
    db.prepare(
      `UPDATE shop_settings SET reports_pin_hash = ?, reports_pin_salt = ?, reports_lock_enabled = ?, updated_at = ? WHERE shop_id = ?`
    ).run(hashPin(pin, salt), salt, enabled ? 1 : 0, nowIso(), shopId);
  } else {
    db.prepare(`UPDATE shop_settings SET reports_lock_enabled = ?, updated_at = ? WHERE shop_id = ?`).run(enabled ? 1 : 0, nowIso(), shopId);
  }
  // A new PIN or switching off ends every open unlock.
  tokens.clear();
  recordAudit({
    actorRole: actor.role,
    actorUserId: actor.userId,
    action: "shop.reports_lock.update",
    entityType: "shop_settings",
    entityId: shopId,
    detail: { enabled, pinChanged: Boolean(pin) },
  });
  return reportsLockStatus(shopId);
}

/** Correct PIN → a token for this page only. */
export function unlockReports(shopId, pin, actor) {
  const status = reportsLockStatus(shopId);
  if (!status.enabled) return { token: "", locked: false };
  const key = String(actor?.userId || "anon");
  const t = tries.get(key) || { count: 0, blockedUntil: 0 };
  const now = Date.now();
  if (t.blockedUntil > now) {
    const mins = Math.ceil((t.blockedUntil - now) / 60000);
    fail(429, `Too many wrong PINs. Try again in ${mins} minute${mins === 1 ? "" : "s"}.`, "PIN_BLOCKED");
  }
  const r = row(shopId);
  const ok =
    /^\d{4}$/.test(String(pin || "")) &&
    timingSafeEqual(Buffer.from(hashPin(pin, r.reports_pin_salt), "hex"), Buffer.from(r.reports_pin_hash, "hex"));
  if (!ok) {
    t.count = t.blockedUntil && t.blockedUntil <= now ? 1 : t.count + 1;
    if (t.count >= MAX_TRIES) {
      t.blockedUntil = now + BLOCK_MS;
      t.count = 0;
    } else {
      t.blockedUntil = 0;
    }
    tries.set(key, t);
    recordAudit({
      actorRole: actor?.role || "",
      actorUserId: actor?.userId || "",
      action: "reports.unlock.wrong_pin",
      entityType: "shop_settings",
      entityId: shopId,
      detail: { blocked: t.blockedUntil > now },
    });
    if (t.blockedUntil > now) fail(429, "Too many wrong PINs. Try again in 5 minutes.", "PIN_BLOCKED");
    fail(401, `Wrong PIN. ${MAX_TRIES - t.count} tr${MAX_TRIES - t.count === 1 ? "y" : "ies"} left.`, "PIN_WRONG");
  }
  tries.delete(key);
  const token = randomBytes(24).toString("hex");
  tokens.set(token, { userId: key, lastUsed: now });
  // Forget expired tokens.
  for (const [k, v] of tokens) if (now - v.lastUsed > IDLE_MS) tokens.delete(k);
  return { token, locked: true, idleMinutes: IDLE_MS / 60000 };
}

/** '' when report data may be served; otherwise the reason (caller answers 423). */
export function reportsLockBlocker(shopId, token, actor) {
  if (!reportsLockStatus(shopId).enabled) return "";
  const t = tokens.get(String(token || ""));
  const now = Date.now();
  if (!t || t.userId !== String(actor?.userId || "anon") || now - t.lastUsed > IDLE_MS) {
    if (t) tokens.delete(String(token));
    return "Enter the Reports PIN.";
  }
  t.lastUsed = now;
  return "";
}
