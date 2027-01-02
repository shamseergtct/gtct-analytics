/**
 * Lightweight incoming-call buffer for TEST pilot screen-pop.
 * A USB modem / softphone agent can POST here; Sales polls latest.
 */
import { getDb } from "../db/db.js";
import { nowIso } from "../util/time.js";
import {
  findCustomerByPhone,
  isInternationalCaller,
  parsePhone,
  phoneE164,
  shopDialCode,
} from "./customers.js";

/** Extra caller details: is it a call from abroad, and the full +number. */
function callerExtras(shopId, phone) {
  const cc = shopDialCode(shopId);
  return {
    international: isInternationalCaller(phone, cc),
    e164: phoneE164(phone, cc),
  };
}

const META_KEY = "gtct.caller_id.latest.v1";

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function readLatest(shopId) {
  const row = getDb()
    .prepare(`SELECT value FROM meta WHERE key = ?`)
    .get(`${META_KEY}:${shopId}`);
  if (!row?.value) return null;
  try {
    const parsed = JSON.parse(row.value);
    if (!parsed?.phone || !parsed?.receivedAt) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeLatest(shopId, payload) {
  const key = `${META_KEY}:${shopId}`;
  const value = JSON.stringify(payload);
  getDb()
    .prepare(
      `INSERT INTO meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .run(key, value);
}

export function getLatestCaller(shopId) {
  const latest = readLatest(shopId);
  if (!latest) return { call: null, customer: null };
  const customer = findCustomerByPhone(shopId, latest.phone);
  return {
    call: {
      phone: latest.phone,
      phoneKey: latest.phoneKey,
      receivedAt: latest.receivedAt,
      source: latest.source || "manual",
      ...callerExtras(shopId, latest.phone),
    },
    customer,
  };
}

export function recordIncomingCaller(shopId, { phone, source = "manual", label = "" } = {}) {
  const name = String(label || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);
  // The phone helper may only know a name (WhatsApp shows the saved contact name, no number).
  if (!String(phone || "").trim() && name) {
    const entry = addToCallList(shopId, {
      phone: "",
      phoneKey: "",
      label: name,
      receivedAt: nowIso(),
      source: String(source || "manual").slice(0, 40),
    });
    return { call: callView(shopId, entry, false).call, customer: null };
  }
  let parsed;
  try {
    parsed = parsePhone(phone);
  } catch (err) {
    fail(err.status || 400, err.message || "Enter a valid phone number.", "CALLER_PHONE");
  }
  const payload = {
    phone: parsed.phone,
    phoneKey: parsed.phoneKey,
    receivedAt: nowIso(),
    source: String(source || "manual").slice(0, 40),
  };
  writeLatest(shopId, payload);
  const entry = addToCallList(shopId, { ...payload, label: name });
  const customer = findCustomerByPhone(shopId, parsed.phone);
  return {
    call: {
      phone: payload.phone,
      phoneKey: payload.phoneKey,
      receivedAt: payload.receivedAt,
      source: payload.source,
      ...callerExtras(shopId, payload.phone),
      callId: entry.id,
      sources: entry.sources,
      firstAt: entry.firstAt,
      label: entry.label || "",
    },
    customer,
  };
}

/* ---------- Calls list: several lines (landline, mobile, WhatsApp) can ring together ---------- */

const CALLS_KEY = "gtct.caller_id.calls.v1";
const KEEP_CALLS = 20;
/** A ringing card stays on screen this long (the newest ringing call stays until used or closed). */
export const CALL_ACTIVE_MS = 3 * 60 * 1000;
/** The same number again within this time is the same caller (e.g. mobile, then WhatsApp). */
const SAME_CALLER_MS = 3 * 60 * 1000;

function readCalls(shopId) {
  const row = getDb().prepare(`SELECT value FROM meta WHERE key = ?`).get(`${CALLS_KEY}:${shopId}`);
  if (!row?.value) return [];
  try {
    const list = JSON.parse(row.value);
    return Array.isArray(list) ? list.filter((c) => c && c.id && (c.phone || c.label)) : [];
  } catch {
    return [];
  }
}

function writeCalls(shopId, list) {
  getDb()
    .prepare(
      `INSERT INTO meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .run(`${CALLS_KEY}:${shopId}`, JSON.stringify(list.slice(0, KEEP_CALLS)));
}

function sameCallerKey(shopId, phone, label = "") {
  if (!String(phone || "").trim()) return `name:${String(label).toLowerCase()}`;
  return phoneE164(phone, shopDialCode(shopId)) || String(phone).replace(/\D/g, "");
}

function addToCallList(shopId, payload) {
  const list = readCalls(shopId);
  const key = sameCallerKey(shopId, payload.phone, payload.label);
  const now = Date.parse(payload.receivedAt);
  const same = list.find(
    (c) => c.status === "ringing" && c.key === key && now - Date.parse(c.lastAt) <= SAME_CALLER_MS
  );
  if (same) {
    if (!same.sources.includes(payload.source)) same.sources.push(payload.source);
    same.lastAt = payload.receivedAt;
    if (payload.label && !same.label) same.label = payload.label;
    // Newest call first.
    const rest = list.filter((c) => c !== same);
    writeCalls(shopId, [same, ...rest]);
    return same;
  }
  const entry = {
    id: `call_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    key,
    phone: payload.phone,
    phoneKey: payload.phoneKey,
    label: payload.label || "",
    sources: [payload.source],
    firstAt: payload.receivedAt,
    lastAt: payload.receivedAt,
    status: "ringing",
    doneAt: null,
  };
  writeCalls(shopId, [entry, ...list]);
  return entry;
}

function callView(shopId, c, withCustomer = true) {
  const hasPhone = Boolean(String(c.phone || "").trim());
  return {
    call: {
      callId: c.id,
      phone: c.phone,
      phoneKey: c.phoneKey,
      receivedAt: c.lastAt,
      firstAt: c.firstAt,
      source: c.sources[c.sources.length - 1] || "manual",
      sources: c.sources,
      status: c.status,
      doneAt: c.doneAt,
      label: c.label || "",
      ...(hasPhone ? callerExtras(shopId, c.phone) : { international: false, e164: "" }),
    },
    customer: withCustomer && hasPhone ? findCustomerByPhone(shopId, c.phone) : null,
  };
}

/** Cards to show now (newest first), and on request the last 20 calls. */
export function listCalls(shopId, { recent = false, now = Date.now() } = {}) {
  const list = readCalls(shopId);
  const ringing = list.filter((c) => c.status === "ringing");
  const active = ringing.filter((c, i) => i === 0 || now - Date.parse(c.lastAt) <= CALL_ACTIVE_MS);
  const out = {
    active: active.map((c) => callView(shopId, c)),
    recentCount: list.filter((c) => !c.hidden).length,
    rev: list.map((c) => `${c.id}:${c.status}:${c.lastAt}:${c.hidden ? 1 : 0}`).join("|"),
  };
  // ✕ on a Recent calls line hides it from the list; the call itself is kept.
  if (recent) out.recent = list.filter((c) => !c.hidden).map((c) => callView(shopId, c));
  return out;
}

/** Card used for an order ("used"), closed ("dismissed"), or hidden from Recent calls ("hidden"). */
export function markCall(shopId, callId, as = "dismissed") {
  const status = as === "used" ? "used" : "dismissed";
  const list = readCalls(shopId);
  const c = list.find((row) => row.id === callId);
  if (!c) fail(404, "This call is no longer in the list.", "CALL_NOT_FOUND");
  if (as === "hidden") {
    c.hidden = true;
    c.hiddenAt = nowIso();
    if (c.status === "ringing") { c.status = "dismissed"; c.doneAt = c.hiddenAt; }
    writeCalls(shopId, list);
    return { ok: true, call: callView(shopId, c, false).call };
  }
  // A missed call used later from Recent calls still becomes "used".
  if (c.status === "ringing" || status === "used") {
    c.status = status;
    c.doneAt = nowIso();
  }
  writeCalls(shopId, list);
  const latest = readLatest(shopId);
  if (latest && c.phone && sameCallerKey(shopId, latest.phone) === c.key) deleteLatest(shopId);
  return { ok: true, call: callView(shopId, c, false).call };
}

function deleteLatest(shopId) {
  getDb().prepare(`DELETE FROM meta WHERE key = ?`).run(`${META_KEY}:${shopId}`);
}

export function clearLatestCaller(shopId) {
  deleteLatest(shopId);
  // Older screens clear without a call id: close the newest ringing card.
  const list = readCalls(shopId);
  const newest = list.find((c) => c.status === "ringing");
  if (newest) {
    newest.status = "dismissed";
    newest.doneAt = nowIso();
    writeCalls(shopId, list);
  }
  return { cleared: true };
}
