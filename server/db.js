import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';

const { Pool } = pg;
const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

let poolInstance = null;
let dbHandle = null;
let currentDatabaseUrl = null;

const translatedSqlCache = new Map();
const MAX_SQL_CACHE = 500;

export function getDatabaseUrl() {
  const configured =
    process.env.DATABASE_URL?.trim() || process.env.CYBERQUEST_DATABASE_URL?.trim() || '';
  if (!configured) {
    throw new Error(
      'DATABASE_URL environment variable is required (e.g. postgresql://user:pass@melbicom-postgres-1:5432/cyberquest)'
    );
  }
  return configured;
}

export function getBackupDir() {
  const configured = process.env.BAITQUEST_BACKUP_DIR?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  return path.join(REPO_ROOT, 'runtime', 'data', 'backups');
}

/**
 * Translates `?` parameter placeholders to PostgreSQL `$1, $2, ...` outside quoted
 * literals/comments, and translates `INSERT OR IGNORE INTO ...` to
 * `INSERT INTO ... ON CONFLICT DO NOTHING`.
 */
export function translateSqlToPostgres(sql) {
  const cached = translatedSqlCache.get(sql);
  if (cached) return cached;

  let working = sql;
  const isInsertOrIgnore = /^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(working);
  if (isInsertOrIgnore) {
    working = working.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO');
  }

  let out = '';
  let paramIdx = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < working.length; i += 1) {
    const ch = working[i];
    const next = working[i + 1];

    if (inLineComment) {
      out += ch;
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      out += ch;
      if (ch === '*' && next === '/') {
        out += '/';
        i += 1;
        inBlockComment = false;
      }
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '-' && next === '-') {
        out += '--';
        i += 1;
        inLineComment = true;
        continue;
      }
      if (ch === '/' && next === '*') {
        out += '/*';
        i += 1;
        inBlockComment = true;
        continue;
      }
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && next === "'") {
        out += "''";
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      out += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      if (inDouble && next === '"') {
        out += '""';
        i += 1;
        continue;
      }
      inDouble = !inDouble;
      out += ch;
      continue;
    }
    if (ch === '?' && !inSingle && !inDouble) {
      paramIdx += 1;
      out += `$${paramIdx}`;
      continue;
    }
    out += ch;
  }

  if (isInsertOrIgnore && !/\bON\s+CONFLICT\b/i.test(out)) {
    const trimmed = out.trimEnd();
    if (trimmed.endsWith(';')) {
      out = `${trimmed.slice(0, -1)} ON CONFLICT DO NOTHING;`;
    } else {
      out = `${trimmed} ON CONFLICT DO NOTHING`;
    }
  }

  if (translatedSqlCache.size >= MAX_SQL_CACHE) {
    translatedSqlCache.clear();
  }
  translatedSqlCache.set(sql, out);
  return out;
}

function createQueryable(executor, isTransaction = false) {
  return {
    isTransaction,
    async query(sql, params = []) {
      const pgSql = translateSqlToPostgres(sql);
      return executor.query(pgSql, params);
    },
    async exec(sql) {
      return executor.query(sql);
    },
    prepare(sql) {
      const pgSql = translateSqlToPostgres(sql);
      return {
        async get(...params) {
          const res = await executor.query(pgSql, params);
          return res.rows[0];
        },
        async all(...params) {
          const res = await executor.query(pgSql, params);
          return res.rows;
        },
        async run(...params) {
          const res = await executor.query(pgSql, params);
          return { changes: res.rowCount ?? 0, rows: res.rows };
        },
      };
    },
  };
}

/**
 * Wraps an Express 4 Router so async route handlers automatically forward
 * rejected promises to Express error middleware instead of crashing Node.
 */
export function wrapAsyncRouter(router) {
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const original = router[method].bind(router);
    router[method] = (routePath, ...handlers) => {
      const wrapped = handlers.map((fn) => {
        if (typeof fn !== 'function' || fn.length === 4) return fn;
        return function asyncWrappedHandler(req, res, next) {
          try {
            const ret = fn(req, res, next);
            if (ret && typeof ret.then === 'function') {
              ret.catch(next);
            }
          } catch (err) {
            next(err);
          }
        };
      });
      return original(routePath, ...wrapped);
    };
  }
  return router;
}

