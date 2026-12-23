import fs from 'node:fs';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const REQUIRED_TABLES = [
  'users',
  'books',
  'orders',
  'mobile_money_transactions',
  'entitlements',
  'surplus_records',
  'credit_ledger',
  'refund_requests',
  'notifications',
  'manual_reviews',
  'daily_reports',
  'anomalies',
] as const;

function readOptionalSslCa(): string | undefined {
  const inlineCa = (process.env['DB_SSL_CA'] || '').trim();
  if (inlineCa) {
    return inlineCa.replace(/\\n/g, '\n');
  }
  const caPath = (process.env['PGSSLROOTCERT'] || '').trim();
  if (caPath) {
    if (!fs.existsSync(caPath)) {
      throw new Error(`Le fichier de certificat CA TLS est introuvable : ${caPath}`);
    }
    return fs.readFileSync(caPath, 'utf-8');
  }
  return undefined;
}

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

function isNeonHostname(hostname: string): boolean {
  return hostname.toLowerCase().endsWith('.neon.tech') || hostname.toLowerCase().includes('.neon.tech');
}

function createStrictTlsConfig(): { rejectUnauthorized: true; ca?: string } {
  const ca = readOptionalSslCa();
  return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
}

/**
 * Resolves a safe PostgreSQL PoolConfig supporting:
 * 1. `DATABASE_URL` (e.g. Neon, standard PostgreSQL) with strict TLS verification (`rejectUnauthorized: true`).
 * 2. Discrete `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` (e.g. Cloud SQL for PostgreSQL).
 *
 * Security rule: TLS certificate verification is NEVER disabled (`rejectUnauthorized: false` and `sslmode=no-verify` are forbidden).
 */
export function buildPoolConfig(env: NodeJS.ProcessEnv = process.env): PoolConfig & { _mode: 'database_url' | 'discrete_sql'; _sslEnabled: boolean; _targetLabel: string } {
  const rawDatabaseUrl = (env['DATABASE_URL'] || '').trim();
  const baseConfig: PoolConfig = {
    max: 10,
    connectionTimeoutMillis: 15000,
  };

  if (rawDatabaseUrl) {
    let parsed: URL;
    try {
      parsed = new URL(rawDatabaseUrl);
    } catch {
      throw new Error('DATABASE_URL est invalide (URL PostgreSQL attendue).');
    }

    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      throw new Error('DATABASE_URL doit utiliser le protocole postgres:// ou postgresql://.');
    }

    const sslMode = (parsed.searchParams.get('sslmode') || '').trim().toLowerCase();
    if (sslMode === 'no-verify') {
      throw new Error(
        'Configuration TLS refusée : sslmode=no-verify désactive la vérification des certificats et est interdit.'
      );
    }

    const hostname = parsed.hostname;
    const isLocal = isLocalHostname(hostname);
    const isNeon = isNeonHostname(hostname);
    const explicitlyDisabled = sslMode === 'disable';

    // Enable strict TLS for Neon, any remote host unless explicitly disabled for private VPC,
    // or whenever sslmode requests TLS.
    const shouldUseTls =
      !explicitlyDisabled &&
      (isNeon ||
        sslMode === 'require' ||
        sslMode === 'verify-full' ||
        sslMode === 'verify-ca' ||
        !isLocal);

    if (isNeon && explicitlyDisabled) {
      throw new Error('Configuration TLS refusée : Neon exige une connexion SSL/TLS vérifiée.');
    }

    const sanitizedUrl = new URL(parsed.toString());
    if (shouldUseTls) {
      // Remove sslmode query param so node-postgres relies strictly on our explicit { rejectUnauthorized: true } object
      sanitizedUrl.searchParams.delete('sslmode');
      sanitizedUrl.searchParams.delete('sslcert');
      sanitizedUrl.searchParams.delete('sslkey');
      sanitizedUrl.searchParams.delete('sslrootcert');
    }

    const dbName = parsed.pathname.replace(/^\//, '') || '(base par défaut)';
    return {
      ...baseConfig,
      connectionString: sanitizedUrl.toString(),
      ...(shouldUseTls ? { ssl: createStrictTlsConfig() } : {}),
      _mode: 'database_url',
      _sslEnabled: shouldUseTls,
      _targetLabel: `${hostname}:${parsed.port || '5432'}/${dbName}`,
    };
  }

  const host = (env['SQL_HOST'] || '').trim();
  const user = (env['SQL_USER'] || '').trim();
  const password = env['SQL_PASSWORD'];
  const database = (env['SQL_DB_NAME'] || '').trim();
  const rawPort = (env['SQL_PORT'] || '').trim();
  const port = rawPort ? Number(rawPort) : undefined;

  if (rawPort && (!Number.isInteger(port) || !port || port <= 0 || port > 65535)) {
    throw new Error('SQL_PORT invalide (numéro de port TCP entre 1 et 65535 attendu).');
  }

  const sslModeEnv = (env['DB_SSL_MODE'] || '').trim().toLowerCase();
  if (sslModeEnv === 'no-verify') {
    throw new Error(
      'Configuration TLS refusée : DB_SSL_MODE=no-verify désactive la vérification des certificats et est interdit.'
    );
  }

  const shouldUseTls =
    sslModeEnv === 'require' ||
    sslModeEnv === 'verify-full' ||
    sslModeEnv === 'verify-ca' ||
    (host ? isNeonHostname(host) : false);

  if (host && isNeonHostname(host) && sslModeEnv === 'disable') {
    throw new Error('Configuration TLS refusée : Neon exige une connexion SSL/TLS vérifiée.');
  }

  return {
    ...baseConfig,
    host: host || undefined,
    user: user || undefined,
    password,
    database: database || undefined,
    ...(port ? { port } : {}),
    ...(shouldUseTls ? { ssl: createStrictTlsConfig() } : {}),
    _mode: 'discrete_sql',
    _sslEnabled: shouldUseTls,
    _targetLabel: `${host || '(non configuré)'}:${port || 5432}/${database || '(non configurée)'}`,
  };
}

