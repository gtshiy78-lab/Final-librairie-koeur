import { dispatchMacroDroidEvent, getMacroDroidConfig } from './macrodroid';
import { serverStore } from './store';
import type { DailyReportRecord, ServerStoreData } from './types';

export const REPORT_TIMEZONE = 'Africa/Lubumbashi';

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

export function buildDailyReport(
  store: Readonly<ServerStoreData>,
  targetDateKey?: string
): DailyReportRecord {
  const dateKey = targetDateKey || getLubumbashiDateParts().dateKey;
  const generatedAtIso = new Date().toISOString();

  const ordersOfDay = Object.values(store.orders).filter(
    (o) => formatDateKeyInLubumbashi(o.createdAtIso) === dateKey
  );
  const paidOrdersOfDay = Object.values(store.orders).filter(
    (o) =>
      o.status === 'paid' &&
      o.confirmedAtIso &&
      formatDateKeyInLubumbashi(o.confirmedAtIso) === dateKey
  );
  const expiredOrdersOfDay = ordersOfDay.filter((o) => o.status === 'expired');

  // Strict accounting separation:
  // - totalSalesAmountFc: value of confirmed paid orders (chiffre d'affaires)
  // - totalCollectedAmountFc: actual cash received via confirmed inbound SMS
  // - creditsStillOwedFc: liability still owed to customers across all accounts (NEVER profit!)
  const booksSoldCount = paidOrdersOfDay.reduce((sum, o) => sum + o.quantity, 0);
  const totalSalesAmountFc = paidOrdersOfDay.reduce((sum, o) => sum + o.subtotalFc, 0);
  const totalCollectedAmountFc = paidOrdersOfDay.reduce(
    (sum, o) => sum + (o.amountReceivedFc || 0),
    0
  );

  const creditsStillOwedFc = Object.values(store.userCreditBalances).reduce(
    (sum, bal) => sum + Math.max(0, bal),
    0
  );

  const surplusOfDay = Object.values(store.surplusRecords).filter(
    (s) => formatDateKeyInLubumbashi(s.createdAtIso) === dateKey
  );
  const surplusReceivedFc = surplusOfDay.reduce((sum, s) => sum + s.surplusFc, 0);

  const refundsRequestedOfDay = Object.values(store.refundRequests).filter(
    (r) => formatDateKeyInLubumbashi(r.createdAtIso) === dateKey
  );
  const refundsCompletedOfDay = Object.values(store.refundRequests).filter(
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

  const pendingManualReviewCount = Object.values(store.manualReviews).filter(
    (m) => m.status === 'open'
  ).length;

  const anomaliesOfDay = store.anomalies
    .filter((a) => formatDateKeyInLubumbashi(a.createdAtIso) === dateKey)
    .map((a) => a.message);

  // Surface undelivered OTP SMS or failed MacroDroid order notifications as anomalies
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
    pendingManualReviewCount,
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

export async function generateAndSendDailyReport(
  targetDateKey?: string,
  force = false
): Promise<DailyReportRecord> {
  await serverStore.sweepExpiredOrders();
  const dateKey = targetDateKey || getLubumbashiDateParts().dateKey;

  const existing = await serverStore.read((store) => store.dailyReports[dateKey]);
  if (existing && existing.smsDispatchStatus === 'sent' && !force) {
    return existing;
  }

  const report = await serverStore.read((store) => buildDailyReport(store, dateKey));
  const { adminSmsNumbers } = getMacroDroidConfig();

  const dispatch = await dispatchMacroDroidEvent(
    'daily_report',
    {
      dateKey: report.dateKey,
      timezone: report.timezone,
      adminNumbers: adminSmsNumbers,
      smsText: formatDailyReportSms(report),
      report,
    },
    `daily-report-${report.dateKey}`
  );

  const finalized: DailyReportRecord = {
    ...report,
    smsDispatchStatus: dispatch.status === 'sent' ? 'sent' : dispatch.status === 'failed' ? 'failed' : 'not_configured',
    sentAtIso: dispatch.status === 'sent' ? new Date().toISOString() : undefined,
  };

  await serverStore.mutate((store) => {
    store.dailyReports[dateKey] = finalized;
  });

  return finalized;
}

let schedulerHandle: ReturnType<typeof setInterval> | null = null;

/**
 * Starts the 18:00 Africa/Lubumbashi daily report scheduler.
 * Idempotent: checks persisted dailyReports[dateKey] so restarts never duplicate a sent report.
 */
export function startDailyReportScheduler(): void {
  if (schedulerHandle) return;
  schedulerHandle = setInterval(() => {
    const { dateKey, hour, minute } = getLubumbashiDateParts();
    if (hour === 18 && minute === 0) {
      void generateAndSendDailyReport(dateKey, false).catch((err) => {
        console.error('Daily report scheduler error:', (err as Error).message);
      });
    }
  }, 30_000);
}
