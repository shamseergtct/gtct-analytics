/**
 * Fresh install: the shop time zone starts as UTC, so reports showed Bahrain
 * orders 3 hours early. If the shop has no orders yet and is still on UTC,
 * use this PC's time zone. Shops with data are never changed here (the admin
 * sees a warning in Shop settings / Reports instead).
 */
export function up(db) {
  let zone = "";
  try {
    zone = String(Intl.DateTimeFormat().resolvedOptions().timeZone || "");
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
  } catch {
    zone = "";
  }
  if (!zone || zone === "UTC" || zone === "Etc/UTC" || !/^[A-Za-z0-9_+\-/]+$/.test(zone)) return;
  const hasOrders = db.prepare(`SELECT 1 FROM orders LIMIT 1`).get();
  if (hasOrders) return;
  db.prepare(`UPDATE shop_settings SET timezone = ? WHERE timezone = 'UTC'`).run(zone);
}