let activeMeta: { mode: 'database_url' | 'discrete_sql'; sslEnabled: boolean; targetLabel: string } | null = null;

export const createPool = () => {
  if (!global._postgresPool) {
    const { _mode, _sslEnabled, _targetLabel, ...poolConfig } = buildPoolConfig(process.env);
    activeMeta = { mode: _mode, sslEnabled: _sslEnabled, targetLabel: _targetLabel };
    global._postgresPool = new Pool(poolConfig);

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err.message);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });
export type DbClient = typeof db;

export function getDatabaseTargetSummary(): {
  mode: 'database_url' | 'discrete_sql';
  sslEnabled: boolean;
  targetLabel: string;
} {
  if (!activeMeta) {
    const built = buildPoolConfig(process.env);
    activeMeta = { mode: built._mode, sslEnabled: built._sslEnabled, targetLabel: built._targetLabel };
  }
  return activeMeta;
}

/**
 * Verifies live connectivity to PostgreSQL at startup without leaking credentials.
 * Throws an explicit French error message if the database is unconfigured or unreachable.
 */
export async function verifyDatabaseConnection(targetPool: Pool = pool): Promise<void> {
  const hasUrl = Boolean((process.env['DATABASE_URL'] || '').trim());
  const hasDiscrete = Boolean(
    (process.env['SQL_HOST'] || '').trim() &&
      (process.env['SQL_USER'] || '').trim() &&
      (process.env['SQL_DB_NAME'] || '').trim()
  );

  if (!hasUrl && !hasDiscrete) {
    throw new Error(
      'Base PostgreSQL non configurée : définissez DATABASE_URL (ex. Neon) ou les variables SQL_HOST, SQL_USER, SQL_PASSWORD et SQL_DB_NAME (ex. Cloud SQL).'
    );
  }

  const meta = getDatabaseTargetSummary();
  let client;
  try {
    client = await targetPool.connect();
    await client.query('SELECT 1');
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Erreur réseau ou authentification inconnue';
    throw new Error(
      `Impossible de se connecter à PostgreSQL (${meta.targetLabel}, mode=${meta.mode}, tls=${meta.sslEnabled ? 'verify-full' : 'privé/désactivé'}) : ${msg}`
    );
  } finally {
    client?.release();
  }
}

/**
 * Ensures every required application table exists before the HTTP server starts serving requests.
 * Instructs the operator to run `npm run db:migrate` if any table is missing.
 */
export async function verifyRequiredTablesExist(targetPool: Pool = pool): Promise<void> {
  const result = await targetPool.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`
  );
  const existing = new Set(result.rows.map((r) => r.table_name));
  const missing = REQUIRED_TABLES.filter((name) => !existing.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Schéma PostgreSQL incomplet — tables manquantes : ${missing.join(', ')}. Exécutez "npm run db:migrate" avant de démarrer le serveur.`
    );
  }
}
