import crypto from 'crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  anomalies,
  creditLedger,
  dailyReports,
  manualReviews,
  orders,
  refundRequests,
  surplusRecords,
} from '../src/db/schema.ts';
import { dispatchMacroDroidEvent, getMacroDroidConfig } from './macrodroid.ts';
import { sweepExpiredOrders } from './store.ts';
import type { DailyReportRecord } from './types.ts';

export const REPORT_TIMEZONE = 'Africa/Lubumbashi';
const DISPATCH_LEASE_MS = 60_000;

export function getLubumbashiDateParts(date = new Date()): {
  dateKey: string;
  hour: number;
  minute: number;
} {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const hourNum = Number(map.hour || '0') % 24;
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    hour: hourNum,
    minute: Number(map.minute || '0'),
  };
}

function formatDateKeyInLubumbashi(isoString: string): string {
  return getLubumbashiDateParts(new Date(isoString)).dateKey;
}

function mapReportRow(row: typeof dailyReports.$inferSelect): DailyReportRecord {
  return {
    dateKey: row.dateKey,
    timezone: 'Africa/Lubumbashi',
    generatedAtIso: row.generatedAtIso,
    ordersCount: row.ordersCount,
    paidOrdersCount: row.paidOrdersCount,
    booksSoldCount: row.booksSoldCount,
    totalSalesAmountFc: row.totalSalesAmountFc,
    totalCollectedAmountFc: row.totalCollectedAmountFc,
    creditsStillOwedFc: row.creditsStillOwedFc,
    surplusReceivedFc: row.surplusReceivedFc,
    surplusClients: row.surplusClientsJson,
    refundsRequestedCount: row.refundsRequestedCount,
    refundsRequestedFc: row.refundsRequestedFc,
    refundsCompletedCount: row.refundsCompletedCount,
    refundsCompletedFc: row.refundsCompletedFc,
    totalFeesFc: row.totalFeesFc,
    expiredOrdersCount: row.expiredOrdersCount,
    pendingManualReviewCount: row.pendingManualReviewCount,
    anomalies: row.anomaliesJson,
    smsDispatchStatus: row.smsDispatchStatus as DailyReportRecord['smsDispatchStatus'],
    sentAtIso: row.sentAtIso ?? undefined,
  };
}

/**
 * Builds the daily report directly from PostgreSQL tables with strict accounting separation:
 * - totalSalesAmountFc: value of confirmed paid orders (chiffre d'affaires)
 * - totalCollectedAmountFc: actual cash received via verified inbound Mobile Money SMS
 * - creditsStillOwedFc: positive customer credit balances summed per user from credit_ledger (liability, NEVER profit)
 */
