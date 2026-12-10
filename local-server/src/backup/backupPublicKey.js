/**
 * Public key for the weekly encrypted cloud backup. Only the owner's PRIVATE key
 * (kept on USB, never in this repo) can open a backup.
 * Made with: node scripts/backup-key-new.mjs   (fills the two lines below)
 * Empty = weekly backup is off; day summary / day file still work.
 */
export const BACKUP_KEY_ID = "";
export const BACKUP_PUBLIC_KEY_PEM = "";
