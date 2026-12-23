import './setupTestDb.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { eq } from 'drizzle-orm';
import { createApp } from '../server.ts';
import { buildPoolConfig, db, pool, verifyDatabaseConnection, verifyRequiredTablesExist } from '../src/db/index.ts';
import { dailyReports, orders, refundRequests } from '../src/db/schema.ts';
import { generateAndSendDailyReport } from '../server/dailyReport.ts';
import {
  ensureDailyReportCaughtUp,
  isDailyReportDue,
  previousLubumbashiDateKey,
} from '../server/dailyReport.ts';
import { consumeRateLimit } from '../server/rateLimit.ts';
import { migrateJsonData } from '../server/migrateJsonToPg.ts';
import { runSqlMigrations } from '../server/migrateSql.ts';
import {
  cleanupTestPrefixData,
  getOrderById,
  parseStrictOtpEncryptionKey,
  validateOtpEncryptionConfig,
} from '../server/store.ts';

const runId = `t${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const userA = `test_${runId}_userA`;
const userB = `test_${runId}_userB`;
const migUser = `test_${runId}_migUser`;
const migOrderId = `LK-MIG-${runId.toUpperCase()}`;
const testDateKey = '2099-12-31';
const testDateKeyRetry = '2099-12-30';
const testDateKeyCatchUp = '2099-12-29';

const trackedUserIds = [userA, userB, migUser];
const trackedOrderIds: string[] = [migOrderId];
const trackedTxRefs: string[] = [];
const trackedDateKeys = [testDateKey, testDateKeyRetry, testDateKeyCatchUp];

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

function trackTx(ref: string) {
  const upper = ref.toUpperCase();
  if (!trackedTxRefs.includes(upper)) trackedTxRefs.push(upper);
  return upper;
}

function makeWebhookPayload(overrides: Record<string, unknown> = {}) {
  return {
    smsDirection: 'inbound',
    messageType: 'credit_received',
    smsSender: 'AirtelMoney',
    rawSmsText: 'Vous avez recu 1 000 FC de 0971112233. Ref MP123456. Merci.',
    payerPhone: '0971112233',
    amountReceivedFc: 1000,
    transactionRef: trackTx(`TX-${runId}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`),
    receivedAtIso: new Date().toISOString(),
    ...overrides,
  };
}

async function run() {
  const origFetch = globalThis.fetch;
  let capturedOtpCodes: Record<string, string> = {};
  let macroDroidOrderCreatedCalls = 0;
  let macroDroidDailyReportCalls = 0;
  let failOrderWebhook = false;
  let failDailyReportWebhook = false;

  const macroSecret = `sec_${runId}`;
  const adminSecret = `adm_${runId}`;
  process.env.MACRODROID_SECRET = macroSecret;
  process.env.MACRODROID_WEBHOOK_URL = 'https://trigger.macrodroid.com/test-koeur/webhook';
  process.env.ADMIN_API_SECRET = adminSecret;
  process.env.ADMIN_SMS_NUMBERS = '0962159170';

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://trigger.macrodroid.com/')) {
      const bodyText = typeof init?.body === 'string' ? init.body : '{}';
      const payload = JSON.parse(bodyText) as Record<string, unknown>;
      if (payload.event === 'order_created') {
        macroDroidOrderCreatedCalls++;
        if (failOrderWebhook) {
          return new Response(JSON.stringify({ error: 'gateway down' }), { status: 500 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (payload.event === 'send_unlock_code') {
        const orderId = String(payload.orderId || '');
        const smsText = String(payload.smsText || '');
        const match = smsText.match(/\b([0-9]{6})\b/);
        if (orderId && match) capturedOtpCodes[orderId] = match[1];
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (payload.event === 'daily_report') {
        macroDroidDailyReportCalls++;
        await new Promise((r) => setTimeout(r, 80));
        if (failDailyReportWebhook) {
          return new Response(JSON.stringify({ error: 'sms down' }), { status: 500 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return origFetch(input, init);
  }) as typeof fetch;

  const app = createApp({
    verifyIdToken: async (token: string) => {
      if (token === 'token-user-a-valid') return { uid: userA, email: `${userA}@example.test`, emailVerified: true };
      if (token === 'token-user-b-valid') return { uid: userB, email: `${userB}@example.test`, emailVerified: true };
      return null;
    },
  });

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    let mainOrderId = '';
    let surplusOrderId = '';
    let surplusId = '';
    let refundId = '';

    await test('1. Catalog returns canonical book at 1000 FC without leaking privateFileName', async () => {
      const res = await origFetch(`${baseUrl}/api/catalog`);
      assert.equal(res.status, 200);
      const data = (await res.json()) as { books: Array<Record<string, unknown>> };
      assert(data.books.length >= 1);
      const book = data.books.find((b) => b.id === 'comment-prier-dhm');
      assert(book);
      assert.equal(book.priceFc, 1000);
      assert.equal('privateFileName' in book, false);
    });

    await test('2. Operator detection & strict mismatch confirmation', async () => {
      // 091 ambiguous
      const det091 = await origFetch(`${baseUrl}/api/operators/detect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '0912345678' }),
      });
      assert.equal(det091.status, 200);
      const detBody = (await det091.json()) as { confidence: string; requiresConfirmation: boolean };
      assert.equal(detBody.confidence, 'ambiguous');
      assert.equal(detBody.requiresConfirmation, true);

      // 091 without confirmation -> 400
      const res091NoConf = await origFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({
          phoneNumber: '0912345678',
          operator: 'orange',
          operatorConfirmedByUser: false,
          bookIds: ['comment-prier-dhm'],
          idempotencyKey: `idem_${runId}_091`,
        }),
      });
      assert.equal(res091NoConf.status, 400);

      // High-confidence 097 (Airtel) submitted as vodacom WITHOUT confirmation -> 400
      const resMismatch = await origFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({
          phoneNumber: '0971112233',
          operator: 'vodacom',
          operatorConfirmedByUser: false,
          bookIds: ['comment-prier-dhm'],
          idempotencyKey: `idem_${runId}_mismatch_reject`,
        }),
      });
      assert.equal(resMismatch.status, 400);

      // Same mismatch WITH explicit confirmation (portability) -> 201
      const resMismatchOk = await origFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({
          phoneNumber: '0971112233',
          operator: 'vodacom',
          operatorConfirmedByUser: true,
          bookIds: ['comment-prier-dhm'],
          idempotencyKey: `idem_${runId}_mismatch_ok`,
        }),
      });
      assert.equal(resMismatchOk.status, 201);
      const okData = (await resMismatchOk.json()) as { order: { orderId: string; operator: string } };
      trackedOrderIds.push(okData.order.orderId);
      assert.equal(okData.order.operator, 'vodacom');

      // Cancel this helper order so only 1 pending exists for phone test later
      await origFetch(`${baseUrl}/api/orders/${okData.order.orderId}/cancel`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
    });

    await test('3. Strict financial validation rejects decimals, negatives, and malformed credit strings', async () => {
      for (const badCredit of [-50, 100.5, '100.5', '100abc', 'NaN', 'Infinity']) {
        const res = await origFetch(`${baseUrl}/api/orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
          body: JSON.stringify({
            phoneNumber: '0971112233',
            operator: 'airtel',
            bookIds: ['comment-prier-dhm'],
            applyCreditFc: badCredit,
            idempotencyKey: `idem_${runId}_badcred_${String(badCredit).replace(/[^a-zA-Z0-9]/g, '_')}`,
          }),
        });
        assert.equal(res.status, 400, `Expected 400 for applyCreditFc=${String(badCredit)}`);
      }
    });

    await test('4. Persist-first idempotent order creation survives MacroDroid outage & retries safely', async () => {
      failOrderWebhook = true;
      macroDroidOrderCreatedCalls = 0;

      const body = {
        phoneNumber: '0971112233',
        operator: 'airtel',
        bookIds: ['comment-prier-dhm'],
        idempotencyKey: `idem_${runId}_main`,
        priceFc: 1, // ignored: server enforces 1000 FC
      };

      const res1 = await origFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify(body),
      });
      assert.equal(res1.status, 201);
      const data1 = (await res1.json()) as {
        order: { orderId: string; amountDueFc: number; gatewayStatus: string; hasOtpGenerated: boolean };
        idempotentReplay: boolean;
      };
      mainOrderId = data1.order.orderId;
      trackedOrderIds.push(mainOrderId);
      assert.equal(data1.order.amountDueFc, 1000);
      assert.equal(data1.order.gatewayStatus, 'failed');
      assert.equal(data1.idempotentReplay, false);
      assert.equal(data1.order.hasOtpGenerated, false);

      // Idempotent replay returns same orderId (200)
      const res2 = await origFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify(body),
      });
      assert.equal(res2.status, 200);
      const data2 = (await res2.json()) as { order: { orderId: string }; idempotentReplay: boolean };
      assert.equal(data2.order.orderId, mainOrderId);
      assert.equal(data2.idempotentReplay, true);

      // Retry notification succeeds when gateway recovers
      failOrderWebhook = false;
      const retryRes = await origFetch(`${baseUrl}/api/orders/${mainOrderId}/retry-notification`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
      assert.equal(retryRes.status, 200);
      const retryData = (await retryRes.json()) as { gatewayStatus: string };
      assert.equal(retryData.gatewayStatus, 'sent');
      assert(macroDroidOrderCreatedCalls >= 2);
    });

    await test('5. Hardened webhook rejects unprobative, spoofed, ambiguous, or malformed SMS (no OTP)', async () => {
      // Missing secret -> 401
      const badSec = await origFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': 'wrong' },
        body: JSON.stringify(makeWebhookPayload({ orderId: mainOrderId })),
      });
      assert.equal(badSec.status, 401);

      // Decimal / negative / malformed amount -> 400
      for (const badAmt of [0, -1000, 1000.5, '1000.5', '1000fc']) {
        const res = await origFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': macroSecret },
          body: JSON.stringify(makeWebhookPayload({ orderId: mainOrderId, amountReceivedFc: badAmt })),
        });
        assert.equal(res.status, 400);
      }

      // isPaymentConfirmation: true alone (no messageType, no rawSmsText, no smsSender) -> 202 manual_review
      const onlyFlag = await origFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': macroSecret },
        body: JSON.stringify({
          isPaymentConfirmation: true,
          smsDirection: 'inbound',
          payerPhone: '0971112233',
          amountReceivedFc: 1000,
          transactionRef: trackTx(`TX-${runId}-FLAG`),
          orderId: mainOrderId,
        }),
      });
      assert.equal(onlyFlag.status, 202);
      assert.equal(((await onlyFlag.json()) as { status: string }).status, 'manual_review');

      // Spoofed sender === payerPhone -> 202 manual_review
      const spoofed = await origFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': macroSecret },
        body: JSON.stringify(makeWebhookPayload({ orderId: mainOrderId, smsSender: '0971112233' })),
      });
      assert.equal(spoofed.status, 202);

      // Debit / outbound / payment request / amount mismatch -> 202 manual_review
      const cases = [
        { messageType: 'debit', rawSmsText: 'Votre compte a ete debite de 1000 FC.' },
        { messageType: 'transfer_sent', rawSmsText: 'Vous avez envoye 1000 FC vers 0962159170.' },
        { messageType: 'payment_request', rawSmsText: 'Demande de paiement 1000 FC. Entrez votre PIN.' },
        { messageType: 'credit_received', rawSmsText: 'Vous avez recu 500 FC de 0971112233.' }, // amount mismatch vs 1000
      ];
      for (const c of cases) {
        const res = await origFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': macroSecret },
          body: JSON.stringify(makeWebhookPayload({ orderId: mainOrderId, ...c })),
        });
        assert.equal(res.status, 202);
        const body = (await res.json()) as { status: string };
        assert.equal(body.status, 'manual_review');
      }

      // Confirm NO OTP was generated on mainOrderId
      const checkOrder = await getOrderById(mainOrderId);
      assert.equal(checkOrder?.status, 'pending_payment');
      assert.equal(Boolean(checkOrder?.otpHash), false);
    });

    await test('6. Concurrent duplicate transactionRef confirms EXACTLY once', async () => {
      const sharedRef = trackTx(`TX-${runId}-DUP`);
      const payload = makeWebhookPayload({
        orderId: mainOrderId,
        transactionRef: sharedRef,
        rawSmsText: `Vous avez recu 1 000 FC de 0971112233. Ref ${sharedRef}.`,
      });

      const [r1, r2] = await Promise.all([
        origFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': macroSecret },
          body: JSON.stringify(payload),
        }),
        origFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': macroSecret },
          body: JSON.stringify(payload),
        }),
      ]);

      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      const b1 = (await r1.json()) as { duplicate?: boolean; status: string };
      const b2 = (await r2.json()) as { duplicate?: boolean; status: string };
      const dupCount = [b1, b2].filter((b) => b.duplicate === true).length;
      assert.equal(dupCount, 1, 'Expected exactly 1 duplicate response among 2 concurrent webhooks');
      assert(capturedOtpCodes[mainOrderId], 'Expected OTP dispatched via MacroDroid');
    });

    await test('7. PDF gating + OTP lockout (5 fails -> 429) + valid unlock + single-use (409)', async () => {
      // Unauth PDF -> 401
      const pdfUnauth = await origFetch(`${baseUrl}/api/books/comment-prier-dhm/pdf`);
      assert.equal(pdfUnauth.status, 401);

      // Paid but OTP not verified yet -> 403
      const pdfBeforeOtp = await origFetch(`${baseUrl}/api/books/comment-prier-dhm/pdf`, {
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
      assert.equal(pdfBeforeOtp.status, 403);

      // Other user -> 403 on verify
      const wrongUser = await origFetch(`${baseUrl}/api/orders/${mainOrderId}/verify-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-b-valid' },
        body: JSON.stringify({ code: '000000' }),
      });
      assert.equal(wrongUser.status, 403);

      // 5 wrong OTP attempts -> 429 lockout
      const realOtp = capturedOtpCodes[mainOrderId];
      const badOtp = realOtp === '000000' ? '111111' : '000000';
      for (let i = 1; i <= 4; i++) {
        const res = await origFetch(`${baseUrl}/api/orders/${mainOrderId}/verify-code`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
          body: JSON.stringify({ code: badOtp }),
        });
        assert.equal(res.status, 400);
      }
      const fifth = await origFetch(`${baseUrl}/api/orders/${mainOrderId}/verify-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({ code: badOtp }),
      });
      assert.equal(fifth.status, 429);

      // Clear lockout in DB directly to test valid unlock immediately (only for this test order)
      await db.update(orders).set({ otpLockedUntilMs: null, otpAttempts: 0 }).where(eq(orders.orderId, mainOrderId));

      const unlockRes = await origFetch(`${baseUrl}/api/orders/${mainOrderId}/verify-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({ code: realOtp }),
      });
      assert.equal(unlockRes.status, 200);

      // Reuse OTP -> 409
      const reuseRes = await origFetch(`${baseUrl}/api/orders/${mainOrderId}/verify-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({ code: realOtp }),
      });
      assert.equal(reuseRes.status, 409);

      // PDF now unlocked with no-store & nosniff
      const pdfOk = await origFetch(`${baseUrl}/api/books/comment-prier-dhm/pdf`, {
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
      assert.equal(pdfOk.status, 200);
      assert(pdfOk.headers.get('content-type')?.includes('application/pdf'));
      assert(pdfOk.headers.get('cache-control')?.includes('no-store'));
      assert.equal(pdfOk.headers.get('x-content-type-options'), 'nosniff');
    });

    await test('8. Surplus + concurrent double refund prevention + strict fee validation + concurrent cancel credit restore', async () => {
      // Create order for user B
      const ordRes = await origFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-b-valid' },
        body: JSON.stringify({
          phoneNumber: '0814445566',
          operator: 'vodacom',
          bookIds: ['comment-prier-dhm'],
          idempotencyKey: `idem_${runId}_surplus`,
        }),
      });
      assert.equal(ordRes.status, 201);
      surplusOrderId = ((await ordRes.json()) as { order: { orderId: string } }).order.orderId;
      trackedOrderIds.push(surplusOrderId);

      // Pay 1500 FC -> 500 FC surplus
      const surRef = trackTx(`TX-${runId}-SUR`);
      const payRes = await origFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': macroSecret },
        body: JSON.stringify(
          makeWebhookPayload({
            orderId: surplusOrderId,
            payerPhone: '0814445566',
            smsSender: 'MPesa',
            amountReceivedFc: 1500,
            transactionRef: surRef,
            rawSmsText: `Vous avez recu 1 500 FC de 0814445566. Ref ${surRef}.`,
          })
        ),
      });
      assert.equal(payRes.status, 200);
      const payData = (await payRes.json()) as { surplusFc: number; surplusId: string; status: string };
      assert.equal(payData.status, 'confirmed_with_surplus');
      assert.equal(payData.surplusFc, 500);
      surplusId = payData.surplusId;

      // Concurrent double refund requests -> EXACTLY 1 succeeds (200), 1 rejected (409)
      const [ref1, ref2] = await Promise.all([
        origFetch(`${baseUrl}/api/surplus/${surplusId}/choose`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-b-valid' },
          body: JSON.stringify({ choice: 'request_refund' }),
        }),
        origFetch(`${baseUrl}/api/surplus/${surplusId}/choose`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-b-valid' },
          body: JSON.stringify({ choice: 'request_refund' }),
        }),
      ]);
      const statuses = [ref1.status, ref2.status].sort();
      assert.deepEqual(statuses, [200, 409]);
      const okRefBody = (await (ref1.status === 200 ? ref1 : ref2).json()) as { refundId: string; creditBalanceFc: number };
      refundId = okRefBody.refundId;
      assert.equal(okRefBody.creditBalanceFc, 0);

      // Strict fee validation
      const badFeeDecimal = await origFetch(`${baseUrl}/api/admin/refunds/${refundId}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': adminSecret },
        body: JSON.stringify({ transferFeeFc: 10.5 }),
      });
      assert.equal(badFeeDecimal.status, 400);

      const badFeeOver = await origFetch(`${baseUrl}/api/admin/refunds/${refundId}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': adminSecret },
        body: JSON.stringify({ transferFeeFc: 600 }),
      });
      assert.equal(badFeeOver.status, 400);

      const completeOk = await origFetch(`${baseUrl}/api/admin/refunds/${refundId}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': adminSecret },
        body: JSON.stringify({ transferFeeFc: 50, note: 'Test refund' }),
      });
      assert.equal(completeOk.status, 200);
      const completed = (await completeOk.json()) as { refund: { netRefundedFc: number; transferFeeFc: number } };
      assert.equal(completed.refund.netRefundedFc, 450);

      // Verify persisted row in Postgres
      const [dbRef] = await db.select().from(refundRequests).where(eq(refundRequests.refundId, refundId)).limit(1);
      assert.equal(dbRef.status, 'completed');
      assert.equal(dbRef.netRefundedFc, 450);

      // Double-cancel credit restoration test on user A using synthetic surplus order
      const surOrdA = await origFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({
          phoneNumber: '0971112233',
          operator: 'airtel',
          bookIds: ['comment-prier-dhm'],
          idempotencyKey: `idem_${runId}_surplus_a`,
        }),
      });
      const ordAId = ((await surOrdA.json()) as { order: { orderId: string } }).order.orderId;
      trackedOrderIds.push(ordAId);
      const surRefA = trackTx(`TX-${runId}-SURA`);
      await origFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': macroSecret },
        body: JSON.stringify(
          makeWebhookPayload({
            orderId: ordAId,
            amountReceivedFc: 1300,
            transactionRef: surRefA,
            rawSmsText: `Vous avez recu 1300 FC de 0971112233. Ref ${surRefA}.`,
          })
        ),
      });

      // Spend 300 FC credit on a new pending order, then concurrently cancel it TWICE
      const credOrdRes = await origFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({
          phoneNumber: '0971112233',
          operator: 'airtel',
          bookIds: ['comment-prier-dhm'],
          applyCreditFc: 300,
          idempotencyKey: `idem_${runId}_cred_cancel`,
        }),
      });
      const credOrdData = (await credOrdRes.json()) as { order: { orderId: string; creditAppliedFc: number; amountDueFc: number } };
      trackedOrderIds.push(credOrdData.order.orderId);
      assert.equal(credOrdData.order.creditAppliedFc, 300);
      assert.equal(credOrdData.order.amountDueFc, 700);

      const [c1, c2] = await Promise.all([
        origFetch(`${baseUrl}/api/orders/${credOrdData.order.orderId}/cancel`, {
          method: 'POST',
          headers: { Authorization: 'Bearer token-user-a-valid' },
        }),
        origFetch(`${baseUrl}/api/orders/${credOrdData.order.orderId}/cancel`, {
          method: 'POST',
          headers: { Authorization: 'Bearer token-user-a-valid' },
        }),
      ]);
      assert.deepEqual([c1.status, c2.status].sort(), [200, 409]);

      const overviewA = (await (
        await origFetch(`${baseUrl}/api/me/overview`, {
          headers: { Authorization: 'Bearer token-user-a-valid' },
        })
      ).json()) as { creditBalanceFc: number };
      assert.equal(overviewA.creditBalanceFc, 300, 'Credit must be restored EXACTLY once to 300 FC');
    });

    await test('9. Daily report atomic SQL lease prevents concurrent duplicate dispatches & allows retry after failure', async () => {
      // Non-admin -> 403
      const forbid = await origFetch(`${baseUrl}/api/admin/daily-report`);
      assert.equal(forbid.status, 403);

      // Concurrent dispatch on same dateKey -> EXACTLY 1 webhook call
      macroDroidDailyReportCalls = 0;
      failDailyReportWebhook = false;
      const [d1, d2] = await Promise.all([
        generateAndSendDailyReport(testDateKey, false),
        generateAndSendDailyReport(testDateKey, false),
      ]);
      assert.equal(macroDroidDailyReportCalls, 1, 'Atomic SQL lease must allow only 1 send for concurrent calls');
      assert(d1.smsDispatchStatus === 'sent' || d2.smsDispatchStatus === 'sent');

      // Failure releases lease (dispatchMacroDroidEvent performs 3 bounded attempts on 500), retry succeeds
      macroDroidDailyReportCalls = 0;
      failDailyReportWebhook = true;
      const failedReport = await generateAndSendDailyReport(testDateKeyRetry, false);
      assert.equal(failedReport.smsDispatchStatus, 'failed');
      assert.equal(macroDroidDailyReportCalls, 3);

      const [afterFailRow] = await db
        .select()
        .from(dailyReports)
        .where(eq(dailyReports.dateKey, testDateKeyRetry))
        .limit(1);
      assert.equal(afterFailRow.dispatchAttempts, 1);
      assert.equal(afterFailRow.dispatchLockOwner, null);

      failDailyReportWebhook = false;
      const retriedReport = await generateAndSendDailyReport(testDateKeyRetry, false);
      assert.equal(retriedReport.smsDispatchStatus, 'sent');
      assert.equal(macroDroidDailyReportCalls, 4);

      const [afterRetryRow] = await db
        .select()
        .from(dailyReports)
        .where(eq(dailyReports.dateKey, testDateKeyRetry))
        .limit(1);
      assert.equal(afterRetryRow.dispatchAttempts, 2);
      assert.equal(afterRetryRow.smsDispatchStatus, 'sent');
    });

    await test('10. Non-destructive JSON migration helper is strictly idempotent', async () => {
      const sampleNow = new Date().toISOString();
      const sampleData = {
        version: 1 as const,
        orders: {
          [migOrderId]: {
            orderId: migOrderId,
            idempotencyKey: `legacy_idem_${runId}`,
            userId: migUser,
            userEmail: `${migUser}@example.test`,
            phoneNumber: '0841234567',
            operator: 'orange' as const,
            operatorConfirmedByUser: true,
            operatorConfidence: 'high' as const,
            books: [{ id: 'comment-prier-dhm', title: 'Comment prier', priceFc: 1000 }],
            bookIds: ['comment-prier-dhm'],
            quantity: 1,
            subtotalFc: 1000,
            creditAppliedFc: 0,
            amountDueFc: 1000,
            totalAmountFc: 1000,
            beneficiaryName: 'Genny Mampasu',
            beneficiaryNumber: '0962159170',
            status: 'pending_payment' as const,
            gatewayStatus: 'not_configured' as const,
            gatewayAttempts: 0,
            createdAtIso: sampleNow,
            createdAtMs: Date.now(),
            expiresAtIso: new Date(Date.now() + 1200_000).toISOString(),
            expiresAtMs: Date.now() + 1200_000,
            updatedAtIso: sampleNow,
            otpAttempts: 0,
            otpUsed: false,
            smsDeliveryStatus: 'not_generated' as const,
            smsAttempts: 0,
          },
        },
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

      const first = await migrateJsonData(sampleData);
      assert.equal(first.usersInserted, 1);
      assert.equal(first.ordersInserted, 1);

      const second = await migrateJsonData(sampleData);
      assert.equal(second.usersInserted, 0);
      assert.equal(second.ordersInserted, 0);
    });

    await test('11. PostgreSQL / Neon TLS config enforces certificate verification and rejects no-verify', async () => {
      const neonCfg = buildPoolConfig({
        DATABASE_URL: 'postgresql://user:pass@ep-cool-forest.eu-central-1.aws.neon.tech/neondb?sslmode=require',
      });
      assert.equal(neonCfg._mode, 'database_url');
      assert.equal(neonCfg._sslEnabled, true);
      assert.deepEqual(neonCfg.ssl, { rejectUnauthorized: true });

      assert.throws(() =>
        buildPoolConfig({
          DATABASE_URL: 'postgresql://user:pass@ep-cool-forest.eu-central-1.aws.neon.tech/neondb?sslmode=no-verify',
        })
      );
      assert.throws(() =>
        buildPoolConfig({
          DATABASE_URL: 'postgresql://user:pass@ep-cool-forest.eu-central-1.aws.neon.tech/neondb?sslmode=disable',
        })
      );
      assert.throws(() =>
        buildPoolConfig({
          SQL_HOST: '10.0.0.1',
          SQL_USER: 'app',
          SQL_PASSWORD: 'pw',
          SQL_DB_NAME: 'db',
          DB_SSL_MODE: 'no-verify',
        })
      );

      const cloudSqlCfg = buildPoolConfig({
        SQL_HOST: '10.10.0.5',
        SQL_USER: 'app',
        SQL_PASSWORD: 'pw',
        SQL_DB_NAME: 'koeur',
      });
      assert.equal(cloudSqlCfg._mode, 'discrete_sql');
      assert.equal(cloudSqlCfg.host, '10.10.0.5');
      assert.equal(cloudSqlCfg.database, 'koeur');
      assert.equal(cloudSqlCfg._sslEnabled, false);
    });

    await test('12. OTP_ENCRYPTION_KEY is mandatory in production and strictly validated as 32 bytes', async () => {
      const validHex = crypto.randomBytes(32).toString('hex');
      const validBase64 = crypto.randomBytes(32).toString('base64');
      const validBase64Url = crypto.randomBytes(32).toString('base64url');

      assert.equal(parseStrictOtpEncryptionKey(validHex).length, 32);
      assert.equal(parseStrictOtpEncryptionKey(validBase64).length, 32);
      assert.equal(parseStrictOtpEncryptionKey(validBase64Url).length, 32);

      // Reject passphrases, short keys, invalid encodings
      assert.throws(() => parseStrictOtpEncryptionKey('mon-mot-de-passe-trop-faible'));
      assert.throws(() => parseStrictOtpEncryptionKey('abcd'));
      assert.throws(() => parseStrictOtpEncryptionKey(Buffer.alloc(16, 1).toString('base64')));

      // Production & unset NODE_ENV MUST fail if missing or invalid
      assert.throws(() => validateOtpEncryptionConfig({ NODE_ENV: 'production' }));
      assert.throws(() => validateOtpEncryptionConfig({ NODE_ENV: 'production', OTP_ENCRYPTION_KEY: 'invalid' }));
      assert.throws(() => validateOtpEncryptionConfig({}));

      // Valid key passes in production
      const prodOk = validateOtpEncryptionConfig({ NODE_ENV: 'production', OTP_ENCRYPTION_KEY: validHex });
      assert.equal(prodOk.mode, 'configured');
      assert.equal(prodOk.key.length, 32);

      // Explicit development / test allows ephemeral fallback
      const devFallback = validateOtpEncryptionConfig({ NODE_ENV: 'development' });
      assert.equal(devFallback.mode, 'ephemeral_dev');
      assert.equal(devFallback.key.length, 32);
    });

    await test('13. Database connectivity and required tables check pass (migration runner respects DDL privileges)', async () => {
      await verifyDatabaseConnection(pool);
      await verifyRequiredTablesExist(pool);

      const hasDdlEnv = Boolean(
        (process.env.MIGRATION_DATABASE_URL || '').trim() ||
          (process.env.DATABASE_URL || '').trim() ||
          (process.env.SQL_ADMIN_USER || '').trim()
      );

      if (hasDdlEnv) {
        const run1 = await runSqlMigrations(pool);
        const run2 = await runSqlMigrations(pool);
        assert.equal(run2.applied.length, 0);
        assert(run2.skipped.includes('0001_initial_financial_schema.sql'));
        assert(run1.applied.length + run1.skipped.length >= 1);
      } else {
        // Least-privilege runtime role in Cloud SQL should refuse DDL with a clear French message
        await assert.rejects(() => runSqlMigrations(pool), /Permissions insuffisantes/);
      }
    });

    await test('14. Daily report catch-up after suspension: due policy, send at wake-up, no duplicate on re-run', async () => {
      // --- Pure due-policy (no DB) ---
      assert.equal(previousLubumbashiDateKey('2026-01-01'), '2025-12-31');
      assert.equal(previousLubumbashiDateKey('2026-03-01'), '2026-02-28');
      const parts = (dateKey: string, hour: number, minute = 0) => ({ dateKey, hour, minute });
      // Today: due from 18:00 onwards, all evening (not only 18:00 sharp)
      assert.equal(isDailyReportDue('2026-06-15', parts('2026-06-15', 17, 59)), false);
      assert.equal(isDailyReportDue('2026-06-15', parts('2026-06-15', 18, 0)), true);
      assert.equal(isDailyReportDue('2026-06-15', parts('2026-06-15', 23, 45)), true);
      // Yesterday: catch-up window until 06:00 next day only
      assert.equal(isDailyReportDue('2026-06-14', parts('2026-06-15', 2, 0)), true);
      assert.equal(isDailyReportDue('2026-06-14', parts('2026-06-15', 5, 59)), true);
      assert.equal(isDailyReportDue('2026-06-14', parts('2026-06-15', 6, 0)), false);
      assert.equal(isDailyReportDue('2026-06-14', parts('2026-06-15', 18, 0)), false);
      // Older dates are never auto-dispatched
      assert.equal(isDailyReportDue('2026-06-10', parts('2026-06-15', 2, 0)), false);

      // --- End-to-end: instance wakes at 02:00 Lubumbashi, yesterday's report
      // was missed at 18:00 because the process was suspended (Render Free).
      // 2099-12-30T00:00:00Z = 02:00 on 2099-12-30 in Africa/Lubumbashi (UTC+2, no DST),
      // so yesterday (2099-12-29, testDateKeyCatchUp) is inside the catch-up window.
      macroDroidDailyReportCalls = 0;
      failDailyReportWebhook = false;
      const wake = new Date('2099-12-30T00:00:00.000Z');
      const first = await ensureDailyReportCaughtUp(wake);
      assert(first.checked.includes(testDateKeyCatchUp), 'catch-up must check yesterday first');
      assert(first.dispatched.includes(testDateKeyCatchUp), 'missed report must be sent at wake-up');
      assert.equal(macroDroidDailyReportCalls, 1, 'exactly one MacroDroid dispatch at wake-up');

      // Re-running the catch-up (next tick / health ping) must not duplicate
      const second = await ensureDailyReportCaughtUp(wake);
      assert.equal(macroDroidDailyReportCalls, 1, 'no duplicate dispatch on repeated catch-up');
      assert(!second.dispatched.includes(testDateKeyCatchUp));

      const [row] = await db
        .select()
        .from(dailyReports)
        .where(eq(dailyReports.dateKey, testDateKeyCatchUp))
        .limit(1);
      assert.equal(row.smsDispatchStatus, 'sent');
      assert.equal(row.dispatchAttempts, 1);
    });

    await test('15. Public /healthz is minimal and leaks no sensitive data', async () => {
      const res = await origFetch(`${baseUrl}/healthz`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(body.status, 'ok');
      assert.equal(typeof body.time, 'string');
      const serialized = JSON.stringify(body).toLowerCase();
      for (const forbidden of [
        'beneficiary',
        'macrodroidconfigured',
        'webhook',
        'secret',
        'admin',
        '0962159170',
      ]) {
        assert(!serialized.includes(forbidden), `/healthz must not expose "${forbidden}"`);
      }
    });

    await test('16. Internal gateway status requires admin; payment info requires auth', async () => {
      // Anonymous visitor: no beneficiary, no configuration, no catch-up trigger leak
      const anon = await origFetch(`${baseUrl}/api/gateway/status`);
      assert.equal(anon.status, 403);
      const anonBody = JSON.stringify(await anon.json()).toLowerCase();
      assert(!anonBody.includes('0962159170'), 'beneficiary number must not be public');
      assert(!anonBody.includes('beneficiarynumber'));

      // Authenticated non-admin user: still forbidden on internal diagnostics
      const userRes = await origFetch(`${baseUrl}/api/gateway/status`, {
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
      assert.equal(userRes.status, 403);

      // Payment info: anonymous -> 401, authenticated user -> beneficiary details
      const payAnon = await origFetch(`${baseUrl}/api/payment-info`);
      assert.equal(payAnon.status, 401);
      const payUser = await origFetch(`${baseUrl}/api/payment-info`, {
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
      assert.equal(payUser.status, 200);
      const payBody = (await payUser.json()) as { beneficiaryNumber?: string };
      assert.equal(payBody.beneficiaryNumber, '0962159170');
    });

    await test('17. PostgreSQL rate limiter allows normal calls then returns 429 beyond the limit', async () => {
      const bucket = `test17-${runId}`;
      const windowMs = 60_000;
      const now = Date.now();

      // Normal calls pass
      const first = await consumeRateLimit(bucket, `caller-${runId}`, 3, windowMs, now);
      assert.equal(first.allowed, true);
      assert.equal(first.count, 1);
      const second = await consumeRateLimit(bucket, `caller-${runId}`, 3, windowMs, now);
      assert.equal(second.allowed, true);
      assert.equal(second.count, 2);
      const third = await consumeRateLimit(bucket, `caller-${runId}`, 3, windowMs, now);
      assert.equal(third.allowed, true);
      // Beyond the limit: not allowed (the HTTP layer maps this to 429 + Retry-After)
      const fourth = await consumeRateLimit(bucket, `caller-${runId}`, 3, windowMs, now);
      assert.equal(fourth.allowed, false);
      assert.equal(fourth.count, 4);
      assert(fourth.retryAfterMs > 0 && fourth.retryAfterMs <= windowMs);

      // A different caller has its own bucket (hashed keys, no cross-talk)
      const other = await consumeRateLimit(bucket, `other-${runId}`, 3, windowMs, now);
      assert.equal(other.allowed, true);
      assert.equal(other.count, 1);

      // End-to-end on a public route: repeated calls eventually yield HTTP 429
      let saw429 = false;
      for (let i = 0; i < 130 && !saw429; i++) {
        const res = await origFetch(`${baseUrl}/healthz`);
        if (res.status === 429) {
          saw429 = true;
          assert(res.headers.get('retry-after'), '429 responses must carry Retry-After');
        } else {
          await res.text();
        }
      }
      assert(saw429, 'flooding /healthz beyond 120/min must eventually return 429');
    });
  } finally {
    globalThis.fetch = origFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      await cleanupTestPrefixData(trackedUserIds, trackedOrderIds, trackedTxRefs, trackedDateKeys);
    } catch (cleanErr) {
      console.error('Cleanup error:', (cleanErr as Error).message);
    }
    await pool.end();
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
