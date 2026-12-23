import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  BENEFICIARY_NAME,
  BENEFICIARY_NUMBER,
  PAYMENT_WINDOW_MINUTES,
  findBookByIdFromDb,
  listPublicBooksFromDb,
  seedBooksCatalogIfEmpty,
} from './server/catalog.ts';
import {
  buildDailyReport,
  formatDailyReportSms,
  generateAndSendDailyReport,
  getLubumbashiDateParts,
  runDailyReportCatchUp,
  startDailyReportScheduler,
  stopDailyReportScheduler,
} from './server/dailyReport.ts';
import { clientIpKey, rateLimit } from './server/rateLimit.ts';
import {
  constantTimeEqual,
  dispatchMacroDroidEvent,
  getMacroDroidConfig,
} from './server/macrodroid.ts';
import {
  detectRdcOperator,
  normalizeRdcPhone,
  validateOperatorSelection,
} from './server/operators.ts';
import {
  cancelOrderAtomic,
  chooseSurplusAtomic,
  completeRefundAtomic,
  confirmPaymentAtomic,
  createOrderAtomic,
  decryptOtpForRetry,
  getManualReviewItems,
  getOrderById,
  getUserOverviewData,
  isBookAuthorizedForUser,
  parseStrictNonNegativeIntFc,
  parseStrictPositiveIntFc,
  recordManualReviewAndAnomaly,
  sweepExpiredOrders,
  updateOrderGatewayStatus,
  updateOrderSmsStatus,
  validateOtpEncryptionConfig,
  verifyOtpAtomic,
} from './server/store.ts';
import type { ServerOrder } from './server/types.ts';
import { pool, verifyDatabaseConnection, verifyRequiredTablesExist } from './src/db/index.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// When running from source (tsx), __dirname is the project root.
// When running the compiled bundle (dist-server/server.mjs), __dirname is
// dist-server/, so resolve the project root one level up when needed.
function detectProjectRoot(): string {
  const markers = ['package.json', path.join('private', 'books')];
  const isRoot = (dir: string) => markers.every((m) => fs.existsSync(path.join(dir, m)));
  if (isRoot(__dirname)) return __dirname;
  const parent = path.resolve(__dirname, '..');
  return isRoot(parent) ? parent : __dirname;
}

const PROJECT_ROOT = detectProjectRoot();
const PRIVATE_BOOKS_DIR = path.resolve(PROJECT_ROOT, 'private', 'books');
const PORT = Number(process.env.PORT || 3000);
const MAX_OTP_ATTEMPTS = 5;
const OTP_LOCKOUT_MS = 15 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

interface AuthenticatedUser {
  uid: string;
  email?: string;
  emailVerified?: boolean;
}

export type TokenVerifier = (idToken: string) => Promise<AuthenticatedUser | null>;
export type ClassifiedSmsType =
  | 'credit_received'
  | 'payment_request'
  | 'debit'
  | 'transfer_sent'
  | 'ambiguous';

function isValidSafeId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 10 ? token : null;
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    void fn(req, res, next).catch(next);
  };
}

async function defaultVerifyFirebaseIdToken(idToken: string): Promise<AuthenticatedUser | null> {
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    if (!decoded.uid || !isValidSafeId(decoded.uid)) return null;
    return {
      uid: decoded.uid,
      email: decoded.email,
      emailVerified: Boolean(decoded.email_verified),
    };
  } catch {
    return null;
  }
}

function sanitizeOrderForClient(order: ServerOrder) {
  // STRICTLY omit otpHash, otpSalt, encryptedOtpForRetry, idempotencyKey, userEmail
  const {
    otpHash: _h,
    otpSalt: _s,
    encryptedOtpForRetry: _e,
    idempotencyKey: _i,
    userEmail: _em,
    ...safe
  } = order;
  return {
    ...safe,
    hasOtpGenerated: Boolean(_h),
    locked: safe.status === 'pending_payment',
  };
}

