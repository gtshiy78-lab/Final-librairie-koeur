import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  BENEFICIARY_NAME,
  BENEFICIARY_NUMBER,
  PAYMENT_WINDOW_MINUTES,
  PUBLIC_BOOKS,
  findCanonicalBook,
} from './server/catalog';
import {
  buildDailyReport,
  formatDailyReportSms,
  generateAndSendDailyReport,
  getLubumbashiDateParts,
  startDailyReportScheduler,
} from './server/dailyReport';
import {
  constantTimeEqual,
  dispatchMacroDroidEvent,
  getMacroDroidConfig,
} from './server/macrodroid';
import {
  detectRdcOperator,
  isValidOperatorId,
  isValidRdcPhone,
  maskPhoneForLog,
  normalizeRdcPhone,
} from './server/operators';
import {
  decryptOtpForRetry,
  encryptOtpForRetry,
  generateSixDigitOtp,
  hashOtpCode,
  serverStore,
  verifyOtpHash,
} from './server/store';
import type { MobileMoneyOperatorId, ServerOrder } from './server/types';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PRIVATE_BOOKS_DIR = path.resolve(__dirname, 'private', 'books');
const PORT = Number(process.env.PORT || 3000);
const MAX_OTP_ATTEMPTS = 5;
const OTP_LOCKOUT_MS = 15 * 60 * 1000;

interface FirebaseAppletConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
}

const firebaseConfigPath = path.resolve(__dirname, 'firebase-applet-config.json');
const firebaseConfig: FirebaseAppletConfig = JSON.parse(
  fs.readFileSync(firebaseConfigPath, 'utf-8')
);

interface AuthenticatedUser {
  uid: string;
  email?: string;
  emailVerified?: boolean;
}

export type TokenVerifier = (idToken: string) => Promise<AuthenticatedUser | null>;

function isValidSafeId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 10 ? token : null;
}

async function defaultVerifyFirebaseIdToken(idToken: string): Promise<AuthenticatedUser | null> {
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      users?: { localId?: string; email?: string; emailVerified?: boolean }[];
    };
    const user = data.users?.[0];
    if (!user?.localId || !isValidSafeId(user.localId)) return null;
    return {
      uid: user.localId,
      email: user.email,
      emailVerified: Boolean(user.emailVerified),
    };
  } catch {
    return null;
  }
}

