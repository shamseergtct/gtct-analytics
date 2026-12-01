/**
 * Windows only: the POS host runs the USB caller ID modem listener
 * (packaging/windows/scripts/caller-id-modem.ps1) itself, hidden - no
 * PowerShell window to keep open. One copy only (the script also holds a
 * system-wide lock), restarted automatically if it stops.
 * Disable with GTCT_CALLER_ID_AGENT=off.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { log } from "../util/logger.js";

const here = path.dirname(fileURLToPath(import.meta.url));

function scriptPath() {
  const candidates = [
    process.env.GTCT_CALLER_ID_SCRIPT || "",
    path.resolve(here, "../../packaging/windows/scripts/caller-id-modem.ps1"),
    path.resolve(here, "../../../caller-id-modem.ps1"),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || "";
}

function dataDir() {
  const base = process.env.LOCALAPPDATA || "";
  return base ? path.join(base, "GTCT", "RestaurantPilot") : "";
}

const state = {
  enabled: false,
  reason: "",
  child: null,
  pid: null,
  startedAt: null,
  restarts: 0,
  lastExit: null,
  stopping: false,
  timer: null,
};

/** Stop listener copies started outside the POS (old logon task, manual window). */
function stopStrayListeners() {
  const ps =
    "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | " +
    "Where-Object { $_.CommandLine -like '*caller-id-modem.ps1*' -and $_.ProcessId -ne $PID } | " +
    "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
  try {
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
      windowsHide: true,
      timeout: 15000,
    });
  } catch {
    /* best effort */
  }
}

function launch() {
  if (state.stopping) return;
  const script = scriptPath();
  if (!script) {
    state.reason = "Listener script not found";
    return;
  }
  const child = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      script,
    ],
    { windowsHide: true, stdio: "ignore" }
  );
  state.child = child;
  state.pid = child.pid || null;
  state.startedAt = new Date().toISOString();
  log.info("Caller ID listener started", { pid: state.pid });
  child.on("error", (err) => {
    state.lastExit = { at: new Date().toISOString(), error: err.message };
  });
  child.on("exit", (code) => {
    state.child = null;
    state.pid = null;
    state.lastExit = { at: new Date().toISOString(), code };
    if (state.stopping) return;
    state.restarts += 1;
    const waitMs = Math.min(60000, 5000 * Math.min(state.restarts, 12));
    log.warn("Caller ID listener stopped - restarting", { code, waitMs });
    state.timer = setTimeout(launch, waitMs);
    state.timer.unref?.();
  });
}

export function startCallerIdAgent() {
  const off = String(process.env.GTCT_CALLER_ID_AGENT || "").toLowerCase();
  // "force" lets tests run the manager off Windows (with a powershell.exe stand-in).
  if (process.platform !== "win32" && off !== "force") {
    state.reason = "Windows only";
    return { stop() {} };
  }
  if (["0", "off", "false", "no"].includes(off)) {
    state.reason = "Turned off (GTCT_CALLER_ID_AGENT)";
    return { stop() {} };
  }
  state.enabled = true;
  stopStrayListeners();
  launch();
  return { stop: stopCallerIdAgent };
}

export function stopCallerIdAgent() {
  state.stopping = true;
  if (state.timer) clearTimeout(state.timer);
  killChild();
}

/** taskkill /T also ends anything the listener started; plain kill as fallback. */
function killChild() {
  const pid = state.pid;
  if (!pid) return;
  try {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 8000 });
  } catch {
    /* ignore */
  }
  try {
    state.child?.kill();
  } catch {
    /* ignore */
  }
}

export function restartCallerIdAgent() {
  if (!state.enabled) return getCallerIdAgentStatus();
  state.restarts = 0;
  if (state.pid) {
    killChild(); // the exit handler starts a fresh copy
  } else {
    launch();
  }
  return getCallerIdAgentStatus();
}

function tail(file, lines) {
  try {
    const text = fs.readFileSync(file, "utf8");
    return text.split(/\r?\n/).filter(Boolean).slice(-lines);
  } catch {
    return [];
  }
}

export function getCallerIdAgentStatus() {
  const dir = dataDir();
  let status = "";
  let config = null;
  if (dir) {
    try {
      status = fs.readFileSync(path.join(dir, "caller-id-status.txt"), "utf8").trim();
    } catch {
      /* none yet */
    }
    try {
      config = JSON.parse(fs.readFileSync(path.join(dir, "caller-id.json"), "utf8").replace(/^﻿/, ""));
    } catch {
      config = null;
    }
  }
  return {
    enabled: state.enabled,
    reason: state.reason,
    running: Boolean(state.pid),
    pid: state.pid,
    startedAt: state.startedAt,
    restarts: state.restarts,
    lastExit: state.lastExit,
    comPort: config?.comPort || "",
    confirmedCountry: config?.confirmedGci || "",
    status,
    log: dir ? tail(path.join(dir, "logs", "caller-id-modem.log"), 40) : [],
  };
}