async function runMigrations(pool) {
  const migrationsDir = path.join(REPO_ROOT, 'runtime', 'migrations-pg');
  if (!fs.existsSync(migrationsDir)) return [];

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();

  const client = await pool.connect();
  const newlyApplied = [];
  try {
    // Advisory lock prevents concurrent container startups from racing on migrations
    await client.query('SELECT pg_advisory_lock(7249101)');

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version     INTEGER PRIMARY KEY,
        description TEXT NOT NULL,
        applied_at  TEXT NOT NULL
      );
    `);

    const appliedRes = await client.query('SELECT version FROM schema_migrations');
    const appliedVersions = new Set(appliedRes.rows.map((r) => Number(r.version)));

    for (const filename of files) {
      const match = filename.match(/^(\d{3})_(.+)\.sql$/);
      if (!match) continue;
      const version = parseInt(match[1], 10);
      const description = match[2];
      if (appliedVersions.has(version)) continue;

      const fullPath = path.join(migrationsDir, filename);
      const sql = fs.readFileSync(fullPath, 'utf-8');

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (version, description, applied_at) VALUES ($1, $2, $3) ON CONFLICT (version) DO NOTHING',
          [version, description, new Date().toISOString()]
        );
        await client.query('COMMIT');
        newlyApplied.push({ version, description });
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`PostgreSQL migration ${filename} failed: ${err.message}`);
      }
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock(7249101)');
    } catch {
      // ignore unlock errors on closed connection
    }
    client.release();
  }

  return newlyApplied;
}

export async function initDatabase(overrideUrl = null) {
  const dbUrl = (overrideUrl || getDatabaseUrl()).trim();
  if (poolInstance && currentDatabaseUrl === dbUrl) {
    return dbHandle;
  }

  if (poolInstance) {
    await closeDatabase();
  }

  const sslEnabled =
    process.env.DATABASE_SSL === 'true' ||
    process.env.PGSSLMODE === 'require' ||
    /[?&]sslmode=require\b/i.test(dbUrl);

  const pool = new Pool({
    connectionString: dbUrl,
    max: Math.max(2, Number(process.env.PG_POOL_MAX || 20)),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: sslEnabled ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' } : undefined,
  });

  pool.on('error', (err) => {
    console.error('[PostgreSQL pool error]', err.message);
  });

  // Verify connectivity and apply migrations
  await pool.query('SELECT 1');
  const newlyApplied = await runMigrations(pool);
  if (newlyApplied.length > 0) {
    console.log(
      `Applied ${newlyApplied.length} PostgreSQL migration(s): ${newlyApplied
        .map((m) => `${String(m.version).padStart(3, '0')}_${m.description}`)
        .join(', ')}`
    );
  }

  poolInstance = pool;
  currentDatabaseUrl = dbUrl;
  dbHandle = createQueryable(pool, false);
  return dbHandle;
}

export function getDb() {
  if (!dbHandle) {
    throw new Error('PostgreSQL database has not been initialized. Call await initDatabase() first.');
  }
  return dbHandle;
}

export async function closeDatabase() {
  if (poolInstance) {
    const oldPool = poolInstance;
    poolInstance = null;
    dbHandle = null;
    currentDatabaseUrl = null;
    await oldPool.end();
  }
}

export async function withTransaction(fn) {
  if (!poolInstance) {
    throw new Error('PostgreSQL database has not been initialized. Call await initDatabase() first.');
  }
  const client = await poolInstance.connect();
  const tx = createQueryable(client, true);
  await client.query('BEGIN');
  try {
    const result = await fn(tx);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback errors if connection dropped
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function createOnlineBackup(label = 'manual') {
  const dbUrl = currentDatabaseUrl || getDatabaseUrl();
  const backupDir = getBackupDir();
  fs.mkdirSync(backupDir, { recursive: true });

  const safeLabel =
    String(label || 'manual')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 32) || 'manual';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `cyberquest-pg-${stamp}-${safeLabel}.dump`;
  const targetPath = path.resolve(backupDir, filename);

  if (!targetPath.startsWith(backupDir + path.sep)) {
    throw new Error('Invalid backup target path');
  }

  try {
    const parsed = new URL(dbUrl);
    const pgEnv = {
      ...process.env,
      PGHOST: parsed.hostname || 'localhost',
      PGPORT: parsed.port || '5432',
      PGUSER: decodeURIComponent(parsed.username || ''),
      PGPASSWORD: decodeURIComponent(parsed.password || ''),
      PGDATABASE: decodeURIComponent((parsed.pathname || '/cyberquest').replace(/^\//, '')),
    };
    const sslMode = parsed.searchParams.get('sslmode');
    if (sslMode) pgEnv.PGSSLMODE = sslMode;
    await execFileAsync('pg_dump', ['-Fc', '--no-owner', '-f', targetPath], {
      timeout: 120_000,
      env: pgEnv,
    });
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new Error(
        'pg_dump binary not found in runtime container; hourly encrypted PostgreSQL backups are managed by the host DR service.'
      );
    }
    throw new Error('PostgreSQL online backup failed. Check server logs for details.');
  }

  const stat = fs.statSync(targetPath);
  return {
    filename,
    size_bytes: stat.size,
    created_at: stat.mtime.toISOString(),
  };
}

export function listBackups() {
  const backupDir = getBackupDir();
  if (!fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir)
    .filter((f) => f.endsWith('.dump') || f.endsWith('.sql') || f.endsWith('.db'))
    .map((filename) => {
      const full = path.join(backupDir, filename);
      const stat = fs.statSync(full);
      return {
        filename,
        size_bytes: stat.size,
        created_at: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}
