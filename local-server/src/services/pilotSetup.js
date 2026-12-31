/**
 * First-run bootstrap for the Windows TEST PILOT package.
 * Available only while no active Admin exists. Never embeds credentials.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDb } from "../db/db.js";
import { createFirstAdmin, StaffAuthError } from "./staffAuth.js";
import { getShopSettings, updateShopSettings } from "./shopSettings.js";

const RUNTIME_FILE = "pilot-runtime.json";

// Currencies offered at first-run setup: code, label printed on bills, decimals.
// Any other 3-letter code can be typed; decimals can be changed (0-3).
export const SETUP_CURRENCIES = [
  { code: "BHD", label: "BHD", name: "Bahraini Dinar", decimals: 3 },
  { code: "SAR", label: "SAR", name: "Saudi Riyal", decimals: 2 },
  { code: "AED", label: "AED", name: "UAE Dirham", decimals: 2 },
  { code: "QAR", label: "QR", name: "Qatari Riyal", decimals: 2 },
  { code: "KWD", label: "KWD", name: "Kuwaiti Dinar", decimals: 3 },
  { code: "OMR", label: "OMR", name: "Omani Rial", decimals: 3 },
  { code: "INR", label: "₹", name: "Indian Rupee", decimals: 2 },
  { code: "USD", label: "$", name: "US Dollar", decimals: 2 },
];

/** "pc" (Windows installer) or "tablet" (Android app sets GTCT_DEVICE_KIND=tablet). */
function deviceKind() {
  return String(process.env.GTCT_DEVICE_KIND || "").toLowerCase() === "tablet" ? "tablet" : "pc";
}

function setupCurrency(input) {
  const code = String(input.currencyCode || "BHD").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) {
    throw Object.assign(new Error("Choose a currency (3-letter code, e.g. BHD)."), { status: 400 });
  }
  const known = SETUP_CURRENCIES.find((c) => c.code === code);
  const rawDecimals = input.currencyDecimals;
  const decimals = rawDecimals === undefined || rawDecimals === null || rawDecimals === ""
    ? (known ? known.decimals : 2)
    : Number(rawDecimals);
  if (![0, 1, 2, 3].includes(decimals)) {
    throw Object.assign(new Error("Decimals must be 0, 1, 2 or 3."), { status: 400 });
  }
  const label = String(input.currencyLabel || "").trim().slice(0, 8) || (known ? known.label : code);
  return { code, label, decimals };
}

function activeAdminExists(shopId) {
  const row = getDb()
    .prepare(
      `SELECT u.user_id
       FROM staff_users u
       JOIN staff_user_roles r
         ON r.user_id = u.user_id AND r.shop_id = u.shop_id
       WHERE u.shop_id = ?
         AND u.is_active = 1
         AND r.role_id = 'role_admin'
         AND r.revoked_at IS NULL
       LIMIT 1`
    )
    .get(shopId);
  return Boolean(row);
}

function defaultBackupDir() {
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "GTCT", "RestaurantPilot-Backups");
  }
  return path.join(os.tmpdir(), "gtct-restaurant-pilot-backups");
}