function isAuthorizedAdmin(req: Request, user: AuthenticatedUser | null): boolean {
  const adminSecret = (process.env.ADMIN_API_SECRET || '').trim();
  const providedSecret = String(req.headers['x-admin-secret'] || '');
  if (adminSecret && providedSecret && constantTimeEqual(providedSecret, adminSecret)) {
    return true;
  }
  const allowedEmails = (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (
    user &&
    user.emailVerified &&
    user.email &&
    allowedEmails.includes(user.email.toLowerCase())
  ) {
    return true;
  }
  return false;
}

/**
 * Checks whether the expected integer FC amount appears coherently in the raw SMS text
 * (allowing space/dot/comma thousand separators and optional .00 / ,00 decimals).
 */
function rawSmsContainsAmount(rawSmsText: string, amountFc: number): boolean {
  // Match numeric tokens in the SMS body (e.g. "1 000", "1,000", "1.000", "1000.00", "1000")
  const tokens = rawSmsText.match(/\d[\d\s.,]*/g) || [];
  for (const rawToken of tokens) {
    let cleaned = rawToken.trim().replace(/\s+/g, '');
    // Strip trailing decimal zeros (.00 or ,00)
    cleaned = cleaned.replace(/[.,]00$/, '');
    // Strip remaining thousand separators
    const digitsOnly = cleaned.replace(/[.,]/g, '');
    if (digitsOnly && /^\d+$/.test(digitsOnly)) {
      const value = Number(digitsOnly);
      if (Number.isSafeInteger(value) && value === amountFc) {
        return true;
      }
    }
  }
  return false;
}

export interface InboundSmsValidationResult {
  valid: boolean;
  classifiedType: ClassifiedSmsType;
  smsDirection: string;
  smsSender: string;
  rawSmsText: string;
  receivedAtIso: string;
  reason?: string;
}

/**
 * Strictly classifies and validates an incoming MacroDroid payment webhook SMS.
 * NEVER treats `isPaymentConfirmation: true` alone as sufficient proof.
 * Requires coherent inbound metadata, sender, original SMS text, timestamp, and matching amount.
 * Note: MacroDroid SMS forwarding cannot perform direct operator API verification.
 */
export function classifyAndValidateInboundSms(
  body: Record<string, unknown>,
  normalizedPayerPhone: string,
  amountReceivedFc: number
): InboundSmsValidationResult {
  const direction = typeof body.smsDirection === 'string' ? body.smsDirection.trim().toLowerCase() : '';
  const declaredType = typeof body.messageType === 'string' ? body.messageType.trim().toLowerCase() : '';
  const smsSender = typeof body.smsSender === 'string' ? body.smsSender.trim() : '';
  const rawSmsText =
    typeof body.rawSmsText === 'string'
      ? body.rawSmsText.trim()
      : typeof body.smsText === 'string'
        ? body.smsText.trim()
        : '';
  const receivedAtRaw =
    typeof body.receivedAtIso === 'string'
      ? body.receivedAtIso.trim()
      : typeof body.confirmedAt === 'string'
        ? body.confirmedAt.trim()
        : '';

  const fallbackIso =
    receivedAtRaw && !Number.isNaN(Date.parse(receivedAtRaw))
      ? new Date(receivedAtRaw).toISOString()
      : new Date().toISOString();

  // 1. Validate direction strictly
  if (direction !== 'inbound') {
    const inferred: ClassifiedSmsType =
      direction === 'outbound' ? 'transfer_sent' : 'ambiguous';
    return {
      valid: false,
      classifiedType: inferred,
      smsDirection: direction || 'missing',
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: `Sens réel du SMS non entrant ou absent (smsDirection="${direction || 'absent'}").`,
    };
  }

  // 2. Validate sender (required, not equal to client payerPhone)
  if (!smsSender || smsSender.length < 2 || smsSender.length > 64) {
    return {
      valid: false,
      classifiedType: 'ambiguous',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Expéditeur SMS (smsSender) manquant ou invalide.',
    };
  }
  const normalizedSenderPhone = normalizeRdcPhone(smsSender);
  if (normalizedSenderPhone && normalizedSenderPhone === normalizedPayerPhone) {
    return {
      valid: false,
      classifiedType: 'ambiguous',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Expéditeur SMS identique au numéro du client (risque d’usurpation).',
    };
  }

  // 3. Validate reception timestamp (required, parseable, not far in future)
  if (!receivedAtRaw || Number.isNaN(Date.parse(receivedAtRaw))) {
    return {
      valid: false,
      classifiedType: 'ambiguous',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Date et heure de réception (receivedAtIso) manquantes ou invalides.',
    };
  }
  const receivedAtMs = Date.parse(receivedAtRaw);
  if (receivedAtMs > Date.now() + MAX_FUTURE_SKEW_MS) {
    return {
      valid: false,
      classifiedType: 'ambiguous',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Date de réception incohérente (trop éloignée dans le futur).',
    };
  }

  // 4. Reject explicitly non-credit declared types
  if (declaredType === 'payment_request' || declaredType === 'request') {
    return {
      valid: false,
      classifiedType: 'payment_request',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Demande de paiement détectée — non probante.',
    };
  }
  if (declaredType === 'debit' || declaredType === 'withdrawal') {
    return {
      valid: false,
      classifiedType: 'debit',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'SMS de débit détecté — non probant.',
    };
  }
  if (declaredType === 'transfer_sent' || declaredType === 'outbound' || declaredType === 'send_notification') {
    return {
      valid: false,
      classifiedType: 'transfer_sent',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Transfert envoyé / sortant détecté — non probant.',
    };
  }
  if (body.isPaymentConfirmation === false) {
    return {
      valid: false,
      classifiedType: 'ambiguous',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Confirmation explicitement marquée non probante.',
    };
  }

  // 5. Require original SMS body (NEVER rely solely on isPaymentConfirmation: true)
  if (!rawSmsText || rawSmsText.length < 10 || rawSmsText.length > 1000) {
    return {
      valid: false,
      classifiedType: 'ambiguous',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Contenu original du SMS (rawSmsText) absent ou insuffisant pour vérification.',
    };
  }

  const lower = rawSmsText.toLowerCase();

  // 6. Classify text against request / debit / outbound / failure phrases
  const paymentRequestPhrases = [
    'entrez votre pin',
    'enter your pin',
    'demande de paiement',
    'payment request',
    'confirmez le paiement',
    'confirm payment',
    'veuillez confirmer',
    'autoriser le paiement',
    'composez *',
  ];
  if (paymentRequestPhrases.some((p) => lower.includes(p))) {
    return {
      valid: false,
      classifiedType: 'payment_request',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Le texte du SMS correspond à une demande de paiement.',
    };
  }

  const transferSentPhrases = [
    'vous avez envoye',
    'vous avez envoyé',
    'transfert effectue vers',
    'transfert effectué vers',
    'you have sent',
    'you sent',
    'sent to',
    'envoyé à',
    'envoye a',
  ];
  if (transferSentPhrases.some((p) => lower.includes(p))) {
    return {
      valid: false,
      classifiedType: 'transfer_sent',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Le texte du SMS correspond à un transfert envoyé (sortant).',
    };
  }

  const debitPhrases = [
    'debite',
    'débité',
    'debited',
    'retrait',
    'withdrawn',
    'paiement effectue',
    'paiement effectué',
    'solde insuffisant',
    'insufficient balance',
    'echec',
    'échec',
    'failed',
    'annule',
    'annulé',
    'cancelled',
  ];
  if (debitPhrases.some((p) => lower.includes(p))) {
    return {
      valid: false,
      classifiedType: 'debit',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Le texte du SMS correspond à un débit, un retrait ou un échec de transaction.',
    };
  }

  // 7. Require positive inbound credit-received semantics in the actual SMS text
  const creditReceivedPhrases = [
    'vous avez recu',
    'vous avez reçu',
    'recu',
    'reçu',
    'received',
    'credite',
    'crédité',
    'credited',
    'paiement recu',
    'paiement reçu',
    'vous a envoye',
    'vous a envoyé',
    'has sent you',
    'depot',
    'dépôt',
  ];
  if (!creditReceivedPhrases.some((p) => lower.includes(p))) {
    return {
      valid: false,
      classifiedType: 'ambiguous',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'Le contenu du SMS ne contient aucune confirmation explicite de crédit reçu.',
    };
  }

  // 8. Verify messageType coherence (do not accept missing/unknown messageType just because isPaymentConfirmation=true)
  if (declaredType && declaredType !== 'credit_received' && declaredType !== 'payment_received') {
    return {
      valid: false,
      classifiedType: 'ambiguous',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: `Type de message déclaré incohérent ou ambigu (${declaredType}).`,
    };
  }
  if (!declaredType) {
    return {
      valid: false,
      classifiedType: 'ambiguous',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: 'messageType="credit_received" requis (le champ isPaymentConfirmation seul est refusé).',
    };
  }

  // 9. Coherence check: stated amountReceivedFc must appear in rawSmsText
  if (!rawSmsContainsAmount(rawSmsText, amountReceivedFc)) {
    return {
      valid: false,
      classifiedType: 'ambiguous',
      smsDirection: direction,
      smsSender,
      rawSmsText,
      receivedAtIso: fallbackIso,
      reason: `Incohérence : le montant annoncé (${amountReceivedFc} FC) ne figure pas dans le SMS original.`,
    };
  }

  return {
    valid: true,
    classifiedType: 'credit_received',
    smsDirection: direction,
    smsSender,
    rawSmsText,
    receivedAtIso: fallbackIso,
  };
}

async function sendOrderCreatedToMacroDroid(order: ServerOrder) {
  const result = await dispatchMacroDroidEvent(
    'order_created',
    {
      orderId: order.orderId,
      userId: order.userId,
      customerPhone: order.phoneNumber,
      customerOperator: order.operator,
      operatorConfirmedByUser: order.operatorConfirmedByUser,
      books: order.books,
      quantity: order.quantity,
      subtotalFc: order.subtotalFc,
      creditAppliedFc: order.creditAppliedFc,
      totalAmountFc: order.amountDueFc,
      beneficiaryName: order.beneficiaryName,
      beneficiaryNumber: order.beneficiaryNumber,
      createdAt: order.createdAtIso,
      expiresAt: order.expiresAtIso,
    },
    `order-created-${order.orderId}`
  );

  await updateOrderGatewayStatus(order.orderId, result.status, result.attempts, result.error);
  return result;
}

async function sendOtpSmsToMacroDroid(order: ServerOrder, plainOtp: string) {
  const smsText =
    `Librairie Koeur: Paiement confirme pour la commande ${order.orderId}. ` +
    `Votre code unique de deblocage est ${plainOtp}. Valable une seule fois pour cette commande.`;

  const result = await dispatchMacroDroidEvent(
    'send_unlock_code',
    {
      orderId: order.orderId,
      recipientPhone: order.phoneNumber,
      smsText,
      createdAt: new Date().toISOString(),
    },
    `otp-sms-${order.orderId}`
  );

  const deliveryStatus =
    result.status === 'sent' ? 'sent' : result.status === 'failed' ? 'failed' : 'not_configured';

  await updateOrderSmsStatus(order.orderId, deliveryStatus, result.attempts, result.error);
  return result;
}

export function createApp(options?: { verifyIdToken?: TokenVerifier }) {
  const verifyIdToken = options?.verifyIdToken || defaultVerifyFirebaseIdToken;
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  // Baseline security headers
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  async function requireAuth(req: Request, res: Response): Promise<AuthenticatedUser | null> {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Connexion Google requise.' });
      return null;
    }
    const user = await verifyIdToken(token);
    if (!user) {
      res.status(401).json({ error: 'Session expirée ou invalide. Veuillez vous reconnecter avec Google.' });
      return null;
    }
    return user;
  }

  // 1. Public canonical catalog (never exposes private file paths)
  app.get(
    '/api/catalog',
    rateLimit({
      name: 'catalog',
      max: 600,
      windowMs: 60_000,
      keyOf: (req) => `ip:${clientIpKey(req)}`,
    }),
    asyncHandler(async (_req: Request, res: Response) => {
      const books = await listPublicBooksFromDb();
      res.json({ books });
    })
  );

  // 2. Gateway status (never exposes secrets or DB credentials)
  // 2a. Public minimal health check for external monitors (UptimeRobot,
  // Render health checks...). Reveals NOTHING commercial or internal: no
  // beneficiary, no configuration state, no secret. The request itself
  // wakes a suspended instance (Render Free), and the daily-report
  // catch-up still runs in the background — but a public ping can never
  // force a duplicate send (SQL lease) nor read internal state.
  app.get(
    '/healthz',
    rateLimit({
      name: 'healthz',
      max: 120,
      windowMs: 60_000,
      keyOf: (req) => `ip:${clientIpKey(req)}`,
    }),
    (_req: Request, res: Response) => {
      void runDailyReportCatchUp();
      res.json({ status: 'ok', time: new Date().toISOString() });
    }
  );

  // 2b. Internal gateway diagnostics — administrators only. Previously
  // public, this exposed the beneficiary name/number and the MacroDroid
  // configuration state to any visitor; it now requires the same admin
  // authorization as the other admin routes.
  app.get(
    '/api/gateway/status',
    rateLimit({
      name: 'gateway-status-admin',
      max: 60,
      windowMs: 60_000,
      keyOf: (req) => `ip:${clientIpKey(req)}`,
    }),
    asyncHandler(async (req: Request, res: Response) => {
      let user: AuthenticatedUser | null = null;
      const token = extractBearerToken(req);
      if (token) user = await verifyIdToken(token);
      if (!isAuthorizedAdmin(req, user)) {
        res.status(403).json({ error: 'Accès administrateur requis.' });
        return;
      }
      const cfg = getMacroDroidConfig();
      const lub = getLubumbashiDateParts();
      res.json({
        macroDroidConfigured: cfg.webhookConfigured,
        macroDroidUrlInvalid: cfg.webhookInvalid,
        webhookSecretConfigured: cfg.secretConfigured,
        adminNumbersConfigured: cfg.adminSmsNumbers.length > 0,
        dailyReportHourLubumbashi: '18:00',
        currentDateLubumbashi: lub.dateKey,
        paymentWindowMinutes: PAYMENT_WINDOW_MINUTES,
      });
    })
  );

  // 2c. Payment instructions for signed-in users only (beneficiary name
  // and Mobile Money number). The payment screen needs these values, but
  // they must not be served to anonymous visitors. The same values are
  // also embedded in each authenticated user's own orders.
  app.get(
    '/api/payment-info',
    rateLimit({
      name: 'payment-info',
      max: 120,
      windowMs: 60_000,
      keyOf: (req) => `ip:${clientIpKey(req)}`,
    }),
    asyncHandler(async (req: Request, res: Response) => {
      const user = await requireAuth(req, res);
      if (!user) return;
      res.json({
        beneficiaryName: BENEFICIARY_NAME,
        beneficiaryNumber: BENEFICIARY_NUMBER,
        paymentWindowMinutes: PAYMENT_WINDOW_MINUTES,
      });
    })
  );

  // 3. Operator detection with shared-prefix ambiguity & portability awareness
  app.post(
    '/api/operators/detect',
    rateLimit({
      name: 'operator-detect',
      max: 120,
      windowMs: 60_000,
      keyOf: (req) => `ip:${clientIpKey(req)}`,
    }),
    (req: Request, res: Response) => {
    const rawPhone = String(req.body?.phoneNumber || '');
    const normalized = normalizeRdcPhone(rawPhone);
    if (!normalized) {
      res.status(400).json({ error: 'Le numéro doit comporter exactement 10 chiffres et commencer par 0.' });
      return;
    }
    res.json({ phoneNumber: normalized, ...detectRdcOperator(normalized) });
    }
  );

  // 4. Authoritative authenticated user overview (PostgreSQL-backed)
  app.get(
    '/api/me/overview',
    rateLimit({
      name: 'me-overview',
      max: 300,
      windowMs: 60_000,
      keyOf: (req) => `ip:${clientIpKey(req)}`,
    }),
    asyncHandler(async (req: Request, res: Response) => {
      const user = await requireAuth(req, res);
      if (!user) return;

      await sweepExpiredOrders();
      const overview = await getUserOverviewData(user.uid);
      res.json({
        ...overview,
        orders: overview.orders.map(sanitizeOrderForClient),
      });
    })
  );

  // 5. Atomic, idempotent order creation (PostgreSQL transaction FIRST, MacroDroid SECOND)
  const handleCreateOrder = asyncHandler(async (req: Request, res: Response) => {
    const user = await requireAuth(req, res);
    if (!user) return;

    await sweepExpiredOrders();

    const {
      phoneNumber,
      operator: requestedOperator,
      operatorConfirmedByUser,
      bookIds,
      idempotencyKey: rawIdemKey,
      applyCreditFc: rawApplyCredit,
    } = req.body ?? {};

    const operatorCheck = validateOperatorSelection(
      String(phoneNumber ?? ''),
      requestedOperator,
      operatorConfirmedByUser
    );

    if (!operatorCheck.ok) {
      res.status(400).json({
        error: operatorCheck.error,
        requiresOperatorConfirmation: operatorCheck.requiresOperatorConfirmation,
        alternatives: operatorCheck.alternatives,
      });
      return;
    }

    if (!Array.isArray(bookIds) || bookIds.length === 0 || bookIds.length > 20) {
      res.status(400).json({ error: 'La commande doit contenir entre 1 et 20 livres.' });
      return;
    }

    const uniqueBookIds = Array.from(new Set(bookIds.filter((id): id is string => isValidSafeId(id))));
    // Authoritative price/title resolution from PostgreSQL (bundled fallback).
    const resolvedBooks = await Promise.all(uniqueBookIds.map((id) => findBookByIdFromDb(id)));
    const selectedBooks = resolvedBooks.filter(
      (b): b is NonNullable<typeof b> => Boolean(b)
    );

    if (selectedBooks.length === 0 || selectedBooks.length !== uniqueBookIds.length) {
      res.status(400).json({ error: 'Un ou plusieurs livres sélectionnés sont invalides.' });
      return;
    }

    // Strict financial validation on applyCreditFc
    let requestedCreditFc = 0;
    if (rawApplyCredit !== undefined && rawApplyCredit !== null && rawApplyCredit !== '') {
      const creditCheck = parseStrictNonNegativeIntFc(rawApplyCredit);
      if (!creditCheck.ok) {
        res.status(400).json({ error: creditCheck.error });
        return;
      }
      requestedCreditFc = creditCheck.value;
    }

    const idempotencyKey =
      typeof rawIdemKey === 'string' && isValidSafeId(rawIdemKey)
        ? rawIdemKey
        : crypto
            .createHash('sha256')
            .update(
              `${user.uid}:${phoneNumber}:${operatorCheck.operator}:${uniqueBookIds.sort().join(',')}:${Math.floor(Date.now() / 120_000)}`
            )
            .digest('hex')
            .slice(0, 32);

    // Step 1: Atomic PostgreSQL persistence BEFORE calling MacroDroid
    const createdResult = await createOrderAtomic({
      userId: user.uid,
      userEmail: user.email,
      idempotencyKey,
      phoneNumber: String(phoneNumber),
      operator: operatorCheck.operator,
      operatorConfirmedByUser: operatorCheck.confirmedByUser,
      operatorConfidence: operatorCheck.detection.confidence,
      selectedBooks: selectedBooks.map((b) => ({ id: b.id, title: b.title, priceFc: b.priceFc })),
      requestedCreditFc,
      beneficiaryName: BENEFICIARY_NAME,
      beneficiaryNumber: BENEFICIARY_NUMBER,
      paymentWindowMinutes: PAYMENT_WINDOW_MINUTES,
    });

    // Step 2: Dispatch MacroDroid event ONLY AFTER persistence succeeds
    let orderAfterDispatch = createdResult.order;
    let gatewayMessage = '';

    if (
      orderAfterDispatch.status === 'pending_payment' &&
      (!createdResult.existed || orderAfterDispatch.gatewayStatus === 'pending')
    ) {
      const dispatch = await sendOrderCreatedToMacroDroid(orderAfterDispatch);
      orderAfterDispatch = (await getOrderById(orderAfterDispatch.orderId)) || orderAfterDispatch;
      gatewayMessage =
        dispatch.status === 'sent'
          ? 'Commande enregistrée et transmise à la passerelle MacroDroid.'
          : dispatch.status === 'not_configured'
            ? "Commande enregistrée avec succès. La passerelle HTTP MacroDroid n'est pas encore configurée."
            : `Commande enregistrée avec succès, mais la notification MacroDroid a échoué (${dispatch.error}). Vous pourrez relancer la notification.`;
    } else if (orderAfterDispatch.status === 'paid') {
      gatewayMessage = 'Commande réglée intégralement avec votre crédit client. Vos livres sont débloqués.';
    } else {
      gatewayMessage = 'Commande déjà existante (requête idempotente).';
    }

    res.status(createdResult.existed ? 200 : 201).json({
      order: sanitizeOrderForClient(orderAfterDispatch),
      idempotentReplay: createdResult.existed,
      gatewayStatus: orderAfterDispatch.gatewayStatus,
      totalAmountFc: orderAfterDispatch.amountDueFc,
      subtotalFc: orderAfterDispatch.subtotalFc,
      creditAppliedFc: orderAfterDispatch.creditAppliedFc,
      operator: orderAfterDispatch.operator,
      message: gatewayMessage,
    });
  });

  const orderCreationLimiter = rateLimit({
    name: 'order-create',
    max: 30,
    windowMs: 10 * 60_000,
    keyOf: (req) => `ip:${clientIpKey(req)}`,
  });
  app.post('/api/orders', orderCreationLimiter, handleCreateOrder);
  app.post('/api/macrodroid/order-created', orderCreationLimiter, handleCreateOrder);

  // 6. Retry MacroDroid order notification safely (no duplicate order created)
  app.post(
    '/api/orders/:orderId/retry-notification',
    rateLimit({
      name: 'order-retry-notification',
      max: 20,
      windowMs: 10 * 60_000,
      keyOf: (req) => {
        const uid = (req as Request & { __uid?: string }).__uid;
        return uid ? `uid:${uid}` : `ip:${clientIpKey(req)}`;
      },
    }),
    asyncHandler(async (req: Request, res: Response) => {
      const user = await requireAuth(req, res);
      if (!user) return;
      (req as Request & { __uid?: string }).__uid = user.uid;
      const orderId = req.params.orderId;
      if (!isValidSafeId(orderId)) {
        res.status(400).json({ error: 'Identifiant de commande invalide.' });
        return;
      }

      await sweepExpiredOrders();
      const order = await getOrderById(orderId);
      if (!order || order.userId !== user.uid) {
        res.status(404).json({ error: 'Commande introuvable.' });
        return;
      }
      if (order.status !== 'pending_payment') {
        res.status(409).json({
          error: `Notification impossible pour une commande au statut "${order.status}".`,
        });
        return;
      }

      const dispatch = await sendOrderCreatedToMacroDroid(order);
      const updated = await getOrderById(orderId);
      res.json({
        gatewayStatus: dispatch.status,
        error: dispatch.error,
        order: updated ? sanitizeOrderForClient(updated) : undefined,
      });
    })
  );

  // 7. Cancel an active pending order atomically (restores credit at most once via idempotency_tag)
  app.post(
    '/api/orders/:orderId/cancel',
    asyncHandler(async (req: Request, res: Response) => {
      const user = await requireAuth(req, res);
      if (!user) return;
      const orderId = req.params.orderId;
      if (!isValidSafeId(orderId)) {
        res.status(400).json({ error: 'Identifiant de commande invalide.' });
        return;
      }

      const outcome = await cancelOrderAtomic(user.uid, orderId);
      if (outcome.code !== 200) {
        res.status(outcome.code).json({ error: outcome.error });
        return;
      }
      res.json({ order: sanitizeOrderForClient(outcome.order) });
    })
  );

  // 8. HARDENED MacroDroid inbound SMS payment confirmation handler (PostgreSQL atomic + manual review + hashed OTP)
  app.post(
    '/api/macrodroid/payment-confirmed',
    rateLimit({
      name: 'macrodroid-webhook',
      max: 300,
      windowMs: 60_000,
      keyOf: (req) => `ip:${clientIpKey(req)}`,
    }),
    asyncHandler(async (req: Request, res: Response) => {
      const configuredSecret = (process.env.MACRODROID_SECRET || '').trim();
      if (!configuredSecret) {
        res.status(503).json({
          error: 'Passerelle de confirmation non configurée (MACRODROID_SECRET absent).',
        });
        return;
      }

      const providedSecret = String(req.headers['x-macrodroid-secret'] || '');
      if (!providedSecret || !constantTimeEqual(providedSecret, configuredSecret)) {
        res.status(401).json({ error: 'Signature webhook invalide.' });
        return;
      }

      await sweepExpiredOrders();

      const body = (req.body ?? {}) as Record<string, unknown>;
      const normalizedPhone = normalizeRdcPhone(body.payerPhone ?? body.customerPhone);
      const amountCheck = parseStrictPositiveIntFc(body.amountReceivedFc);
      const txRefRaw =
        typeof body.transactionRef === 'string' ? body.transactionRef.trim().toUpperCase() : '';
      const requestedOrderId =
        typeof body.orderId === 'string' && isValidSafeId(body.orderId) ? body.orderId : undefined;
      const fallbackReceivedIso =
        typeof body.receivedAtIso === 'string' && !Number.isNaN(Date.parse(body.receivedAtIso))
          ? new Date(body.receivedAtIso).toISOString()
          : new Date().toISOString();

      // Strict structural validation on phone, strict positive integer amount, and txRef
      if (!normalizedPhone || !amountCheck.ok || !txRefRaw || txRefRaw.length > 100) {
        const reason = !amountCheck.ok
          ? `Montant invalide : ${amountCheck.error}`
          : 'Données SMS incomplètes ou invalides (numéro payeur ou référence manquants).';

        const reviewId = await recordManualReviewAndAnomaly({
          orderId: requestedOrderId,
          transactionRef: txRefRaw || undefined,
          smsDirection: typeof body.smsDirection === 'string' ? body.smsDirection : undefined,
          smsSender: typeof body.smsSender === 'string' ? body.smsSender : undefined,
          rawSmsText:
            typeof body.rawSmsText === 'string'
              ? body.rawSmsText
              : typeof body.smsText === 'string'
                ? body.smsText
                : undefined,
          messageType: typeof body.messageType === 'string' ? body.messageType : undefined,
          payerPhone: normalizedPhone || 'inconnu',
          amountReceivedFc: amountCheck.ok ? amountCheck.value : undefined,
          reason,
          receivedAtIso: fallbackReceivedIso,
          anomalyMessage: `SMS confirmation invalide (réf: ${txRefRaw || 'absente'}) : ${reason}`,
        });
        res.status(400).json({ status: 'manual_review', reviewId, error: reason });
        return;
      }

      const amountReceivedFc = amountCheck.value;

      // Strict SMS semantic & coherence classification (never trusts isPaymentConfirmation alone)
      const smsCheck = classifyAndValidateInboundSms(body, normalizedPhone, amountReceivedFc);
      if (!smsCheck.valid) {
        const reviewId = await recordManualReviewAndAnomaly({
          orderId: requestedOrderId,
          transactionRef: txRefRaw,
          smsDirection: smsCheck.smsDirection,
          smsSender: smsCheck.smsSender,
          rawSmsText: smsCheck.rawSmsText,
          messageType: smsCheck.classifiedType,
          payerPhone: normalizedPhone,
          amountReceivedFc,
          reason: smsCheck.reason || 'SMS non probant.',
          receivedAtIso: smsCheck.receivedAtIso,
          anomalyMessage: `SMS rejeté / vérif. manuelle (${txRefRaw}, type=${smsCheck.classifiedType}) : ${smsCheck.reason}`,
        });
        res.status(202).json({
          status: 'manual_review',
          classifiedType: smsCheck.classifiedType,
          reviewId,
          reason: smsCheck.reason,
          message:
            'Le SMS ne constitue pas une preuve de paiement entrante cohérente. Placé en vérification manuelle sans génération de code.',
        });
        return;
      }

      // Atomic PostgreSQL verification, idempotency lock, surplus credit creation, and hashed OTP
      const result = await confirmPaymentAtomic({
        txRef: txRefRaw,
        requestedOrderId,
        payerPhone: normalizedPhone,
        amountReceivedFc,
        smsDirection: smsCheck.smsDirection,
        smsSender: smsCheck.smsSender,
        rawSmsText: smsCheck.rawSmsText,
        messageType: smsCheck.classifiedType,
        receivedAtIso: smsCheck.receivedAtIso,
      });

      if (result.kind === 'duplicate') {
        res.status(200).json({
          duplicate: true,
          status: result.existingOutcome,
          orderId: result.orderId,
          message: 'Transaction déjà traitée (idempotente).',
        });
        return;
      }

      if (result.kind === 'manual_review') {
        res.status(202).json({
          status: 'manual_review',
          reviewId: result.reviewId,
          reason: result.reason,
          message: 'Transaction placée en vérification manuelle. Aucun code n’a été généré.',
        });
        return;
      }

      // Dispatch OTP SMS via MacroDroid (never returned in HTTP response!)
      const smsDispatch = await sendOtpSmsToMacroDroid(result.order, result.plainOtp);

      res.status(200).json({
        status: result.surplusFc > 0 ? 'confirmed_with_surplus' : 'confirmed',
        orderId: result.order.orderId,
        surplusFc: result.surplusFc,
        surplusId: result.surplusId,
        smsDeliveryStatus:
          smsDispatch.status === 'sent'
            ? 'sent'
            : smsDispatch.status === 'failed'
              ? 'failed'
              : 'not_configured',
        message:
          'Paiement confirmé via SMS entrant vérifié (sans API opérateur directe). Code à 6 chiffres généré de manière sécurisée.',
      });
    })
  );

  // 9. FULL 6-digit OTP verification endpoint (PostgreSQL FOR UPDATE + scrypt + timingSafeEqual + lockout + single-use)
  app.post(
    '/api/orders/:orderId/verify-code',
    rateLimit({
      name: 'otp-verify',
      max: 30,
      windowMs: 10 * 60_000,
      keyOf: (req) => `ip:${clientIpKey(req)}`,
    }),
    asyncHandler(async (req: Request, res: Response) => {
      const user = await requireAuth(req, res);
      if (!user) return;

      const orderId = req.params.orderId;
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      if (!isValidSafeId(orderId) || !/^[0-9]{6}$/.test(code)) {
        res.status(400).json({
          error: 'Veuillez saisir un code valide composé exactement de 6 chiffres.',
        });
        return;
      }

      const outcome = await verifyOtpAtomic({
        userId: user.uid,
        orderId,
        code,
        maxAttempts: MAX_OTP_ATTEMPTS,
        lockoutMs: OTP_LOCKOUT_MS,
      });

      if (outcome.http !== 200) {
        res.status(outcome.http).json({ error: outcome.error });
        return;
      }

      res.json({
        unlockedBookIds: outcome.unlockedBookIds,
        orderId: outcome.orderId,
        message:
          'Code validé avec succès ! Vos livres sont maintenant disponibles dans Mes livres.',
      });
    })
  );

  // 10. Surplus choice: Option A (use_credit) / Option B (request_refund)
  app.post(
    '/api/surplus/:surplusId/choose',
    asyncHandler(async (req: Request, res: Response) => {
      const user = await requireAuth(req, res);
      if (!user) return;

      const surplusId = req.params.surplusId;
      const choice = req.body?.choice;
      if (!isValidSafeId(surplusId) || (choice !== 'use_credit' && choice !== 'request_refund')) {
        res.status(400).json({ error: 'Choix invalide (use_credit ou request_refund requis).' });
        return;
      }

      const result = await chooseSurplusAtomic(user.uid, surplusId, choice);
      if (result.http !== 200) {
        res.status(result.http).json({ error: result.error });
        return;
      }
      res.json(result);
    })
  );

  // 11. Protected PDF streaming endpoint (PostgreSQL entitlement JOIN verified paid order)
  app.get(
    '/api/books/:bookId/pdf',
    asyncHandler(async (req: Request, res: Response) => {
      const bookId = req.params.bookId;
      if (!isValidSafeId(bookId)) {
        res.status(400).json({ error: 'Identifiant de livre invalide.' });
        return;
      }

      const book = await findBookByIdFromDb(bookId);
      if (!book) {
        res.status(404).json({ error: 'Livre introuvable.' });
        return;
      }

      const user = await requireAuth(req, res);
      if (!user) return;

      const authorized = await isBookAuthorizedForUser(user.uid, book.id);
      if (!authorized) {
        res.status(403).json({
          error:
            'Accès refusé : l’accès au PDF nécessite une commande payée et un code à 6 chiffres validé sur ce compte.',
        });
        return;
      }

      const resolvedPath = path.resolve(PRIVATE_BOOKS_DIR, book.privateFileName);
      if (!resolvedPath.startsWith(PRIVATE_BOOKS_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
        res.status(404).json({ error: 'Fichier numérique indisponible sur le serveur.' });
        return;
      }

      const download = req.query.download === '1';
      const safeFilename = `${book.id}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Disposition',
        `${download ? 'attachment' : 'inline'}; filename="${safeFilename}"`
      );

      const stream = fs.createReadStream(resolvedPath);
      stream.on('error', () => {
        if (!res.headersSent) {
          res.status(500).json({ error: 'Erreur lors de la lecture du document PDF.' });
        }
      });
      stream.pipe(res);
    })
  );

  // 12. Admin routes
  async function requireAdmin(req: Request, res: Response): Promise<boolean> {
    let user: AuthenticatedUser | null = null;
    const token = extractBearerToken(req);
    if (token) {
      user = await verifyIdToken(token);
    }
    if (!isAuthorizedAdmin(req, user)) {
      res.status(403).json({ error: 'Accès administrateur requis.' });
      return false;
    }
    return true;
  }

  app.get(
    '/api/admin/daily-report',
    asyncHandler(async (req: Request, res: Response) => {
      if (!(await requireAdmin(req, res))) return;
      await sweepExpiredOrders();
      const dateKey =
        typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
          ? req.query.date
          : undefined;
      const report = await buildDailyReport(dateKey);
      res.json({ report, smsText: formatDailyReportSms(report) });
    })
  );

  app.post(
    '/api/admin/daily-report/send',
    asyncHandler(async (req: Request, res: Response) => {
      if (!(await requireAdmin(req, res))) return;
      const dateKey =
        typeof req.body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date)
          ? req.body.date
          : undefined;
      const force = Boolean(req.body?.force);
      const report = await generateAndSendDailyReport(dateKey, force);
      res.json({ report, smsText: formatDailyReportSms(report) });
    })
  );

  app.get(
    '/api/admin/manual-review',
    asyncHandler(async (req: Request, res: Response) => {
      if (!(await requireAdmin(req, res))) return;
      const items = await getManualReviewItems();
      res.json({ items });
    })
  );

  app.post(
    '/api/admin/orders/:orderId/retry-otp-sms',
    asyncHandler(async (req: Request, res: Response) => {
      if (!(await requireAdmin(req, res))) return;
      const orderId = req.params.orderId;
      if (!isValidSafeId(orderId)) {
        res.status(400).json({ error: 'Identifiant de commande invalide.' });
        return;
      }
      const order = await getOrderById(orderId);
      if (!order || order.status !== 'paid') {
        res.status(404).json({ error: 'Commande payée introuvable.' });
        return;
      }
      if (order.otpUsed) {
        res.status(409).json({ error: 'Le code de cette commande a déjà été utilisé.' });
        return;
      }
      if (!order.encryptedOtpForRetry) {
        res.status(409).json({ error: 'Aucun SMS en attente de réémission pour cette commande.' });
        return;
      }
      const plainOtp = decryptOtpForRetry(order.encryptedOtpForRetry);
      if (!plainOtp) {
        res.status(500).json({
          error: 'Impossible de déchiffrer le code en attente (clé de chiffrement modifiée).',
        });
        return;
      }
      const dispatch = await sendOtpSmsToMacroDroid(order, plainOtp);
      res.json({ smsDeliveryStatus: dispatch.status, error: dispatch.error });
    })
  );

  app.post(
    '/api/admin/refunds/:refundId/complete',
    asyncHandler(async (req: Request, res: Response) => {
      if (!(await requireAdmin(req, res))) return;
      const refundId = req.params.refundId;
      if (!isValidSafeId(refundId)) {
        res.status(400).json({ error: 'Identifiant de remboursement invalide.' });
        return;
      }

      // Strict integer validation on transferFeeFc
      let transferFeeFc = 0;
      if (
        req.body?.transferFeeFc !== undefined &&
        req.body?.transferFeeFc !== null &&
        req.body?.transferFeeFc !== ''
      ) {
        const feeCheck = parseStrictNonNegativeIntFc(req.body.transferFeeFc);
        if (!feeCheck.ok) {
          res.status(400).json({ error: feeCheck.error });
          return;
        }
        transferFeeFc = feeCheck.value;
      }

      const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 240) : undefined;
      const result = await completeRefundAtomic(refundId, transferFeeFc, note);
      if (result.http !== 200) {
        res.status(result.http).json({ error: result.error });
        return;
      }
      res.json({ refund: result.refund });
    })
  );

  // Safe JSON error handler (never leaks SQL statements, table names, or credentials)
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled server error:', err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Erreur interne du serveur.' });
    }
  });

  return app;
}

async function startServer() {
  // 1. Refuse startup outside explicit development/test if OTP_ENCRYPTION_KEY is absent or invalid
  const otpConfig = validateOtpEncryptionConfig(process.env);
  if (otpConfig.mode === 'ephemeral_dev') {
    console.warn(
      '[security] NODE_ENV=' +
        (process.env.NODE_ENV || 'development') +
        ' : clé OTP temporaire en mémoire (OTP_ENCRYPTION_KEY non définie). Obligatoire en production.'
    );
  }

  // 2. Explicitly verify PostgreSQL connectivity and required schema tables before accepting requests
  await verifyDatabaseConnection();
  await verifyRequiredTablesExist();

  // 2b. Seed the books catalog from the bundled constants if the table is empty
  // (idempotent, never overwrites existing PostgreSQL rows).
  const seededBooks = await seedBooksCatalogIfEmpty();
  if (seededBooks > 0) {
    console.log(`[catalog] ${seededBooks} livre(s) semé(s) dans la table books depuis le catalogue intégré.`);
  }

  const app = createApp();
  startDailyReportScheduler();

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(PROJECT_ROOT, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'Route API introuvable.' });
        return;
      }
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Librairie Kœur server listening on http://localhost:${PORT}`);
  });

  // Graceful shutdown: stop accepting requests, then close the PostgreSQL pool
  // so no connection leaks on redeploy/restart (Neon pooler friendly).
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] Signal ${signal} reçu, arrêt propre en cours...`);
    stopDailyReportScheduler();
    server.close(async () => {
      try {
        await pool.end();
      } catch (err) {
        console.error('[shutdown] Erreur lors de la fermeture du pool PostgreSQL :', err);
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
