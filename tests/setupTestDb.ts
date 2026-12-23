import 'dotenv/config';

const nodeEnv = (process.env.NODE_ENV || '').trim();
const testDbUrl = (process.env.TEST_DATABASE_URL || '').trim();
const testSqlHost = (process.env.TEST_SQL_HOST || '').trim();
const hasDedicatedTestDb = Boolean(testDbUrl || testSqlHost);

if (nodeEnv === 'production' && !hasDedicatedTestDb) {
  console.error(
    '[tests] REFUS DE SÉCURITÉ : NODE_ENV=production sans base de test dédiée (TEST_DATABASE_URL ou TEST_SQL_HOST). Les tests ne s’exécutent jamais contre une base de production.'
  );
  process.exit(1);
}

if (testDbUrl) {
  process.env.DATABASE_URL = testDbUrl;
  // Always scope the run to test mode: this both documents intent and allows
  // the strictly-scoped ephemeral OTP key fallback in server/store.ts.
  // (Production key enforcement remains covered by test 12, which calls
  // validateOtpEncryptionConfig with explicit env objects.)
  if (!process.env.OTP_ENCRYPTION_KEY) {
    process.env.NODE_ENV = 'test';
  }
  console.log('[tests] Utilisation de la base PostgreSQL dédiée via TEST_DATABASE_URL.');
} else if (testSqlHost) {
  delete process.env.DATABASE_URL;
  process.env.SQL_HOST = testSqlHost;
  if (process.env.TEST_SQL_PORT) process.env.SQL_PORT = process.env.TEST_SQL_PORT;
  if (process.env.TEST_SQL_DB_NAME) process.env.SQL_DB_NAME = process.env.TEST_SQL_DB_NAME;
  if (process.env.TEST_SQL_USER) process.env.SQL_USER = process.env.TEST_SQL_USER;
  if (process.env.TEST_SQL_PASSWORD) process.env.SQL_PASSWORD = process.env.TEST_SQL_PASSWORD;
  if (!process.env.OTP_ENCRYPTION_KEY) {
    process.env.NODE_ENV = 'test';
  }
  console.log('[tests] Utilisation de la base PostgreSQL dédiée via TEST_SQL_*.');
} else {
  // Keep explicit test mode so OTP key fallback is strictly scoped during test run
  process.env.NODE_ENV = 'test';
  console.log(
    '[tests] Aucune TEST_DATABASE_URL dédiée fournie — exécution isolée par préfixe unique sur la base de développement configurée.'
  );
}
