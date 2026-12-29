// Tablet start: same settings as the PC launcher (loopback only, TEST mode), data in the app's own folder.
const dataDir = process.argv[2];
Object.assign(process.env, {
  GTCT_OPERATING_MODE: "TEST",
  GTCT_LOCAL_PORT: "8787",
  GTCT_LOCAL_HOST: "127.0.0.1",
  GTCT_LOCAL_DATA_DIR: dataDir,
  GTCT_TEST_BACKUP_DIR: dataDir + "-backups",
  GTCT_ENABLE_TEST_AUTO_BACKUP: "true",
  GTCT_ALLOW_DEV_TOKEN: "false",
  GTCT_ALLOW_LAN_BIND: "false",
  GTCT_ENABLE_LAN_LISTENER: "false",
  GTCT_ENABLE_PHYSICAL_PRINT: "true",
  // GTCT Analytics: nothing is sent until this tablet is activated with a code (setup page or Shop Settings).
  GTCT_DEVICE_KIND: "tablet", // setup page says "tablet"; backups go to the app's own folder
  GTCT_DB_SINGLE_PROCESS: "1", // only this app opens the database: clear locks left by a stopped run
});
// The Android engine has no Intl (no ICU): add dates, time zones, number format and sorting.
if (typeof Intl === "undefined") await import("./intl-lite.mjs");
await import("./src/index.js");
