import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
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
import type { ServerStoreData } from './types.ts';

export interface MigrationSummary {
  usersInserted: number;
  ordersInserted: number;
  transactionsInserted: number;
  entitlementsInserted: number;
  surplusInserted: number;
  creditLedgerInserted: number;
  refundsInserted: number;
  notificationsInserted: number;
  manualReviewsInserted: number;
  dailyReportsInserted: number;
  anomaliesInserted: number;
}

/**
 * Non-destructive, idempotent migration from legacy JSON store structure into PostgreSQL.
 * Uses ON CONFLICT DO NOTHING everywhere so existing PostgreSQL rows are NEVER overwritten or deleted.
 */
export async function migrateJsonData(data: Partial<ServerStoreData>): Promise<MigrationSummary> {
  const summary: MigrationSummary = {
    usersInserted: 0,
    ordersInserted: 0,
    transactionsInserted: 0,
    entitlementsInserted: 0,
    surplusInserted: 0,
    creditLedgerInserted: 0,
    refundsInserted: 0,
    notificationsInserted: 0,
    manualReviewsInserted: 0,
    dailyReportsInserted: 0,
    anomaliesInserted: 0,
  };

  const userEmails = new Map<string, string>();
  const registerUser = (uid?: string, email?: string) => {
    if (!uid) return;
    if (!userEmails.has(uid) || (email && !userEmails.get(uid))) {
      userEmails.set(uid, email || '');
    }
  };

  for (const o of Object.values(data.orders ?? {})) registerUser(o.userId, o.userEmail);
  for (const e of Object.values(data.entitlements ?? {})) registerUser(e.userId);
  for (const s of Object.values(data.surplusRecords ?? {})) registerUser(s.userId);
  for (const r of Object.values(data.refundRequests ?? {})) registerUser(r.userId);
  for (const l of data.creditLedger ?? []) registerUser(l.userId);
  for (const n of data.notifications ?? []) registerUser(n.userId);

  await db.transaction(async (tx) => {
    for (const [uid, email] of userEmails.entries()) {
      const inserted = await tx
        .insert(users)
        .values({ uid, email })
        .onConflictDoNothing({ target: users.uid })
        .returning({ uid: users.uid });
      summary.usersInserted += inserted.length;
    }

    for (const o of Object.values(data.orders ?? {})) {
      const inserted = await tx
        .insert(orders)
        .values({
          orderId: o.orderId,
          userId: o.userId,
          userEmail: o.userEmail ?? null,
          idempotencyKey: o.idempotencyKey || `legacy_${o.orderId}`,
          phoneNumber: o.phoneNumber,
          operator: o.operator,
          operatorConfirmedByUser: Boolean(o.operatorConfirmedByUser),
          operatorConfidence: o.operatorConfidence || 'unknown',
          booksJson: o.books || [],
          bookIdsJson: o.bookIds || [],
          quantity: o.quantity,
          subtotalFc: o.subtotalFc,
          creditAppliedFc: o.creditAppliedFc || 0,
          amountDueFc: o.amountDueFc,
          beneficiaryName: o.beneficiaryName,
          beneficiaryNumber: o.beneficiaryNumber,
          status: o.status,
          gatewayStatus: o.gatewayStatus || 'not_configured',
          gatewayAttempts: o.gatewayAttempts || 0,
          gatewayLastAttemptAtIso: o.gatewayLastAttemptAtIso ?? null,
          gatewayLastError: o.gatewayLastError ?? null,
          createdAtIso: o.createdAtIso,
          createdAtMs: o.createdAtMs,
          expiresAtIso: o.expiresAtIso,
          expiresAtMs: o.expiresAtMs,
          updatedAtIso: o.updatedAtIso || o.createdAtIso,
          transactionRef: o.transactionRef ?? null,
          amountReceivedFc: o.amountReceivedFc ?? null,
          payerPhone: o.payerPhone ?? null,
          confirmedAtIso: o.confirmedAtIso ?? null,
          otpHash: o.otpHash ?? null,
          otpSalt: o.otpSalt ?? null,
          otpGeneratedAtIso: o.otpGeneratedAtIso ?? null,
          otpAttempts: o.otpAttempts || 0,
          otpLockedUntilMs: o.otpLockedUntilMs ?? null,
          otpUsed: Boolean(o.otpUsed),
          otpVerifiedAtIso: o.otpVerifiedAtIso ?? null,
          smsDeliveryStatus: o.smsDeliveryStatus || 'not_generated',
          smsAttempts: o.smsAttempts || 0,
          smsLastAttemptAtIso: o.smsLastAttemptAtIso ?? null,
          smsLastError: o.smsLastError ?? null,
          encryptedOtpForRetryJson: o.encryptedOtpForRetry ?? null,
        })
        .onConflictDoNothing()
        .returning({ orderId: orders.orderId });
      summary.ordersInserted += inserted.length;
    }

    for (const t of Object.values(data.processedTransactions ?? {})) {
      const inserted = await tx
        .insert(mobileMoneyTransactions)
        .values({
          transactionRef: t.transactionRef.toUpperCase(),
          orderId: t.orderId && data.orders?.[t.orderId] ? t.orderId : null,
          smsDirection: 'inbound',
          smsSender: 'legacy_json_migration',
          rawSmsText: '',
          messageType: t.outcome === 'manual_review' ? 'ambiguous' : 'credit_received',
          payerPhone: t.payerPhone,
          amountReceivedFc: Math.max(1, Math.round(t.amountReceivedFc)),
          outcome: t.outcome,
          reason: t.reason ?? null,
          receivedAtIso: t.receivedAtIso,
          processedAtIso: t.processedAtIso,
        })
        .onConflictDoNothing({ target: mobileMoneyTransactions.transactionRef })
        .returning({ transactionRef: mobileMoneyTransactions.transactionRef });
      summary.transactionsInserted += inserted.length;
    }

    for (const e of Object.values(data.entitlements ?? {})) {
      if (!data.orders?.[e.orderId]) continue;
      const inserted = await tx
        .insert(entitlements)
        .values({
          entitlementKey: e.key || `${e.userId}::${e.bookId}`,
          userId: e.userId,
          bookId: e.bookId,
          orderId: e.orderId,
          status: e.status || 'active',
          unlockedAtIso: e.unlockedAtIso,
        })
        .onConflictDoNothing()
        .returning({ entitlementKey: entitlements.entitlementKey });
      summary.entitlementsInserted += inserted.length;
    }

    for (const s of Object.values(data.surplusRecords ?? {})) {
      if (!data.orders?.[s.orderId]) continue;
      const inserted = await tx
        .insert(surplusRecords)
        .values({
          surplusId: s.surplusId,
          userId: s.userId,
          orderId: s.orderId,
          transactionRef: s.transactionRef,
          payerPhone: s.payerPhone,
          expectedAmountFc: s.expectedAmountFc,
          amountReceivedFc: s.amountReceivedFc,
          surplusFc: s.surplusFc,
          remainingFc: s.remainingFc,
          status: s.status,
          choice: s.choice ?? null,
          createdAtIso: s.createdAtIso,
          updatedAtIso: s.updatedAtIso || s.createdAtIso,
        })
        .onConflictDoNothing()
        .returning({ surplusId: surplusRecords.surplusId });
      summary.surplusInserted += inserted.length;
    }

    for (const l of data.creditLedger ?? []) {
      const idempotencyTag = `legacy::${l.entryId}`;
      const inserted = await tx
        .insert(creditLedger)
        .values({
          entryId: l.entryId,
          userId: l.userId,
          type: l.type,
          amountFc: l.amountFc,
          orderId: l.orderId ?? null,
          surplusId: l.surplusId ?? null,
          refundId: l.refundId ?? null,
          idempotencyTag,
          description: l.description,
          createdAtIso: l.createdAtIso,
        })
        .onConflictDoNothing()
        .returning({ entryId: creditLedger.entryId });
      summary.creditLedgerInserted += inserted.length;
    }

    for (const r of Object.values(data.refundRequests ?? {})) {
      if (!data.orders?.[r.orderId] || !data.surplusRecords?.[r.surplusId]) continue;
      const inserted = await tx
        .insert(refundRequests)
        .values({
          refundId: r.refundId,
          userId: r.userId,
          surplusId: r.surplusId,
          orderId: r.orderId,
          payerPhone: r.payerPhone,
          requestedAmountFc: r.requestedAmountFc,
          transferFeeFc: r.transferFeeFc || 0,
          netRefundedFc: r.netRefundedFc,
          status: r.status,
          createdAtIso: r.createdAtIso,
          completedAtIso: r.completedAtIso ?? null,
          note: r.note ?? null,
        })
        .onConflictDoNothing()
        .returning({ refundId: refundRequests.refundId });
      summary.refundsInserted += inserted.length;
    }

    for (const n of data.notifications ?? []) {
      const inserted = await tx
        .insert(notifications)
        .values({
          notificationId: n.notificationId,
          userId: n.userId,
          title: n.title,
          message: n.message,
          isRead: Boolean(n.isRead),
          createdAtIso: n.createdAtIso,
        })
        .onConflictDoNothing({ target: notifications.notificationId })
        .returning({ notificationId: notifications.notificationId });
      summary.notificationsInserted += inserted.length;
    }

    for (const m of Object.values(data.manualReviews ?? {})) {
      const inserted = await tx
        .insert(manualReviews)
        .values({
          id: m.id,
          orderId: m.orderId ?? null,
          transactionRef: m.transactionRef ?? null,
          smsDirection: m.smsDirection ?? null,
          smsSender: null,
          rawSmsText: null,
          payerPhone: m.payerPhone,
          amountReceivedFc: m.amountReceivedFc ?? null,
          expectedAmountFc: m.expectedAmountFc ?? null,
          reason: m.reason,
          messageType: m.messageType ?? null,
          receivedAtIso: m.receivedAtIso,
          createdAtIso: m.createdAtIso,
          status: m.status || 'open',
          resolutionNote: m.resolutionNote ?? null,
        })
        .onConflictDoNothing({ target: manualReviews.id })
        .returning({ id: manualReviews.id });
      summary.manualReviewsInserted += inserted.length;
    }

    for (const d of Object.values(data.dailyReports ?? {})) {
      const inserted = await tx
        .insert(dailyReports)
        .values({
          dateKey: d.dateKey,
          timezone: d.timezone || 'Africa/Lubumbashi',
          generatedAtIso: d.generatedAtIso,
          ordersCount: d.ordersCount || 0,
          paidOrdersCount: d.paidOrdersCount || 0,
          booksSoldCount: d.booksSoldCount || 0,
          totalSalesAmountFc: d.totalSalesAmountFc || 0,
          totalCollectedAmountFc: d.totalCollectedAmountFc || 0,
          creditsStillOwedFc: d.creditsStillOwedFc || 0,
          surplusReceivedFc: d.surplusReceivedFc || 0,
          surplusClientsJson: d.surplusClients || [],
          refundsRequestedCount: d.refundsRequestedCount || 0,
          refundsRequestedFc: d.refundsRequestedFc || 0,
          refundsCompletedCount: d.refundsCompletedCount || 0,
          refundsCompletedFc: d.refundsCompletedFc || 0,
          totalFeesFc: d.totalFeesFc || 0,
          expiredOrdersCount: d.expiredOrdersCount || 0,
          pendingManualReviewCount: d.pendingManualReviewCount || 0,
          anomaliesJson: d.anomalies || [],
          smsDispatchStatus: d.smsDispatchStatus || 'not_configured',
          sentAtIso: d.sentAtIso ?? null,
        })
        .onConflictDoNothing({ target: dailyReports.dateKey })
        .returning({ dateKey: dailyReports.dateKey });
      summary.dailyReportsInserted += inserted.length;
    }

    for (const a of data.anomalies ?? []) {
      const inserted = await tx
        .insert(anomalies)
        .values({
          id: a.id,
          orderId: a.orderId ?? null,
          message: a.message,
          createdAtIso: a.createdAtIso,
        })
        .onConflictDoNothing({ target: anomalies.id })
        .returning({ id: anomalies.id });
      summary.anomaliesInserted += inserted.length;
    }
  });

  return summary;
}

export async function migrateJsonFile(filePath?: string): Promise<MigrationSummary | null> {
  const target = filePath
    ? path.resolve(filePath)
    : path.resolve(process.env.STORE_FILE_PATH || path.join(process.cwd(), 'private', 'data', 'store.json'));

  if (!fs.existsSync(target)) {
    console.log(`[migrateJsonToPg] Aucun fichier JSON trouvé (${target}). Aucune donnée migrée.`);
    return null;
  }

  const raw = fs.readFileSync(target, 'utf-8');
  const parsed = JSON.parse(raw) as Partial<ServerStoreData>;
  const summary = await migrateJsonData(parsed);
  console.log('[migrateJsonToPg] Migration non destructive terminée (fichier source conservé) :', summary);
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  migrateJsonFile(process.argv[2])
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[migrateJsonToPg] Erreur lors de la migration :', (err as Error).message);
      process.exit(1);
    });
}