export async function buildDailyReport(targetDateKey?: string): Promise<DailyReportRecord> {
  const dateKey = targetDateKey || getLubumbashiDateParts().dateKey;
  const generatedAtIso = new Date().toISOString();

  const [allOrders, allSurplus, allRefunds, openReviews, allAnomalies, userBalances] =
    await Promise.all([
      db.select().from(orders),
      db.select().from(surplusRecords),
      db.select().from(refundRequests),
      db
        .select({ id: manualReviews.id })
        .from(manualReviews)
        .where(eq(manualReviews.status, 'open')),
      db.select().from(anomalies),
      db
        .select({
          userId: creditLedger.userId,
          balance: sql<string>`COALESCE(SUM(${creditLedger.amountFc}), 0)`,
        })
        .from(creditLedger)
        .groupBy(creditLedger.userId),
    ]);

  const ordersOfDay = allOrders.filter(
    (o) => formatDateKeyInLubumbashi(o.createdAtIso) === dateKey
  );
  const paidOrdersOfDay = allOrders.filter(
    (o) =>
      o.status === 'paid' &&
      o.confirmedAtIso &&
      formatDateKeyInLubumbashi(o.confirmedAtIso) === dateKey
  );
  const expiredOrdersOfDay = ordersOfDay.filter((o) => o.status === 'expired');

  const booksSoldCount = paidOrdersOfDay.reduce((sum, o) => sum + o.quantity, 0);
  const totalSalesAmountFc = paidOrdersOfDay.reduce((sum, o) => sum + o.subtotalFc, 0);
  const totalCollectedAmountFc = paidOrdersOfDay.reduce(
    (sum, o) => sum + (o.amountReceivedFc || 0),
    0
  );

  const creditsStillOwedFc = userBalances.reduce((sum, row) => {
    const bal = Number(row.balance);
    return sum + (Number.isFinite(bal) && bal > 0 ? Math.round(bal) : 0);
  }, 0);

  const surplusOfDay = allSurplus.filter(
    (s) => formatDateKeyInLubumbashi(s.createdAtIso) === dateKey
  );
  const surplusReceivedFc = surplusOfDay.reduce((sum, s) => sum + s.surplusFc, 0);

  const refundsRequestedOfDay = allRefunds.filter(
    (r) => formatDateKeyInLubumbashi(r.createdAtIso) === dateKey
  );
  const refundsCompletedOfDay = allRefunds.filter(
    (r) =>
      r.status === 'completed' &&
      r.completedAtIso &&
      formatDateKeyInLubumbashi(r.completedAtIso) === dateKey
  );

  const refundsRequestedFc = refundsRequestedOfDay.reduce(
    (sum, r) => sum + r.requestedAmountFc,
    0
  );
  const refundsCompletedFc = refundsCompletedOfDay.reduce(
    (sum, r) => sum + r.netRefundedFc,
    0
  );
  const totalFeesFc = refundsCompletedOfDay.reduce((sum, r) => sum + r.transferFeeFc, 0);

  const anomaliesOfDay = allAnomalies
    .filter((a) => formatDateKeyInLubumbashi(a.createdAtIso) === dateKey)
    .map((a) => a.message);

  for (const o of ordersOfDay) {
    if (o.gatewayStatus === 'failed') {
      anomaliesOfDay.push(`Notification MacroDroid échouée pour ${o.orderId}`);
    }
    if (o.status === 'paid' && o.smsDeliveryStatus === 'failed') {
      anomaliesOfDay.push(`Envoi SMS code échoué pour ${o.orderId}`);
    }
  }

  return {
    dateKey,
    timezone: REPORT_TIMEZONE,
    generatedAtIso,
    ordersCount: ordersOfDay.length,
    paidOrdersCount: paidOrdersOfDay.length,
    booksSoldCount,
    totalSalesAmountFc,
    totalCollectedAmountFc,
    creditsStillOwedFc,
    surplusReceivedFc,
    surplusClients: surplusOfDay.map((s) => ({
      surplusId: s.surplusId,
      orderId: s.orderId,
      payerPhone: s.payerPhone,
      surplusFc: s.surplusFc,
      createdAtIso: s.createdAtIso,
    })),
    refundsRequestedCount: refundsRequestedOfDay.length,
    refundsRequestedFc,
    refundsCompletedCount: refundsCompletedOfDay.length,
    refundsCompletedFc,
    totalFeesFc,
    expiredOrdersCount: expiredOrdersOfDay.length,
    pendingManualReviewCount: openReviews.length,
    anomalies: anomaliesOfDay.slice(0, 30),
    smsDispatchStatus: 'not_configured',
  };
}

export function formatDailyReportSms(report: DailyReportRecord): string {
  const surplusPhones =
    report.surplusClients.length > 0
      ? report.surplusClients
          .map((c) => `${c.payerPhone} (${c.surplusFc} FC)`)
          .join(', ')
      : 'Aucun';

  return [
    `Librairie Koeur — Rapport 18h (${report.dateKey}, Lubumbashi)`,
    `Commandes: ${report.ordersCount} (payees: ${report.paidOrdersCount}, expirees: ${report.expiredOrdersCount})`,
    `Livres vendus: ${report.booksSoldCount}`,
    `Ventes (CA): ${report.totalSalesAmountFc} FC`,
    `Encaisse reel: ${report.totalCollectedAmountFc} FC`,
    `Surplus recus: ${report.surplusReceivedFc} FC | Clients: ${surplusPhones}`,
    `Credits encore dus: ${report.creditsStillOwedFc} FC`,
    `Remb. demandes: ${report.refundsRequestedCount} (${report.refundsRequestedFc} FC)`,
    `Remb. effectues: ${report.refundsCompletedCount} (${report.refundsCompletedFc} FC) | Frais: ${report.totalFeesFc} FC`,
    `En verif. manuelle: ${report.pendingManualReviewCount} | Anomalies: ${report.anomalies.length}`,
  ].join('\n');
}

