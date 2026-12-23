import crypto from 'crypto';
import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  anomalies,
  creditLedger,
  dailyReports,
  entitlements,
  manualReviews,
  mobileMoneyTransactions,
  notifications,
  orders,
  refundRequests,
  surplusRecords,
  users,
} from '../src/db/schema.ts';
import type {
  CreditLedgerEntry,
  GatewayStatus,
  ManualReviewItem,
  MobileMoneyOperatorId,
  OrderStatus,
  RefundRequestRecord,
  ServerEntitlement,
  ServerNotification,
  ServerOrder,
  ServerOrderBookItem,
  SmsDeliveryStatus,
  SurplusRecord,
} from './types.ts';

// Ephemeral fallback key is ONLY created lazily in explicitly identified development/test environments.
let devFallbackKey: Buffer | null = null;
let cachedProductionKey: Buffer | null = null;

function isExplicitDevOrTestEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const nodeEnv = (env.NODE_ENV || '').trim();
  return nodeEnv === 'development' || nodeEnv === 'test';
}

/**
 * Parses and strictly validates a 32-byte (256-bit) encryption key encoded in:
 * - Hexadecimal (exactly 64 hex characters -> 32 bytes), OR
 * - Canonical Base64 / Base64url (decoding cleanly to exactly 32 bytes).
 * Rejects arbitrary passphrases, short keys, or malformed encodings.
 */
export function parseStrictOtpEncryptionKey(rawValue: string): Buffer {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    throw new Error('OTP_ENCRYPTION_KEY est vide.');
  }

  // Case 1: 64-character hexadecimal string (32 bytes)
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    const buf = Buffer.from(trimmed, 'hex');
    if (buf.length === 32) return buf;
  }

  // Case 2: Canonical Base64 (44 chars ending with '=') or Base64url (43 chars) representing exactly 32 bytes
  if (/^[A-Za-z0-9+/]{43}=$/.test(trimmed)) {
    const buf = Buffer.from(trimmed, 'base64');
    if (buf.length === 32 && buf.toString('base64') === trimmed) {
      return buf;
    }
  }
  if (/^[A-Za-z0-9_-]{43}$/.test(trimmed)) {
    const buf = Buffer.from(trimmed, 'base64url');
    if (buf.length === 32 && buf.toString('base64url') === trimmed) {
      return buf;
    }
  }

  throw new Error(
    'OTP_ENCRYPTION_KEY invalide : fournissez exactement 32 octets encodés en hexadécimal (64 caractères) ou en base64 (ex. openssl rand -hex 32).'
  );
}

/**
 * Validates OTP encryption key configuration at startup.
 * - Outside explicit NODE_ENV="development" or NODE_ENV="test", OTP_ENCRYPTION_KEY is MANDATORY and must be a valid 32-byte key.
 * - Refuses to generate a temporary key in production or unspecified environments.
 */
export function validateOtpEncryptionConfig(env: NodeJS.ProcessEnv = process.env): {
  mode: 'configured' | 'ephemeral_dev';
  key: Buffer;
} {
  const rawKey = (env.OTP_ENCRYPTION_KEY || '').trim();
  if (rawKey) {
    const parsed = parseStrictOtpEncryptionKey(rawKey);
    return { mode: 'configured', key: parsed };
  }

  if (!isExplicitDevOrTestEnv(env)) {
    throw new Error(
      `OTP_ENCRYPTION_KEY est obligatoire hors environnement développement/test (NODE_ENV="${env.NODE_ENV || 'non défini'}"). Générez une clé de 32 octets avec "openssl rand -hex 32".`
    );
  }

  if (!devFallbackKey) {
    devFallbackKey = crypto.randomBytes(32);
  }
  return { mode: 'ephemeral_dev', key: devFallbackKey };
}

function getOtpEncryptionKey(): Buffer {
  const rawKey = (process.env.OTP_ENCRYPTION_KEY || '').trim();
  if (rawKey) {
    const parsed = parseStrictOtpEncryptionKey(rawKey);
    cachedProductionKey = parsed;
    return parsed;
  }
  if (cachedProductionKey && !isExplicitDevOrTestEnv()) {
    cachedProductionKey = null;
  }
  const resolved = validateOtpEncryptionConfig(process.env);
  return resolved.key;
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

export function generateShortId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function generateOrderId(): string {
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `LK-${stamp}${rand}`;
}

const MAX_FC_AMOUNT = 100_000_000;

/**
 * Strictly parses a safe integer amount in FC (>= 1).
 * Rejects negative, zero, decimals (100.5), NaN, Infinity, booleans, objects, and malformed strings ("100abc").
 */
export function parseStrictPositiveIntFc(value: unknown): { ok: true; value: number } | { ok: false; error: string } {
  const parsed = parseStrictNonNegativeIntFc(value);
  if (!parsed.ok) return parsed;
  if (parsed.value <= 0) {
    return { ok: false, error: 'Le montant en FC doit être un entier strictement positif (> 0).' };
  }
  return parsed;
}

/**
 * Strictly parses a safe integer amount in FC (>= 0).
 * Rejects negative, decimals, NaN, Infinity, booleans, objects, and malformed strings.
 */
export function parseStrictNonNegativeIntFc(value: unknown): { ok: true; value: number } | { ok: false; error: string } {
  let num: number;
  if (typeof value === 'number') {
    num = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^[0-9]+$/.test(trimmed)) {
      return { ok: false, error: 'Le montant en FC doit être un nombre entier valide sans décimales.' };
    }
    num = Number(trimmed);
  } else {
    return { ok: false, error: 'Le montant en FC doit être un nombre entier valide.' };
  }

  if (!Number.isFinite(num) || !Number.isSafeInteger(num) || num < 0 || num > MAX_FC_AMOUNT) {
    return { ok: false, error: 'Le montant en FC est hors limites ou invalide (entier positif ou nul requis).' };
  }
  return { ok: true, value: num };
}

