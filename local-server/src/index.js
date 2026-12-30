import { loadConfig, ensureDataDirs } from "./config.js";
import { inspectExistingTestDatabase, stampMigratedTestDatabase } from "./db/testStartup.js";
import { openDatabase, runMigrations, closeDatabase, getDb } from "./db/db.js";
import { initLogger, log } from "./util/logger.js";
import { createServer } from "./http/server.js";
import { startDispatchLoop } from "./print/dispatcher.js";
import { seedIfEmpty } from "./seed/sampleData.js";
import { repairStations } from "./services/stations.js";
import { startTestAutoBackups } from "./backup/testBackup.js";
import { pruneAutoBackups, recordTestBackupAttempt } from "./backup/testBackupManagement.js";
import { cloudSyncOff, startCloudDeliveryBridgeLoop } from "./services/cloudDeliveryBridge.js";
import { startCloudOutboxLoop } from "./services/cloudDayClose.js";
import { startPrintJobCleanupLoop } from "./services/printQueue.js";
import { startCallerIdAgent } from "./services/callerIdAgent.js";
import { startCallerHelper, stopCallerHelper } from "./services/callerHelper.js";
import { assignMissingCustomerNumbers } from "./services/customers.js";

// One bad request or background job must not take the whole POS down.
// Promise errors are logged and the server keeps running; a truly broken state
// (uncaught exception) is logged and the process exits so the host restarts it.
process.on("unhandledRejection", (reason) => {
  try {
    log.error("Unhandled promise error (server kept running)", {
      error: reason instanceof Error ? reason.stack || reason.message : String(reason),
    });
  } catch {
    console.error("Unhandled promise error", reason);
  }
});
process.on("uncaughtException", (err) => {
  try {
    log.error("Uncaught error - restarting server", { error: err?.stack || String(err) });
  } catch {
    console.error("Uncaught error", err);
  }
  setTimeout(() => process.exit(1), 300).unref();
});

async function boot() {
  const config = loadConfig({ mode: "http" });
  inspectExistingTestDatabase(config);
  ensureDataDirs(config);
  initLogger(config.logDir);

  for (const warning of config.warnings) {
    log.warn(warning);
  }

  openDatabase(config.dbPath);
  await runMigrations(getDb());
  stampMigratedTestDatabase(getDb(), config);
  seedIfEmpty(config);
  // Customers without a permanent number (C-00001) get one now.
  const numbered = assignMissingCustomerNumbers();
  if (numbered) log.info("Customer numbers assigned", { count: numbered });
  const removedBrokenStations = repairStations();
  if (removedBrokenStations) {
    log.warn("Removed preparation stations saved without an id", { count: removedBrokenStations });
  }
  // P2-C1: TEST-only; opt-in, checked hot SQLite backup BEFORE serving requests.
  // After each good daily backup, old copies are cleaned up a minute later (keeps 14).
  const afterBackup = (result) => {
    recordTestBackupAttempt(result);
    if (!result?.success) return;
    setTimeout(() => {
      try {
        const r = pruneAutoBackups();
        if (r.deleted) log.info("Old daily backups removed", r);
      } catch (err) {
        log.warn("Daily backup clean-up skipped", { error: err.message });
      }
    }, 60_000).unref();
  };
  const testBackups = await startTestAutoBackups({ logger: log, onAttempt: afterBackup });

  if (!config.loopback && config.lanAccessReady !== true) {
    throw new Error("Refusing to listen outside this computer.");
  }

  const server = createServer(config);

  await new Promise((resolve, reject) => {
    // Port taken = another GTCT POS copy is already serving. Say so once and stop
    // (exit code 3) instead of crashing; the launcher then leaves the running copy alone.
    server.once("error", (err) => {
      if (err?.code === "EADDRINUSE") {
        log.warn("Another GTCT POS is already running on this port; this copy is stopping", {
          host: config.host,
          port: config.port,
        });
        // Exit 3 even if nothing else keeps this copy alive (the launcher reads it).
        process.exitCode = 3;
        setTimeout(() => process.exit(3), 200).unref();
        return;
      }
      reject(err);
    });
    server.listen(config.port, config.host, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });

  // Background work starts only once this copy owns the port: a second copy (double
  // start, old launcher) stops above without printing or calling the cloud.
  const dispatcher = startDispatchLoop(config);
  const cloudBridge = startCloudDeliveryBridgeLoop(config);
  startCloudOutboxLoop(config);
  startPrintJobCleanupLoop(config);
  if (cloudSyncOff()) log.warn("GTCT_CLOUD_SYNC=off: this POS does not talk to GTCT Analytics (dev / test).");

  // When serving the restaurant network, also serve THIS computer on loopback
  // (http://127.0.0.1) with the normal loopback-only rules, so the cashier PC keeps
  // working when Wi-Fi drops or the LAN address changes. Only this PC can reach it.
  let loopbackServer = null;
  const shuttingDownFlag = { value: false };
  if (!config.loopback && config.lanAccessReady === true) {
    const loopbackConfig = {
      ...config,
      host: "127.0.0.1",
      loopback: true,
      lanAccessReady: false,
      tlsReady: false,
      tls: null,
      lanHostname: "",
      lanPeer: { host: config.host, port: config.port, lanHostname: config.lanHostname || "" },
    };
    loopbackServer = createServer(loopbackConfig);
    // If 127.0.0.1:8787 is still held (e.g. an old server is shutting down after a
    // Wi-Fi change), keep retrying so http://127.0.0.1 comes back by itself.
    let loopbackWarned = false;
    const tryLoopback = () =>
      new Promise((resolve) => {
        const onError = (err) => {
          if (!loopbackWarned) {
            log.warn("Loopback listener not started yet; retrying every 5s", { error: err.message });
            loopbackWarned = true;
          }
          resolve(false);
        };
        loopbackServer.once("error", onError);
        loopbackServer.listen(config.port, "127.0.0.1", () => {
          loopbackServer.off("error", onError);
          log.info("This computer can also use http://127.0.0.1", { port: config.port });
          resolve(true);
        });
      });
    if (!(await tryLoopback())) {
      const retry = setInterval(async () => {
        if (shuttingDownFlag.value) {
          clearInterval(retry);
          return;
        }
        if (await tryLoopback()) clearInterval(retry);
      }, 5000);
      retry.unref();
    }
  }

  // USB caller ID modem listener (Windows): runs hidden, managed by the POS.
  const callerIdAgent = startCallerIdAgent();
  // Caller ID from the shop's Android phone (GTCT Calls): opens only once a phone is paired.
  await startCallerHelper(config).catch((err) => log.warn("caller helper not started", { error: err.message }));

  log.info("GTCT local server listening", {
    host: config.host,
    port: config.port,
    dbPath: config.dbPath,
    physicalPrintEnabled: config.physicalPrintEnabled,
    lanAccessReady: config.lanAccessReady,
    tlsReady: config.tlsReady,
    node: process.version,
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    shuttingDownFlag.value = true;
    log.info("Shutting down", { signal });
    dispatcher.stop();
    cloudBridge.stop();
    callerIdAgent.stop();
    void stopCallerHelper();
    testBackups.stop();
    loopbackServer?.close();
    server.close(() => {
      closeDatabase();
      log.info("Shutdown complete");
      process.exit(0);
    });
    setTimeout(() => {
      closeDatabase();
      process.exit(1);
    }, 8000).unref();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

boot().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err.message || err);
  process.exit(1);
});
