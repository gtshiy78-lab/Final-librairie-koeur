import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export interface OrderBookJson {
  id: string;
  title: string;
  priceFc: number;
}

export interface EncryptedOtpJson {
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface SurplusClientSummaryJson {
  surplusId: string;
  orderId: string;
  payerPhone: string;
  surplusFc: number;
  createdAtIso: string;
}

export const users = pgTable('users', {
  uid: text('uid').primaryKey(),
  email: text('email').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const orders = pgTable(
  'orders',
  {
    orderId: text('order_id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'restrict' }),
    userEmail: text('user_email'),
    idempotencyKey: text('idempotency_key').notNull(),
    phoneNumber: text('phone_number').notNull(),
    operator: text('operator').notNull(),
    operatorConfirmedByUser: boolean('operator_confirmed_by_user').notNull().default(false),
    operatorConfidence: text('operator_confidence').notNull(),
    booksJson: jsonb('books_json').$type<OrderBookJson[]>().notNull(),
    bookIdsJson: jsonb('book_ids_json').$type<string[]>().notNull(),
    quantity: integer('quantity').notNull(),
    subtotalFc: integer('subtotal_fc').notNull(),
    creditAppliedFc: integer('credit_applied_fc').notNull().default(0),
    amountDueFc: integer('amount_due_fc').notNull(),
    beneficiaryName: text('beneficiary_name').notNull(),
    beneficiaryNumber: text('beneficiary_number').notNull(),
    status: text('status').notNull(),
    gatewayStatus: text('gateway_status').notNull(),
    gatewayAttempts: integer('gateway_attempts').notNull().default(0),
    gatewayLastAttemptAtIso: text('gateway_last_attempt_at_iso'),
    gatewayLastError: text('gateway_last_error'),
    createdAtIso: text('created_at_iso').notNull(),
    createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
    expiresAtIso: text('expires_at_iso').notNull(),
    expiresAtMs: bigint('expires_at_ms', { mode: 'number' }).notNull(),
    updatedAtIso: text('updated_at_iso').notNull(),
    // Unique payment reference prevents one Mobile Money transaction from paying two orders
    transactionRef: text('transaction_ref').unique(),
    amountReceivedFc: integer('amount_received_fc'),
    payerPhone: text('payer_phone'),
    confirmedAtIso: text('confirmed_at_iso'),
    // OTP stored strictly as scrypt hash + salt (never plaintext)
    otpHash: text('otp_hash'),
    otpSalt: text('otp_salt'),
    otpGeneratedAtIso: text('otp_generated_at_iso'),
    otpAttempts: integer('otp_attempts').notNull().default(0),
    otpLockedUntilMs: bigint('otp_locked_until_ms', { mode: 'number' }),
    otpUsed: boolean('otp_used').notNull().default(false),
    otpVerifiedAtIso: text('otp_verified_at_iso'),
    smsDeliveryStatus: text('sms_delivery_status').notNull().default('not_generated'),
    smsAttempts: integer('sms_attempts').notNull().default(0),
    smsLastAttemptAtIso: text('sms_last_attempt_at_iso'),
    smsLastError: text('sms_last_error'),
    encryptedOtpForRetryJson: jsonb('encrypted_otp_for_retry_json').$type<EncryptedOtpJson | null>(),
  },
  (table) => [
    uniqueIndex('orders_user_idempotency_uidx').on(table.userId, table.idempotencyKey),
    index('orders_user_created_idx').on(table.userId, table.createdAtMs),
    index('orders_phone_status_idx').on(table.phoneNumber, table.status),
    check('orders_quantity_pos_chk', sql`${table.quantity} > 0`),
    check('orders_subtotal_nonneg_chk', sql`${table.subtotalFc} >= 0`),
    check('orders_credit_nonneg_chk', sql`${table.creditAppliedFc} >= 0`),
    check('orders_due_nonneg_chk', sql`${table.amountDueFc} >= 0`),
    check('orders_due_formula_chk', sql`${table.amountDueFc} = ${table.subtotalFc} - ${table.creditAppliedFc}`),
    check('orders_otp_attempts_nonneg_chk', sql`${table.otpAttempts} >= 0`),
    check(
      'orders_status_chk',
      sql`${table.status} IN ('pending_payment', 'paid', 'expired', 'cancelled', 'manual_review')`
    ),
  ]
);

export const mobileMoneyTransactions = pgTable(
  'mobile_money_transactions',
  {
    transactionRef: text('transaction_ref').primaryKey(),
    orderId: text('order_id').references(() => orders.orderId, { onDelete: 'restrict' }),
    smsDirection: text('sms_direction').notNull(),
    smsSender: text('sms_sender').notNull().default(''),
    rawSmsText: text('raw_sms_text').notNull().default(''),
    messageType: text('message_type').notNull().default(''),
    payerPhone: text('payer_phone').notNull(),
    amountReceivedFc: integer('amount_received_fc').notNull(),
    outcome: text('outcome').notNull(),
    reason: text('reason'),
    receivedAtIso: text('received_at_iso').notNull(),
    processedAtIso: text('processed_at_iso').notNull(),
  },
  (table) => [
    index('mm_tx_order_idx').on(table.orderId),
    check('mm_tx_amount_pos_chk', sql`${table.amountReceivedFc} > 0`),
    check(
      'mm_tx_outcome_chk',
      sql`${table.outcome} IN ('confirmed', 'confirmed_with_surplus', 'manual_review')`
    ),
  ]
);

export const entitlements = pgTable(
  'entitlements',
  {
    entitlementKey: text('entitlement_key').primaryKey(), // `${userId}::${bookId}`
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'restrict' }),
    bookId: text('book_id').notNull(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.orderId, { onDelete: 'restrict' }),
    status: text('status').notNull().default('active'),
    unlockedAtIso: text('unlocked_at_iso').notNull(),
  },
  (table) => [
    uniqueIndex('entitlements_user_book_uidx').on(table.userId, table.bookId),
    check('entitlements_status_chk', sql`${table.status} IN ('active', 'revoked')`),
  ]
);

export const surplusRecords = pgTable(
  'surplus_records',
  {
    surplusId: text('surplus_id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'restrict' }),
    orderId: text('order_id')
      .notNull()
      .unique()
      .references(() => orders.orderId, { onDelete: 'restrict' }),
    transactionRef: text('transaction_ref').notNull().unique(),
    payerPhone: text('payer_phone').notNull(),
    expectedAmountFc: integer('expected_amount_fc').notNull(),
    amountReceivedFc: integer('amount_received_fc').notNull(),
    surplusFc: integer('surplus_fc').notNull(),
    remainingFc: integer('remaining_fc').notNull(),
    status: text('status').notNull(),
    choice: text('choice'),
    createdAtIso: text('created_at_iso').notNull(),
    updatedAtIso: text('updated_at_iso').notNull(),
  },
  (table) => [
    index('surplus_user_idx').on(table.userId),
    check('surplus_expected_nonneg_chk', sql`${table.expectedAmountFc} >= 0`),
    check('surplus_received_pos_chk', sql`${table.amountReceivedFc} > 0`),
    check('surplus_amount_pos_chk', sql`${table.surplusFc} > 0`),
    check('surplus_remaining_nonneg_chk', sql`${table.remainingFc} >= 0`),
    check(
      'surplus_status_chk',
      sql`${table.status} IN ('available', 'applied_to_credit', 'refund_requested', 'refund_completed')`
    ),
  ]
);

export const creditLedger = pgTable(
  'credit_ledger',
  {
    entryId: text('entry_id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'restrict' }),
    type: text('type').notNull(),
    amountFc: integer('amount_fc').notNull(),
    orderId: text('order_id'),
    surplusId: text('surplus_id'),
    refundId: text('refund_id'),
    // Unique tag guarantees each financial event (surplus credit, refund reserve, cancel restore, etc.) posts at most once
    idempotencyTag: text('idempotency_tag').unique(),
    description: text('description').notNull(),
    createdAtIso: text('created_at_iso').notNull(),
  },
  (table) => [
    index('credit_ledger_user_idx').on(table.userId),
    check(
      'credit_ledger_type_chk',
      sql`${table.type} IN ('surplus_credit', 'credit_used', 'refund_reserved', 'refund_completed', 'refund_rejected_restored')`
    ),
  ]
);

export const refundRequests = pgTable(
  'refund_requests',
  {
    refundId: text('refund_id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'restrict' }),
    // Unique surplus_id strictly prevents double refund requests for the same surplus
    surplusId: text('surplus_id')
      .notNull()
      .unique()
      .references(() => surplusRecords.surplusId, { onDelete: 'restrict' }),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.orderId, { onDelete: 'restrict' }),
    payerPhone: text('payer_phone').notNull(),
    requestedAmountFc: integer('requested_amount_fc').notNull(),
    transferFeeFc: integer('transfer_fee_fc').notNull().default(0),
    netRefundedFc: integer('net_refunded_fc').notNull(),
    status: text('status').notNull(),
    createdAtIso: text('created_at_iso').notNull(),
    completedAtIso: text('completed_at_iso'),
    note: text('note'),
  },
  (table) => [
    index('refund_requests_user_idx').on(table.userId),
    check('refund_requested_pos_chk', sql`${table.requestedAmountFc} > 0`),
    check('refund_fee_nonneg_chk', sql`${table.transferFeeFc} >= 0`),
    check('refund_net_nonneg_chk', sql`${table.netRefundedFc} >= 0`),
    check('refund_formula_chk', sql`${table.netRefundedFc} = ${table.requestedAmountFc} - ${table.transferFeeFc}`),
    check('refund_status_chk', sql`${table.status} IN ('requested', 'completed', 'rejected')`),
  ]
);

export const notifications = pgTable(
  'notifications',
  {
    notificationId: text('notification_id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.uid, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    message: text('message').notNull(),
    isRead: boolean('is_read').notNull().default(false),
    createdAtIso: text('created_at_iso').notNull(),
  },
  (table) => [index('notifications_user_idx').on(table.userId)]
);

export const manualReviews = pgTable(
  'manual_reviews',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id'),
    transactionRef: text('transaction_ref'),
    smsDirection: text('sms_direction'),
    smsSender: text('sms_sender'),
    rawSmsText: text('raw_sms_text'),
    payerPhone: text('payer_phone').notNull(),
    amountReceivedFc: integer('amount_received_fc'),
    expectedAmountFc: integer('expected_amount_fc'),
    reason: text('reason').notNull(),
    messageType: text('message_type'),
    receivedAtIso: text('received_at_iso').notNull(),
    createdAtIso: text('created_at_iso').notNull(),
    status: text('status').notNull().default('open'),
    resolutionNote: text('resolution_note'),
  },
  (table) => [
    index('manual_reviews_status_idx').on(table.status),
    check('manual_reviews_status_chk', sql`${table.status} IN ('open', 'resolved', 'rejected')`),
  ]
);

export const dailyReports = pgTable(
  'daily_reports',
  {
    dateKey: text('date_key').primaryKey(), // YYYY-MM-DD in Africa/Lubumbashi
    timezone: text('timezone').notNull().default('Africa/Lubumbashi'),
    generatedAtIso: text('generated_at_iso').notNull(),
    ordersCount: integer('orders_count').notNull().default(0),
    paidOrdersCount: integer('paid_orders_count').notNull().default(0),
    booksSoldCount: integer('books_sold_count').notNull().default(0),
    totalSalesAmountFc: integer('total_sales_amount_fc').notNull().default(0),
    totalCollectedAmountFc: integer('total_collected_amount_fc').notNull().default(0),
    creditsStillOwedFc: integer('credits_still_owed_fc').notNull().default(0),
    surplusReceivedFc: integer('surplus_received_fc').notNull().default(0),
    surplusClientsJson: jsonb('surplus_clients_json').$type<SurplusClientSummaryJson[]>().notNull(),
    refundsRequestedCount: integer('refunds_requested_count').notNull().default(0),
    refundsRequestedFc: integer('refunds_requested_fc').notNull().default(0),
    refundsCompletedCount: integer('refunds_completed_count').notNull().default(0),
    refundsCompletedFc: integer('refunds_completed_fc').notNull().default(0),
    totalFeesFc: integer('total_fees_fc').notNull().default(0),
    expiredOrdersCount: integer('expired_orders_count').notNull().default(0),
    pendingManualReviewCount: integer('pending_manual_review_count').notNull().default(0),
    anomaliesJson: jsonb('anomalies_json').$type<string[]>().notNull(),
    smsDispatchStatus: text('sms_dispatch_status').notNull().default('not_configured'),
    dispatchLockOwner: text('dispatch_lock_owner'),
    dispatchLockedUntilMs: bigint('dispatch_locked_until_ms', { mode: 'number' }),
    dispatchAttempts: integer('dispatch_attempts').notNull().default(0),
    lastError: text('last_error'),
    sentAtIso: text('sent_at_iso'),
  },
  (table) => [
    check(
      'daily_reports_status_chk',
      sql`${table.smsDispatchStatus} IN ('not_configured', 'sending', 'sent', 'failed')`
    ),
  ]
);

export const anomalies = pgTable('anomalies', {
  id: text('id').primaryKey(),
  orderId: text('order_id'),
  message: text('message').notNull(),
  createdAtIso: text('created_at_iso').notNull(),
});

export interface BookChapterJson {
  number: number;
  title: string;
  page: number;
}

/**
 * Canonical book catalog stored in PostgreSQL.
 * `privateFileName` is server-only (PDF on disk under private/books/) and is
 * NEVER exposed through the public catalog API. Rows are seeded idempotently
 * from server/catalog.ts (CANONICAL_BOOKS) at startup when the table is empty.
 */
export const books = pgTable(
  'books',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    originalTitle: text('original_title').notNull().default(''),
    author: text('author').notNull().default(''),
    publisher: text('publisher').notNull().default(''),
    firstPublishedYear: integer('first_published_year').notNull().default(0),
    printingInfo: text('printing_info').notNull().default(''),
    translator: text('translator').notNull().default(''),
    isbn: text('isbn').notNull().default(''),
    pageCount: integer('page_count').notNull().default(0),
    priceFc: integer('price_fc').notNull(),
    category: text('category').notNull().default(''),
    coverUrl: text('cover_url').notNull().default(''),
    bibleVersionNote: text('bible_version_note').notNull().default(''),
    description: text('description').notNull().default(''),
    chaptersJson: jsonb('chapters_json').$type<BookChapterJson[]>().notNull().default([]),
    privateFileName: text('private_file_name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('books_price_pos_chk', sql`${table.priceFc} > 0`),
    check('books_pages_nonneg_chk', sql`${table.pageCount} >= 0`),
  ]
);
