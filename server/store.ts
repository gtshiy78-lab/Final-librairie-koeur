import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { ServerStoreData } from './types';

export function resolveStoreFile(): string {
  if (process.env.STORE_FILE_PATH && process.env.STORE_FILE_PATH.trim()) {
    return path.resolve(process.env.STORE_FILE_PATH.trim());
  }
  return path.resolve(process.cwd(), 'private', 'data', 'store.json');
}

function emptyStore(): ServerStoreData {
  return {
    version: 1,
    orders: {},
    idempotencyIndex: {},
    entitlements: {},
    processedTransactions: {},
    manualReviews: {},
    surplusRecords: {},
    creditLedger: [],
    refundRequests: {},
    userCreditBalances: {},
    notifications: [],
    dailyReports: {},
    anomalies: [],
  };
}

// Ephemeral fallback key keeps preview working cleanly without writing secrets to disk.
// In production, set OTP_ENCRYPTION_KEY (64 hex chars / 32 bytes) in environment secrets.
const runtimeFallbackKey = crypto.randomBytes(32);

function getOtpEncryptionKey(): Buffer {
  const envKey = (process.env.OTP_ENCRYPTION_KEY || '').trim();
  if (envKey) {
    if (/^[0-9a-fA-F]{64}$/.test(envKey)) {
      return Buffer.from(envKey, 'hex');
    }
    return crypto.createHash('sha256').update(envKey).digest();
  }
  return runtimeFallbackKey;
}

export function hashOtpCode(code: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(code, salt, 32).toString('hex');
  return { salt, hash };
}

export function verifyOtpHash(code: string, salt: string, expectedHashHex: string): boolean {
  try {
    const derived = crypto.scryptSync(code, salt, 32);
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function generateSixDigitOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function encryptOtpForRetry(code: string): { iv: string; tag: string; ciphertext: string } {
  const key = getOtpEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ciphertext: encrypted.toString('hex'),
  };
}

export function decryptOtpForRetry(payload: {
  iv: string;
  tag: string;
  ciphertext: string;
}): string | null {
  try {
    const key = getOtpEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(payload.ciphertext, 'hex')),
      decipher.final(),
    ]);
    const code = decrypted.toString('utf8');
    return /^[0-9]{6}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

class AtomicServerStore {
  private chain: Promise<unknown> = Promise.resolve();
  private cache: ServerStoreData | null = null;
  private cacheFile: string | null = null;

  private ensureDir(filePath: string): void {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  private readFromDisk(filePath: string): ServerStoreData {
    if (this.cache && this.cacheFile === filePath) {
      return this.cache;
    }
    this.ensureDir(filePath);
    if (!fs.existsSync(filePath)) {
      const initial = emptyStore();
      this.writeToDisk(filePath, initial);
      this.cache = initial;
      this.cacheFile = filePath;
      return initial;
    }
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<ServerStoreData>;
      const merged: ServerStoreData = {
        ...emptyStore(),
        ...parsed,
        version: 1,
      };
      this.cache = merged;
      this.cacheFile = filePath;
      return merged;
    } catch (err) {
      const backupPath = `${filePath}.corrupt.${Date.now()}`;
      try {
        fs.copyFileSync(filePath, backupPath);
      } catch {
        // ignore backup error
      }
      console.error('Store file unreadable; reinitialized empty store. Error:', (err as Error).message);
      const fresh = emptyStore();
      this.writeToDisk(filePath, fresh);
      this.cache = fresh;
      this.cacheFile = filePath;
      return fresh;
    }
  }

  private writeToDisk(filePath: string, data: ServerStoreData): void {
    this.ensureDir(filePath);
    const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    this.cache = data;
    this.cacheFile = filePath;
  }

  /** Serialized atomic read (never mutates file) */
  async read<T>(fn: (store: Readonly<ServerStoreData>) => T | Promise<T>): Promise<T> {
    const filePath = resolveStoreFile();
    const task = this.chain.then(async () => {
      const data = this.readFromDisk(filePath);
      return fn(data);
    });
    this.chain = task.catch(() => {});
    return task;
  }

  /** Serialized atomic mutation with write-temp-then-rename durability */
  async mutate<T>(fn: (store: ServerStoreData) => T | Promise<T>): Promise<T> {
    const filePath = resolveStoreFile();
    const task = this.chain.then(async () => {
      const data = this.readFromDisk(filePath);
      const result = await fn(data);
      this.writeToDisk(filePath, data);
      return result;
    });
    this.chain = task.catch(() => {});
    return task;
  }

  /** Expire any overdue pending_payment orders inside a single atomic mutation */
  async sweepExpiredOrders(nowMs = Date.now()): Promise<number> {
    return this.mutate((store) => {
      let count = 0;
      for (const order of Object.values(store.orders)) {
        if (order.status === 'pending_payment' && nowMs >= order.expiresAtMs) {
          order.status = 'expired';
          order.updatedAtIso = new Date(nowMs).toISOString();
          count++;
        }
      }
      return count;
    });
  }

  /** Strictly safe credit balance reconciliation from the immutable ledger */
  recomputeCreditBalance(store: ServerStoreData, userId: string): number {
    const sum = store.creditLedger
      .filter((e) => e.userId === userId)
      .reduce((acc, e) => acc + e.amountFc, 0);
    const safe = Math.max(0, Math.round(sum));
    store.userCreditBalances[userId] = safe;
    return safe;
  }

  /** Test-only reset when STORE_FILE_PATH points to an isolated temp path */
  resetCache(): void {
    this.cache = null;
    this.cacheFile = null;
  }
}

export const serverStore = new AtomicServerStore();