/**
 * Atomically claims the dispatch lease in PostgreSQL so concurrent instances
 * never send duplicate daily reports for the same dateKey.
 * Allows immediate retry after `failed` / `not_configured`, or takeover of an expired `sending` lease.
 */
async function claimDailyReportDispatch(
  dateKey: string,
  report: DailyReportRecord,
  lockOwner: string,
  force: boolean,
  leaseMs = DISPATCH_LEASE_MS
): Promise<{ claimed: true } | { claimed: false; existing: DailyReportRecord }> {
  const nowMs = Date.now();
  const lockUntilMs = nowMs + leaseMs;

  return db.transaction(async (tx) => {
    await tx
      .insert(dailyReports)
      .values({
        dateKey,
        timezone: REPORT_TIMEZONE,
        generatedAtIso: report.generatedAtIso,
        ordersCount: report.ordersCount,
        paidOrdersCount: report.paidOrdersCount,
        booksSoldCount: report.booksSoldCount,
        totalSalesAmountFc: report.totalSalesAmountFc,
        totalCollectedAmountFc: report.totalCollectedAmountFc,
        creditsStillOwedFc: report.creditsStillOwedFc,
        surplusReceivedFc: report.surplusReceivedFc,
        surplusClientsJson: report.surplusClients,
        refundsRequestedCount: report.refundsRequestedCount,
        refundsRequestedFc: report.refundsRequestedFc,
        refundsCompletedCount: report.refundsCompletedCount,
        refundsCompletedFc: report.refundsCompletedFc,
        totalFeesFc: report.totalFeesFc,
        expiredOrdersCount: report.expiredOrdersCount,
        pendingManualReviewCount: report.pendingManualReviewCount,
        anomaliesJson: report.anomalies,
        smsDispatchStatus: 'not_configured',
        dispatchAttempts: 0,
      })
      .onConflictDoNothing({ target: dailyReports.dateKey });

    const claimed = await tx
      .update(dailyReports)
      .set({
        generatedAtIso: report.generatedAtIso,
        ordersCount: report.ordersCount,
        paidOrdersCount: report.paidOrdersCount,
        booksSoldCount: report.booksSoldCount,
        totalSalesAmountFc: report.totalSalesAmountFc,
        totalCollectedAmountFc: report.totalCollectedAmountFc,
        creditsStillOwedFc: report.creditsStillOwedFc,
        surplusReceivedFc: report.surplusReceivedFc,
        surplusClientsJson: report.surplusClients,
        refundsRequestedCount: report.refundsRequestedCount,
        refundsRequestedFc: report.refundsRequestedFc,
        refundsCompletedCount: report.refundsCompletedCount,
        refundsCompletedFc: report.refundsCompletedFc,
        totalFeesFc: report.totalFeesFc,
        expiredOrdersCount: report.expiredOrdersCount,
        pendingManualReviewCount: report.pendingManualReviewCount,
        anomaliesJson: report.anomalies,
        smsDispatchStatus: 'sending',
        dispatchLockOwner: lockOwner,
        dispatchLockedUntilMs: lockUntilMs,
        dispatchAttempts: sql`${dailyReports.dispatchAttempts} + 1`,
        lastError: null,
      })
      .where(
        sql`${dailyReports.dateKey} = ${dateKey} AND (
          ${dailyReports.smsDispatchStatus} IN ('not_configured', 'failed')
          OR (${dailyReports.smsDispatchStatus} = 'sending' AND COALESCE(${dailyReports.dispatchLockedUntilMs}, 0) < ${nowMs})
          OR (${force ? sql`TRUE` : sql`FALSE`} AND ${dailyReports.smsDispatchStatus} = 'sent')
        )`
      )
      .returning({ dateKey: dailyReports.dateKey });

    if (claimed.length > 0) {
      return { claimed: true as const };
    }

    const [existing] = await tx
      .select()
      .from(dailyReports)
      .where(eq(dailyReports.dateKey, dateKey))
      .limit(1);

    return {
      claimed: false as const,
      existing: existing ? mapReportRow(existing) : report,
    };
  });
}