function sanitizeOrderForClient(order: ServerOrder) {
  // STRICTLY omit otpHash, otpSalt, encryptedOtpForRetry, internal keys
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

function generateOrderId(): string {
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `LK-${stamp}${rand}`;
}

function generateShortId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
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

function isInboundPaymentSms(body: Record<string, unknown>): { valid: boolean; reason?: string } {
  const direction = String(body.smsDirection || '').toLowerCase();
  const messageType = String(body.messageType || '').toLowerCase();
  const isPaymentConfirmation = body.isPaymentConfirmation;

  if (direction && direction !== 'inbound') {
    return { valid: false, reason: `SMS non entrant refusé (direction: ${direction}).` };
  }
  if (
    messageType === 'payment_request' ||
    messageType === 'outbound' ||
    messageType === 'send_notification' ||
    messageType === 'debit'
  ) {
    return {
      valid: false,
      reason: `Type de message non probant refusé (${messageType}).`,
    };
  }
  if (isPaymentConfirmation === false) {
    return { valid: false, reason: 'Confirmation explicitement marquée non probante.' };
  }

  // Require explicit inbound credit confirmation semantics
  const explicitlyInboundCredit =
    direction === 'inbound' &&
    (messageType === 'credit_received' || messageType === 'payment_received' || isPaymentConfirmation === true);

  if (!explicitlyInboundCredit) {
    return {
      valid: false,
      reason: 'Classification SMS insuffisante ou ambiguë (smsDirection="inbound" et messageType="credit_received" requis).',
    };
  }

  // Secondary check on raw SMS text to block payment requests if passed
  const smsText = typeof body.smsText === 'string' ? body.smsText.toLowerCase() : '';
  if (smsText) {
    const suspiciousOutboundPhrases = [
      'entrez votre pin',
      'enter your pin',
      'demande de paiement',
      'payment request',
      'confirmez le paiement',
      'vous avez envoye',
      'vous avez envoyé',
    ];
    if (suspiciousOutboundPhrases.some((phrase) => smsText.includes(phrase))) {
      return {
        valid: false,
        reason: 'Le contenu du SMS ressemble à une demande de paiement ou un SMS sortant.',
      };
    }
  }

  return { valid: true };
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

  await serverStore.mutate((store) => {
    const current = store.orders[order.orderId];
    if (!current) return;
    current.gatewayStatus = result.status;
    current.gatewayAttempts += result.attempts;
    current.gatewayLastAttemptAtIso = new Date().toISOString();
    current.gatewayLastError = result.error;
    current.updatedAtIso = new Date().toISOString();
  });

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

  await serverStore.mutate((store) => {
    const current = store.orders[order.orderId];
    if (!current) return;
    current.smsDeliveryStatus =
      result.status === 'sent' ? 'sent' : result.status === 'failed' ? 'failed' : 'not_configured';
    current.smsAttempts += result.attempts;
    current.smsLastAttemptAtIso = new Date().toISOString();
    current.smsLastError = result.error;
    if (result.status === 'sent') {
      // Wipe encrypted retry copy immediately once MacroDroid confirms delivery
      delete current.encryptedOtpForRetry;
    }
    current.updatedAtIso = new Date().toISOString();
  });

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
  app.get('/api/catalog', (_req: Request, res: Response) => {
    res.json({ books: PUBLIC_BOOKS });
  });

  // 2. Gateway status (never exposes secrets)
  app.get('/api/gateway/status', (_req: Request, res: Response) => {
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
      beneficiaryName: BENEFICIARY_NAME,
      beneficiaryNumber: BENEFICIARY_NUMBER,
    });
  });

  // 3. Operator detection with shared-prefix ambiguity & portability awareness
  app.post('/api/operators/detect', (req: Request, res: Response) => {
    const rawPhone = String(req.body?.phoneNumber || '');
    const normalized = normalizeRdcPhone(rawPhone);
    if (!normalized) {
      res.status(400).json({ error: 'Le numéro doit comporter exactement 10 chiffres et commencer par 0.' });
      return;
    }
    res.json({ phoneNumber: normalized, ...detectRdcOperator(normalized) });
  });

  // 4. Authoritative authenticated user overview (orders, entitlements, credits, surplus, refunds, notifications)
  app.get('/api/me/overview', async (req: Request, res: Response) => {
    const user = await requireAuth(req, res);
    if (!user) return;

    await serverStore.sweepExpiredOrders();

    const overview = await serverStore.read((store) => {
      const orders = Object.values(store.orders)
        .filter((o) => o.userId === user.uid)
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .slice(0, 50)
        .map(sanitizeOrderForClient);

      const entitlements = Object.values(store.entitlements).filter(
        (e) => e.userId === user.uid && e.status === 'active'
      );

      const surplusRecords = Object.values(store.surplusRecords)
        .filter((s) => s.userId === user.uid)
        .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));

      const refundRequests = Object.values(store.refundRequests)
        .filter((r) => r.userId === user.uid)
        .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));

      const creditLedger = store.creditLedger
        .filter((e) => e.userId === user.uid)
        .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
        .slice(0, 50);

      const creditBalanceFc = Math.max(
        0,
        store.creditLedger
          .filter((e) => e.userId === user.uid)
          .reduce((sum, e) => sum + e.amountFc, 0)
      );

      const notifications = store.notifications
        .filter((n) => n.userId === user.uid)
        .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
        .slice(0, 30);

      return {
        creditBalanceFc,
        orders,
        entitlements,
        surplusRecords,
        refundRequests,
        creditLedger,
        notifications,
      };
    });

    res.json(overview);
  });

  // 5. Atomic, idempotent order creation (persists FIRST, dispatches MacroDroid SECOND)
  async function handleCreateOrder(req: Request, res: Response) {
    const user = await requireAuth(req, res);
    if (!user) return;

    await serverStore.sweepExpiredOrders();

    const {
      phoneNumber,
      operator: requestedOperator,
      operatorConfirmedByUser,
      bookIds,
      idempotencyKey: rawIdemKey,
      applyCreditFc: rawApplyCredit,
    } = req.body ?? {};

    if (!isValidRdcPhone(phoneNumber)) {
      res.status(400).json({ error: 'Numéro Mobile Money invalide (10 chiffres commençant par 0 requis).' });
      return;
    }

    const detection = detectRdcOperator(phoneNumber);
    let finalOperator: MobileMoneyOperatorId | null = null;
    const confirmedByUser = Boolean(operatorConfirmedByUser);

    if (isValidOperatorId(requestedOperator)) {
      finalOperator = requestedOperator;
    } else if (detection.detectedOperator && !detection.requiresConfirmation) {
      finalOperator = detection.detectedOperator;
    }

    if (!finalOperator) {
      res.status(400).json({
        error: detection.note || 'Veuillez confirmer manuellement votre opérateur Mobile Money.',
        requiresOperatorConfirmation: true,
        alternatives: detection.alternatives,
      });
      return;
    }

    if (detection.requiresConfirmation && !confirmedByUser) {
      res.status(400).json({
        error:
          detection.note ||
          'Ce préfixe nécessite une confirmation manuelle de l’opérateur avant validation.',
        requiresOperatorConfirmation: true,
        alternatives: detection.alternatives,
      });
      return;
    }

    if (!Array.isArray(bookIds) || bookIds.length === 0 || bookIds.length > 20) {
      res.status(400).json({ error: 'La commande doit contenir entre 1 et 20 livres.' });
      return;
    }

    const uniqueBookIds = Array.from(new Set(bookIds.filter((id): id is string => isValidSafeId(id))));
    const selectedBooks = uniqueBookIds
      .map((id) => findCanonicalBook(id))
      .filter((b): b is NonNullable<typeof b> => Boolean(b));

    if (selectedBooks.length === 0 || selectedBooks.length !== uniqueBookIds.length) {
      res.status(400).json({ error: 'Un ou plusieurs livres sélectionnés sont invalides.' });
      return;
    }

    const idempotencyKey =
      typeof rawIdemKey === 'string' && isValidSafeId(rawIdemKey)
        ? rawIdemKey
        : crypto
            .createHash('sha256')
            .update(`${user.uid}:${phoneNumber}:${finalOperator}:${uniqueBookIds.sort().join(',')}:${Math.floor(Date.now() / 120_000)}`)
            .digest('hex')
            .slice(0, 32);

    const requestedCredit =
      typeof rawApplyCredit === 'number' && Number.isFinite(rawApplyCredit) && rawApplyCredit > 0
        ? Math.floor(rawApplyCredit)
        : 0;

    // Step 1: Atomic idempotent persistence BEFORE calling MacroDroid
    const createdResult = await serverStore.mutate((store) => {
      const idemSlot = `${user.uid}::${idempotencyKey}`;
      const existingOrderId = store.idempotencyIndex[idemSlot];
      if (existingOrderId && store.orders[existingOrderId]) {
        return {
          existed: true,
          order: store.orders[existingOrderId],
        };
      }

      // Compute canonical price strictly on server
      const subtotalFc = selectedBooks.reduce((sum, b) => sum + b.priceFc, 0);
      const currentCredit = serverStore.recomputeCreditBalance(store, user.uid);
      const creditAppliedFc = Math.min(requestedCredit, currentCredit, subtotalFc);
      const amountDueFc = subtotalFc - creditAppliedFc;

      const nowMs = Date.now();
      const expiresAtMs = nowMs + PAYMENT_WINDOW_MINUTES * 60 * 1000;
      const nowIso = new Date(nowMs).toISOString();
      const orderId = generateOrderId();

      const paidFullyByCredit = amountDueFc === 0 && creditAppliedFc > 0;

      const newOrder: ServerOrder = {
        orderId,
        idempotencyKey,
        userId: user.uid,
        userEmail: user.email,
        phoneNumber,
        operator: finalOperator!,
        operatorConfirmedByUser: confirmedByUser || finalOperator !== detection.detectedOperator,
        operatorConfidence: detection.confidence,
        books: selectedBooks.map((b) => ({ id: b.id, title: b.title, priceFc: b.priceFc })),
        bookIds: selectedBooks.map((b) => b.id),
        quantity: selectedBooks.length,
        subtotalFc,
        creditAppliedFc,
        amountDueFc,
        totalAmountFc: amountDueFc,
        beneficiaryName: BENEFICIARY_NAME,
        beneficiaryNumber: BENEFICIARY_NUMBER,
        status: paidFullyByCredit ? 'paid' : 'pending_payment',
        gatewayStatus: paidFullyByCredit ? 'sent' : 'pending',
        gatewayAttempts: 0,
        createdAtIso: nowIso,
        createdAtMs: nowMs,
        expiresAtIso: new Date(expiresAtMs).toISOString(),
        expiresAtMs,
        updatedAtIso: nowIso,
        amountReceivedFc: paidFullyByCredit ? 0 : undefined,
        confirmedAtIso: paidFullyByCredit ? nowIso : undefined,
        otpAttempts: 0,
        otpUsed: paidFullyByCredit,
        otpVerifiedAtIso: paidFullyByCredit ? nowIso : undefined,
        smsDeliveryStatus: paidFullyByCredit ? 'not_generated' : 'not_generated',
        smsAttempts: 0,
      };

      if (creditAppliedFc > 0) {
        store.creditLedger.push({
          entryId: generateShortId('LED'),
          userId: user.uid,
          type: 'credit_used',
          amountFc: -creditAppliedFc,
          orderId,
          description: `Crédit client appliqué à la commande ${orderId}`,
          createdAtIso: nowIso,
        });
        serverStore.recomputeCreditBalance(store, user.uid);
      }

      if (paidFullyByCredit) {
        for (const b of selectedBooks) {
          const entKey = `${user.uid}::${b.id}`;
          store.entitlements[entKey] = {
            key: entKey,
            userId: user.uid,
            bookId: b.id,
            orderId,
            status: 'active',
            unlockedAtIso: nowIso,
          };
        }
        store.notifications.push({
          notificationId: generateShortId('NOT'),
          userId: user.uid,
          title: 'Commande réglée par crédit',
          message: `Votre commande ${orderId} a été réglée via votre solde crédit (${creditAppliedFc} FC). Vos livres sont débloqués dans Mes livres.`,
          isRead: false,
          createdAtIso: nowIso,
        });
      }

      store.orders[orderId] = newOrder;
      store.idempotencyIndex[idemSlot] = orderId;
      return { existed: false, order: newOrder };
    });

    // Step 2: Dispatch MacroDroid event ONLY AFTER persistence succeeds (never on duplicate retry if already sent)
    let orderAfterDispatch = createdResult.order;
    let gatewayMessage = '';

    if (orderAfterDispatch.status === 'pending_payment' && (!createdResult.existed || orderAfterDispatch.gatewayStatus === 'pending')) {
      const dispatch = await sendOrderCreatedToMacroDroid(orderAfterDispatch);
      orderAfterDispatch = (await serverStore.read((s) => s.orders[orderAfterDispatch.orderId])) || orderAfterDispatch;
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
  }

  app.post('/api/orders', handleCreateOrder);
  // Backward-compatible route pointing strictly to the safe persist-first order flow
  app.post('/api/macrodroid/order-created', handleCreateOrder);

  // 6. Retry MacroDroid order notification safely (no duplicate order created)
  app.post('/api/orders/:orderId/retry-notification', async (req: Request, res: Response) => {
    const user = await requireAuth(req, res);
    if (!user) return;
    const orderId = req.params.orderId;
    if (!isValidSafeId(orderId)) {
      res.status(400).json({ error: 'Identifiant de commande invalide.' });
      return;
    }

    await serverStore.sweepExpiredOrders();
    const order = await serverStore.read((s) => s.orders[orderId]);
    if (!order || order.userId !== user.uid) {
      res.status(404).json({ error: 'Commande introuvable.' });
      return;
    }
    if (order.status !== 'pending_payment') {
      res.status(409).json({ error: `Notification impossible pour une commande au statut "${order.status}".` });
      return;
    }

    const dispatch = await sendOrderCreatedToMacroDroid(order);
    const updated = await serverStore.read((s) => s.orders[orderId]);
    res.json({
      gatewayStatus: dispatch.status,
      error: dispatch.error,
      order: updated ? sanitizeOrderForClient(updated) : undefined,
    });
  });

  // 7. Cancel an active pending order
  app.post('/api/orders/:orderId/cancel', async (req: Request, res: Response) => {
    const user = await requireAuth(req, res);
    if (!user) return;
    const orderId = req.params.orderId;
    if (!isValidSafeId(orderId)) {
      res.status(400).json({ error: 'Identifiant de commande invalide.' });
      return;
    }

    const outcome = await serverStore.mutate((store) => {
      const order = store.orders[orderId];
      if (!order || order.userId !== user.uid) return { code: 404 as const, error: 'Commande introuvable.' };
      if (order.status !== 'pending_payment') {
        return { code: 409 as const, error: 'Seule une commande en attente peut être annulée.' };
      }
      const nowIso = new Date().toISOString();
      order.status = 'cancelled';
      order.updatedAtIso = nowIso;

      // Restore any reserved credit applied to this cancelled order
      if (order.creditAppliedFc > 0) {
        store.creditLedger.push({
          entryId: generateShortId('LED'),
          userId: user.uid,
          type: 'refund_rejected_restored',
          amountFc: order.creditAppliedFc,
          orderId: order.orderId,
          description: `Crédit restauré suite à l’annulation de ${order.orderId}`,
          createdAtIso: nowIso,
        });
        serverStore.recomputeCreditBalance(store, user.uid);
      }

      return { code: 200 as const, order };
    });

    if (outcome.code !== 200) {
      res.status(outcome.code).json({ error: outcome.error });
      return;
    }
    res.json({ order: sanitizeOrderForClient(outcome.order) });
  });

  // 8. FULL MacroDroid inbound SMS payment confirmation handler (idempotent + manual review + hashed OTP)
  app.post('/api/macrodroid/payment-confirmed', async (req: Request, res: Response) => {
    const configuredSecret = (process.env.MACRODROID_SECRET || '').trim();
    if (!configuredSecret) {
      res.status(503).json({
        error: "Passerelle de confirmation non configurée (MACRODROID_SECRET absent).",
      });
      return;
    }

    const providedSecret = String(req.headers['x-macrodroid-secret'] || '');
    if (!providedSecret || !constantTimeEqual(providedSecret, configuredSecret)) {
      res.status(401).json({ error: 'Signature webhook invalide.' });
      return;
    }

    await serverStore.sweepExpiredOrders();

    const body = (req.body ?? {}) as Record<string, unknown>;
    const normalizedPhone = normalizeRdcPhone(body.payerPhone ?? body.customerPhone);
    const amountRaw = Number(body.amountReceivedFc);
    const txRefRaw = typeof body.transactionRef === 'string' ? body.transactionRef.trim().toUpperCase() : '';
    const requestedOrderId = typeof body.orderId === 'string' && isValidSafeId(body.orderId) ? body.orderId : undefined;
    const receivedAtIso =
      typeof body.receivedAtIso === 'string' && !Number.isNaN(Date.parse(body.receivedAtIso))
        ? new Date(body.receivedAtIso).toISOString()
        : typeof body.confirmedAt === 'string' && !Number.isNaN(Date.parse(body.confirmedAt))
          ? new Date(body.confirmedAt).toISOString()
          : new Date().toISOString();

    // Basic payload validation
    if (!normalizedPhone || !Number.isFinite(amountRaw) || amountRaw <= 0 || !txRefRaw || txRefRaw.length > 100) {
      const reviewId = await serverStore.mutate((store) => {
        const id = generateShortId('REV');
        const nowIso = new Date().toISOString();
        store.manualReviews[id] = {
          id,
          orderId: requestedOrderId,
          transactionRef: txRefRaw || undefined,
          payerPhone: normalizedPhone || 'inconnu',
          amountReceivedFc: Number.isFinite(amountRaw) ? Math.round(amountRaw) : undefined,
          reason: 'Données SMS incomplètes ou invalides (numéro, montant ou référence manquants).',
          smsDirection: typeof body.smsDirection === 'string' ? body.smsDirection : undefined,
          messageType: typeof body.messageType === 'string' ? body.messageType : undefined,
          receivedAtIso,
          createdAtIso: nowIso,
          status: 'open',
        };
        store.anomalies.push({
          id: generateShortId('ANM'),
          orderId: requestedOrderId,
          message: `SMS confirmation incomplet (réf: ${txRefRaw || 'absente'})`,
          createdAtIso: nowIso,
        });
        return id;
      });
      res.status(400).json({ status: 'manual_review', reviewId, error: 'Données de confirmation invalides.' });
      return;
    }

    const amountReceivedFc = Math.round(amountRaw);

    // Reject non-inbound / payment request / ambiguous SMS
    const smsCheck = isInboundPaymentSms(body);
    if (!smsCheck.valid) {
      const reviewId = await serverStore.mutate((store) => {
        const id = generateShortId('REV');
        const nowIso = new Date().toISOString();
        store.manualReviews[id] = {
          id,
          orderId: requestedOrderId,
          transactionRef: txRefRaw,
          payerPhone: normalizedPhone,
          amountReceivedFc,
          reason: smsCheck.reason || 'SMS non probant.',
          smsDirection: typeof body.smsDirection === 'string' ? body.smsDirection : undefined,
          messageType: typeof body.messageType === 'string' ? body.messageType : undefined,
          receivedAtIso,
          createdAtIso: nowIso,
          status: 'open',
        };
        store.anomalies.push({
          id: generateShortId('ANM'),
          orderId: requestedOrderId,
          message: `SMS rejeté / mis en vérification (${txRefRaw}) : ${smsCheck.reason}`,
          createdAtIso: nowIso,
        });
        return id;
      });
      res.status(202).json({
        status: 'manual_review',
        reviewId,
        reason: smsCheck.reason,
        message: 'Le SMS ne constitue pas une preuve de paiement entrante vérifiée. Placé en vérification manuelle.',
      });
      return;
    }

    // Atomic verification, idempotency check, surplus credit creation, and OTP hashing
    const result = await serverStore.mutate((store) => {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      // Idempotency: reject duplicate transactionRef
      const existingTx = store.processedTransactions[txRefRaw];
      if (existingTx) {
        return { kind: 'duplicate' as const, existingTx };
      }

      // Helper to route to manual review cleanly
      const queueManualReview = (orderId: string | undefined, expectedAmountFc: number | undefined, reason: string) => {
        const reviewId = generateShortId('REV');
        store.manualReviews[reviewId] = {
          id: reviewId,
          orderId,
          transactionRef: txRefRaw,
          payerPhone: normalizedPhone,
          amountReceivedFc,
          expectedAmountFc,
          reason,
          smsDirection: 'inbound',
          messageType: String(body.messageType || 'credit_received'),
          receivedAtIso,
          createdAtIso: nowIso,
          status: 'open',
        };
        store.processedTransactions[txRefRaw] = {
          transactionRef: txRefRaw,
          orderId,
          payerPhone: normalizedPhone,
          amountReceivedFc,
          outcome: 'manual_review',
          reason,
          receivedAtIso,
          processedAtIso: nowIso,
        };
        store.anomalies.push({
          id: generateShortId('ANM'),
          orderId,
          message: `Transaction ${txRefRaw} en vérification manuelle : ${reason}`,
          createdAtIso: nowIso,
        });
        return { kind: 'manual_review' as const, reviewId, reason };
      };

      // Locate order
      let order: ServerOrder | undefined;
      if (requestedOrderId) {
        order = store.orders[requestedOrderId];
        if (!order) {
          return queueManualReview(requestedOrderId, undefined, `Commande ${requestedOrderId} introuvable.`);
        }
      } else {
        const candidates = Object.values(store.orders).filter(
          (o) => o.phoneNumber === normalizedPhone && o.status === 'pending_payment'
        );
        if (candidates.length === 0) {
          return queueManualReview(undefined, undefined, `Aucune commande active trouvée pour ${maskPhoneForLog(normalizedPhone)}.`);
        }
        if (candidates.length > 1) {
          return queueManualReview(undefined, undefined, `Plusieurs commandes actives correspondent au numéro ${maskPhoneForLog(normalizedPhone)}.`);
        }
        order = candidates[0];
      }

      if (order.status === 'paid') {
        return queueManualReview(order.orderId, order.amountDueFc, `Commande ${order.orderId} déjà payée (réf. supplémentaire ${txRefRaw}).`);
      }
      if (order.status === 'expired' || nowMs >= order.expiresAtMs) {
        if (order.status === 'pending_payment') {
          order.status = 'expired';
          order.updatedAtIso = nowIso;
        }
        return queueManualReview(order.orderId, order.amountDueFc, `Commande ${order.orderId} expirée avant réception de la confirmation.`);
      }
      if (order.status !== 'pending_payment') {
        return queueManualReview(order.orderId, order.amountDueFc, `Statut de commande non payable (${order.status}).`);
      }
      if (order.phoneNumber !== normalizedPhone) {
        return queueManualReview(
          order.orderId,
          order.amountDueFc,
          `Numéro payeur différent du numéro enregistré sur la commande ${order.orderId}.`
        );
      }
      if (amountReceivedFc < order.amountDueFc) {
        return queueManualReview(
          order.orderId,
          order.amountDueFc,
          `Montant insuffisant : reçu ${amountReceivedFc} FC au lieu de ${order.amountDueFc} FC.`
        );
      }

      // VALID CONFIRMED PAYMENT (exact or surplus)
      const surplusFc = amountReceivedFc - order.amountDueFc;
      order.status = 'paid';
      order.transactionRef = txRefRaw;
      order.amountReceivedFc = amountReceivedFc;
      order.payerPhone = normalizedPhone;
      order.confirmedAtIso = nowIso;
      order.updatedAtIso = nowIso;

      // Generate single cryptographically random 6-digit OTP and store ONLY scrypt hash + salt
      const plainOtp = generateSixDigitOtp();
      const { salt, hash } = hashOtpCode(plainOtp);
      order.otpSalt = salt;
      order.otpHash = hash;
      order.otpGeneratedAtIso = nowIso;
      order.otpAttempts = 0;
      order.otpUsed = false;
      order.smsDeliveryStatus = 'pending';
      order.encryptedOtpForRetry = encryptOtpForRetry(plainOtp);

      let surplusId: string | undefined;
      if (surplusFc > 0) {
        surplusId = generateShortId('SUR');
        store.surplusRecords[surplusId] = {
          surplusId,
          userId: order.userId,
          orderId: order.orderId,
          transactionRef: txRefRaw,
          payerPhone: normalizedPhone,
          expectedAmountFc: order.amountDueFc,
          amountReceivedFc,
          surplusFc,
          remainingFc: surplusFc,
          status: 'available',
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        };
        store.creditLedger.push({
          entryId: generateShortId('LED'),
          userId: order.userId,
          type: 'surplus_credit',
          amountFc: surplusFc,
          orderId: order.orderId,
          surplusId,
          description: `Surplus de paiement sur ${order.orderId} (reçu ${amountReceivedFc} FC / demandé ${order.amountDueFc} FC)`,
          createdAtIso: nowIso,
        });
        serverStore.recomputeCreditBalance(store, order.userId);
        store.notifications.push({
          notificationId: generateShortId('NOT'),
          userId: order.userId,
          title: 'Surplus de paiement détecté',
          message: `Un surplus de ${surplusFc} FC a été crédité suite à votre commande ${order.orderId}. Choisissez dans Mon compte d’utiliser ce crédit ou de demander un remboursement.`,
          isRead: false,
          createdAtIso: nowIso,
        });
      }

      store.notifications.push({
        notificationId: generateShortId('NOT'),
        userId: order.userId,
        title: 'Paiement confirmé',
        message: `Votre paiement pour la commande ${order.orderId} a été confirmé. Un code à 6 chiffres vous est transmis par SMS.`,
        isRead: false,
        createdAtIso: nowIso,
      });

      store.processedTransactions[txRefRaw] = {
        transactionRef: txRefRaw,
        orderId: order.orderId,
        payerPhone: normalizedPhone,
        amountReceivedFc,
        outcome: surplusFc > 0 ? 'confirmed_with_surplus' : 'confirmed',
        receivedAtIso,
        processedAtIso: nowIso,
      };

      return { kind: 'confirmed' as const, order, plainOtp, surplusFc, surplusId };
    });

    if (result.kind === 'duplicate') {
      res.status(200).json({
        duplicate: true,
        status: result.existingTx.outcome,
        orderId: result.existingTx.orderId,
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

    // Dispatch OTP SMS via MacroDroid (never returned in API response!)
    const smsDispatch = await sendOtpSmsToMacroDroid(result.order, result.plainOtp);

    res.status(200).json({
      status: result.surplusFc > 0 ? 'confirmed_with_surplus' : 'confirmed',
      orderId: result.order.orderId,
      surplusFc: result.surplusFc,
      surplusId: result.surplusId,
      smsDeliveryStatus:
        smsDispatch.status === 'sent' ? 'sent' : smsDispatch.status === 'failed' ? 'failed' : 'not_configured',
      message: 'Paiement confirmé. Code à 6 chiffres généré de manière sécurisée et préparé pour envoi SMS.',
    });
  });

  // 9. FULL 6-digit OTP verification endpoint (scrypt + timingSafeEqual + rate limit + single-use)
  app.post('/api/orders/:orderId/verify-code', async (req: Request, res: Response) => {
    const user = await requireAuth(req, res);
    if (!user) return;

    const orderId = req.params.orderId;
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!isValidSafeId(orderId) || !/^[0-9]{6}$/.test(code)) {
      res.status(400).json({ error: 'Veuillez saisir un code valide composé exactement de 6 chiffres.' });
      return;
    }

    const outcome = await serverStore.mutate((store) => {
      const order = store.orders[orderId];
      if (!order) {
        return { http: 404 as const, error: 'Commande introuvable.' };
      }
      if (order.userId !== user.uid) {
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
      if (order.otpLockedUntilMs && nowMs < order.otpLockedUntilMs) {
        const waitMin = Math.ceil((order.otpLockedUntilMs - nowMs) / 60_000);
        return {
          http: 429 as const,
          error: `Trop de tentatives incorrectes. Réessayez dans ${waitMin} minute(s).`,
        };
      }

      const valid = verifyOtpHash(code, order.otpSalt, order.otpHash);
      if (!valid) {
        order.otpAttempts += 1;
        order.updatedAtIso = new Date(nowMs).toISOString();
        if (order.otpAttempts >= MAX_OTP_ATTEMPTS) {
          order.otpLockedUntilMs = nowMs + OTP_LOCKOUT_MS;
          order.otpAttempts = 0;
          store.anomalies.push({
            id: generateShortId('ANM'),
            orderId: order.orderId,
            message: `Blocage temporaire OTP (5 échecs) sur ${order.orderId}`,
            createdAtIso: order.updatedAtIso,
          });
          return {
            http: 429 as const,
            error: 'Trop de tentatives incorrectes. La validation est temporairement bloquée pendant 15 minutes.',
          };
        }
        const remaining = MAX_OTP_ATTEMPTS - order.otpAttempts;
        return {
          http: 400 as const,
          error: `Code incorrect. Il vous reste ${remaining} tentative(s).`,
        };
      }

      // SUCCESS: invalidate code permanently & create server-authoritative book entitlements
      const nowIso = new Date(nowMs).toISOString();
      order.otpUsed = true;
      order.otpVerifiedAtIso = nowIso;
      order.updatedAtIso = nowIso;
      delete order.encryptedOtpForRetry;

      const unlockedBookIds: string[] = [];
      for (const bookId of order.bookIds) {
        const entKey = `${user.uid}::${bookId}`;
        store.entitlements[entKey] = {
          key: entKey,
          userId: user.uid,
          bookId,
          orderId: order.orderId,
          status: 'active',
          unlockedAtIso: nowIso,
        };
        unlockedBookIds.push(bookId);
      }

      store.notifications.push({
        notificationId: generateShortId('NOT'),
        userId: user.uid,
        title: 'Livres débloqués',
        message: `Votre code a été validé. Vos livres de la commande ${order.orderId} sont désormais accessibles dans Mes livres.`,
        isRead: false,
        createdAtIso: nowIso,
      });

      return { http: 200 as const, unlockedBookIds, orderId: order.orderId };
    });

    if (outcome.http !== 200) {
      res.status(outcome.http).json({ error: outcome.error });
      return;
    }

    res.json({
      unlockedBookIds: outcome.unlockedBookIds,
      orderId: outcome.orderId,
      message: 'Code validé avec succès ! Vos livres sont maintenant disponibles dans Mes livres.',
    });
  });

  // 10. Surplus choice: Option A (use_credit) / Option B (request_refund)
  app.post('/api/surplus/:surplusId/choose', async (req: Request, res: Response) => {
    const user = await requireAuth(req, res);
    if (!user) return;

    const surplusId = req.params.surplusId;
    const choice = req.body?.choice;
    if (!isValidSafeId(surplusId) || (choice !== 'use_credit' && choice !== 'request_refund')) {
      res.status(400).json({ error: 'Choix invalide (use_credit ou request_refund requis).' });
      return;
    }

    const result = await serverStore.mutate((store) => {
      const record = store.surplusRecords[surplusId];
      if (!record || record.userId !== user.uid) {
        return { http: 404 as const, error: 'Surplus introuvable.' };
      }
      if (record.status !== 'available') {
        return { http: 409 as const, error: `Ce surplus a déjà été traité (${record.status}).` };
      }

      const nowIso = new Date().toISOString();
      if (choice === 'use_credit') {
        record.choice = 'use_credit';
        record.status = 'applied_to_credit';
        record.updatedAtIso = nowIso;
        return {
          http: 200 as const,
          status: record.status,
          creditBalanceFc: serverStore.recomputeCreditBalance(store, user.uid),
          message: `Votre surplus de ${record.surplusFc} FC reste disponible dans votre solde crédit pour vos prochains achats.`,
        };
      }

      // Option B: request_refund — reserve atomically from user balance so it cannot be double-spent
      const availableBalance = serverStore.recomputeCreditBalance(store, user.uid);
      if (availableBalance < record.remainingFc) {
        return {
          http: 409 as const,
          error: 'Votre solde crédit disponible est insuffisant pour rembourser intégralement ce surplus (déjà partiellement utilisé).',
        };
      }

      const refundId = generateShortId('REF');
      record.choice = 'request_refund';
      record.status = 'refund_requested';
      record.updatedAtIso = nowIso;

      store.refundRequests[refundId] = {
        refundId,
        userId: user.uid,
        surplusId: record.surplusId,
        orderId: record.orderId,
        payerPhone: record.payerPhone,
        requestedAmountFc: record.remainingFc,
        transferFeeFc: 0,
        netRefundedFc: record.remainingFc,
        status: 'requested',
        createdAtIso: nowIso,
      };

      store.creditLedger.push({
        entryId: generateShortId('LED'),
        userId: user.uid,
        type: 'refund_reserved',
        amountFc: -record.remainingFc,
        orderId: record.orderId,
        surplusId: record.surplusId,
        refundId,
        description: `Montant réservé pour demande de remboursement ${refundId} (d’éventuels frais de transfert pourront s’appliquer).`,
        createdAtIso: nowIso,
      });

      return {
        http: 200 as const,
        status: record.status,
        refundId,
        creditBalanceFc: serverStore.recomputeCreditBalance(store, user.uid),
        message: `Demande de remboursement (${refundId}) enregistrée. D’éventuels frais de transfert Mobile Money vous seront communiqués avant l’exécution.`,
      };
    });

    if (result.http !== 200) {
      res.status(result.http).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  // 11. Protected PDF streaming endpoint (STRICTLY checks server-authoritative entitlement linked to verified paid order)
  app.get('/api/books/:bookId/pdf', async (req: Request, res: Response) => {
    const bookId = req.params.bookId;
    if (!isValidSafeId(bookId)) {
      res.status(400).json({ error: 'Identifiant de livre invalide.' });
      return;
    }

    const book = findCanonicalBook(bookId);
    if (!book) {
      res.status(404).json({ error: 'Livre introuvable.' });
      return;
    }

    const user = await requireAuth(req, res);
    if (!user) return;

    const authorized = await serverStore.read((store) => {
      const ent = store.entitlements[`${user.uid}::${book.id}`];
      if (!ent || ent.status !== 'active' || ent.userId !== user.uid) return false;
      const order = store.orders[ent.orderId];
      if (!order || order.userId !== user.uid || order.status !== 'paid') return false;
      // Must be OTP-verified (or 100% paid via verified client credit)
      return order.otpUsed === true;
    });

    if (!authorized) {
      res.status(403).json({
        error:
          "Accès refusé : l’accès au PDF nécessite une commande payée et un code à 6 chiffres validé sur ce compte.",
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
  });

  // 12. Admin routes (daily report at 18:00 Lubumbashi, manual review, SMS retry, refund completion)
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

  app.get('/api/admin/daily-report', async (req: Request, res: Response) => {
    if (!(await requireAdmin(req, res))) return;
    await serverStore.sweepExpiredOrders();
    const dateKey =
      typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : undefined;
    const report = await serverStore.read((store) => buildDailyReport(store, dateKey));
    res.json({ report, smsText: formatDailyReportSms(report) });
  });

  app.post('/api/admin/daily-report/send', async (req: Request, res: Response) => {
    if (!(await requireAdmin(req, res))) return;
    const dateKey =
      typeof req.body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date)
        ? req.body.date
        : undefined;
    const force = Boolean(req.body?.force);
    const report = await generateAndSendDailyReport(dateKey, force);
    res.json({ report, smsText: formatDailyReportSms(report) });
  });

  app.get('/api/admin/manual-review', async (req: Request, res: Response) => {
    if (!(await requireAdmin(req, res))) return;
    const items = await serverStore.read((store) =>
      Object.values(store.manualReviews).sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
    );
    res.json({ items });
  });

  app.post('/api/admin/orders/:orderId/retry-otp-sms', async (req: Request, res: Response) => {
    if (!(await requireAdmin(req, res))) return;
    const orderId = req.params.orderId;
    if (!isValidSafeId(orderId)) {
      res.status(400).json({ error: 'Identifiant de commande invalide.' });
      return;
    }
    const order = await serverStore.read((s) => s.orders[orderId]);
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
      res.status(500).json({ error: 'Impossible de déchiffrer le code en attente (clé de chiffrement modifiée).' });
      return;
    }
    const dispatch = await sendOtpSmsToMacroDroid(order, plainOtp);
    res.json({ smsDeliveryStatus: dispatch.status, error: dispatch.error });
  });

  app.post('/api/admin/refunds/:refundId/complete', async (req: Request, res: Response) => {
    if (!(await requireAdmin(req, res))) return;
    const refundId = req.params.refundId;
    const transferFeeFc = Math.max(0, Math.round(Number(req.body?.transferFeeFc || 0)));
    const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 240) : undefined;

    if (!isValidSafeId(refundId)) {
      res.status(400).json({ error: 'Identifiant de remboursement invalide.' });
      return;
    }

    const result = await serverStore.mutate((store) => {
      const ref = store.refundRequests[refundId];
      if (!ref) return { http: 404 as const, error: 'Demande de remboursement introuvable.' };
      if (ref.status !== 'requested') {
        return { http: 409 as const, error: `Remboursement déjà traité (${ref.status}).` };
      }
      if (transferFeeFc > ref.requestedAmountFc) {
        return { http: 400 as const, error: 'Les frais ne peuvent pas dépasser le montant demandé.' };
      }
      const nowIso = new Date().toISOString();
      ref.transferFeeFc = transferFeeFc;
      ref.netRefundedFc = ref.requestedAmountFc - transferFeeFc;
      ref.status = 'completed';
      ref.completedAtIso = nowIso;
      ref.note = note;

      const sur = store.surplusRecords[ref.surplusId];
      if (sur) {
        sur.status = 'refund_completed';
        sur.remainingFc = 0;
        sur.updatedAtIso = nowIso;
      }

      store.creditLedger.push({
        entryId: generateShortId('LED'),
        userId: ref.userId,
        type: 'refund_completed',
        amountFc: 0,
        orderId: ref.orderId,
        surplusId: ref.surplusId,
        refundId: ref.refundId,
        description: `Remboursement exécuté : ${ref.netRefundedFc} FC net (frais : ${transferFeeFc} FC)`,
        createdAtIso: nowIso,
      });

      return { http: 200 as const, refund: ref };
    });

    if (result.http !== 200) {
      res.status(result.http).json({ error: result.error });
      return;
    }
    res.json({ refund: result.refund });
  });

  // Safe JSON error handler
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled server error:', err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Erreur interne du serveur.' });
    }
  });

  return app;
}

async function startServer() {
  const app = createApp();
  startDailyReportScheduler();

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Librairie Kœur server listening on http://localhost:${PORT}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
