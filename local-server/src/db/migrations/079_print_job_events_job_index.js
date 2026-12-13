/**
 * Index print_job_events by job: deleting old print jobs (automatic 7-day
 * cleanup, Clear history) and loading a job's history no longer scan the table.
 */
export function up(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_print_job_events_job ON print_job_events (job_id)`);
}
