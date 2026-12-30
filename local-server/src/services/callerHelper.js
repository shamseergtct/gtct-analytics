/**
 * Caller ID from the shop's Android phone ("GTCT Calls" helper app).
 *
 * The phone sends the number of a ringing mobile or WhatsApp call to this POS over the
 * shop Wi-Fi. It uses a small door of its own (port 8790), NOT the POS screens:
 *   GET  /gtct-calls/hello  -> shop name (so the phone can list POS copies on the Wi-Fi)
 *   POST /gtct-calls/pair   -> 6-digit code shown in Shop Settings -> this phone's key
 *   POST /gtct-calls/call   -> signed with the phone's key (HMAC-SHA256), never sent again
 * A UDP answer on port 8791 lets the phone find the POS when its Wi-Fi address changes.
 * The door is open only while a phone is paired or a pairing code is waiting.
 * GTCT_CALLER_HELPER=off turns it off completely.
 */
import crypto from "node:crypto";
import dgram from "node:dgram";
import http from "node:http";
import os from "node:os";
import { getDb } from "../db/db.js";
import { nowIso } from "../util/time.js";
import { log as logger } from "../util/logger.js";
import { getShopSettings } from "./shopSettings.js";
import { recordIncomingCaller } from "./callerId.js";

const DEVICES_KEY = "gtct.caller_helper.devices.v1";
const PAIR_MS = 10 * 60 * 1000;
const PAIR_TRIES = 5;
const CLOCK_SKEW_MS = 2 * 60 * 1000;
const MAX_BODY = 4096;
const SOURCES = new Set(["mobile", "whatsapp"]);

let shopId = "";
let pairing = null; // { code, expiresAt, tries }
let server = null;
let udp = null;
let started = false;
const seenSigs = new Map(); // replay guard: sig -> time
const hits = new Map(); // ip -> [times] (rate limit)

function log() {
  return logger;
}

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

export function callerHelperOff() {
  return ["off", "0", "false", "no"].includes(String(process.env.GTCT_CALLER_HELPER || "").trim().toLowerCase());
}

export function callerHelperPort() {
  const n = Number(process.env.GTCT_CALLER_HELPER_PORT || 8790);
  return Number.isInteger(n) && n > 1024 && n < 65535 ? n : 8790;
}

function discoveryPort() {
  return callerHelperPort() + 1;
}

/* ---------- paired phones (kept in this POS's own database) ---------- */

function readDevices() {
  const row = getDb().prepare(`SELECT value FROM meta WHERE key = ?`).get(`${DEVICES_KEY}:${shopId}`);
  if (!row?.value) return [];
  try {
    const list = JSON.parse(row.value);
    return Array.isArray(list) ? list.filter((d) => d && d.deviceId && d.secret) : [];
  } catch {
    return [];
  }
}

