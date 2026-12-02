import fs from "node:fs";
import path from "node:path";
import { nowIso } from "./time.js";

let logFilePath = null;

export function initLogger(logDir) {
  fs.mkdirSync(logDir, { recursive: true });
  logFilePath = path.join(logDir, "local-server.log");
}

function write(level, message, meta) {
  const line = JSON.stringify({
    at: nowIso(),
    level,
    message,
    ...(meta ? { meta } : {}),
  });
  // eslint-disable-next-line no-console
  console.log(line);
  if (logFilePath) {
    try {
      fs.appendFileSync(logFilePath, `${line}\n`, "utf8");
      maybeRotate();
    } catch {
      // ignore disk log failures
    }
  }
}

/** Keep the log small: past 10 MB it moves to .1 (.2, .3 kept), so writes stay fast. */
const LOG_MAX_BYTES = 10 * 1024 * 1024;
const LOG_KEEP = 3;
let writesSinceCheck = 0;
function maybeRotate() {
  writesSinceCheck += 1;
  if (writesSinceCheck < 200) return;
  writesSinceCheck = 0;
  let size = 0;
  try {
    size = fs.statSync(logFilePath).size;
  } catch {
    return;
  }
  if (size < LOG_MAX_BYTES) return;
  try {
    for (let i = LOG_KEEP - 1; i >= 1; i -= 1) {
      const from = `${logFilePath}.${i}`;
      if (fs.existsSync(from)) fs.renameSync(from, `${logFilePath}.${i + 1}`);
    }
    fs.renameSync(logFilePath, `${logFilePath}.1`);
  } catch {
    // keep writing to the current file
  }
}

export const log = {
  info: (message, meta) => write("info", message, meta),
  warn: (message, meta) => write("warn", message, meta),
  error: (message, meta) => write("error", message, meta),
};
