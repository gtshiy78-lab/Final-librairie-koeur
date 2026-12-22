import type { User } from 'firebase/auth';
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type {
  EntitlementRecord,
  GatewayStatus,
  MobileMoneyOperatorId,
  NotificationRecord,
  OrderRecord,
  UserProfile,
} from '../types/app';
import { BENEFICIARY_NAME, BENEFICIARY_NUMBER } from '../data/catalog';
import { OperationType, db, handleFirestoreError } from './firebase';

function extractFirstName(displayName?: string | null): string {
  if (!displayName) return '';
  return displayName.trim().split(/\s+/)[0]?.slice(0, 80) || '';
}

function timestampToIso(value: unknown): string | undefined {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  return undefined;
}

export async function ensureUserProfile(user: User): Promise<UserProfile> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const firstName = extractFirstName(user.displayName);
  const displayName = (user.displayName || '').trim().slice(0, 120);
  const email = (user.email || '').trim().slice(0, 200);
  const photoURL = (user.photoURL || '').trim().slice(0, 500);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName,
        firstName,
        email,
        photoURL,
        creditBalanceFc: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return {
        uid: user.uid,
        displayName,
        firstName,
        email,
        photoURL,
        creditBalanceFc: 0,
      };
    }

    const data = snap.data();
    const needsProfileSync =
      (displayName && data.displayName !== displayName) ||
      (firstName && data.firstName !== firstName) ||
      (photoURL && data.photoURL !== photoURL);

    if (needsProfileSync) {
      await updateDoc(ref, {
        displayName,
        firstName,
        photoURL,
        updatedAt: serverTimestamp(),
      });
    }

    return {
      uid: user.uid,
      displayName: typeof data.displayName === 'string' ? data.displayName : displayName,
      firstName: typeof data.firstName === 'string' ? data.firstName : firstName,
      email: typeof data.email === 'string' ? data.email : email,
      photoURL: typeof data.photoURL === 'string' ? data.photoURL : photoURL,
      creditBalanceFc: typeof data.creditBalanceFc === 'number' ? data.creditBalanceFc : 0,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function createOrderInFirestore(params: {
  userId: string;
  orderId: string;
  phoneNumber: string;
  operator: MobileMoneyOperatorId;
  bookIds: string[];
  totalAmountFc: number;
  gatewayStatus: GatewayStatus;
  expiresAtMs: number;
}): Promise<void> {
  const path = `users/${params.userId}/orders/${params.orderId}`;
  try {
    await setDoc(doc(db, 'users', params.userId, 'orders', params.orderId), {
      orderId: params.orderId,
      userId: params.userId,
      phoneNumber: params.phoneNumber,
      operator: params.operator,
      bookIds: params.bookIds,
      quantity: params.bookIds.length,
      totalAmountFc: params.totalAmountFc,
      beneficiaryName: BENEFICIARY_NAME,
      beneficiaryNumber: BENEFICIARY_NUMBER,
      status: 'pending_payment',
      gatewayStatus: params.gatewayStatus,
      expiresAtMs: Math.round(params.expiresAtMs),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function markOrderStatus(
  userId: string,
  orderId: string,
  status: 'expired' | 'cancelled'
): Promise<void> {
  const path = `users/${userId}/orders/${orderId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'orders', orderId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function fetchUserOrders(userId: string): Promise<OrderRecord[]> {
  const path = `users/${userId}/orders`;
  try {
    const q = query(
      collection(db, 'users', userId, 'orders'),
      where('userId', '==', userId),
      orderBy('createdAt', 'desc'),
      limit(25)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        orderId: String(data.orderId || d.id),
        userId: String(data.userId || userId),
        phoneNumber: String(data.phoneNumber || ''),
        operator: data.operator as MobileMoneyOperatorId,
        bookIds: Array.isArray(data.bookIds) ? data.bookIds.map(String) : [],
        quantity: typeof data.quantity === 'number' ? data.quantity : 0,
        totalAmountFc: typeof data.totalAmountFc === 'number' ? data.totalAmountFc : 0,
        beneficiaryName: String(data.beneficiaryName || BENEFICIARY_NAME),
        beneficiaryNumber: String(data.beneficiaryNumber || BENEFICIARY_NUMBER),
        status: data.status,
        gatewayStatus: data.gatewayStatus || 'not_configured',
        expiresAtMs: typeof data.expiresAtMs === 'number' ? data.expiresAtMs : 0,
        createdAtIso: timestampToIso(data.createdAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchUserEntitlements(userId: string): Promise<EntitlementRecord[]> {
  const path = `users/${userId}/entitlements`;
  try {
    const q = query(
      collection(db, 'users', userId, 'entitlements'),
      where('userId', '==', userId),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          bookId: String(data.bookId || d.id),
          userId: String(data.userId || userId),
          orderId: String(data.orderId || ''),
          status: data.status === 'active' ? ('active' as const) : ('revoked' as const),
          unlockedAtIso: timestampToIso(data.unlockedAt),
        };
      })
      .filter((e) => e.status === 'active');
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchUserNotifications(userId: string): Promise<NotificationRecord[]> {
  const path = `users/${userId}/notifications`;
  try {
    const q = query(
      collection(db, 'users', userId, 'notifications'),
      where('userId', '==', userId),
      orderBy('createdAt', 'desc'),
      limit(20)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        notificationId: String(data.notificationId || d.id),
        userId: String(data.userId || userId),
        title: String(data.title || ''),
        message: String(data.message || ''),
        isRead: Boolean(data.isRead),
        createdAtIso: timestampToIso(data.createdAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function markNotificationRead(userId: string, notificationId: string): Promise<void> {
  const path = `users/${userId}/notifications/${notificationId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'notifications', notificationId), {
      isRead: true,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
