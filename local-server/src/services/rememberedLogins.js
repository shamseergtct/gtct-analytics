/**
 * "Remember me on this PC" — one-tap sign-in for cashier / staff accounts.
 *
 * The device keeps a random key (not the password). A remembered sign-in stops
 * working when: the password is changed/reset, the user is disabled or becomes
 * an admin, 30 days pass without using it, the user taps ✕ on that device, or
 * an admin signs out the user's remembered devices (Staff page).
 */
import { randomBytes, createHash } from "node:crypto";
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { hashSessionToken, issueStaffSession, staffSessionRoleOf, staffUserById } from "./staffAuth.js";

export const REMEMBER_DAYS = 30;
const REMEMBER_MS = REMEMBER_DAYS * 24 * 60 * 60 * 1000;
const MAX_PER_USER = 20;

function passwordStamp(passwordHash) {
  return createHash("sha256").update(`gtct-remember:${String(passwordHash || "")}`).digest("hex").slice(0, 32);
}

function userRow(_db, shopId, userId) {
  return staffUserById(shopId, userId);
}

/** Only cashier / kitchen / delivery staff — never an admin account. */
export function canRemember(role) {
  return Boolean(role) && role !== "admin";
}

export function createRememberedLogin(shopId, userId) {
  const db = getDb();
  const user = userRow(db, shopId, userId);
  if (!user || user.is_active !== 1 || !canRemember(staffSessionRoleOf(user.role_id))) return null;
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + REMEMBER_MS).toISOString();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO staff_remembered_logins
         (remember_id, shop_id, user_id, token_hash, password_stamp, created_at, last_used_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    ).run(newId("rmb"), shopId, userId, hashSessionToken(token), passwordStamp(user.password_hash), nowIso, nowIso, expiresAt);
    // Keep the newest few per user; older devices are forgotten.
    db.prepare(
      `UPDATE staff_remembered_logins SET revoked_at = ?
       WHERE shop_id = ? AND user_id = ? AND revoked_at IS NULL AND remember_id NOT IN (
         SELECT remember_id FROM staff_remembered_logins
         WHERE shop_id = ? AND user_id = ? AND revoked_at IS NULL
         ORDER BY last_used_at DESC LIMIT ?)`
    ).run(nowIso, shopId, userId, shopId, userId, MAX_PER_USER);
  })();
  return {
    token,
    userId: user.user_id,
    username: user.username,
    fullName: user.full_name || user.username,
    expiresAt,
  };
}

/**
 * Sign in with a remembered device key. Same result shape as a password sign-in
 * (plus username/fullName), or { ok:false, status, error, forget:true } when the
 * device should drop the key.
 */
export function signInRemembered(shopId, token, { terminalId = null } = {}) {
  const gone = (error) => ({ ok: false, status: 401, error, forget: true });
  if (typeof token !== "string" || token.length < 20 || token.length > 200) {
    return gone("This remembered sign-in is not valid. Sign in with your password.");
  }
  const db = getDb();
  const row = db
    .prepare(
      `SELECT * FROM staff_remembered_logins WHERE token_hash = ? AND shop_id = ?`
    )
    .get(hashSessionToken(token), shopId);
  const now = new Date();
  if (!row || row.revoked_at || Date.parse(row.expires_at) <= now.getTime()) {
    return gone("Remembered sign-in has ended. Sign in with your password.");
  }
  const user = userRow(db, shopId, row.user_id);
  const role = user ? staffSessionRoleOf(user.role_id) : "";
  const stampOk = user && passwordStamp(user.password_hash) === row.password_stamp;
  if (!user || user.is_active !== 1 || !canRemember(role) || !stampOk) {
    db.prepare(`UPDATE staff_remembered_logins SET revoked_at = ? WHERE remember_id = ?`).run(now.toISOString(), row.remember_id);
    return gone(
      !stampOk && user
        ? "Your password was changed. Sign in with the new password."
        : "This account cannot use remembered sign-in. Sign in with your password."
    );
  }
  const nowIso = now.toISOString();
  db.prepare(
    `UPDATE staff_remembered_logins SET last_used_at = ?, expires_at = ? WHERE remember_id = ?`
  ).run(nowIso, new Date(now.getTime() + REMEMBER_MS).toISOString(), row.remember_id);
  const issued = issueStaffSession({ shopId, userId: user.user_id, terminalId });
  return {
    ok: true,
    role,
    deviceId: issued.deviceId,
    userId: issued.userId,
    token: issued.token,
    sessionId: issued.sessionId,
    terminalId: issued.terminalId || "",
    username: user.username,
    fullName: user.full_name || user.username,
  };
}

/** The user tapped ✕ on this device. */
export function forgetRememberedLogin(shopId, token) {
  if (typeof token !== "string" || !token) return false;
  const info = getDb()
    .prepare(
      `UPDATE staff_remembered_logins SET revoked_at = ?
       WHERE token_hash = ? AND shop_id = ? AND revoked_at IS NULL`
    )
    .run(new Date().toISOString(), hashSessionToken(token), shopId);
  return info.changes > 0;
}

/** Admin: sign out every remembered device of one user. */
export function revokeRememberedForUser(shopId, userId) {
  const info = getDb()
    .prepare(
      `UPDATE staff_remembered_logins SET revoked_at = ?
       WHERE shop_id = ? AND user_id = ? AND revoked_at IS NULL`
    )
    .run(new Date().toISOString(), shopId, userId);
  return info.changes;
}

/** Admin: how many devices remember each user (active only). */
export function rememberedCounts(shopId) {
  const rows = getDb()
    .prepare(
      `SELECT user_id, COUNT(*) AS n FROM staff_remembered_logins
       WHERE shop_id = ? AND revoked_at IS NULL AND expires_at > ?
       GROUP BY user_id`
    )
    .all(shopId, new Date().toISOString());
  return Object.fromEntries(rows.map((r) => [r.user_id, Number(r.n)]));
}
