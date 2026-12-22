import crypto from 'crypto';
import type { GatewayStatus } from './types';

const DEFAULT_TIMEOUT_MS = 6500;
const MAX_RETRIES = 2;

export function isSafeWebhookUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getMacroDroidConfig(): {
  webhookUrl: URL | null;
  webhookConfigured: boolean;
  webhookInvalid: boolean;
  secretConfigured: boolean;
  adminSmsNumbers: string[];
} {
  const rawUrl = (process.env.MACRODROID_WEBHOOK_URL || '').trim();
  const parsed = rawUrl ? isSafeWebhookUrl(rawUrl) : null;
  const secretConfigured = Boolean((process.env.MACRODROID_SECRET || '').trim());
  const adminSmsNumbers = (process.env.ADMIN_SMS_NUMBERS || '')
    .split(',')
    .map((s) => s.replace(/\D/g, ''))
    .filter((s) => /^0[0-9]{9}$/.test(s));

  return {
    webhookUrl: parsed,
    webhookConfigured: Boolean(parsed),
    webhookInvalid: Boolean(rawUrl && !parsed),
    secretConfigured,
    adminSmsNumbers,
  };
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface DispatchResult {
  status: GatewayStatus;
  attempts: number;
  httpStatus?: number;
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Dispatches a structured event payload to MacroDroid HTTP webhook with:
 * - SSRF guard
 * - Bounded retry with exponential backoff on 5xx / timeout / network errors
 * - Safe secret-free error reporting (never logs secrets or OTP contents)
 */
export async function dispatchMacroDroidEvent(
  eventName: string,
  payload: Record<string, unknown>,
  idempotencyKey: string
): Promise<DispatchResult> {
  const config = getMacroDroidConfig();
  if (config.webhookInvalid) {
    return {
      status: 'failed',
      attempts: 0,
      error: 'URL MACRODROID_WEBHOOK_URL invalide ou adresse réseau non autorisée.',
    };
  }
  if (!config.webhookUrl) {
    return {
      status: 'not_configured',
      attempts: 0,
      error: 'Passerelle MacroDroid non configurée.',
    };
  }

  const secret = (process.env.MACRODROID_SECRET || '').trim();
  const body = JSON.stringify({ event: eventName, ...payload });

  let lastError = 'Erreur inconnue';
  let lastHttpStatus: number | undefined;

  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    try {
      const response = await fetch(config.webhookUrl.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Event-Name': eventName,
          'X-Idempotency-Key': idempotencyKey,
          ...(secret ? { 'X-MacroDroid-Secret': secret } : {}),
        },
        body,
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });

      lastHttpStatus = response.status;
      if (response.ok) {
        return { status: 'sent', attempts: attempt, httpStatus: response.status };
      }

      lastError = `HTTP ${response.status}`;
      // Do not retry client 4xx errors
      if (response.status >= 400 && response.status < 500) {
        break;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur réseau';
      lastError = msg.includes('timeout') || msg.includes('aborted') ? 'Délai d’attente dépassé' : msg;
    }

    if (attempt <= MAX_RETRIES) {
      await sleep(350 * attempt);
    }
  }

  return {
    status: 'failed',
    attempts: Math.min(MAX_RETRIES + 1, 3),
    httpStatus: lastHttpStatus,
    error: lastError,
  };
}
