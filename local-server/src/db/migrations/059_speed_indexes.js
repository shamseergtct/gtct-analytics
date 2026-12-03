/**
 * Speed (busy-shop scale): orders of the active shift (Orders board / Find order),
 * and the print alert bar (polled every few seconds by every screen) reads the
 * latest job per printer and the newest failed / waiting jobs.
 */
export function up(db) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_print_jobs_printer_updated
      ON print_jobs (printer_id, updated_at);
    CREATE INDEX IF NOT EXISTS idx_print_jobs_tenant_status_created
      ON print_jobs (tenant_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_orders_tenant_shift
      ON orders (tenant_id, business_shift_id);
  `);
}