type OrderRow = typeof orders.$inferSelect;
type SurplusRow = typeof surplusRecords.$inferSelect;
type RefundRow = typeof refundRequests.$inferSelect;
type EntitlementRow = typeof entitlements.$inferSelect;
type LedgerRow = typeof creditLedger.$inferSelect;
type NotificationRow = typeof notifications.$inferSelect;
type ManualReviewRow = typeof manualReviews.$inferSelect;

function mapOrderRow(row: OrderRow): ServerOrder {
  return {
    orderId: row.orderId,
    idempotencyKey: row.idempotencyKey,
    userId: row.userId,
    userEmail: row.userEmail ?? undefined,
    phoneNumber: row.phoneNumber,
    operator: row.operator as MobileMoneyOperatorId,
    operatorConfirmedByUser: row.operatorConfirmedByUser,
    operatorConfidence: row.operatorConfidence as 'high' | 'ambiguous' | 'unknown',
    books: row.booksJson,
    bookIds: row.bookIdsJson,
    quantity: row.quantity,
    subtotalFc: row.subtotalFc,
    creditAppliedFc: row.creditAppliedFc,
    amountDueFc: row.amountDueFc,
    totalAmountFc: row.amountDueFc,
    beneficiaryName: row.beneficiaryName,
    beneficiaryNumber: row.beneficiaryNumber,
    status: row.status as OrderStatus,
    gatewayStatus: row.gatewayStatus as GatewayStatus,
    gatewayAttempts: row.gatewayAttempts,
    gatewayLastAttemptAtIso: row.gatewayLastAttemptAtIso ?? undefined,
    gatewayLastError: row.gatewayLastError ?? undefined,
    createdAtIso: row.createdAtIso,
    createdAtMs: Number(row.createdAtMs),
    expiresAtIso: row.expiresAtIso,
    expiresAtMs: Number(row.expiresAtMs),
    updatedAtIso: row.updatedAtIso,
    transactionRef: row.transactionRef ?? undefined,
    amountReceivedFc: row.amountReceivedFc ?? undefined,
    payerPhone: row.payerPhone ?? undefined,
    confirmedAtIso: row.confirmedAtIso ?? undefined,
    otpHash: row.otpHash ?? undefined,
    otpSalt: row.otpSalt ?? undefined,
    otpGeneratedAtIso: row.otpGeneratedAtIso ?? undefined,
    otpAttempts: row.otpAttempts,
    otpLockedUntilMs: row.otpLockedUntilMs !== null && row.otpLockedUntilMs !== undefined ? Number(row.otpLockedUntilMs) : undefined,
    otpUsed: row.otpUsed,
    otpVerifiedAtIso: row.otpVerifiedAtIso ?? undefined,
    smsDeliveryStatus: row.smsDeliveryStatus as SmsDeliveryStatus,
    smsAttempts: row.smsAttempts,
    smsLastAttemptAtIso: row.smsLastAttemptAtIso ?? undefined,
    smsLastError: row.smsLastError ?? undefined,
    encryptedOtpForRetry: row.encryptedOtpForRetryJson ?? undefined,
  };
}

function mapSurplusRow(row: SurplusRow): SurplusRecord {
  return {
    surplusId: row.surplusId,
    userId: row.userId,
    orderId: row.orderId,
    transactionRef: row.transactionRef,
    payerPhone: row.payerPhone,
    expectedAmountFc: row.expectedAmountFc,
    amountReceivedFc: row.amountReceivedFc,
    surplusFc: row.surplusFc,
    remainingFc: row.remainingFc,
    status: row.status as SurplusRecord['status'],
    choice: (row.choice as SurplusRecord['choice']) ?? undefined,
    createdAtIso: row.createdAtIso,
    updatedAtIso: row.updatedAtIso,
  };
}

function mapRefundRow(row: RefundRow): RefundRequestRecord {
  return {
    refundId: row.refundId,
    userId: row.userId,
    surplusId: row.surplusId,
    orderId: row.orderId,
    payerPhone: row.payerPhone,
    requestedAmountFc: row.requestedAmountFc,
    transferFeeFc: row.transferFeeFc,
    netRefundedFc: row.netRefundedFc,
    status: row.status as RefundRequestRecord['status'],
    createdAtIso: row.createdAtIso,
    completedAtIso: row.completedAtIso ?? undefined,
    note: row.note ?? undefined,
  };
}

function mapEntitlementRow(row: EntitlementRow): ServerEntitlement {
  return {
    key: row.entitlementKey,
    userId: row.userId,
    bookId: row.bookId,
    orderId: row.orderId,
    status: row.status as 'active' | 'revoked',
    unlockedAtIso: row.unlockedAtIso,
  };
}

function mapLedgerRow(row: LedgerRow): CreditLedgerEntry {
  return {
    entryId: row.entryId,
    userId: row.userId,
    type: row.type as CreditLedgerEntry['type'],
    amountFc: row.amountFc,
    orderId: row.orderId ?? undefined,
    surplusId: row.surplusId ?? undefined,
    refundId: row.refundId ?? undefined,
    description: row.description,
    createdAtIso: row.createdAtIso,
  };
}

function mapNotificationRow(row: NotificationRow): ServerNotification {
  return {
    notificationId: row.notificationId,
    userId: row.userId,
    title: row.title,
    message: row.message,
    isRead: row.isRead,
    createdAtIso: row.createdAtIso,
  };
}

function mapManualReviewRow(row: ManualReviewRow): ManualReviewItem & {
  smsSender?: string;
  rawSmsText?: string;
} {
  return {
    id: row.id,
    orderId: row.orderId ?? undefined,
    transactionRef: row.transactionRef ?? undefined,
    payerPhone: row.payerPhone,
    amountReceivedFc: row.amountReceivedFc ?? undefined,
    expectedAmountFc: row.expectedAmountFc ?? undefined,
    reason: row.reason,
    smsDirection: row.smsDirection ?? undefined,
    smsSender: row.smsSender ?? undefined,
    rawSmsText: row.rawSmsText ?? undefined,
    messageType: row.messageType ?? undefined,
    receivedAtIso: row.receivedAtIso,
    createdAtIso: row.createdAtIso,
    status: row.status as 'open' | 'resolved' | 'rejected',
    resolutionNote: row.resolutionNote ?? undefined,
  };
}

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof e.code === 'string') return e.code;
  if (e.cause && typeof e.cause.code === 'string') return e.cause.code;
  return undefined;
}

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function ensureUserTx(tx: DbTx, uid: string, email?: string | null): Promise<void> {
  const safeEmail = typeof email === 'string' ? email : '';
  await tx
    .insert(users)
    .values({
      uid,
      email: safeEmail,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: users.uid,
      set: safeEmail
        ? { email: safeEmail, updatedAt: new Date() }
        : { updatedAt: new Date() },
    });
}

