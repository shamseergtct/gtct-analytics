#!/usr/bin/env node
/**
 * Open a weekly encrypted backup (owner only):
 *   node scripts/backup-decrypt.mjs <backup.gtctbk> <private-key.pem> [out.sqlite]
 * The result is a normal POS database: use Admin -> Backup -> Import on the new PC.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import zlib from "node:zlib";

const [file, keyFile, outArg] = process.argv.slice(2);
if (!file || !keyFile) {
  console.error("Usage: node scripts/backup-decrypt.mjs <backup.gtctbk> <private-key.pem> [out.sqlite]");
  process.exit(1);
}
const buf = fs.readFileSync(file);
if (buf.subarray(0, 8).toString("utf8") !== "GTCTBK1\n") throw new Error("Not a GTCT backup file.");
const len = buf.readUInt32BE(8);
const header = JSON.parse(buf.subarray(12, 12 + len).toString("utf8"));
const key = crypto.privateDecrypt({ key: fs.readFileSync(keyFile, "utf8"), padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
  Buffer.from(header.wrappedKey, "base64"));
const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(header.iv, "base64"));
decipher.setAuthTag(Buffer.from(header.tag, "base64"));
const gz = Buffer.concat([decipher.update(buf.subarray(12 + len)), decipher.final()]);
const out = outArg || file.replace(/\.[^.]+$/, "") + ".sqlite";
fs.writeFileSync(out, zlib.gunzipSync(gz));
console.log(`Opened (key ${header.keyId || "?"}) -> ${out}`);