export async function generateAndSendDailyReport(
  targetDateKey?: string,
  force = false
): Promise<DailyReportRecord> {
  await sweepExpiredOrders();
  const dateKey = targetDateKey || getLubumbashiDateParts().dateKey;
  const lockOwner = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;

  const report = await buildDailyReport(dateKey);
  const claim = await claimDailyReportDispatch(dateKey, report, lockOwner, force);
  if (!claim.claimed) {
    return claim.existing;
  }

  const { adminSmsNumbers } = getMacroDroidConfig();
  let finalStatus: 'sent' | 'failed' | 'not_configured' = 'failed';
  let lastError: string | null = null;

  // Stable idempotency key for this date: every retry (restart, network
  // failure, timeout, crash recovery) reuses the SAME key, so a MacroDroid
  // macro that deduplicates on X-Idempotency-Key can never send the same
  // daily report twice. See docs/MIGRATION.md §5.2 for the phone-side
  // configuration and the residual limits (the server cannot prove that
  // the phone honours the key; the SQL lease only proves single dispatch
  // reservation, not single SMS delivery).
  const idempotencyKey = `daily-report-${report.dateKey}`;

  try {
    const dispatch = await dispatchMacroDroidEvent(
      'daily_report',
      {
        dateKey: report.dateKey,
        timezone: report.timezone,
        adminNumbers: adminSmsNumbers,
        smsText: formatDailyReportSms(report),
        report,
      },
      idempotencyKey
    );
    finalStatus =
      dispatch.status === 'sent'
        ? 'sent'
        : dispatch.status === 'failed'
          ? 'failed'
          : 'not_configured';
    lastError = dispatch.error ?? null;
  } catch (err) {
    finalStatus = 'failed';
    lastError = (err as Error).message || 'Erreur réseau lors de l’envoi du rapport.';
  }

  const sentAtIso = finalStatus === 'sent' ? new Date().toISOString() : null;

  const [saved] = await db
    .update(dailyReports)
    .set({
      smsDispatchStatus: finalStatus,
      dispatchLockOwner: null,
      dispatchLockedUntilMs: null,
      lastError,
      ...(sentAtIso ? { sentAtIso } : {}),
    })
    .where(
      sql`${dailyReports.dateKey} = ${dateKey} AND ${dailyReports.dispatchLockOwner} = ${lockOwner}`
    )
    .returning();

  return saved ? mapReportRow(saved) : { ...report, smsDispatchStatus: finalStatus, sentAtIso: sentAtIso ?? undefined };
}

let schedulerHandle: ReturnType<typeof setInterval> | null = null;
let catchUpInFlight: Promise<void> | null = null;

/**
 * Previous Lubumbashi calendar date (YYYY-MM-DD) for a given dateKey.
 * Pure date arithmetic on the key itself (no timezone drift).
 */