/**
 * Serializes all credit-affecting operations for a single user within a PostgreSQL transaction
 * so concurrent checkouts or refund requests can never double-spend the same balance.
 */
async function lockUserCreditTx(tx: DbTx, userId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`lk_credit:${userId}`}))`);
}

async function computeUserCreditBalanceTx(tx: DbTx, userId: string): Promise<number> {
  const result = await tx
    .select({
      total: sql<string>`COALESCE(SUM(${creditLedger.amountFc}), 0)`,
    })
    .from(creditLedger)
    .where(eq(creditLedger.userId, userId));
  const raw = Number(result[0]?.total ?? 0);
  return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
}

export async function sweepExpiredOrders(nowMs = Date.now()): Promise<number> {
  const nowIso = new Date(nowMs).toISOString();
  const updated = await db
    .update(orders)
    .set({ status: 'expired', updatedAtIso: nowIso })
    .where(and(eq(orders.status, 'pending_payment'), lte(orders.expiresAtMs, nowMs)))
    .returning({ orderId: orders.orderId });
  return updated.length;
}

export async function getOrderById(orderId: string): Promise<ServerOrder | null> {
  const rows = await db.select().from(orders).where(eq(orders.orderId, orderId)).limit(1);
  return rows[0] ? mapOrderRow(rows[0]) : null;
}

export async function getUserOverviewData(userId: string) {
  const [orderRows, entRows, surRows, refRows, ledRows, notRows, balRows] = await Promise.all([
    db
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.createdAtMs))
      .limit(50),
    db
      .select()
      .from(entitlements)
      .where(and(eq(entitlements.userId, userId), eq(entitlements.status, 'active'))),
    db
      .select()
      .from(surplusRecords)
      .where(eq(surplusRecords.userId, userId))
      .orderBy(desc(surplusRecords.createdAtIso)),
    db
      .select()
      .from(refundRequests)
      .where(eq(refundRequests.userId, userId))
      .orderBy(desc(refundRequests.createdAtIso)),
    db
      .select()
      .from(creditLedger)
      .where(eq(creditLedger.userId, userId))
      .orderBy(desc(creditLedger.createdAtIso))
      .limit(50),
    db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, userId))
      .orderBy(desc(notifications.createdAtIso))
      .limit(30),
    db
      .select({ total: sql<string>`COALESCE(SUM(${creditLedger.amountFc}), 0)` })
      .from(creditLedger)
      .where(eq(creditLedger.userId, userId)),
  ]);

  const rawBal = Number(balRows[0]?.total ?? 0);
  const creditBalanceFc = Number.isFinite(rawBal) ? Math.max(0, Math.round(rawBal)) : 0;

  return {
    creditBalanceFc,
    orders: orderRows.map(mapOrderRow),
    entitlements: entRows.map(mapEntitlementRow),
    surplusRecords: surRows.map(mapSurplusRow),
    refundRequests: refRows.map(mapRefundRow),
    creditLedger: ledRows.map(mapLedgerRow),
    notifications: notRows.map(mapNotificationRow),
  };
}

export async function createOrderAtomic(params: {
  userId: string;
  userEmail?: string;
  idempotencyKey: string;
  phoneNumber: string;
  operator: MobileMoneyOperatorId;
  operatorConfirmedByUser: boolean;
  operatorConfidence: 'high' | 'ambiguous' | 'unknown';
  selectedBooks: ServerOrderBookItem[];
  requestedCreditFc: number;
  beneficiaryName: string;
  beneficiaryNumber: string;
  paymentWindowMinutes: number;
}): Promise<{ existed: boolean; order: ServerOrder }> {
  try {
    return await db.transaction(async (tx) => {
      await ensureUserTx(tx, params.userId, params.userEmail);
      await lockUserCreditTx(tx, params.userId);

      // Idempotency check inside transaction
      const existingRows = await tx
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.userId, params.userId),
            eq(orders.idempotencyKey, params.idempotencyKey)
          )
        )
        .limit(1);

      if (existingRows[0]) {
        return { existed: true, order: mapOrderRow(existingRows[0]) };
      }

      const subtotalFc = params.selectedBooks.reduce((sum, b) => sum + b.priceFc, 0);
      const currentCredit = await computeUserCreditBalanceTx(tx, params.userId);
      const creditAppliedFc = Math.min(params.requestedCreditFc, currentCredit, subtotalFc);
      const amountDueFc = subtotalFc - creditAppliedFc;

      const nowMs = Date.now();
      const expiresAtMs = nowMs + params.paymentWindowMinutes * 60 * 1000;
      const nowIso = new Date(nowMs).toISOString();
      const orderId = generateOrderId();
      const paidFullyByCredit = amountDueFc === 0 && creditAppliedFc > 0;

      const [inserted] = await tx
        .insert(orders)
        .values({
          orderId,
          userId: params.userId,
          userEmail: params.userEmail ?? null,
          idempotencyKey: params.idempotencyKey,
          phoneNumber: params.phoneNumber,
          operator: params.operator,
          operatorConfirmedByUser: params.operatorConfirmedByUser,
          operatorConfidence: params.operatorConfidence,
          booksJson: params.selectedBooks,
          bookIdsJson: params.selectedBooks.map((b) => b.id),
          quantity: params.selectedBooks.length,
          subtotalFc,
          creditAppliedFc,
          amountDueFc,
          beneficiaryName: params.beneficiaryName,
          beneficiaryNumber: params.beneficiaryNumber,
          status: paidFullyByCredit ? 'paid' : 'pending_payment',
          gatewayStatus: paidFullyByCredit ? 'sent' : 'pending',
          gatewayAttempts: 0,
          createdAtIso: nowIso,
          createdAtMs: nowMs,
          expiresAtIso: new Date(expiresAtMs).toISOString(),
          expiresAtMs,
          updatedAtIso: nowIso,
          amountReceivedFc: paidFullyByCredit ? 0 : null,
          confirmedAtIso: paidFullyByCredit ? nowIso : null,
          otpAttempts: 0,
          otpUsed: paidFullyByCredit,
          otpVerifiedAtIso: paidFullyByCredit ? nowIso : null,
          smsDeliveryStatus: 'not_generated',
          smsAttempts: 0,
        })
        .returning();

      if (creditAppliedFc > 0) {
        await tx.insert(creditLedger).values({
          entryId: generateShortId('LED'),
          userId: params.userId,
          type: 'credit_used',
          amountFc: -creditAppliedFc,
          orderId,
          idempotencyTag: `credit_used::${orderId}`,
          description: `Crédit client appliqué à la commande ${orderId}`,
          createdAtIso: nowIso,
        });
      }

      if (paidFullyByCredit) {
        for (const b of params.selectedBooks) {
          await tx
            .insert(entitlements)
            .values({
              entitlementKey: `${params.userId}::${b.id}`,
              userId: params.userId,
              bookId: b.id,
              orderId,
              status: 'active',
              unlockedAtIso: nowIso,
            })
            .onConflictDoUpdate({
              target: [entitlements.userId, entitlements.bookId],
              set: {
                orderId,
                status: 'active',
                unlockedAtIso: nowIso,
              },
            });
        }

        await tx.insert(notifications).values({
          notificationId: generateShortId('NOT'),
          userId: params.userId,
          title: 'Commande réglée par crédit',
          message: `Votre commande ${orderId} a été réglée via votre solde crédit (${creditAppliedFc} FC). Vos livres sont débloqués dans Mes livres.`,
          isRead: false,
          createdAtIso: nowIso,
        });
      }

      return { existed: false, order: mapOrderRow(inserted) };
    });
  } catch (err) {
    if (getPgErrorCode(err) === '23505') {
      const replay = await db
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.userId, params.userId),
            eq(orders.idempotencyKey, params.idempotencyKey)
          )
        )
        .limit(1);
      if (replay[0]) {
        return { existed: true, order: mapOrderRow(replay[0]) };
      }
    }
    throw err;
  }
}

export async function updateOrderGatewayStatus(
  orderId: string,
  status: GatewayStatus,
  attemptsIncrement: number,
  error?: string
): Promise<ServerOrder | null> {
  const nowIso = new Date().toISOString();
  const [updated] = await db
    .update(orders)
    .set({
      gatewayStatus: status,
      gatewayAttempts: sql`${orders.gatewayAttempts} + ${Math.max(0, Math.round(attemptsIncrement))}`,
      gatewayLastAttemptAtIso: nowIso,
      gatewayLastError: error ?? null,
      updatedAtIso: nowIso,
    })
    .where(eq(orders.orderId, orderId))
    .returning();
  return updated ? mapOrderRow(updated) : null;
}

export async function updateOrderSmsStatus(
  orderId: string,
  status: SmsDeliveryStatus,
  attemptsIncrement: number,
  error?: string
): Promise<void> {
  const nowIso = new Date().toISOString();
  await db
    .update(orders)
    .set({
      smsDeliveryStatus: status,
      smsAttempts: sql`${orders.smsAttempts} + ${Math.max(0, Math.round(attemptsIncrement))}`,
      smsLastAttemptAtIso: nowIso,
      smsLastError: error ?? null,
      // Wipe encrypted retry copy immediately once delivery succeeds
      ...(status === 'sent' ? { encryptedOtpForRetryJson: null } : {}),
      updatedAtIso: nowIso,
    })
    .where(eq(orders.orderId, orderId));
}

export async function cancelOrderAtomic(
  userId: string,
  orderId: string
): Promise<{ code: 200; order: ServerOrder } | { code: 404 | 409; error: string }> {
  return db.transaction(async (tx) => {
    await lockUserCreditTx(tx, userId);

    const lockedRows = await tx
      .select()
      .from(orders)
      .where(eq(orders.orderId, orderId))
      .for('update')
      .limit(1);

    const order = lockedRows[0];
    if (!order || order.userId !== userId) {
      return { code: 404 as const, error: 'Commande introuvable.' };
    }
    if (order.status !== 'pending_payment') {
      return { code: 409 as const, error: 'Seule une commande en attente peut être annulée.' };
    }

    const nowIso = new Date().toISOString();
    const [updated] = await tx
      .update(orders)
      .set({ status: 'cancelled', updatedAtIso: nowIso })
      .where(eq(orders.orderId, orderId))
      .returning();

    if (order.creditAppliedFc > 0) {
      await tx
        .insert(creditLedger)
        .values({
          entryId: generateShortId('LED'),
          userId,
          type: 'refund_rejected_restored',
          amountFc: order.creditAppliedFc,
          orderId: order.orderId,
          idempotencyTag: `credit_restore::${order.orderId}`,
          description: `Crédit restauré suite à l’annulation de ${order.orderId}`,
          createdAtIso: nowIso,
        })
        .onConflictDoNothing({ target: creditLedger.idempotencyTag });
    }

    return { code: 200 as const, order: mapOrderRow(updated) };
  });
}

export async function recordManualReviewAndAnomaly(params: {
  orderId?: string;
  transactionRef?: string;
  smsDirection?: string;
  smsSender?: string;
  rawSmsText?: string;
  messageType?: string;
  payerPhone: string;
  amountReceivedFc?: number;
  expectedAmountFc?: number;
  reason: string;
  receivedAtIso: string;
  anomalyMessage: string;
  persistTransactionRow?: boolean;
}): Promise<string> {
  return db.transaction(async (tx) => {
    const id = generateShortId('REV');
    const nowIso = new Date().toISOString();
    const safeAmount =
      typeof params.amountReceivedFc === 'number' &&
      Number.isSafeInteger(params.amountReceivedFc) &&
      params.amountReceivedFc > 0
        ? params.amountReceivedFc
        : null;

    await tx.insert(manualReviews).values({
      id,
      orderId: params.orderId ?? null,
      transactionRef: params.transactionRef ?? null,
      smsDirection: params.smsDirection ?? null,
      smsSender: params.smsSender ? params.smsSender.slice(0, 120) : null,
      rawSmsText: params.rawSmsText ? params.rawSmsText.slice(0, 1000) : null,
      payerPhone: params.payerPhone,
      amountReceivedFc: safeAmount,
      expectedAmountFc:
        typeof params.expectedAmountFc === 'number' && Number.isSafeInteger(params.expectedAmountFc)
          ? params.expectedAmountFc
          : null,
      reason: params.reason,
      messageType: params.messageType ?? null,
      receivedAtIso: params.receivedAtIso,
      createdAtIso: nowIso,
      status: 'open',
    });

    if (params.persistTransactionRow && params.transactionRef && safeAmount !== null) {
      await tx
        .insert(mobileMoneyTransactions)
        .values({
          transactionRef: params.transactionRef,
          orderId: params.orderId ?? null,
          smsDirection: params.smsDirection || 'unknown',
          smsSender: (params.smsSender || '').slice(0, 120),
          rawSmsText: (params.rawSmsText || '').slice(0, 1000),
          messageType: params.messageType || 'ambiguous',
          payerPhone: params.payerPhone,
          amountReceivedFc: safeAmount,
          outcome: 'manual_review',
          reason: params.reason,
          receivedAtIso: params.receivedAtIso,
          processedAtIso: nowIso,
        })
        .onConflictDoNothing({ target: mobileMoneyTransactions.transactionRef });
    }

    await tx.insert(anomalies).values({
      id: generateShortId('ANM'),
      orderId: params.orderId ?? null,
      message: params.anomalyMessage.slice(0, 500),
      createdAtIso: nowIso,
    });

    return id;
  });
}

export async function confirmPaymentAtomic(params: {
  txRef: string;
  requestedOrderId?: string;
  payerPhone: string;
  amountReceivedFc: number;
  smsDirection: string;
  smsSender: string;
  rawSmsText: string;
  messageType: string;
  receivedAtIso: string;
}): Promise<
  | { kind: 'duplicate'; existingOutcome: string; orderId?: string }
  | { kind: 'manual_review'; reviewId: string; reason: string }
  | { kind: 'confirmed'; order: ServerOrder; plainOtp: string; surplusFc: number; surplusId?: string }
> {
  try {
    return await db.transaction(async (tx) => {
      // Serialize concurrent deliveries of the exact same Mobile Money reference
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`lk_tx:${params.txRef}`}))`);

      const existingTxRows = await tx
        .select()
        .from(mobileMoneyTransactions)
        .where(eq(mobileMoneyTransactions.transactionRef, params.txRef))
        .limit(1);

      if (existingTxRows[0]) {
        return {
          kind: 'duplicate' as const,
          existingOutcome: existingTxRows[0].outcome,
          orderId: existingTxRows[0].orderId ?? undefined,
        };
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      const queueReviewTx = async (
        orderId: string | undefined,
        expectedAmountFc: number | undefined,
        reason: string,
        fkSafeOrderId?: string | null
      ) => {
        const reviewId = generateShortId('REV');
        await tx.insert(manualReviews).values({
          id: reviewId,
          orderId: orderId ?? null,
          transactionRef: params.txRef,
          smsDirection: params.smsDirection,
          smsSender: params.smsSender.slice(0, 120),
          rawSmsText: params.rawSmsText.slice(0, 1000),
          payerPhone: params.payerPhone,
          amountReceivedFc: params.amountReceivedFc,
          expectedAmountFc: expectedAmountFc ?? null,
          reason,
          messageType: params.messageType,
          receivedAtIso: params.receivedAtIso,
          createdAtIso: nowIso,
          status: 'open',
        });
        await tx.insert(mobileMoneyTransactions).values({
          transactionRef: params.txRef,
          orderId: fkSafeOrderId ?? null,
          smsDirection: params.smsDirection,
          smsSender: params.smsSender.slice(0, 120),
          rawSmsText: params.rawSmsText.slice(0, 1000),
          messageType: params.messageType,
          payerPhone: params.payerPhone,
          amountReceivedFc: params.amountReceivedFc,
          outcome: 'manual_review',
          reason,
          receivedAtIso: params.receivedAtIso,
          processedAtIso: nowIso,
        });
        await tx.insert(anomalies).values({
          id: generateShortId('ANM'),
          orderId: orderId ?? null,
          message: `Transaction ${params.txRef} en vérification manuelle : ${reason}`.slice(0, 500),
          createdAtIso: nowIso,
        });
        return { kind: 'manual_review' as const, reviewId, reason };
      };

      // Locate & row-lock target order
      let order: OrderRow | undefined;
      if (params.requestedOrderId) {
        const rows = await tx
          .select()
          .from(orders)
          .where(eq(orders.orderId, params.requestedOrderId))
          .for('update')
          .limit(1);
        order = rows[0];
        if (!order) {
          return queueReviewTx(
            params.requestedOrderId,
            undefined,
            `Commande ${params.requestedOrderId} introuvable.`,
            null
          );
        }
      } else {
        const candidates = await tx
          .select()
          .from(orders)
          .where(
            and(
              eq(orders.phoneNumber, params.payerPhone),
              eq(orders.status, 'pending_payment')
            )
          )
          .for('update');
        if (candidates.length === 0) {
          return queueReviewTx(undefined, undefined, 'Aucune commande active trouvée pour ce numéro.', null);
        }
        if (candidates.length > 1) {
          return queueReviewTx(
            undefined,
            undefined,
            'Plusieurs commandes actives correspondent à ce numéro. Identifiant de commande requis.',
            null
          );
        }
        order = candidates[0];
      }

      if (order.status === 'paid') {
        return queueReviewTx(
          order.orderId,
          order.amountDueFc,
          `Commande ${order.orderId} déjà payée (réf. supplémentaire ${params.txRef}).`,
          order.orderId
        );
      }
      if (order.status === 'expired' || nowMs >= Number(order.expiresAtMs)) {
        if (order.status === 'pending_payment') {
          await tx
            .update(orders)
            .set({ status: 'expired', updatedAtIso: nowIso })
            .where(eq(orders.orderId, order.orderId));
        }
        return queueReviewTx(
          order.orderId,
          order.amountDueFc,
          `Commande ${order.orderId} expirée avant réception de la confirmation.`,
          order.orderId
        );
      }
      if (order.status !== 'pending_payment') {
        return queueReviewTx(
          order.orderId,
          order.amountDueFc,
          `Statut de commande non payable (${order.status}).`,
          order.orderId
        );
      }
      if (order.phoneNumber !== params.payerPhone) {
        return queueReviewTx(
          order.orderId,
          order.amountDueFc,
          `Numéro payeur différent du numéro enregistré sur la commande ${order.orderId}.`,
          order.orderId
        );
      }
      if (params.amountReceivedFc < order.amountDueFc) {
        return queueReviewTx(
          order.orderId,
          order.amountDueFc,
          `Montant insuffisant : reçu ${params.amountReceivedFc} FC au lieu de ${order.amountDueFc} FC.`,
          order.orderId
        );
      }

      // VALID CONFIRMED PAYMENT (exact or surplus)
      const surplusFc = params.amountReceivedFc - order.amountDueFc;
      const plainOtp = generateSixDigitOtp();
      const { salt, hash } = hashOtpCode(plainOtp);
      const encryptedOtp = encryptOtpForRetry(plainOtp);

      await tx.insert(mobileMoneyTransactions).values({
        transactionRef: params.txRef,
        orderId: order.orderId,
        smsDirection: params.smsDirection,
        smsSender: params.smsSender.slice(0, 120),
        rawSmsText: params.rawSmsText.slice(0, 1000),
        messageType: params.messageType,
        payerPhone: params.payerPhone,
        amountReceivedFc: params.amountReceivedFc,
        outcome: surplusFc > 0 ? 'confirmed_with_surplus' : 'confirmed',
        receivedAtIso: params.receivedAtIso,
        processedAtIso: nowIso,
      });

      const [updatedOrder] = await tx
        .update(orders)
        .set({
          status: 'paid',
          transactionRef: params.txRef,
          amountReceivedFc: params.amountReceivedFc,
          payerPhone: params.payerPhone,
          confirmedAtIso: nowIso,
          updatedAtIso: nowIso,
          otpSalt: salt,
          otpHash: hash,
          otpGeneratedAtIso: nowIso,
          otpAttempts: 0,
          otpLockedUntilMs: null,
          otpUsed: false,
          smsDeliveryStatus: 'pending',
          encryptedOtpForRetryJson: encryptedOtp,
        })
        .where(eq(orders.orderId, order.orderId))
        .returning();

      let surplusId: string | undefined;
      if (surplusFc > 0) {
        surplusId = generateShortId('SUR');
        await tx.insert(surplusRecords).values({
          surplusId,
          userId: order.userId,
          orderId: order.orderId,
          transactionRef: params.txRef,
          payerPhone: params.payerPhone,
          expectedAmountFc: order.amountDueFc,
          amountReceivedFc: params.amountReceivedFc,
          surplusFc,
          remainingFc: surplusFc,
          status: 'available',
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        });

        await tx.insert(creditLedger).values({
          entryId: generateShortId('LED'),
          userId: order.userId,
          type: 'surplus_credit',
          amountFc: surplusFc,
          orderId: order.orderId,
          surplusId,
          idempotencyTag: `surplus_credit::${order.orderId}`,
          description: `Surplus de paiement sur ${order.orderId} (reçu ${params.amountReceivedFc} FC / demandé ${order.amountDueFc} FC)`,
          createdAtIso: nowIso,
        });

        await tx.insert(notifications).values({
          notificationId: generateShortId('NOT'),
          userId: order.userId,
          title: 'Surplus de paiement détecté',
          message: `Un surplus de ${surplusFc} FC a été crédité suite à votre commande ${order.orderId}. Choisissez dans Mon compte d’utiliser ce crédit ou de demander un remboursement.`,
          isRead: false,
          createdAtIso: nowIso,
        });
      }

      await tx.insert(notifications).values({
        notificationId: generateShortId('NOT'),
        userId: order.userId,
        title: 'Paiement confirmé',
        message: `Votre paiement pour la commande ${order.orderId} a été confirmé. Un code à 6 chiffres vous est transmis par SMS.`,
        isRead: false,
        createdAtIso: nowIso,
      });

      return {
        kind: 'confirmed' as const,
        order: mapOrderRow(updatedOrder),
        plainOtp,
        surplusFc,
        surplusId,
      };
    });
  } catch (err) {
    if (getPgErrorCode(err) === '23505') {
      const existingRows = await db
        .select()
        .from(mobileMoneyTransactions)
        .where(eq(mobileMoneyTransactions.transactionRef, params.txRef))
        .limit(1);
      if (existingRows[0]) {
        return {
          kind: 'duplicate' as const,
          existingOutcome: existingRows[0].outcome,
          orderId: existingRows[0].orderId ?? undefined,
        };
      }
    }
    throw err;
  }
}

