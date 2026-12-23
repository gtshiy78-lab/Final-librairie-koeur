import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { buildPoolConfig, verifyDatabaseConnection } from '../src/db/index.ts';

export interface SqlMigrationResult {
  applied: string[];
  skipped: string[];
}

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'drizzle');

function computeSha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Builds the PostgreSQL pool used exclusively by `npm run db:migrate`.
 * Priority:
 * 1. `MIGRATION_DATABASE_URL` (optional dedicated DDL URL)
 * 2. `DATABASE_URL` (standard Neon / PostgreSQL connection with strict verified TLS)
 * 3. Discrete `SQL_*` using `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` when present (Cloud SQL least-privilege separation)
 */
export function createMigrationPool(env: NodeJS.ProcessEnv = process.env): Pool {
  const migrationEnv: NodeJS.ProcessEnv = { ...env };
  const migUrl = (env['MIGRATION_DATABASE_URL'] || '').trim();
  if (migUrl) {
    migrationEnv['DATABASE_URL'] = migUrl;
  } else if (!(env['DATABASE_URL'] || '').trim()) {
    const adminUser = (env['SQL_ADMIN_USER'] || '').trim();
    const adminPassword = env['SQL_ADMIN_PASSWORD'];
    if (adminUser) migrationEnv['SQL_USER'] = adminUser;
    if (adminPassword !== undefined) migrationEnv['SQL_PASSWORD'] = adminPassword;
  }

  const { _mode, _sslEnabled, _targetLabel, ...poolConfig } = buildPoolConfig(migrationEnv);
  return new Pool(poolConfig);
}

/**
 * Explicit, non-destructive SQL migration runner with `schema_migrations` tracking.
 * - Never drops or truncates tables and preserves existing data.
 * - Skips migrations that have already been applied.
 * - Verifies checksums so silently edited historical migrations are caught immediately.
 */
export async function runSqlMigrations(
  targetPool: Pool,
  migrationsDir: string = MIGRATIONS_DIR
): Promise<SqlMigrationResult> {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Dossier de migrations introuvable : ${migrationsDir}`);
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  const result: SqlMigrationResult = { applied: [], skipped: [] };
  const client = await targetPool.connect();

  try {
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          filename TEXT PRIMARY KEY,
          checksum_sha256 TEXT NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('permission denied')) {
        throw new Error(
          'Permissions insuffisantes pour exécuter des migrations DDL sur le schéma public avec cet utilisateur runtime. Définissez SQL_ADMIN_USER / SQL_ADMIN_PASSWORD ou MIGRATION_DATABASE_URL (ou appliquez le schéma via l’outil Cloud SQL de la plateforme).'
        );
      }
      throw err;
    }

    const appliedRows = await client.query<{ filename: string; checksum_sha256: string }>(
      `SELECT filename, checksum_sha256 FROM schema_migrations`
    );
    const appliedMap = new Map(appliedRows.rows.map((r) => [r.filename, r.checksum_sha256]));

    for (const filename of files) {
      const fullPath = path.join(migrationsDir, filename);
      const sqlContent = fs.readFileSync(fullPath, 'utf-8');
      const checksum = computeSha256(sqlContent);

      const recordedChecksum = appliedMap.get(filename);
      if (recordedChecksum) {
        if (recordedChecksum !== checksum) {
          throw new Error(
            `Conflit de migration : "${filename}" a déjà été appliquée avec une empreinte différente. Créez un nouveau fichier de migration au lieu de modifier une migration existante.`
          );
        }
        result.skipped.push(filename);
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(sqlContent);
        await client.query(
          `INSERT INTO schema_migrations (filename, checksum_sha256) VALUES ($1, $2)`,
          [filename, checksum]
        );
        await client.query('COMMIT');
        result.applied.push(filename);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(
          `Échec de la migration "${filename}" : ${err instanceof Error ? err.message : 'Erreur SQL inconnue'}`
        );
      }
    }
  } finally {
    client.release();
  }

  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const migrationPool = createMigrationPool(process.env);
  verifyDatabaseConnection(migrationPool)
    .then(() => runSqlMigrations(migrationPool))
    .then((res) => {
      console.log(
        `[db:migrate] Terminé — appliquées : ${res.applied.length} (${res.applied.join(', ') || 'aucune'}), déjà présentes : ${res.skipped.length} (${res.skipped.join(', ') || 'aucune'}).`
      );
      return migrationPool.end();
    })
    .then(() => process.exit(0))
    .catch(async (err) => {
      console.error('[db:migrate] Erreur :', err instanceof Error ? err.message : err);
      await migrationPool.end().catch(() => {});
      process.exit(1);
    });
}
