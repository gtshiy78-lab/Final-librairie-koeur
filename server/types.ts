export type MobileMoneyOperatorId = 'airtel' | 'vodacom' | 'orange' | 'africell';

export type OrderStatus = 'pending_payment' | 'paid' | 'expired' | 'cancelled' | 'manual_review';
export type GatewayStatus = 'not_configured' | 'pending' | 'sent' | 'failed';
export type SmsDeliveryStatus = 'not_generated' | 'not_configured' | 'pending' | 'sent' | 'failed';
export type SurplusStatus = 'available' | 'applied_to_credit' | 'refund_requested' | 'refund_completed';
export type RefundStatus = 'requested' | 'completed' | 'rejected';

export interface CanonicalBook {
  id: string;
  title: string;
  originalTitle: string;
  author: string;
  publisher: string;
  firstPublishedYear: number;
  printingInfo: string;
  translator: string;
  isbn: string;
  pageCount: number;
  priceFc: number;
  category: string;
  coverUrl: string;
  bibleVersionNote: string;
  description: string;
  chapters: { number: number; title: string; page: number }[];
  privateFileName: string;
}

export interface ServerOrderBookItem {
  id: string;
  title: string;
  priceFc: number;
}

export interface ServerOrder {
  orderId: string;
  idempotencyKey: string;
  userId: string;
  userEmail?: string;
  phoneNumber: string;
  operator: MobileMoneyOperatorId;
  operatorConfirmedByUser: boolean;
  operatorConfidence: 'high' | 'ambiguous' | 'unknown';
  books: ServerOrderBookItem[];
  bookIds: string[];
  quantity: number;
  /** Canonical sum of book prices before any credit deduction (Chiffre d'affaires) */
  subtotalFc: number;
  /** Verified customer credit deducted at checkout (Option A) */
  creditAppliedFc: number;
  /** Cash amount expected via Mobile Money (subtotalFc - creditAppliedFc) */
  amountDueFc: number;
  /** Back-compat alias kept equal to amountDueFc for existing clients */
  totalAmountFc: number;
  beneficiaryName: string;
  beneficiaryNumber: string;
  status: OrderStatus;
  gatewayStatus: GatewayStatus;
  gatewayAttempts: number;
  gatewayLastAttemptAtIso?: string;
  gatewayLastError?: string;
  createdAtIso: string;
  createdAtMs: number;
  expiresAtIso: string;
  expiresAtMs: number;
  updatedAtIso: string;
  /** Payment confirmation fields (populated ONLY on verified inbound payment SMS) */
  transactionRef?: string;
  amountReceivedFc?: number;
  payerPhone?: string;
  confirmedAtIso?: string;
  /** OTP security fields (populated ONLY after confirmed payment; NEVER plaintext) */
  otpHash?: string;
  otpSalt?: string;
  otpGeneratedAtIso?: string;
  otpAttempts: number;
  otpLockedUntilMs?: number;
  otpUsed: boolean;
  otpVerifiedAtIso?: string;
  smsDeliveryStatus: SmsDeliveryStatus;
  smsAttempts: number;
  smsLastAttemptAtIso?: string;
  smsLastError?: string;
  /** AES-256-GCM encrypted OTP strictly for retrying an undelivered SMS without creating a second code; wiped once sent or used */
  encryptedOtpForRetry?: {
    iv: string;
    tag: string;
    ciphertext: string;
  };
}

export interface ServerEntitlement {
  key: string; // `${userId}::${bookId}`
  userId: string;
  bookId: string;
  orderId: string;
  status: 'active' | 'revoked';
  unlockedAtIso: string;
}

export interface ProcessedTransaction {
  transactionRef: string; // Normalized uppercase unique reference
  orderId?: string;
  payerPhone: string;
  amountReceivedFc: number;
  outcome: 'confirmed' | 'confirmed_with_surplus' | 'manual_review';
  reason?: string;
  receivedAtIso: string;
  processedAtIso: string;
}

export interface ManualReviewItem {
  id: string;
  orderId?: string;
  transactionRef?: string;
  payerPhone: string;
  amountReceivedFc?: number;
  expectedAmountFc?: number;
  reason: string;
  smsDirection?: string;
  messageType?: string;
  receivedAtIso: string;
  createdAtIso: string;
  status: 'open' | 'resolved' | 'rejected';
  resolutionNote?: string;
}

export interface SurplusRecord {
  surplusId: string;
  userId: string;
  orderId: string;
  transactionRef: string;
  payerPhone: string;
  expectedAmountFc: number;
  amountReceivedFc: number;
  surplusFc: number;
  remainingFc: number;
  status: SurplusStatus;
  choice?: 'use_credit' | 'request_refund';
  createdAtIso: string;
  updatedAtIso: string;
}

export interface CreditLedgerEntry {
  entryId: string;
  userId: string;
  type: 'surplus_credit' | 'credit_used' | 'refund_reserved' | 'refund_completed' | 'refund_rejected_restored';
  amountFc: number; // positive credit, negative debit
  orderId?: string;
  surplusId?: string;
  refundId?: string;
  description: string;
  createdAtIso: string;
}

export interface RefundRequestRecord {
  refundId: string;
  userId: string;
  surplusId: string;
  orderId: string;
  payerPhone: string;
  requestedAmountFc: number;
  transferFeeFc: number;
  netRefundedFc: number;
  status: RefundStatus;
  createdAtIso: string;
  completedAtIso?: string;
  note?: string;
}

export interface ServerNotification {
  notificationId: string;
  userId: string;
  title: string;
  message: string;
  isRead: boolean;
  createdAtIso: string;
}

export interface DailyReportRecord {
  dateKey: string; // YYYY-MM-DD in Africa/Lubumbashi
  timezone: 'Africa/Lubumbashi';
  generatedAtIso: string;
  ordersCount: number;
  paidOrdersCount: number;
  booksSoldCount: number;
  totalSalesAmountFc: number;
  totalCollectedAmountFc: number;
  creditsStillOwedFc: number;
  surplusReceivedFc: number;
  surplusClients: {
    surplusId: string;
    orderId: string;
    payerPhone: string;
    surplusFc: number;
    createdAtIso: string;
  }[];
  refundsRequestedCount: number;
  refundsRequestedFc: number;
  refundsCompletedCount: number;
  refundsCompletedFc: number;
  totalFeesFc: number;
  expiredOrdersCount: number;
  pendingManualReviewCount: number;
  anomalies: string[];
  smsDispatchStatus: 'not_configured' | 'sending' | 'sent' | 'failed';
  sentAtIso?: string;
}

export interface ServerStoreData {
  version: 1;
  orders: Record<string, ServerOrder>;
  idempotencyIndex: Record<string, string>; // `${userId}::${idempotencyKey}` -> orderId
  entitlements: Record<string, ServerEntitlement>; // `${userId}::${bookId}`
  processedTransactions: Record<string, ProcessedTransaction>; // uppercase txRef
  manualReviews: Record<string, ManualReviewItem>;
  surplusRecords: Record<string, SurplusRecord>;
  creditLedger: CreditLedgerEntry[];
  refundRequests: Record<string, RefundRequestRecord>;
  userCreditBalances: Record<string, number>; // cached atomic balance (reconcilable from creditLedger)
  notifications: ServerNotification[];
  dailyReports: Record<string, DailyReportRecord>; // dateKey -> report
  anomalies: { id: string; message: string; orderId?: string; createdAtIso: string }[];
}