export async function verifyOtpAtomic(params: {
  userId: string;
  orderId: string;
  code: string;
  maxAttempts: number;
  lockoutMs: number;
}): Promise<
  | { http: 200; unlockedBookIds: string[]; orderId: string }
  | { http: 400 | 403 | 404 | 409 | 429; error: string }
> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(orders)
      .where(eq(orders.orderId, params.orderId))
      .for('update')
      .limit(1);

    const order = rows[0];
    if (!order) {
      return { http: 404 as const, error: 'Commande introuvable.' };
    }
    if (order.userId !== params.userId) {
      return { http: 403 as const, error: 'Cette commande n’appartient pas à votre compte Google.' };
    }
    if (order.status !== 'paid') {
      return {
        http: 409 as const,
        error:
          order.status === 'expired'
            ? 'Cette commande est expirée et ne peut plus être validée.'
            : 'Le paiement de cette commande n’a pas encore été confirmé.',
      };
    }
    if (order.otpUsed) {
      return { http: 409 as const, error: 'Ce code a déjà été utilisé pour cette commande.' };
    }
    if (!order.otpHash || !order.otpSalt) {
      return { http: 409 as const, error: 'Aucun code actif n’a été généré pour cette commande.' };
    }

    const nowMs = Date.now();
    const lockedUntil = order.otpLockedUntilMs ? Number(order.otpLockedUntilMs) : 0;
    if (lockedUntil > nowMs) {
      const waitMin = Math.ceil((lockedUntil - nowMs) / 60_000);
      return {
        http: 429 as const,
        error: `Trop de tentatives incorrectes. Réessayez dans ${waitMin} minute(s).`,
      };
    }

    const nowIso = new Date(nowMs).toISOString();
    const valid = verifyOtpHash(params.code, order.otpSalt, order.otpHash);
    if (!valid) {
      const nextAttempts = order.otpAttempts + 1;
      if (nextAttempts >= params.maxAttempts) {
        await tx
          .update(orders)
          .set({
            otpAttempts: 0,
            otpLockedUntilMs: nowMs + params.lockoutMs,
            updatedAtIso: nowIso,
          })
          .where(eq(orders.orderId, order.orderId));

        await tx.insert(anomalies).values({
          id: generateShortId('ANM'),
          orderId: order.orderId,
          message: `Blocage temporaire OTP (${params.maxAttempts} échecs) sur ${order.orderId}`,
          createdAtIso: nowIso,
        });

        return {
          http: 429 as const,
          error: 'Trop de tentatives incorrectes. La validation est temporairement bloquée pendant 15 minutes.',
        };
      }

      await tx
        .update(orders)
        .set({ otpAttempts: nextAttempts, updatedAtIso: nowIso })
        .where(eq(orders.orderId, order.orderId));

      const remaining = params.maxAttempts - nextAttempts;
      return {
        http: 400 as const,
        error: `Code incorrect. Il vous reste ${remaining} tentative(s).`,
      };
    }

    // SUCCESS: invalidate code permanently, wipe retry ciphertext, create server-authoritative entitlements
    await tx
      .update(orders)
      .set({
        otpUsed: true,
        otpVerifiedAtIso: nowIso,
        encryptedOtpForRetryJson: null,
        updatedAtIso: nowIso,
      })
      .where(eq(orders.orderId, order.orderId));

    const unlockedBookIds: string[] = [];
    for (const bookId of order.bookIdsJson) {
      await tx
        .insert(entitlements)
        .values({
          entitlementKey: `${params.userId}::${bookId}`,
          userId: params.userId,
          bookId,
          orderId: order.orderId,
          status: 'active',
          unlockedAtIso: nowIso,
        })
        .onConflictDoUpdate({
          target: [entitlements.userId, entitlements.bookId],
          set: {
            orderId: order.orderId,
            status: 'active',
            unlockedAtIso: nowIso,
          },
        });
      unlockedBookIds.push(bookId);
    }

    await tx.insert(notifications).values({
      notificationId: generateShortId('NOT'),
      userId: params.userId,
      title: 'Livres débloqués',
      message: `Votre code a été validé. Vos livres de la commande ${order.orderId} sont désormais accessibles dans Mes livres.`,
      isRead: false,
      createdAtIso: nowIso,
    });

    return { http: 200 as const, unlockedBookIds, orderId: order.orderId };
  });
}

