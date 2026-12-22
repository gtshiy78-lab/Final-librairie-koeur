import type { ActiveCartLock, MobileMoneyOperatorId } from '../types/app';

const CART_KEY = 'librairie_koeur_cart_v1';
const LOCK_KEY = 'librairie_koeur_active_lock_v1';
const OPERATOR_KEY = 'librairie_koeur_operator_v1';
const LAST_SAVED_SELECTION_KEY = 'librairie_koeur_saved_selection_v1';

// LocalStorage is strictly limited to NON-SENSITIVE UI preferences and temporary cart selections.
// It is NEVER treated as proof of payment or PDF access authorization.

export function loadCartIds(): string[] {
  try {
    const raw = window.localStorage.getItem(CART_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveCartIds(ids: string[]): void {
  try {
    window.localStorage.setItem(CART_KEY, JSON.stringify(Array.from(new Set(ids))));
  } catch {
    // Storage quota or privacy mode; non-fatal.
  }
}

export function loadSavedSelectionIds(): string[] {
  try {
    const raw = window.localStorage.getItem(LAST_SAVED_SELECTION_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveSelectionBackup(ids: string[]): void {
  try {
    window.localStorage.setItem(LAST_SAVED_SELECTION_KEY, JSON.stringify(Array.from(new Set(ids))));
  } catch {
    // ignore
  }
}

export function loadActiveLock(): ActiveCartLock | null {
  try {
    const raw = window.localStorage.getItem(LOCK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveCartLock;
    if (!parsed?.orderId || !Array.isArray(parsed.bookIds)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveActiveLock(lock: ActiveCartLock | null): void {
  try {
    if (!lock) {
      window.localStorage.removeItem(LOCK_KEY);
      return;
    }
    window.localStorage.setItem(LOCK_KEY, JSON.stringify(lock));
  } catch {
    // ignore
  }
}

export function loadPreferredOperator(): MobileMoneyOperatorId {
  try {
    const val = window.localStorage.getItem(OPERATOR_KEY);
    if (val === 'airtel' || val === 'vodacom' || val === 'orange' || val === 'africell') {
      return val;
    }
    return 'airtel';
  } catch {
    return 'airtel';
  }
}

export function savePreferredOperator(op: MobileMoneyOperatorId): void {
  try {
    window.localStorage.setItem(OPERATOR_KEY, op);
  } catch {
    // ignore
  }
}
