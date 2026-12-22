import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server';
import { isSafeWebhookUrl } from '../server/macrodroid';
import { serverStore } from '../server/store';

interface DispatchedEvent {
  url: string;
  event: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'librairie-koeur-test-'));
  const tmpStorePath = path.join(tmpDir, 'store.json');

  // Isolate env for deterministic real tests
  process.env.STORE_FILE_PATH = tmpStorePath;
  process.env.MACRODROID_WEBHOOK_URL = 'https://trigger.macrodroid.com/test-device/koeur';
  process.env.MACRODROID_SECRET = 'test-webhook-secret-123';
  process.env.ADMIN_API_SECRET = 'test-admin-secret-456';
  process.env.ADMIN_SMS_NUMBERS = '0970000001,0810000002';
  process.env.OTP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  serverStore.resetCache();

  // Stub outbound fetch ONLY to inspect MacroDroid webhook calls (keeping SSRF guard intact)
  const originalFetch = globalThis.fetch;
  const dispatched: DispatchedEvent[] = [];
  let failNextWebhookCount = 0;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith('https://trigger.macrodroid.com/')) {
      if (failNextWebhookCount > 0) {
        failNextWebhookCount--;
        return new Response(JSON.stringify({ error: 'gateway down' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const headerObj: Record<string, string> = {};
      if (init?.headers) {
        const h = new Headers(init.headers);
        h.forEach((v, k) => {
          headerObj[k.toLowerCase()] = v;
        });
      }
      dispatched.push({
        url: urlStr,
        event: String(parsedBody.event || ''),
        headers: headerObj,
        body: parsedBody,
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const mockVerifyIdToken = async (token: string) => {
    if (token === 'token-user-a-valid') {
      return { uid: 'user_a', email: 'clienta@example.com', emailVerified: true };
    }
    if (token === 'token-user-b-valid') {
      return { uid: 'user_b', email: 'clientb@example.com', emailVerified: true };
    }
    return null;
  };

  const app = createApp({ verifyIdToken: mockVerifyIdToken });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const passed: string[] = [];
  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed.push(name);
    console.log(`PASS: ${name}`);
  }

  try {
    // 1. SSRF guard intact
    await test('SSRF guard blocks localhost / 127.0.0.1 / metadata IPs', async () => {
      assert.equal(isSafeWebhookUrl('http://127.0.0.1:9999/hook'), null);
      assert.equal(isSafeWebhookUrl('http://localhost/hook'), null);
      assert.equal(isSafeWebhookUrl('http://169.254.169.254/latest/meta-data'), null);
      assert.equal(isSafeWebhookUrl('http://10.0.0.1/internal'), null);
      assert.ok(isSafeWebhookUrl('https://trigger.macrodroid.com/abc/koeur'));
    });

    // 2. Canonical catalog & no privateFileName leak
    await test('Catalog returns canonical 1 000 FC price without leaking privateFileName', async () => {
      const res = await originalFetch(`${baseUrl}/api/catalog`);
      assert.equal(res.status, 200);
      const data = (await res.json()) as { books: Record<string, unknown>[] };
      assert.ok(data.books.length >= 1);
      const first = data.books[0];
      assert.equal(first.id, 'comment-prier-dhm');
      assert.equal(first.priceFc, 1000);
      assert.equal('privateFileName' in first, false);
    });

    // 3. Gateway status hides secrets
    await test('Gateway status exposes boolean config flags without secrets', async () => {
      const res = await originalFetch(`${baseUrl}/api/gateway/status`);
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.equal(text.includes('test-webhook-secret-123'), false);
      const json = JSON.parse(text) as Record<string, unknown>;
      assert.equal(json.macroDroidConfigured, true);
      assert.equal(json.webhookSecretConfigured, true);
      assert.equal(json.adminNumbersConfigured, true);
      assert.equal(json.dailyReportHourLubumbashi, '18:00');
      assert.equal(json.beneficiaryName, 'Genny Mampasu');
      assert.equal(json.beneficiaryNumber, '0962159170');
    });

    // 4. Operator detection (high, ambiguous 091, unknown 088)
    await test('Operator detection distinguishes 097 (high), 091 (ambiguous), and 088 (unknown)', async () => {
      const r1 = await originalFetch(`${baseUrl}/api/operators/detect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '0971234567' }),
      });
      const j1 = (await r1.json()) as Record<string, unknown>;
      assert.equal(j1.detectedOperator, 'airtel');
      assert.equal(j1.requiresConfirmation, false);

      const r2 = await originalFetch(`${baseUrl}/api/operators/detect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '0911234567' }),
      });
      const j2 = (await r2.json()) as Record<string, unknown>;
      assert.equal(j2.detectedOperator, null);
      assert.equal(j2.confidence, 'ambiguous');
      assert.equal(j2.requiresConfirmation, true);
      assert.deepEqual(j2.alternatives, ['africell', 'orange']);

      const r3 = await originalFetch(`${baseUrl}/api/operators/detect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: '0881234567' }),
      });
      const j3 = (await r3.json()) as Record<string, unknown>;
      assert.equal(j3.detectedOperator, null);
      assert.equal(j3.confidence, 'unknown');
      assert.equal(j3.requiresConfirmation, true);
    });

    // 5. Reject unconfirmed ambiguous 091 order, accept when explicitly confirmed
    await test('Order rejects ambiguous 091 without explicit user confirmation', async () => {
      const res = await originalFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-user-a-valid',
        },
        body: JSON.stringify({
          phoneNumber: '0911234567',
          operator: 'africell',
          operatorConfirmedByUser: false,
          bookIds: ['comment-prier-dhm'],
          idempotencyKey: 'idem_ambig_091',
        }),
      });
      assert.equal(res.status, 400);
      const j = (await res.json()) as Record<string, unknown>;
      assert.equal(j.requiresOperatorConfirmation, true);
    });

    // 6. Persist-first order creation, ignore spoofed client price, idempotent replay
    let orderIdA = '';
    await test('Order creation uses server price (ignores spoofed price), persists BEFORE MacroDroid, and is idempotent', async () => {
      dispatched.length = 0;
      const payload = {
        phoneNumber: '0971234567',
        operator: 'airtel',
        operatorConfirmedByUser: true,
        bookIds: ['comment-prier-dhm'],
        totalAmountFc: 1, // spoofed price must be ignored!
        priceFc: 1,
        idempotencyKey: 'idem_order_a_001',
      };
      const res1 = await originalFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify(payload),
      });
      assert.equal(res1.status, 201);
      const j1 = (await res1.json()) as { order: { orderId: string; status: string; amountDueFc: number }; idempotentReplay: boolean; gatewayStatus: string };
      orderIdA = j1.order.orderId;
      assert.equal(j1.order.amountDueFc, 1000);
      assert.equal(j1.order.status, 'pending_payment');
      assert.equal(j1.gatewayStatus, 'sent');
      assert.equal(j1.idempotentReplay, false);
      assert.equal(dispatched.length, 1);
      assert.equal(dispatched[0].event, 'order_created');
      assert.equal(dispatched[0].body.orderId, orderIdA);
      // Verify order persisted on disk before notification completed
      assert.equal(fs.existsSync(tmpStorePath), true);

      // Replay exact same idempotencyKey -> returns same orderId, does NOT duplicate order or re-dispatch
      const res2 = await originalFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify(payload),
      });
      assert.equal(res2.status, 200);
      const j2 = (await res2.json()) as { order: { orderId: string }; idempotentReplay: boolean };
      assert.equal(j2.order.orderId, orderIdA);
      assert.equal(j2.idempotentReplay, true);
      assert.equal(dispatched.length, 1);
    });

    // 7. MacroDroid outage on order creation still persists order cleanly & allows retry
    await test('MacroDroid failure persists order as gatewayStatus=failed and retry-notification succeeds without duplicating', async () => {
      failNextWebhookCount = 3; // exceed MAX_RETRIES+1 (3 attempts)
      const res = await originalFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({
          phoneNumber: '0812223344',
          operator: 'vodacom',
          operatorConfirmedByUser: true,
          bookIds: ['comment-prier-dhm'],
          idempotencyKey: 'idem_fail_gw_001',
        }),
      });
      assert.equal(res.status, 201);
      const j = (await res.json()) as { order: { orderId: string; status: string }; gatewayStatus: string };
      assert.equal(j.order.status, 'pending_payment');
      assert.equal(j.gatewayStatus, 'failed');

      const retryRes = await originalFetch(`${baseUrl}/api/orders/${j.order.orderId}/retry-notification`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
      assert.equal(retryRes.status, 200);
      const retryJson = (await retryRes.json()) as { gatewayStatus: string };
      assert.equal(retryJson.gatewayStatus, 'sent');

      // Cancel that extra order cleanly
      const cancelRes = await originalFetch(`${baseUrl}/api/orders/${j.order.orderId}/cancel`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
      assert.equal(cancelRes.status, 200);
    });

    // 8. PDF access blocked before payment (401 unauth, 403 auth without entitlement)
    await test('PDF access returns 401 unauthenticated and 403 without verified paid entitlement', async () => {
      const rUnauth = await originalFetch(`${baseUrl}/api/books/comment-prier-dhm/pdf`);
      assert.equal(rUnauth.status, 401);

      const rNoEnt = await originalFetch(`${baseUrl}/api/books/comment-prier-dhm/pdf`, {
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
      assert.equal(rNoEnt.status, 403);
    });

    // 9. Payment confirmation webhook rejects invalid secret, outbound SMS, wrong phone, underpayment, expired order
    await test('Payment webhook enforces secret and routes outbound/mismatch/underpayment/expired SMS to manual_review without OTP', async () => {
      // Wrong secret -> 401
      const rBadSecret = await originalFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': 'wrong' },
        body: JSON.stringify({ orderId: orderIdA, payerPhone: '0971234567', amountReceivedFc: 1000, transactionRef: 'TXBAD' }),
      });
      assert.equal(rBadSecret.status, 401);

      // Outbound / payment request SMS -> manual_review (202)
      const rOutbound = await originalFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': 'test-webhook-secret-123' },
        body: JSON.stringify({
          orderId: orderIdA,
          payerPhone: '0971234567',
          amountReceivedFc: 1000,
          transactionRef: 'TXOUT1',
          smsDirection: 'outbound',
          messageType: 'payment_request',
        }),
      });
      assert.equal(rOutbound.status, 202);
      const jOut = (await rOutbound.json()) as { status: string };
      assert.equal(jOut.status, 'manual_review');

      // Wrong payer phone -> manual_review
      const rWrongPhone = await originalFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': 'test-webhook-secret-123' },
        body: JSON.stringify({
          orderId: orderIdA,
          payerPhone: '0999999999',
          amountReceivedFc: 1000,
          transactionRef: 'TXPHONE1',
          smsDirection: 'inbound',
          messageType: 'credit_received',
        }),
      });
      assert.equal(rWrongPhone.status, 202);
      assert.equal(((await rWrongPhone.json()) as { status: string }).status, 'manual_review');

      // Underpayment -> manual_review
      const rUnder = await originalFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': 'test-webhook-secret-123' },
        body: JSON.stringify({
          orderId: orderIdA,
          payerPhone: '0971234567',
          amountReceivedFc: 500,
          transactionRef: 'TXUNDER1',
          smsDirection: 'inbound',
          messageType: 'credit_received',
        }),
      });
      assert.equal(rUnder.status, 202);
      assert.equal(((await rUnder.json()) as { status: string }).status, 'manual_review');

      // Expired order -> manual_review
      const expOrderRes = await originalFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-b-valid' },
        body: JSON.stringify({
          phoneNumber: '0841112233',
          operator: 'orange',
          operatorConfirmedByUser: true,
          bookIds: ['comment-prier-dhm'],
          idempotencyKey: 'idem_exp_b_001',
        }),
      });
      const expOrderId = ((await expOrderRes.json()) as { order: { orderId: string } }).order.orderId;
      await serverStore.mutate((s) => {
        s.orders[expOrderId].expiresAtMs = Date.now() - 1000;
      });
      const rExpPay = await originalFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': 'test-webhook-secret-123' },
        body: JSON.stringify({
          orderId: expOrderId,
          payerPhone: '0841112233',
          amountReceivedFc: 1000,
          transactionRef: 'TXEXP1',
          smsDirection: 'inbound',
          messageType: 'credit_received',
        }),
      });
      assert.equal(rExpPay.status, 202);
      assert.equal(((await rExpPay.json()) as { status: string }).status, 'manual_review');
    });

    // 10. Valid payment WITH SURPLUS (2 500 FC for 1 000 FC order -> 1 500 FC surplus) + duplicate transactionRef idempotency
    let otpCodeA = '';
    let surplusIdA = '';
    await test('Valid overpayment confirms order, creates 1 500 FC surplus, stores hashed OTP only, and deduplicates transactionRef', async () => {
      dispatched.length = 0;
      const res = await originalFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': 'test-webhook-secret-123' },
        body: JSON.stringify({
          orderId: orderIdA,
          payerPhone: '+243 97 123 4567', // test normalization!
          amountReceivedFc: 2500,
          transactionRef: 'tx-surplus-001',
          smsDirection: 'inbound',
          messageType: 'credit_received',
        }),
      });
      assert.equal(res.status, 200);
      const j = (await res.json()) as { status: string; orderId: string; surplusFc: number; surplusId: string; smsDeliveryStatus: string };
      assert.equal(j.status, 'confirmed_with_surplus');
      assert.equal(j.orderId, orderIdA);
      assert.equal(j.surplusFc, 1500);
      assert.equal(j.smsDeliveryStatus, 'sent');
      assert.equal('otp' in j, false);
      assert.equal('code' in j, false);
      surplusIdA = j.surplusId;

      // Capture dispatched OTP SMS
      const smsEvent = dispatched.find((d) => d.event === 'send_unlock_code');
      assert.ok(smsEvent, 'Expected send_unlock_code MacroDroid dispatch');
      const match = String(smsEvent.body.smsText || '').match(/\b([0-9]{6})\b/);
      assert.ok(match, 'Expected 6-digit OTP in dispatched SMS text');
      otpCodeA = match[1];

      // Confirm NO plaintext OTP stored on disk AND encryptedOtpForRetry wiped after sent
      const rawDisk = fs.readFileSync(tmpStorePath, 'utf-8');
      assert.equal(rawDisk.includes(otpCodeA), false, 'Plaintext OTP must never be persisted');
      const storedOrder = await serverStore.read((s) => s.orders[orderIdA]);
      assert.ok(storedOrder.otpHash && storedOrder.otpSalt);
      assert.equal(storedOrder.encryptedOtpForRetry, undefined);

      // Replay exact same transactionRef -> idempotent, NO second OTP generated or dispatched
      const dupRes = await originalFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': 'test-webhook-secret-123' },
        body: JSON.stringify({
          orderId: orderIdA,
          payerPhone: '0971234567',
          amountReceivedFc: 2500,
          transactionRef: 'TX-SURPLUS-001',
          smsDirection: 'inbound',
          messageType: 'credit_received',
        }),
      });
      assert.equal(dupRes.status, 200);
      const dupJson = (await dupRes.json()) as { duplicate: boolean };
      assert.equal(dupJson.duplicate, true);
      assert.equal(dispatched.filter((d) => d.event === 'send_unlock_code').length, 1);
    });

    // 11. OTP security: cross-user 403, PDF still 403 before OTP, 5 wrong tries -> 429 lockout, reset lockout, valid code -> single-use unlock + PDF 200
    await test('OTP verification enforces ownership (403), rate limit lockout (429), single-use invalidation (409), and unlocks PDF (200)', async () => {
      // Cross-user attempt -> 403
      const rCross = await originalFetch(`${baseUrl}/api/orders/${orderIdA}/verify-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-b-valid' },
        body: JSON.stringify({ code: otpCodeA }),
      });
      assert.equal(rCross.status, 403);

      // PDF still blocked before OTP validated!
      const rPdfBefore = await originalFetch(`${baseUrl}/api/books/comment-prier-dhm/pdf`, {
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
      assert.equal(rPdfBefore.status, 403);

      // Wrong code 5 times -> lockout 429
      const wrongCode = otpCodeA === '000000' ? '111111' : '000000';
      for (let i = 1; i <= 4; i++) {
        const rw = await originalFetch(`${baseUrl}/api/orders/${orderIdA}/verify-code`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
          body: JSON.stringify({ code: wrongCode }),
        });
        assert.equal(rw.status, 400);
      }
      const rLock = await originalFetch(`${baseUrl}/api/orders/${orderIdA}/verify-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({ code: wrongCode }),
      });
      assert.equal(rLock.status, 429);

      // Simulate lockout expiry for real success verification test
      await serverStore.mutate((s) => {
        s.orders[orderIdA].otpLockedUntilMs = Date.now() - 1000;
      });

      const rOk = await originalFetch(`${baseUrl}/api/orders/${orderIdA}/verify-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({ code: otpCodeA }),
      });
      assert.equal(rOk.status, 200);
      const okJson = (await rOk.json()) as { unlockedBookIds: string[] };
      assert.deepEqual(okJson.unlockedBookIds, ['comment-prier-dhm']);

      // Reuse same OTP -> 409
      const rReuse = await originalFetch(`${baseUrl}/api/orders/${orderIdA}/verify-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({ code: otpCodeA }),
      });
      assert.equal(rReuse.status, 409);

      // PDF now streams with private no-store headers!
      const rPdfAfter = await originalFetch(`${baseUrl}/api/books/comment-prier-dhm/pdf`, {
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
      assert.equal(rPdfAfter.status, 200);
      assert.equal(rPdfAfter.headers.get('content-type'), 'application/pdf');
      assert.ok((rPdfAfter.headers.get('cache-control') || '').includes('no-store'));
      assert.equal(rPdfAfter.headers.get('x-content-type-options'), 'nosniff');
      const pdfBytes = await rPdfAfter.arrayBuffer();
      assert.ok(pdfBytes.byteLength > 100_000, 'Expected real PDF bytes');
    });

    // 12. Surplus Option A (use_credit) + 100% credit checkout + double-choice prevention + refund Option B + admin fee completion
    await test('Surplus Option A funds a credit-paid order and prevents double-processing', async () => {
      const rUse = await originalFetch(`${baseUrl}/api/surplus/${surplusIdA}/choose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({ choice: 'use_credit' }),
      });
      assert.equal(rUse.status, 200);
      const jUse = (await rUse.json()) as { creditBalanceFc: number };
      assert.equal(jUse.creditBalanceFc, 1500);

      // Trying to switch same surplus to refund must return 409!
      const rDouble = await originalFetch(`${baseUrl}/api/surplus/${surplusIdA}/choose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({ choice: 'request_refund' }),
      });
      assert.equal(rDouble.status, 409);

      // Spend 1 000 FC credit on a new order -> 0 FC cash due, paid immediately, 500 FC remaining
      const rCreditOrder = await originalFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-a-valid' },
        body: JSON.stringify({
          phoneNumber: '0971234567',
          operator: 'airtel',
          operatorConfirmedByUser: true,
          bookIds: ['comment-prier-dhm'],
          applyCreditFc: 1000,
          idempotencyKey: 'idem_credit_buy_001',
        }),
      });
      assert.equal(rCreditOrder.status, 201);
      const jCO = (await rCreditOrder.json()) as { order: { status: string; amountDueFc: number; creditAppliedFc: number } };
      assert.equal(jCO.order.status, 'paid');
      assert.equal(jCO.order.amountDueFc, 0);
      assert.equal(jCO.order.creditAppliedFc, 1000);

      const rOverview = await originalFetch(`${baseUrl}/api/me/overview`, {
        headers: { Authorization: 'Bearer token-user-a-valid' },
      });
      const ov = (await rOverview.json()) as { creditBalanceFc: number };
      assert.equal(ov.creditBalanceFc, 500);
    });

    // 13. Surplus Option B (request_refund) + admin completion with fees
    await test('Surplus Option B reserves credit atomically and admin completes refund with fees', async () => {
      const rNewOrder = await originalFetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-b-valid' },
        body: JSON.stringify({
          phoneNumber: '0845556677',
          operator: 'orange',
          operatorConfirmedByUser: true,
          bookIds: ['comment-prier-dhm'],
          idempotencyKey: 'idem_b_refund_001',
        }),
      });
      const oB = ((await rNewOrder.json()) as { order: { orderId: string } }).order.orderId;

      const rPayB = await originalFetch(`${baseUrl}/api/macrodroid/payment-confirmed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MacroDroid-Secret': 'test-webhook-secret-123' },
        body: JSON.stringify({
          orderId: oB,
          payerPhone: '0845556677',
          amountReceivedFc: 3000, // 2 000 FC surplus
          transactionRef: 'TX-B-REF-001',
          smsDirection: 'inbound',
          messageType: 'credit_received',
        }),
      });
      const surB = ((await rPayB.json()) as { surplusId: string }).surplusId;

      const rRefReq = await originalFetch(`${baseUrl}/api/surplus/${surB}/choose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-b-valid' },
        body: JSON.stringify({ choice: 'request_refund' }),
      });
      assert.equal(rRefReq.status, 200);
      const jRef = (await rRefReq.json()) as { refundId: string; creditBalanceFc: number };
      assert.equal(jRef.creditBalanceFc, 0); // atomically reserved!

      // Admin completes refund with 200 FC fee -> net 1 800 FC
      const rComplete = await originalFetch(`${baseUrl}/api/admin/refunds/${jRef.refundId}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': 'test-admin-secret-456' },
        body: JSON.stringify({ transferFeeFc: 200, note: 'Remboursé via Airtel' }),
      });
      assert.equal(rComplete.status, 200);
      const jComp = (await rComplete.json()) as { refund: { netRefundedFc: number; transferFeeFc: number } };
      assert.equal(jComp.refund.netRefundedFc, 1800);
      assert.equal(jComp.refund.transferFeeFc, 200);
    });

    // 14. Daily report 18:00 Lubumbashi metrics + admin auth protection + idempotent dispatch
    await test('Daily report enforces admin auth, separates revenue/cash/credits/surplus/fees accurately, and dispatches idempotently', async () => {
      const rNoAuth = await originalFetch(`${baseUrl}/api/admin/daily-report`);
      assert.equal(rNoAuth.status, 403);

      dispatched.length = 0;
      const rSend1 = await originalFetch(`${baseUrl}/api/admin/daily-report/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': 'test-admin-secret-456' },
        body: JSON.stringify({}),
      });
      assert.equal(rSend1.status, 200);
      const j1 = (await rSend1.json()) as {
        report: {
          paidOrdersCount: number;
          booksSoldCount: number;
          totalSalesAmountFc: number;
          totalCollectedAmountFc: number;
          creditsStillOwedFc: number;
          surplusReceivedFc: number;
          refundsRequestedFc: number;
          refundsCompletedFc: number;
          totalFeesFc: number;
          expiredOrdersCount: number;
          pendingManualReviewCount: number;
          smsDispatchStatus: string;
        };
      };
      // 3 paid orders (orderA 1000 + creditOrder 1000 + orderB 1000) = 3 000 FC CA
      assert.equal(j1.report.paidOrdersCount, 3);
      assert.equal(j1.report.booksSoldCount, 3);
      assert.equal(j1.report.totalSalesAmountFc, 3000);
      // Actual cash collected: 2 500 (orderA) + 0 (credit) + 3 000 (orderB) = 5 500 FC
      assert.equal(j1.report.totalCollectedAmountFc, 5500);
      // Surplus received: 1 500 + 2 000 = 3 500 FC
      assert.equal(j1.report.surplusReceivedFc, 3500);
      // Credits still owed: 500 FC (user_a) + 0 FC (user_b refunded)
      assert.equal(j1.report.creditsStillOwedFc, 500);
      // Refund requested 2 000 FC, completed net 1 800 FC, fees 200 FC
      assert.equal(j1.report.refundsRequestedFc, 2000);
      assert.equal(j1.report.refundsCompletedFc, 1800);
      assert.equal(j1.report.totalFeesFc, 200);
      assert.equal(j1.report.expiredOrdersCount, 1);
      assert.equal(j1.report.pendingManualReviewCount, 4);
      assert.equal(j1.report.smsDispatchStatus, 'sent');
      assert.equal(dispatched.filter((d) => d.event === 'daily_report').length, 1);

      // Re-sending same day without force=true is idempotent (no duplicate MacroDroid dispatch)
      const rSend2 = await originalFetch(`${baseUrl}/api/admin/daily-report/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': 'test-admin-secret-456' },
        body: JSON.stringify({}),
      });
      assert.equal(rSend2.status, 200);
      assert.equal(dispatched.filter((d) => d.event === 'daily_report').length, 1);
    });

    console.log(`\nALL ${passed.length} TESTS PASSED.`);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
    serverStore.resetCache();
  }
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