export async function chooseSurplusAtomic(
  userId: string,
  surplusId: string,
  choice: 'use_credit' | 'request_refund'
): Promise<
  | { http: 200; status: string; creditBalanceFc: number; refundId?: string; message: string }
  | { http: 404 | 409; error: string }
> {
  return db.transaction(async (tx) => {
    await lockUserCreditTx(tx, userId);

    const rows = await tx
      .select()
      .from(surplusRecords)
      .where(eq(surplusRecords.surplusId, surplusId))
      .for('update')
      .limit(1);

    const record = rows[0];
    if (!record || record.userId !== userId) {
      return { http: 404 as const, error: 'Surplus introuvable.' };
    }
    if (record.status !== 'available') {
      return { http: 409 as const, error: `Ce surplus a déjà été traité (${record.status}).` };
    }

    const nowIso = new Date().toISOString();
    if (choice === 'use_credit') {
      await tx
        .update(surplusRecords)
        .set({
          choice: 'use_credit',
          status: 'applied_to_credit',
          updatedAtIso: nowIso,
        })
        .where(eq(surplusRecords.surplusId, surplusId));

      const balance = await computeUserCreditBalanceTx(tx, userId);
      return {
        http: 200 as const,
        status: 'applied_to_credit',
        creditBalanceFc: balance,
        message: `Votre surplus de ${record.surplusFc} FC reste disponible dans votre solde crédit pour vos prochains achats.`,
      };
    }

    // Option B: request_refund — atomic balance check + reservation + unique surplus_id constraint
    const availableBalance = await computeUserCreditBalanceTx(tx, userId);
    if (availableBalance < record.remainingFc) {
      return {
        http: 409 as const,
        error:
          'Votre solde crédit disponible est insuffisant pour rembourser intégralement ce surplus (déjà partiellement utilisé).',
      };
    }

    const refundId = generateShortId('REF');
    await tx
      .update(surplusRecords)
      .set({
        choice: 'request_refund',
        status: 'refund_requested',
        updatedAtIso: nowIso,
      })
      .where(eq(surplusRecords.surplusId, surplusId));

    await tx.insert(refundRequests).values({
      refundId,
      userId,
      surplusId: record.surplusId,
      orderId: record.orderId,
      payerPhone: record.payerPhone,
      requestedAmountFc: record.remainingFc,
      transferFeeFc: 0,
      netRefundedFc: record.remainingFc,
      status: 'requested',
      createdAtIso: nowIso,
    });

    await tx.insert(creditLedger).values({
      entryId: generateShortId('LED'),
      userId,
      type: 'refund_reserved',
      amountFc: -record.remainingFc,
      orderId: record.orderId,
      surplusId: record.surplusId,
      refundId,
      idempotencyTag: `refund_reserved::${record.surplusId}`,
      description: `Montant réservé pour demande de remboursement ${refundId} (d’éventuels frais de transfert pourront s’appliquer).`,
      createdAtIso: nowIso,
    });

    const newBalance = await computeUserCreditBalanceTx(tx, userId);
    return {
      http: 200 as const,
      status: 'refund_requested',
      refundId,
      creditBalanceFc: newBalance,
      message: `Demande de remboursement (${refundId}) enregistrée. D’éventuels frais de transfert Mobile Money vous seront communiqués avant l’exécution.`,
    };
  });
}

