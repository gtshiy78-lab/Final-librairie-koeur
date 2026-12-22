export type MobileMoneyOperatorId = 'airtel' | 'vodacom' | 'orange' | 'africell';

export type AppScreen =
  | 'welcome'
  | 'catalog'
  | 'cart'
  | 'payment'
  | 'instructions'
  | 'verify'
  | 'books'
  | 'account';

export interface BookChapter {
  number: number;
  title: string;
  page: number;
}

export interface Book {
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
  chapters: BookChapter[];
}

export interface OperatorInfo {
  id: MobileMoneyOperatorId;
  name: string;
  shortName: string;
  logoUrl: string;
  logoAlt: string;
  brandColor: string;
  prefixes: string[];
  prefixNote?: string;
  instructionsConfigured: boolean;
  stepsTemplate: string[];
  crossNetworkNote: string;
}

export interface OperatorDetectionResult {
  phoneNumber?: string;
  detectedOperator: MobileMoneyOperatorId | null;
  confidence: 'high' | 'ambiguous' | 'unknown';
  alternatives: MobileMoneyOperatorId[];
  requiresConfirmation: boolean;
  note?: string;
}

export interface UserProfile {
  uid: string;
  displayName?: string;
  firstName?: string;
  email: string;
  photoURL?: string;
  creditBalanceFc: number;
}

export type OrderStatus = 'pending_payment' | 'paid' | 'expired' | 'cancelled' | 'manual_review';
export type GatewayStatus = 'not_configured' | 'pending' | 'sent' | 'failed';
export type SmsDeliveryStatus = 'not_generated' | 'not_configured' | 'pending' | 'sent' | 'failed';
export type SurplusStatus = 'available' | 'applied_to_credit' | 'refund_requested' | 'refund_completed';
export type RefundStatus = 'requested' | 'completed' | 'rejected';

export interface OrderRecord {
  orderId: string;
  userId: string;
  phoneNumber: string;
  operator: MobileMoneyOperatorId;
  operatorConfirmedByUser?: boolean;
  operatorConfidence?: 'high' | 'ambiguous' | 'unknown';
  bookIds: string[];
  quantity: number;
  subtotalFc?: number;
  creditAppliedFc?: number;
  amountDueFc?: number;
  totalAmountFc: number;
  amountReceivedFc?: number;
  beneficiaryName: string;
  beneficiaryNumber: string;
  status: OrderStatus;
  gatewayStatus: GatewayStatus;
  gatewayLastError?: string;
  smsDeliveryStatus?: SmsDeliveryStatus;
  hasOtpGenerated?: boolean;
  otpUsed?: boolean;
  expiresAtMs: number;
  createdAtIso?: string;
  confirmedAtIso?: string;
  locked?: boolean;
}

export interface EntitlementRecord {
  bookId: string;
  userId: string;
  orderId: string;
  status: 'active' | 'revoked';
  unlockedAtIso?: string;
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
  type:
    | 'surplus_credit'
    | 'credit_used'
    | 'refund_reserved'
    | 'refund_completed'
    | 'refund_rejected_restored';
  amountFc: number;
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

export interface GatewayInfo {
  macroDroidConfigured: boolean;
  macroDroidUrlInvalid?: boolean;
  webhookSecretConfigured: boolean;
  adminNumbersConfigured?: boolean;
  dailyReportHourLubumbashi?: string;
  currentDateLubumbashi?: string;
  paymentWindowMinutes: number;
  beneficiaryName: string;
  beneficiaryNumber: string;
}

export interface NotificationRecord {
  notificationId: string;
  userId: string;
  title: string;
  message: string;
  isRead: boolean;
  createdAtIso?: string;
}

export interface ServerOverview {
  creditBalanceFc: number;
  orders: OrderRecord[];
  entitlements: EntitlementRecord[];
  surplusRecords: SurplusRecord[];
  refundRequests: RefundRequestRecord[];
  creditLedger: CreditLedgerEntry[];
  notifications: NotificationRecord[];
}

export interface ActiveCartLock {
  orderId: string;
  phoneNumber: string;
  operator: MobileMoneyOperatorId;
  bookIds: string[];
  subtotalFc?: number;
  creditAppliedFc?: number;
  amountDueFc?: number;
  totalAmountFc: number;
  expiresAtMs: number;
  gatewayStatus: GatewayStatus;
  gatewayLastError?: string;
  smsDeliveryStatus?: SmsDeliveryStatus;
  hasOtpGenerated?: boolean;
  status?: OrderStatus;
  createdAtIso: string;
  expired: boolean;
}
