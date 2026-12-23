import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

// Drizzle Kit configuration for Librairie Kœur.
// Priority:
// 1. MIGRATION_DATABASE_URL / DATABASE_URL (Neon or any managed PostgreSQL) —
//    TLS certificate verification is always enforced (rejectUnauthorized).
// 2. Discrete SQL_* variables (Cloud SQL style) using SQL_ADMIN_USER /
//    SQL_ADMIN_PASSWORD when present.
//
// IMPORTANT: the versioned SQL files in ./drizzle are the source of truth and
// are applied by the project's own migration runner (`npm run db:migrate`,
// see server/migrateSql.ts), which tracks SHA-256 checksums in the
// `schema_migrations` table. Do NOT run `drizzle-kit generate` against this
// folder without first reconciling snapshots, or duplicate DDL would result.
const databaseUrl = (process.env['MIGRATION_DATABASE_URL'] || process.env['DATABASE_URL'] || '').trim();
const sqlHost = (process.env['SQL_HOST'] || '').trim();
const sqlDbName = (process.env['SQL_DB_NAME'] || '').trim();
const user = (process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'] || '').trim();
const password = process.env['SQL_ADMIN_PASSWORD'] ?? process.env['SQL_PASSWORD'];

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials: databaseUrl
    ? { url: databaseUrl, ssl: { rejectUnauthorized: true } }
    : sqlHost && sqlDbName && user && password
      ? { host: sqlHost, user, password, database: sqlDbName, ssl: { rejectUnauthorized: true } }
      : (() => {
          throw new Error(
            'Configuration Drizzle manquante : définissez DATABASE_URL (ex. Neon) ou SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER/SQL_ADMIN_PASSWORD.'
          );
        })(),
  verbose: true,
});