export async function isBookAuthorizedForUser(userId: string, bookId: string): Promise<boolean> {
  const rows = await db
    .select({ entitlementKey: entitlements.entitlementKey })
    .from(entitlements)
    .innerJoin(orders, eq(entitlements.orderId, orders.orderId))
    .where(
      and(
        eq(entitlements.userId, userId),
        eq(entitlements.bookId, bookId),
        eq(entitlements.status, 'active'),
        eq(orders.userId, userId),
        eq(orders.status, 'paid'),
        eq(orders.otpUsed, true)
      )
    )
    .limit(1);
  return rows.length > 0;
}

export async function completeRefundAtomic(
  refundId: string,
  transferFeeFc: number,
  note?: string
): Promise<
  | { http: 200; refund: RefundRequestRecord }
  | { http: 400 | 404 | 409; error: string }
> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(refundRequests)
      .where(eq(refundRequests.refundId, refundId))
      .for('update')
      .limit(1);

    const ref = rows[0];
    if (!ref) {
      return { http: 404 as const, error: 'Demande de remboursement introuvable.' };
    }
    if (ref.status !== 'requested') {
      return { http: 409 as const, error: `Remboursement déjà traité (${ref.status}).` };
    }
    if (transferFeeFc > ref.requestedAmountFc) {
      return { http: 400 as const, error: 'Les frais ne peuvent pas dépasser le montant demandé.' };
    }

    const nowIso = new Date().toISOString();
    const netRefundedFc = ref.requestedAmountFc - transferFeeFc;

    const [updatedRef] = await tx
      .update(refundRequests)
      .set({
        transferFeeFc,
        netRefundedFc,
        status: 'completed',
        completedAtIso: nowIso,
        note: note ?? null,
      })
      .where(eq(refundRequests.refundId, refundId))
      .returning();

    await tx
      .select()
      .from(surplusRecords)
      .where(eq(surplusRecords.surplusId, ref.surplusId))
      .for('update')
      .limit(1);

    await tx
      .update(surplusRecords)
      .set({
        status: 'refund_completed',
        remainingFc: 0,
        updatedAtIso: nowIso,
      })
      .where(eq(surplusRecords.surplusId, ref.surplusId));

    await tx
      .insert(creditLedger)
      .values({
        entryId: generateShortId('LED'),
        userId: ref.userId,
        type: 'refund_completed',
        amountFc: 0,
        orderId: ref.orderId,
        surplusId: ref.surplusId,
        refundId: ref.refundId,
        idempotencyTag: `refund_completed::${ref.refundId}`,
        description: `Remboursement exécuté : ${netRefundedFc} FC net (frais : ${transferFeeFc} FC)`,
        createdAtIso: nowIso,
      })
      .onConflictDoNothing({ target: creditLedger.idempotencyTag });

    return { http: 200 as const, refund: mapRefundRow(updatedRef) };
  });
}