function writeDevices(list) {
  getDb()
    .prepare(
      `INSERT INTO meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .run(`${DEVICES_KEY}:${shopId}`, JSON.stringify(list.slice(0, 10)));
}

function shopName() {
  try {
    return String(getShopSettings(shopId).displayName || "").trim() || "GTCT POS";
  } catch {
    return "GTCT POS";
  }
}

/** This computer's Wi-Fi / LAN addresses (shown in Shop Settings for typing on the phone). */
export function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces() || {})) {
    for (const a of list || []) {
      if (a && a.family === "IPv4" && !a.internal) out.push(a.address);
    }
  }
  return out;
}

/** Shop Settings status. Never returns a phone's key. */
export function callerHelperStatus() {
  const pairingLeft = pairing && pairing.expiresAt > Date.now() ? pairing : null;
  return {
    enabled: !callerHelperOff(),
    running: Boolean(server?.listening),
    port: callerHelperPort(),
    addresses: lanAddresses(),
    deviceKind: String(process.env.GTCT_DEVICE_KIND || "").trim().toLowerCase() === "tablet" ? "tablet" : "pc",
    devices: readDevices().map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      pairedAt: d.pairedAt,
      lastSeenAt: d.lastSeenAt || null,
      lastCallAt: d.lastCallAt || null,
    })),
    pairing: pairingLeft ? { code: pairingLeft.code, expiresAt: new Date(pairingLeft.expiresAt).toISOString() } : null,
  };
}

/** Shop Settings -> Add phone: a 6-digit code for 10 minutes; the door opens for it. */
export async function startPairing() {
  if (callerHelperOff()) fail(409, "Phone caller ID is turned off on this computer (GTCT_CALLER_HELPER=off).", "HELPER_OFF");
  pairing = {
    code: String(crypto.randomInt(0, 1000000)).padStart(6, "0"),
    expiresAt: Date.now() + PAIR_MS,
    tries: 0,
  };
  await ensureListening();
  return callerHelperStatus();
}

export async function cancelPairing() {
  pairing = null;
  await closeIfIdle();
  return callerHelperStatus();
}

export async function removeDevice(deviceId) {
  const list = readDevices();
  const next = list.filter((d) => d.deviceId !== deviceId);
  if (next.length === list.length) fail(404, "This phone is not paired.", "HELPER_DEVICE_NOT_FOUND");
  writeDevices(next);
  await closeIfIdle();
  return callerHelperStatus();
}

/* ---------- the phone's door ---------- */

function pair(body, ip) {
  if (!pairing || pairing.expiresAt < Date.now()) fail(403, "No pairing code is waiting. Tap Add phone in Shop Settings first.", "NO_PAIRING");
  const code = String(body?.code || "").replace(/\D/g, "");
  const ok =
    code.length === 6 &&
    crypto.timingSafeEqual(Buffer.from(code.padEnd(6, "0")), Buffer.from(pairing.code));
  if (!ok) {
    pairing.tries += 1;
    if (pairing.tries >= PAIR_TRIES) {
      pairing = null; // too many wrong codes: make a new one
      fail(403, "Wrong code too many times. Tap Add phone again for a new code.", "PAIR_LOCKED");
    }
    fail(403, "Wrong code.", "PAIR_WRONG");
  }
  pairing = null;
  const device = {
    deviceId: `ph_${crypto.randomBytes(9).toString("base64url")}`,
    secret: crypto.randomBytes(32).toString("base64url"),
    name: String(body?.name || "Shop phone").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 40) || "Shop phone",
    pairedAt: nowIso(),
    pairedFrom: ip,
    lastSeenAt: nowIso(),
  };
  writeDevices([device, ...readDevices()]);
  log().info("caller helper phone paired", { deviceId: device.deviceId, name: device.name });
  return { ok: true, deviceId: device.deviceId, secret: device.secret, shopName: shopName() };
}

function verify(raw, sig) {
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    fail(400, "Bad request.", "BAD_JSON");
  }
  const devices = readDevices();
  const device = devices.find((d) => d.deviceId === String(body?.deviceId || ""));
  if (!device) fail(401, "This phone is not paired with this POS. Pair it again.", "NOT_PAIRED");
  const want = crypto.createHmac("sha256", device.secret).update(raw).digest("hex");
  const got = String(sig || "").toLowerCase();
  if (got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    fail(401, "Signature does not match. Pair the phone again.", "BAD_SIG");
  }
  const ts = Number(body.ts);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > CLOCK_SKEW_MS) {
    fail(401, "The phone's clock is wrong. Set the phone to automatic date and time.", "CLOCK");
  }
  if (seenSigs.has(want)) fail(409, "Already received.", "REPLAY");
  seenSigs.set(want, Date.now());
  for (const [k, t] of seenSigs) if (Date.now() - t > CLOCK_SKEW_MS * 2) seenSigs.delete(k);
  device.lastSeenAt = nowIso();
  return { body, device, devices };
}

function call(raw, sig) {
  const { body, device, devices } = verify(raw, sig);
  if (body.test) {
    device.lastCallAt = nowIso();
    writeDevices(devices);
    const r = recordIncomingCaller(shopId, { label: `Test call from ${device.name}`, source: "helper-test" });
    return { ok: true, test: true, callId: r.call.callId };
  }
  const source = SOURCES.has(String(body.source)) ? String(body.source) : "mobile";
  const phone = String(body.phone || "").trim();
  const label = String(body.label || "").trim().slice(0, 60);
  if (!phone && !label) fail(400, "No number or name.", "NO_CALLER");
  device.lastCallAt = nowIso();
  writeDevices(devices);
  let r;
  try {
    r = recordIncomingCaller(shopId, { phone, source, label });
  } catch (err) {
    // A hidden / odd number: still show the card with what the phone saw.
    if (!label && !phone) throw err;
    r = recordIncomingCaller(shopId, { label: label || phone, source });
  }
  return { ok: true, callId: r.call.callId, matched: Boolean(r.customer) };
}

function hello() {
  return { ok: true, app: "gtct-pos", shopName: shopName(), port: callerHelperPort(), pairing: Boolean(pairing && pairing.expiresAt > Date.now()) };
}

function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 500) hits.clear();
  return list.length > 60;
}

function send(res, status, json) {
  const body = JSON.stringify(json);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store" });
  res.end(body);
}

function handle(req, res) {
  const ip = String(req.socket?.remoteAddress || "");
  if (limited(ip)) return send(res, 429, { error: "Too many requests." });
  const path = String(req.url || "").split("?")[0];
  if (req.method === "GET" && path === "/gtct-calls/hello") return send(res, 200, hello());
  if (req.method !== "POST" || !["/gtct-calls/pair", "/gtct-calls/call"].includes(path)) {
    return send(res, 404, { error: "Not found." });
  }
  let raw = "";
  let tooBig = false;
  req.setEncoding("utf8");
  req.on("data", (chunk) => {
    if (tooBig) return;
    raw += chunk;
    if (raw.length > MAX_BODY) {
      tooBig = true;
      send(res, 413, { error: "Too big." });
      req.destroy();
    }
  });
  req.on("end", () => {
    if (tooBig) return;
    try {
      if (path === "/gtct-calls/pair") {
        let body = {};
        try {
          body = JSON.parse(raw || "{}");
        } catch {
          fail(400, "Bad request.", "BAD_JSON");
        }
        return send(res, 200, pair(body, ip));
      }
      return send(res, 200, call(raw, req.headers["x-gtct-sig"]));
    } catch (err) {
      return send(res, err.status || 500, { error: err.status ? err.message : "Could not take this call.", code: err.code || "" });
    }
  });
}

function needed() {
  return !callerHelperOff() && (readDevices().length > 0 || Boolean(pairing && pairing.expiresAt > Date.now()));
}

async function ensureListening() {
  if (server?.listening) return;
  const port = callerHelperPort();
  server = http.createServer(handle);
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  await new Promise((resolve) => {
    server.once("error", (err) => {
      log().warn("caller helper: could not open the phone door", { port, error: err.message });
      server = null;
      resolve();
    });
    server.listen(port, "0.0.0.0", () => {
      log().info("caller helper: phones can reach this POS on the shop Wi-Fi", { port });
      resolve();
    });
  });
  if (!server) return;
  try {
    udp = dgram.createSocket({ type: "udp4", reuseAddr: true });
    udp.on("error", (err) => {
      log().warn("caller helper: phone finder (UDP) not available", { error: err.message });
      try { udp?.close(); } catch { /* already closed */ }
      udp = null;
    });
    udp.on("message", (msg, rinfo) => {
      if (String(msg).trim() !== "GTCT-CALLS-DISCOVER") return;
      const reply = Buffer.from(JSON.stringify(hello()));
      udp?.send(reply, rinfo.port, rinfo.address);
    });
    udp.bind(discoveryPort(), "0.0.0.0");
  } catch {
    udp = null;
  }
}

async function closeIfIdle() {
  if (needed()) return;
  const s = server;
  server = null;
  if (udp) {
    try { udp.close(); } catch { /* already closed */ }
    udp = null;
  }
  if (s) await new Promise((resolve) => s.close(() => resolve()));
}

/** Called once at POS start: opens the door if a phone is already paired. */
export async function startCallerHelper(config) {
  shopId = config.testTenantId;
  if (started) return;
  started = true;
  if (needed()) await ensureListening();
  // A pairing code that runs out closes the door again.
  const t = setInterval(() => {
    if (pairing && pairing.expiresAt < Date.now()) pairing = null;
    void closeIfIdle();
  }, 30000);
  t.unref();
}

export async function stopCallerHelper() {
  pairing = null;
  const s = server;
  server = null;
  if (udp) {
    try { udp.close(); } catch { /* already closed */ }
    udp = null;
  }
  if (s) await new Promise((resolve) => s.close(() => resolve()));
  started = false;
}
