#!/usr/bin/env node
/**
 * Make the key pair for the weekly encrypted backup (run ONCE on the owner's Mac):
 *   node scripts/backup-key-new.mjs
 * - Private key -> ~/Desktop/GTCT-backup-PRIVATE-<id>.pem  (move it to USB; never send it)
 * - Public key  -> src/backup/backupPublicKey.js (goes into the POS build)
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.join(here, "..", "src", "backup", "backupPublicKey.js");
const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
if (/BACKUP_PUBLIC_KEY_PEM = "-----BEGIN/.test(current) && !process.argv.includes("--replace")) {
  console.error("A backup key is already set. Backups made with it need its private key.\nRun with --replace only if you really want a new key.");
  process.exit(1);
}
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 4096,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const id = crypto.createHash("sha256").update(publicKey).digest("hex").slice(0, 12);
const out = path.join(os.homedir(), "Desktop", `GTCT-backup-PRIVATE-${id}.pem`);
fs.writeFileSync(out, privateKey, { mode: 0o600 });
fs.writeFileSync(target, `/**
 * Public key for the weekly encrypted cloud backup. Only the owner's PRIVATE key
 * (kept on USB, never in this repo) can open a backup.
 * Made with: node scripts/backup-key-new.mjs
 */
export const BACKUP_KEY_ID = ${JSON.stringify(id)};
export const BACKUP_PUBLIC_KEY_PEM = ${JSON.stringify(publicKey)};
`);
console.log(`Key id: ${id}`);
console.log(`PRIVATE key saved to: ${out}`);
console.log("Move it to your USB now and delete it from the Desktop. Never email or chat it.");
console.log(`Public key written to: ${target}`);
