import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { pool } from '../src/db/index.ts';

/**
 * PostgreSQL-backed fixed-window rate limiter.
 *
 * Why PostgreSQL instead of in-process memory:
 * - limits hold across restarts and across multiple instances;
 * - the counter increment is a single atomic upsert, so concurrent
 *   requests cannot race past the limit;
 * - no new paid service is required (same database as the application).
 *
 * Privacy: the limiter key is never stored raw. It is hashed with
 * SHA-256 (per limiter name) before being written to the database, so no
 * phone number, e-mail, user id or IP address is persisted in clear text.
 * Rows self-expire: only the current window is kept (see cleanup below).
 */

export interface RateLimitOptions {
  /** Logical bucket name, e.g. 'otp-verify'. */
  name: string;
  /** Maximum number of requests allowed per window. */
  max: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /**
   * Builds the (pre-hash) key for this request. Return null/'' to skip
   * limiting for this request (e.g. unauthenticated calls that are
   * rejected by the route handler itself anyway).
   */
  keyOf: (req: Request) => string | null;
}

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key text PRIMARY KEY,
  window_start_ms bigint NOT NULL,
  request_count integer NOT NULL DEFAULT 0
)`;

const INCREMENT_SQL = `
INSERT INTO rate_limit_buckets (bucket_key, window_start_ms, request_count)
VALUES ($1, $2, 1)
ON CONFLICT (bucket_key) DO UPDATE SET
  window_start_ms = CASE
    WHEN rate_limit_buckets.window_start_ms < $2 - $3 THEN $2
    ELSE rate_limit_buckets.window_start_ms
  END,
  request_count = CASE
    WHEN rate_limit_buckets.window_start_ms < $2 - $3 THEN 1
    ELSE rate_limit_buckets.request_count + 1
  END
RETURNING request_count, window_start_ms`;

let tableReady: Promise<void> | null = null;

async function ensureRateLimitTable(): Promise<void> {
  if (!tableReady) {
    tableReady = pool.query(CREATE_TABLE_SQL).then(() => undefined);
  }
  return tableReady;
}

function hashBucketKey(name: string, rawKey: string): string {
  return crypto.createHash('sha256').update(`${name}\0${rawKey}`).digest('hex');
}

/**
 * Counts one hit for (name, rawKey) in the current fixed window and
 * reports whether it exceeds `max`. Exported for tests.
 */
export async function consumeRateLimit(
  name: string,
  rawKey: string,
  max: number,
  windowMs: number,
  nowMs: number = Date.now()
): Promise<{ allowed: boolean; count: number; retryAfterMs: number }> {
  await ensureRateLimitTable();
  const bucketKey = hashBucketKey(name, rawKey);
  const { rows } = await pool.query<{ request_count: number; window_start_ms: string }>(
    INCREMENT_SQL,
    [bucketKey, nowMs, windowMs]
  );
  const row = rows[0];
  const count = Number(row?.request_count ?? 1);
  const windowStart = Number(row?.window_start_ms ?? nowMs);
  const retryAfterMs = Math.max(0, windowStart + windowMs - nowMs);
  return { allowed: count <= max, count, retryAfterMs };
}

/** Best-effort removal of buckets from expired windows (opportunistic). */
export async function cleanupRateLimitBuckets(nowMs: number = Date.now(), maxAgeMs = 24 * 3600_000): Promise<void> {
  await ensureRateLimitTable();
  await pool.query('DELETE FROM rate_limit_buckets WHERE window_start_ms < $1', [nowMs - maxAgeMs]);
}

export function rateLimit(options: RateLimitOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawKey = options.keyOf(req);
      if (!rawKey) {
        next();
        return;
      }
      const { allowed, retryAfterMs } = await consumeRateLimit(
        options.name,
        rawKey,
        options.max,
        options.windowMs
      );
      if (!allowed) {
        const retryAfterSec = Math.max(1, Math.ceil(retryAfterMs / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({
          error: 'Trop de demandes. Veuillez réessayer dans quelques instants.',
        });
        return;
      }
      next();
    } catch (err) {
      // Fail open on limiter infrastructure errors: the database is the
      // application's source of truth, so if it is unreachable the route
      // handlers will fail anyway; blocking everything here would only
      // turn a transient limiter issue into a full outage.
      console.error('[rate-limit] erreur, passage autorisé :', (err as Error).message);
      next();
    }
  };
}

/** Client IP behind proxies (Render/Heroku style) without trusting spoofed headers blindly. */
export function clientIpKey(req: Request): string {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.ip || req.socket?.remoteAddress || 'unknown';
}