export function previousLubumbashiDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const prev = new Date(Date.UTC(y, m - 1, d));
  prev.setUTCDate(prev.getUTCDate() - 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${prev.getUTCFullYear()}-${pad(prev.getUTCMonth() + 1)}-${pad(prev.getUTCDate())}`;
}

/**
 * Decides whether the daily report for `dateKey` is due at `nowParts`:
 * - today: from 18:00 Lubumbashi onwards (the whole evening, not just 18:00 sharp);
 * - yesterday: catch-up window until 06:00 the next day, so a report missed
 *   while the instance was suspended is still sent at the next wake-up, but
 *   never days late by accident.
 * Exported pure helper so the catch-up policy is unit-testable.
 */
export function isDailyReportDue(
  dateKey: string,
  nowParts: ReturnType<typeof getLubumbashiDateParts>
): boolean {
  if (dateKey === nowParts.dateKey) {
    return nowParts.hour >= 18;
  }
  if (dateKey === previousLubumbashiDateKey(nowParts.dateKey)) {
    return nowParts.hour < 6;
  }
  return false;
}

/**
 * Ensures the daily report has been dispatched for every due date (today
 * from 18:00, yesterday until 06:00). A light pre-check skips dates already
 * sent or currently being sent by another instance; the atomic SQL lease in
 * generateAndSendDailyReport remains the final exactly-once guarantee, so
 * repeated or concurrent calls never produce duplicates.
 */
export async function ensureDailyReportCaughtUp(
  now: Date = new Date()
): Promise<{ checked: string[]; dispatched: string[] }> {
  const parts = getLubumbashiDateParts(now);
  const candidates = [parts.dateKey, previousLubumbashiDateKey(parts.dateKey)];
  const checked: string[] = [];
  const dispatched: string[] = [];
  const nowMs = now.getTime();

  for (const dateKey of candidates) {
    if (!isDailyReportDue(dateKey, parts)) continue;
    checked.push(dateKey);

    const [existing] = await db
      .select({
        status: dailyReports.smsDispatchStatus,
        lockedUntil: dailyReports.dispatchLockedUntilMs,
      })
      .from(dailyReports)
      .where(eq(dailyReports.dateKey, dateKey))
      .limit(1);
    if (existing?.status === 'sent') continue;
    if (existing?.status === 'sending' && (existing.lockedUntil ?? 0) > nowMs) continue;

    const result = await generateAndSendDailyReport(dateKey, false);
    if (result.smsDispatchStatus === 'sent') dispatched.push(dateKey);
  }

  return { checked, dispatched };
}

/**
 * Runs the catch-up check at most once concurrently; concurrent callers
 * (startup, interval tick, health-check ping) share the same in-flight run.
 */
export function runDailyReportCatchUp(): Promise<void> {
  if (catchUpInFlight) return catchUpInFlight;
  catchUpInFlight = ensureDailyReportCaughtUp()
    .then((res) => {
      if (res.dispatched.length > 0) {
        console.log(
          `[daily-report] Rattrapage effectué, rapport(s) envoyé(s) : ${res.dispatched.join(', ')}`
        );
      }
    })
    .catch((err) => {
      console.error('Daily report catch-up error:', (err as Error).message);
    })
    .finally(() => {
      catchUpInFlight = null;
    });
  return catchUpInFlight;
}

/**
 * Starts the 18:00 Africa/Lubumbashi daily report scheduler.
 *
 * Reliability model: a bare setInterval checking "18:00 sharp" cannot be
 * trusted on hosts that suspend idle instances (Render Free spins down
 * after ~15 min without inbound traffic) — the process does not exist at
 * 18:00, so the report would be silently missed. Instead, every run
 * performs a PostgreSQL-backed catch-up check:
 * - immediately at startup (covers a cold wake after 18:00),
 * - then every 30 s while the process is alive (covers 18:00 sharp and
 *   any later moment the same evening),
 * - and on demand via runDailyReportCatchUp() (e.g. the public health
 *   endpoint pinged by an external monitor, which also wakes the instance).
 * The atomic SQL lease guarantees exactly-once dispatch per dateKey.
 */
export function startDailyReportScheduler(): void {
  if (schedulerHandle) return;
  void runDailyReportCatchUp();
  schedulerHandle = setInterval(() => {
    void runDailyReportCatchUp();
  }, 30_000);
}

export function stopDailyReportScheduler(): void {
  if (schedulerHandle) {
    clearInterval(schedulerHandle);
    schedulerHandle = null;
  }
}
