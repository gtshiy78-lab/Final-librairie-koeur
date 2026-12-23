import type {
  Book,
  GatewayInfo,
  GatewayStatus,
  MobileMoneyOperatorId,
  OperatorDetectionResult,
  OrderRecord,
  ServerOverview,
} from '../types/app';
import { auth } from './firebase';

async function getIdTokenOrThrow(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Veuillez vous connecter avec Google pour effectuer cette action.');
  }
  return user.getIdToken();
}

async function parseError(res: Response, fallback: string): Promise<string> {
  try {
    const json = (await res.json()) as { error?: string };
    if (json?.error) return json.error;
  } catch {
    // ignore JSON parse failure
  }
  return fallback;
}

export async function fetchCatalog(): Promise<Book[]> {
  const res = await fetch('/api/catalog');
  if (!res.ok) throw new Error('Impossible de charger le catalogue.');
  const data = (await res.json()) as { books: Book[] };
  return data.books;
}

export async function fetchGatewayStatus(): Promise<GatewayInfo> {
  // Payment instructions (beneficiary, window) are now served by the
  // authenticated /api/payment-info route. The former public
  // /api/gateway/status (configuration diagnostics) is admin-only.
  // Before sign-in there is no token: resolve with safe defaults so the
  // payment screen keeps working once the user is connected.
  const user = auth.currentUser;
  if (!user) {
    return {
      macroDroidConfigured: true,
      webhookSecretConfigured: true,
      paymentWindowMinutes: 20,
      beneficiaryName: '',
      beneficiaryNumber: '',
    };
  }
  const idToken = await getIdTokenOrThrow();
  const res = await fetch('/api/payment-info', {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) throw new Error('Impossible de vérifier la passerelle de paiement.');
  const info = (await res.json()) as {
    beneficiaryName: string;
    beneficiaryNumber: string;
    paymentWindowMinutes: number;
  };
  return {
    macroDroidConfigured: true,
    webhookSecretConfigured: true,
    paymentWindowMinutes: info.paymentWindowMinutes,
    beneficiaryName: info.beneficiaryName,
    beneficiaryNumber: info.beneficiaryNumber,
  };
}

export async function detectOperatorServer(phoneNumber: string): Promise<OperatorDetectionResult> {
  const res = await fetch('/api/operators/detect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber }),
  });
  if (!res.ok) {
    throw new Error(await parseError(res, 'Numéro invalide.'));
  }
  return (await res.json()) as OperatorDetectionResult;
}

export async function fetchMyOverview(): Promise<ServerOverview> {
  const idToken = await getIdTokenOrThrow();
  const res = await fetch('/api/me/overview', {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    throw new Error(await parseError(res, 'Impossible de charger vos commandes et crédits.'));
  }
  return (await res.json()) as ServerOverview;
}

export interface CreateOrderServerResult {
  order: OrderRecord;
  idempotentReplay: boolean;
  gatewayStatus: GatewayStatus;
  totalAmountFc: number;
  subtotalFc: number;
  creditAppliedFc: number;
  operator: MobileMoneyOperatorId;
  message: string;
}

export async function createOrderServer(params: {
  phoneNumber: string;
  operator: MobileMoneyOperatorId;
  operatorConfirmedByUser: boolean;
  bookIds: string[];
  idempotencyKey: string;
  applyCreditFc?: number;
}): Promise<CreateOrderServerResult> {
  const idToken = await getIdTokenOrThrow();
  const res = await fetch('/api/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as Partial<CreateOrderServerResult> & { error?: string };
  if (!res.ok || !data.order) {
    throw new Error(data.error || 'Erreur lors de la création de la commande.');
  }
  return {
    order: data.order,
    idempotentReplay: Boolean(data.idempotentReplay),
    gatewayStatus: data.gatewayStatus || data.order.gatewayStatus || 'not_configured',
    totalAmountFc: typeof data.totalAmountFc === 'number' ? data.totalAmountFc : data.order.totalAmountFc,
    subtotalFc: typeof data.subtotalFc === 'number' ? data.subtotalFc : data.order.subtotalFc || data.order.totalAmountFc,
    creditAppliedFc: typeof data.creditAppliedFc === 'number' ? data.creditAppliedFc : data.order.creditAppliedFc || 0,
    operator: data.operator || data.order.operator,
    message: data.message || '',
  };
}

export async function retryOrderNotification(orderId: string): Promise<{
  gatewayStatus: GatewayStatus;
  error?: string;
  order?: OrderRecord;
}> {
  const idToken = await getIdTokenOrThrow();
  const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/retry-notification`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    throw new Error(await parseError(res, 'Impossible de relancer la notification.'));
  }
  return (await res.json()) as {
    gatewayStatus: GatewayStatus;
    error?: string;
    order?: OrderRecord;
  };
}

export async function cancelOrderServer(orderId: string): Promise<{ order: OrderRecord }> {
  const idToken = await getIdTokenOrThrow();
  const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    throw new Error(await parseError(res, 'Impossible d’annuler cette commande.'));
  }
  return (await res.json()) as { order: OrderRecord };
}

export async function verifyOrderCode(
  orderId: string,
  code: string
): Promise<{ unlockedBookIds: string[]; orderId: string; message: string }> {
  const idToken = await getIdTokenOrThrow();
  const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/verify-code`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ code }),
  });
  const data = (await res.json()) as {
    unlockedBookIds?: string[];
    orderId?: string;
    message?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Code invalide ou vérification indisponible.');
  }
  return {
    unlockedBookIds: Array.isArray(data.unlockedBookIds) ? data.unlockedBookIds : [],
    orderId: data.orderId || orderId,
    message: data.message || 'Code validé.',
  };
}

export async function chooseSurplusOption(
  surplusId: string,
  choice: 'use_credit' | 'request_refund'
): Promise<{ status: string; creditBalanceFc: number; refundId?: string; message: string }> {
  const idToken = await getIdTokenOrThrow();
  const res = await fetch(`/api/surplus/${encodeURIComponent(surplusId)}/choose`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ choice }),
  });
  if (!res.ok) {
    throw new Error(await parseError(res, 'Impossible de traiter votre choix de surplus.'));
  }
  return (await res.json()) as {
    status: string;
    creditBalanceFc: number;
    refundId?: string;
    message: string;
  };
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
    throw new Error(
      await parseError(res, "Accès refusé au document PDF. L'achat doit être vérifié.")
    );
  }
  return res.blob();
}