export async function getManualReviewItems() {
  const rows = await db
    .select()
    .from(manualReviews)
    .orderBy(desc(manualReviews.createdAtIso))
    .limit(200);
  return rows.map(mapManualReviewRow);
}

/**
 * Deletes rows created by an isolated automated test prefix in strict reverse FK order.
 * NEVER touches real user records.
 */
export async function cleanupTestPrefixData(userIds: string[], orderIds: string[], txRefs: string[], dateKeys: string[]) {
  await db.transaction(async (tx) => {
    if (orderIds.length > 0) {
      await tx.delete(refundRequests).where(inArray(refundRequests.orderId, orderIds));
      await tx.delete(surplusRecords).where(inArray(surplusRecords.orderId, orderIds));
      await tx.delete(entitlements).where(inArray(entitlements.orderId, orderIds));
      await tx.delete(mobileMoneyTransactions).where(inArray(mobileMoneyTransactions.orderId, orderIds));
      await tx.delete(manualReviews).where(inArray(manualReviews.orderId, orderIds));
      await tx.delete(anomalies).where(inArray(anomalies.orderId, orderIds));
    }
    if (txRefs.length > 0) {
      await tx.delete(mobileMoneyTransactions).where(inArray(mobileMoneyTransactions.transactionRef, txRefs));
      await tx.delete(manualReviews).where(inArray(manualReviews.transactionRef, txRefs));
    }
    if (userIds.length > 0) {
      await tx.delete(creditLedger).where(inArray(creditLedger.userId, userIds));
      await tx.delete(notifications).where(inArray(notifications.userId, userIds));
      await tx.delete(refundRequests).where(inArray(refundRequests.userId, userIds));
      await tx.delete(surplusRecords).where(inArray(surplusRecords.userId, userIds));
      await tx.delete(entitlements).where(inArray(entitlements.userId, userIds));
      await tx.delete(orders).where(inArray(orders.userId, userIds));
      await tx.delete(users).where(inArray(users.uid, userIds));
    }
    if (dateKeys.length > 0) {
      await tx.delete(dailyReports).where(inArray(dailyReports.dateKey, dateKeys));
    }
  });
}
