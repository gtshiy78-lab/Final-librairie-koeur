import type { Book, GatewayInfo, GatewayStatus, MobileMoneyOperatorId } from '../types/app';
import { auth } from './firebase';

async function getIdTokenOrThrow(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Veuillez vous connecter avec Google pour effectuer cette action.');
  }
  return user.getIdToken();
}

export async function fetchCatalog(): Promise<Book[]> {
  const res = await fetch('/api/catalog');
  if (!res.ok) throw new Error('Impossible de charger le catalogue.');
  const data = (await res.json()) as { books: Book[] };
  return data.books;
}

export async function fetchGatewayStatus(): Promise<GatewayInfo> {
  const res = await fetch('/api/gateway/status');
  if (!res.ok) throw new Error('Impossible de vérifier la passerelle de paiement.');
  return (await res.json()) as GatewayInfo;
}

export async function notifyOrderCreated(params: {
  orderId: string;
  phoneNumber: string;
  bookIds: string[];
  createdAtIso: string;
  expiresAtIso: string;
}): Promise<{
  gatewayStatus: GatewayStatus;
  message: string;
  totalAmountFc: number;
  operator: MobileMoneyOperatorId;
}> {
  const idToken = await getIdTokenOrThrow();
  const res = await fetch('/api/macrodroid/order-created', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as {
    gatewayStatus?: GatewayStatus;
    message?: string;
    totalAmountFc?: number;
    operator?: MobileMoneyOperatorId;
    error?: string;
  };
  if (!res.ok && !data.gatewayStatus) {
    throw new Error(data.error || 'Erreur lors de la création de la session de paiement.');
  }
  return {
    gatewayStatus: data.gatewayStatus || 'not_configured',
    message: data.message || '',
    totalAmountFc: data.totalAmountFc || 0,
    operator: data.operator || 'airtel',
  };
}

export async function verifyOrderCode(orderId: string, code: string): Promise<{ message: string }> {
  const idToken = await getIdTokenOrThrow();
  const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/verify-code`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ code }),
  });
  const data = (await res.json()) as { message?: string; error?: string };
  if (!res.ok) {
    throw new Error(data.error || 'Code invalide ou vérification indisponible.');
  }
  return { message: data.message || 'Code validé.' };
}

export async function fetchProtectedBookPdf(bookId: string, download = false): Promise<Blob> {
  const idToken = await getIdTokenOrThrow();
  const res = await fetch(
    `/api/books/${encodeURIComponent(bookId)}/pdf${download ? '?download=1' : ''}`,
    {
      headers: { Authorization: `Bearer ${idToken}` },
    }
  );
  if (!res.ok) {
    let errorMsg = "Accès refusé au document PDF. L'achat doit être vérifié.";
    try {
      const json = (await res.json()) as { error?: string };
      if (json.error) errorMsg = json.error;
    } catch {
      // ignore parse failure
    }
    throw new Error(errorMsg);
  }
  return res.blob();
}
