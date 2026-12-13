#!/usr/bin/env node
/**
 * Open a weekly encrypted backup (owner only):
 *   node scripts/backup-decrypt.mjs <backup.gtctbk> <private-key.pem> [out.sqlite]
 * The result is a normal POS database: use Admin -> Backup -> Import on the new PC.
 * Streams the file, so backups of any size open (no 2 GB limit).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";

const [file, keyFile, outArg] = process.argv.slice(2);
if (!file || !keyFile) {
  console.error("Usage: node scripts/backup-decrypt.mjs <backup.gtctbk> <private-key.pem> [out.sqlite]");
  process.exit(1);
}
const fd = fs.openSync(file, "r");
const head = Buffer.alloc(12);
fs.readSync(fd, head, 0, 12, 0);
if (head.subarray(0, 8).toString("utf8") !== "GTCTBK1\n") throw new Error("Not a GTCT backup file.");
const len = head.readUInt32BE(8);
const hb = Buffer.alloc(len);
fs.readSync(fd, hb, 0, len, 12);
fs.closeSync(fd);
const header = JSON.parse(hb.toString("utf8"));
const key = crypto.privateDecrypt({ key: fs.readFileSync(keyFile, "utf8"), padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
  Buffer.from(header.wrappedKey, "base64"));
const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(header.iv, "base64"));
decipher.setAuthTag(Buffer.from(header.tag, "base64"));
const out = outArg || file.replace(/\.[^.]+$/, "") + ".sqlite";
const partial = `${out}.partial`;
try {
  await pipeline(fs.createReadStream(file, { start: 12 + len }), decipher, zlib.createGunzip(), fs.createWriteStream(partial));
} catch (err) {
  try { fs.unlinkSync(partial); } catch { /* none */ }
  throw new Error(`Could not open this backup (wrong key or damaged file): ${err.message}`);
}
fs.renameSync(partial, out);
console.log(`Opened (key ${header.keyId || "?"}) -> ${out}`);