function readRuntimePrefs(dataDir) {
  const file = path.join(dataDir, RUNTIME_FILE);
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function assertSafeBackupDir(backupDir, dataDir) {
  const raw = String(backupDir || "").trim();
  if (!raw) throw Object.assign(new Error("Choose a backup folder."), { status: 400 });
  if (!path.isAbsolute(raw)) {
    throw Object.assign(new Error("Backup folder must be an absolute path."), { status: 400 });
  }
  if (raw.startsWith("\\\\") || raw.startsWith("//")) {
    throw Object.assign(new Error("Backup folder cannot be a network share."), { status: 400 });
  }
  const resolved = path.resolve(raw);
  const data = path.resolve(dataDir);
  if (resolved === data || resolved.startsWith(data + path.sep)) {
    throw Object.assign(new Error("Backup folder must be outside the database folder."), {
      status: 400,
    });
  }
  const root = path.parse(resolved).root;
  if (resolved === root || resolved === os.homedir()) {
    throw Object.assign(new Error("Backup folder cannot be a drive root or home folder."), {
      status: 400,
    });
  }
  return resolved;
}

export function getPilotSetupStatus(config) {
  const shopId = config.testTenantId;
  getShopSettings(shopId);
  const needsSetup = !activeAdminExists(shopId);
  const prefs = readRuntimePrefs(config.dataDir);
  return {
    needsSetup,
    operatingMode: config.operatingMode,
    packageLabel: "TEST PILOT",
    physicalPrintEnabled: Boolean(config.physicalPrintEnabled),
    dataDirConfigured: Boolean(config.dataDir),
    suggestedBackupDir: prefs.backupDir || process.env.GTCT_TEST_BACKUP_DIR || defaultBackupDir(),
    currencyPresetDefault: "BHD",
    currencies: SETUP_CURRENCIES,
    deviceKind: deviceKind(),
  };
}

/**
 * First run on a new PC / tablet: restore a GTCT backup file (.sqlite, opened by the GTCT office)
 * instead of starting empty. Only while no Admin exists. The shop's own Admin logins come with it.
 */
export async function restoreFromBackupFile(config, filePath, input = {}) {
  const shopId = config.testTenantId;
  if (activeAdminExists(shopId)) {
    throw Object.assign(new Error("Setup is already complete. Use Admin → Backup → Import instead."), { status: 409, code: "SETUP_DONE" });
  }
  const tablet = deviceKind() === "tablet";
  const backupDir = assertSafeBackupDir(
    (tablet ? "" : input.backupDir) || process.env.GTCT_TEST_BACKUP_DIR || defaultBackupDir(),
    config.dataDir
  );
  fs.mkdirSync(backupDir, { recursive: true });
  const { importPortableFile } = await import("./portableBackup.js");
  const out = await importPortableFile(config, filePath);
  if (!activeAdminExists(shopId)) {
    throw Object.assign(new Error("Restored, but this backup has no active Admin. Finish the setup form to add one."), { status: 409, code: "NO_ADMIN_IN_BACKUP" });
  }
  const runtime = {
    version: 1,
    packageLabel: "TEST_PILOT",
    backupDir,
    port: Number(config.port) || 8787,
    restoredAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(config.dataDir, RUNTIME_FILE), `${JSON.stringify(runtime, null, 2)}\n`, { encoding: "utf8", flag: "w" });
  const shop = getShopSettings(shopId);
  return { ok: true, shopName: shop.displayName || "", bytes: out.bytes, safetyCopyKept: out.safetyCopyKept, next: { login: "/" } };
}

export function bootstrapPilotSetup(config, input = {}) {
  if (config.operatingMode !== "TEST") {
    throw Object.assign(new Error("Setup is available only in TEST PILOT mode."), { status: 403 });
  }
  if (!config.loopback) {
    throw Object.assign(new Error("First-run setup is only allowed on this computer."), {
      status: 403,
    });
  }
  const shopId = config.testTenantId;
  if (activeAdminExists(shopId)) {
    throw Object.assign(new Error("Setup is already complete. Sign in with your Admin account."), {
      status: 409,
      code: "setup_complete",
    });
  }

  const shopName = String(input.shopName || "").trim();
  const addressText = String(input.addressText || "").trim();
  const fullName = String(input.fullName || "").trim();
  const username = String(input.username || "").trim();
  const password = String(input.password || "");
  const confirmPassword = String(input.confirmPassword || "");
  if (!shopName) throw Object.assign(new Error("Enter the shop name."), { status: 400 });
  if (password !== confirmPassword) {
    throw Object.assign(new Error("The passwords did not match."), { status: 400 });
  }

  const currency = setupCurrency(input);
  const backupDir = assertSafeBackupDir(
    input.backupDir || process.env.GTCT_TEST_BACKUP_DIR || defaultBackupDir(),
    config.dataDir
  );
  fs.mkdirSync(backupDir, { recursive: true });

  // Ensure shop row exists, then apply the chosen currency + profile before creating Admin.
  getShopSettings(shopId);
  updateShopSettings(
    shopId,
    {
      displayName: shopName,
      addressText,
      currencyCode: currency.code,
      currencyLabel: currency.label,
      currencyDecimals: currency.decimals,
      confirmCurrencyChange: true,
    },
    { role: "admin" }
  );

  let created;
  try {
    created = createFirstAdmin({
      shopId,
      fullName,
      username,
      password,
    });
  } catch (err) {
    if (err instanceof StaffAuthError) {
      throw Object.assign(new Error(err.message), { status: 400, code: err.code });
    }
    throw err;
  }

  const runtime = {
    version: 1,
    packageLabel: "TEST_PILOT",
    backupDir,
    port: Number(config.port) || 8787,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(config.dataDir, RUNTIME_FILE), `${JSON.stringify(runtime, null, 2)}\n`, {
    encoding: "utf8",
    flag: "w",
  });

  return {
    ok: true,
    username: created.username,
    next: {
      printers: "/settings.html",
      sales: "/",
      note: "Configure Kitchen and Cashier printers after sign-in. Physical automatic printing stays off until an authorized manual test succeeds.",
    },
  };
}
