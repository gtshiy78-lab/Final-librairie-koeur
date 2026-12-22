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

export interface UserProfile {
  uid: string;
  displayName?: string;
  firstName?: string;
  email: string;
  photoURL?: string;
  creditBalanceFc: number;
}

export type OrderStatus = 'pending_payment' | 'paid' | 'expired' | 'cancelled';
export type GatewayStatus = 'not_configured' | 'sent' | 'failed';

export interface OrderRecord {
  orderId: string;
  userId: string;
  phoneNumber: string;
  operator: MobileMoneyOperatorId;
  bookIds: string[];
  quantity: number;
  totalAmountFc: number;
  beneficiaryName: string;
  beneficiaryNumber: string;
  status: OrderStatus;
  gatewayStatus: GatewayStatus;
  expiresAtMs: number;
  createdAtIso?: string;
}

export interface EntitlementRecord {
  bookId: string;
  userId: string;
  orderId: string;
  status: 'active' | 'revoked';
  unlockedAtIso?: string;
}

export interface GatewayInfo {
  macroDroidConfigured: boolean;
  webhookSecretConfigured: boolean;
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

export interface ActiveCartLock {
  orderId: string;
  phoneNumber: string;
  operator: MobileMoneyOperatorId;
  bookIds: string[];
  totalAmountFc: number;
  expiresAtMs: number;
  gatewayStatus: GatewayStatus;
  createdAtIso: string;
  expired: boolean;
}
