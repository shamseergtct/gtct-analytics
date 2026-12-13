/**
 * Documents scanned at the shop (bills, statements) → GTCT office.
 * Saved locally first (works offline), uploaded by the cloud outbox loop, then
 * shown in Analytics → Documents exactly like documents sent from Analytics.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getDb } from "../db/db.js";
import { nowIso } from "../util/time.js";
import { log } from "../util/logger.js";
import { cloudSyncTarget } from "./cloudDeliveryBridge.js";
import { post, syncUrl } from "./cloudDayClose.js";

const TYPES = ["PURCHASE", "EXPENSE", "BANK", "SALARY", "OTHER"];
const MAX_PAGE_BYTES = 10 * 1024 * 1024;

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function docsDir(config) {
  return path.join(config.dataDir, "documents");
}

function hasTable(db) {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pos_documents'`).get());
  } catch {
    return false;
  }
}

/** Save a new document (pages as base64) and queue it for the office. */
export function createPosDocument(config, { type, note, pages }, auth) {
  const db = getDb();
  if (!hasTable(db)) fail(503, "Update the POS database first.", "NO_TABLE");
  if (!TYPES.includes(type)) fail(400, "Choose the document type.", "BAD_TYPE");
  const list = Array.isArray(pages) ? pages : [];
  if (!list.length) fail(400, "Scan or choose at least one page.", "NO_PAGES");
  if (list.length > 20) fail(400, "Up to 20 pages per document.", "TOO_MANY_PAGES");
  const docId = `pos_${Date.now().toString(36)}${crypto.randomBytes(4).toString("hex")}`;
  const dir = path.join(docsDir(config), docId);
  fs.mkdirSync(dir, { recursive: true });
  const stored = [];
  try {
    list.forEach((p, i) => {
      const contentType = p?.contentType === "application/pdf" ? "application/pdf" : "image/jpeg";
      const buf = Buffer.from(String(p?.data || ""), "base64");
      if (!buf.length) fail(400, `Page ${i + 1} is empty.`, "EMPTY_PAGE");
      if (buf.length > MAX_PAGE_BYTES) fail(400, `Page ${i + 1} is larger than 10 MB.`, "PAGE_TOO_BIG");
      const file = `${String(i + 1).padStart(2, "0")}.${contentType === "application/pdf" ? "pdf" : "jpg"}`;
      fs.writeFileSync(path.join(dir, file), buf);
      stored.push({ file, contentType, size: buf.length, name: String(p?.name || "").slice(0, 120) });
    });
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  const ts = nowIso();
  db.prepare(`INSERT INTO pos_documents (doc_id, shop_id, type, note, pages_json, created_by_user_id, created_by_name,
      status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`)
    .run(docId, config.testTenantId, type, String(note || "").trim().slice(0, 500), JSON.stringify(stored),
      auth?.userId || null, String(auth?.fullName || auth?.username || "").slice(0, 80), ts, ts);
  return { docId, pages: stored.length };
}

/** Upload documents still on this PC (called by the cloud outbox loop and after saving). */
export async function sendPendingDocuments(config, target = null) {
  const db = getDb();
  if (!hasTable(db)) return { sent: 0 };
  const shopId = config.testTenantId;
  const t = target || cloudSyncTarget(shopId, config);
  if (!t.enabled || !t.clientId || !t.headers) return { sent: 0 };
  const due = db.prepare(`SELECT * FROM pos_documents WHERE shop_id = ? AND status = 'PENDING'
      AND (next_at IS NULL OR next_at <= ?) ORDER BY created_at LIMIT 5`).all(shopId, nowIso());
  let sent = 0;
  for (const row of due) {
    try {
      const pages = JSON.parse(row.pages_json || "[]");
      const dir = path.join(docsDir(config), row.doc_id);
      for (let i = 0; i < pages.length; i += 1) {
        const buf = fs.readFileSync(path.join(dir, pages[i].file));
        await post(syncUrl(t.url, "doc-page", { clientId: t.clientId, docId: row.doc_id, page: i + 1, type: pages[i].contentType }),
          t.headers, buf, "application/octet-stream", 120000);
      }
      const out = await post(syncUrl(t.url, "doc-create"), t.headers, JSON.stringify({
        clientId: t.clientId, docId: row.doc_id, type: row.type, note: row.note, createdByName: row.created_by_name,
        pages: pages.map((p) => ({ name: p.name, contentType: p.contentType, size: p.size })),
      }), "application/json");
      db.prepare(`UPDATE pos_documents SET status = 'SENT', cloud_id = ?, attempts = attempts + 1, last_error = NULL,
          sent_at = ?, updated_at = ? WHERE doc_id = ?`).run(out.id || "", nowIso(), nowIso(), row.doc_id);
      // The office has it now: the local copy is no longer needed.
      fs.rmSync(dir, { recursive: true, force: true });
      sent += 1;
      log.info("Document sent to the office", { docId: row.doc_id, pages: pages.length });
    } catch (err) {
      const attempts = Number(row.attempts || 0) + 1;
      const waitMin = Math.min(60, 2 ** Math.min(attempts, 6));
      db.prepare(`UPDATE pos_documents SET attempts = ?, last_error = ?, next_at = ?, updated_at = ? WHERE doc_id = ?`)
        .run(attempts, String(err?.message || err).slice(0, 300), new Date(Date.now() + waitMin * 60000).toISOString(), nowIso(), row.doc_id);
      log.warn("Document upload failed - will retry", { docId: row.doc_id, attempts, error: err?.message || String(err) });
    }
  }
  return { sent };
}

/** This shop's documents: still on this PC + what the office has (last 2 months). */
export async function listPosDocuments(config) {
  const db = getDb();
  const shopId = config.testTenantId;
  const local = hasTable(db)
    ? db.prepare(`SELECT * FROM pos_documents WHERE shop_id = ? ORDER BY created_at DESC LIMIT 200`).all(shopId)
    : [];
  const t = cloudSyncTarget(shopId, config);
  let cloud = [];
  let cloudError = "";
  if (t.enabled && t.clientId && t.headers) {
    try {
      cloud = (await post(syncUrl(t.url, "doc-list"), t.headers, JSON.stringify({ clientId: t.clientId }), "application/json", 15000)).docs || [];
    } catch (err) {
      cloudError = err?.message || "Office not reachable.";
    }
  } else {
    cloudError = "This POS is not linked to GTCT Analytics.";
  }
  const pending = local.filter((r) => r.status === "PENDING").map((r) => ({
    id: r.doc_id, local: true, type: r.type, note: r.note, status: "UPLOADING",
    pages: JSON.parse(r.pages_json || "[]").length, createdAt: Date.parse(r.created_at) || 0, createdByName: r.created_by_name,
    lastError: r.last_error || "",
  }));
  return { docs: [...pending, ...cloud], cloudError };
}

export async function replyPosDocument(config, docId, text) {
  const t = cloudSyncTarget(config.testTenantId, config);
  if (!t.enabled || !t.clientId || !t.headers) fail(409, "This POS is not linked to GTCT Analytics.", "NOT_LINKED");
  const clean = String(text || "").trim();
  if (!clean) fail(400, "Write your answer first.", "EMPTY");
  return post(syncUrl(t.url, "doc-reply"), t.headers, JSON.stringify({ clientId: t.clientId, docId, text: clean }), "application/json", 15000);
}
