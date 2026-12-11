#!/usr/bin/env node
/**
 * Non-blocking online PostgreSQL backup CLI (uses pg_dump custom format).
 * Usage inside Docker:
 *   docker exec baitquest-runtime node tools/backup-sqlite.mjs [label]
 */
import { closeDatabase, createOnlineBackup, initDatabase } from '../server/db.js';

const label = process.argv[2] || 'cli';
await initDatabase();
try {
  const result = await createOnlineBackup(label);
  console.log(JSON.stringify({ status: 'ok', backup: result }, null, 2));
} finally {
  await closeDatabase();
}
