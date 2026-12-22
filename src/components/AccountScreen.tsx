import {
  Bell,
  BookOpen,
  ChevronRight,
  CreditCard,
  HelpCircle,
  KeyRound,
  LogOut,
  RotateCcw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { useState } from 'react';
import { formatFc } from '../data/catalog';
import type {
  ActiveCartLock,
  CreditLedgerEntry,
  GatewayInfo,
  NotificationRecord,
  OrderRecord,
  RefundRequestRecord,
  SurplusRecord,
  UserProfile,
} from '../types/app';
import { GoogleMark } from './GoogleMark';

interface AccountScreenProps {
  userProfile: UserProfile | null;
  creditBalanceFc: number;
  orders: OrderRecord[];
  ownedCount: number;
  surplusRecords: SurplusRecord[];
  refundRequests: RefundRequestRecord[];
  creditLedger: CreditLedgerEntry[];
  notifications: NotificationRecord[];
  gatewayInfo: GatewayInfo | null;
  activeLock: ActiveCartLock | null;
  authLoading: boolean;
  onGoogleSignIn: () => void;
  onSignOut: () => void;
  onOpenBooks: () => void;
  onOpenCart: () => void;
  onRevalidateCart: () => void;
  onChooseSurplus: (
    surplusId: string,
    choice: 'use_credit' | 'request_refund'
  ) => Promise<{ status: string; creditBalanceFc: number; refundId?: string; message: string }>;
  onOpenVerifyCode: () => void;
}

type AccountSection = 'overview' | 'payments' | 'notifications' | 'support' | 'surplus';

const STATUS_LABELS: Record<OrderRecord['status'], { label: string; className: string }> = {
  pending_payment: { label: 'En attente', className: 'text-amber-700' },
  paid: { label: 'Payée', className: 'text-emerald-700' },
  expired: { label: 'Expirée', className: 'text-red-600' },
  cancelled: { label: 'Annulée', className: 'text-slate-500' },
  manual_review: { label: 'Vérification manuelle', className: 'text-indigo-700' },
};

const SURPLUS_STATUS_LABELS: Record<SurplusRecord['status'], string> = {
  available: 'Choix requis',
  applied_to_credit: 'Conservé en crédit',
  refund_requested: 'Remboursement demandé',
  refund_completed: 'Remboursé',
};

const SMS_STATUS_LABELS: Record<NonNullable<OrderRecord['smsDeliveryStatus']>, string> = {
  not_generated: '',
  not_configured: 'SMS en attente (passerelle non configurée)',
  pending: 'Envoi SMS en cours',
  sent: 'Code envoyé par SMS',
  failed: 'Échec d’envoi SMS — réémission admin requise',
};

export function AccountScreen({
  userProfile,
  creditBalanceFc,
  orders,
  ownedCount,
  surplusRecords,
  refundRequests,
  creditLedger,
  notifications,
  gatewayInfo,
  activeLock,
  authLoading,
  onGoogleSignIn,
  onSignOut,
  onOpenBooks,
  onOpenCart,
  onRevalidateCart,
  onChooseSurplus,
  onOpenVerifyCode,
}: AccountScreenProps) {
  const [section, setSection] = useState<AccountSection>('overview');
  const [busySurplusId, setBusySurplusId] = useState<string | null>(null);
  const [surplusFeedback, setSurplusFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const greetingName = userProfile?.firstName?.trim() || 'Cher Client';
  const confirmedOrders = orders.filter((o) => o.status === 'paid');
  const openSurplusCount = surplusRecords.filter((s) => s.status === 'available').length;

  const handleSurplusChoice = async (
    surplusId: string,
    choice: 'use_credit' | 'request_refund'
  ) => {
    setSurplusFeedback(null);
    setBusySurplusId(surplusId);
    try {
      const res = await onChooseSurplus(surplusId, choice);
      setSurplusFeedback({ type: 'ok', text: res.message });
    } catch (err) {
      setSurplusFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Impossible de traiter votre choix.',
      });
    } finally {
      setBusySurplusId(null);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-6 pb-28 md:pb-12 space-y-6">
      {/* Header profile banner */}
      <div className="bg-[#0B143D] text-white rounded-3xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          {userProfile?.photoURL ? (
            <img
              src={userProfile.photoURL}
              alt={userProfile.displayName || greetingName}
              className="w-14 h-14 rounded-full object-cover ring-2 ring-white/25 shrink-0"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="w-14 h-14 rounded-full bg-white/15 flex items-center justify-center text-xl font-bold shrink-0">
              {greetingName.slice(0, 1).toUpperCase()}
            </div>
          )}

          <div className="min-w-0">
            <p className="text-xs text-blue-200">Bonjour,</p>
            <h1 className="text-xl sm:text-2xl font-extrabold truncate">{greetingName}</h1>
            <p className="text-xs text-blue-100/80 truncate">
              {userProfile ? userProfile.email : 'Non connecté'}
            </p>
          </div>
        </div>

        {userProfile ? (
          <button
            type="button"
            onClick={onSignOut}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer shrink-0 whitespace-nowrap"
          >
            <LogOut className="w-4 h-4" />
            Se déconnecter
          </button>
        ) : (
          <button
            type="button"
            onClick={onGoogleSignIn}
            disabled={authLoading}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-white hover:bg-slate-100 text-[#0B143D] text-sm font-semibold inline-flex items-center justify-center gap-2.5 cursor-pointer shrink-0 whitespace-nowrap"
          >
            <GoogleMark className="w-4 h-4" />
            {authLoading ? 'Connexion…' : 'Se connecter avec Google'}
          </button>
        )}
      </div>

      {/* Mon Solde Crédit gradient card */}
      <div className="rounded-3xl bg-gradient-to-r from-[#6025E1] to-[#4338CA] text-white p-6 flex items-center justify-between gap-4 shadow-md">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
            <Wallet className="w-6 h-6" />
          </div>
          <div>
            <p className="text-sm text-indigo-100 font-medium">Mon Solde Crédit</p>
            <p className="text-3xl font-extrabold tabular-nums">{formatFc(creditBalanceFc)}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSection(section === 'surplus' ? 'overview' : 'surplus')}
          className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
        >
          Surplus &amp; crédit{openSurplusCount > 0 ? ` (${openSurplusCount})` : ''}
        </button>
      </div>

      {/* Active expired order quick action */}
      {activeLock?.expired && (
        <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-sm text-amber-950">
            Votre dernière commande ({activeLock.orderId}) a expiré après 20 minutes.
          </p>
          <button
            type="button"
            onClick={onRevalidateCart}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-[#6025E1] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Revalider mon panier
          </button>
        </div>
      )}

      {/* Mes Commandes */}
      <section className="bg-white rounded-3xl border border-slate-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
          <h2 className="text-base font-bold text-[#0B143D]">Mes Commandes</h2>
          <button
            type="button"
            onClick={onOpenCart}
            className="text-xs font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
          >
            Mon panier
          </button>
        </div>

        {!userProfile ? (
          <p className="px-6 py-6 text-sm text-slate-500">
            Connectez-vous avec Google pour consulter l’historique de vos commandes.
          </p>
        ) : orders.length === 0 ? (
          <p className="px-6 py-6 text-sm text-slate-500">
            Aucune commande enregistrée pour le moment.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {orders.map((order) => {
              const statusMeta = STATUS_LABELS[order.status];
              const smsHint = order.smsDeliveryStatus ? SMS_STATUS_LABELS[order.smsDeliveryStatus] : '';
              return (
                <div
                  key={order.orderId}
                  className="px-6 py-4 flex items-start justify-between gap-4 text-sm"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-bold text-[#0B143D] tabular-nums">{order.orderId}</p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {order.quantity} livre{order.quantity > 1 ? 's' : ''} &middot; {formatFc(order.totalAmountFc)} &middot; {order.phoneNumber}
                    </p>
                    {smsHint && order.status === 'paid' && !order.otpUsed && (
                      <p className="text-[11px] text-slate-600">{smsHint}</p>
                    )}
                    {order.status === 'paid' && order.hasOtpGenerated && !order.otpUsed && (
                      <button
                        type="button"
                        onClick={onOpenVerifyCode}
                        className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-[#6025E1] hover:underline cursor-pointer"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        Saisir le code SMS
                      </button>
                    )}
                  </div>
                  <span className={`text-xs font-bold whitespace-nowrap shrink-0 ${statusMeta.className}`}>
                    {statusMeta.label}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Account Menu Rows */}
      <div className="bg-white rounded-3xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
        <button
          type="button"
          onClick={onOpenBooks}
          className="w-full min-h-[58px] px-6 py-3 flex items-center justify-between gap-4 hover:bg-slate-50 transition-colors cursor-pointer text-left"
        >
          <span className="flex items-center gap-3 text-sm font-semibold text-[#0B143D]">
            <BookOpen className="w-5 h-5 text-[#1D4ED8]" />
            Mes livres achetés ({ownedCount})
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setSection(section === 'payments' ? 'overview' : 'payments')}
          className="w-full min-h-[58px] px-6 py-3 flex items-center justify-between gap-4 hover:bg-slate-50 transition-colors cursor-pointer text-left"
        >
          <span className="flex items-center gap-3 text-sm font-semibold text-[#0B143D]">
            <CreditCard className="w-5 h-5 text-[#1D4ED8]" />
            Mes paiements ({confirmedOrders.length})
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setSection(section === 'notifications' ? 'overview' : 'notifications')}
          className="w-full min-h-[58px] px-6 py-3 flex items-center justify-between gap-4 hover:bg-slate-50 transition-colors cursor-pointer text-left"
        >
          <span className="flex items-center gap-3 text-sm font-semibold text-[#0B143D]">
            <Bell className="w-5 h-5 text-[#1D4ED8]" />
            Notifications ({notifications.length})
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setSection(section === 'support' ? 'overview' : 'support')}
          className="w-full min-h-[58px] px-6 py-3 flex items-center justify-between gap-4 hover:bg-slate-50 transition-colors cursor-pointer text-left"
        >
          <span className="flex items-center gap-3 text-sm font-semibold text-[#0B143D]">
            <HelpCircle className="w-5 h-5 text-[#1D4ED8]" />
            Assistance
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>
      </div>

      {/* Expandable detail panels */}
      {section === 'surplus' && (
        <section className="bg-white rounded-3xl border border-slate-200 p-6 space-y-5">
          <div>
            <h2 className="text-base font-bold text-[#0B143D]">Gestion des surplus &amp; crédit client</h2>
            <p className="text-sm text-slate-600 leading-relaxed mt-1">
              Si un montant reçu dépasse le montant demandé (ex. 12 000 FC reçus pour 10 000 FC demandés, soit 2 000 FC de surplus), ce montant vous appartient intégralement et n’est jamais comptabilisé comme bénéfice.
            </p>
          </div>

          {surplusFeedback && (
            <div
              role="status"
              className={`rounded-xl px-4 py-3 text-xs border ${
                surplusFeedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {surplusFeedback.text}
            </div>
          )}

          {surplusRecords.length === 0 ? (
            <p className="text-sm text-slate-500">Aucun surplus enregistré sur ce compte.</p>
          ) : (
            <div className="space-y-3">
              {surplusRecords.map((sur) => (
                <div
                  key={sur.surplusId}
                  className="rounded-2xl border border-slate-200 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3 text-sm">
                    <div>
                      <p className="font-bold text-[#0B143D] tabular-nums">
                        Surplus de {formatFc(sur.surplusFc)} &middot; {sur.orderId}
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                        Reçu {formatFc(sur.amountReceivedFc)} / Demandé {formatFc(sur.expectedAmountFc)}
                      </p>
                    </div>
                    <span className="text-xs font-semibold text-[#1D4ED8] whitespace-nowrap">
                      {SURPLUS_STATUS_LABELS[sur.status]}
                    </span>
                  </div>

                  {sur.status === 'available' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        disabled={busySurplusId === sur.surplusId}
                        onClick={() => handleSurplusChoice(sur.surplusId, 'use_credit')}
                        className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#6025E1] hover:bg-[#501bc4] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                      >
                        Option A : Utiliser mon crédit
                      </button>
                      <button
                        type="button"
                        disabled={busySurplusId === sur.surplusId}
                        onClick={() => handleSurplusChoice(sur.surplusId, 'request_refund')}
                        className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[#1D4ED8] text-[#1D4ED8] hover:bg-[#EEF2FF] text-xs font-semibold cursor-pointer disabled:opacity-60"
                      >
                        Option B : Demander un remboursement
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {refundRequests.length > 0 && (
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <h3 className="text-xs font-bold text-[#0B143D]">Demandes de remboursement</h3>
              <ul className="divide-y divide-slate-100 text-xs">
                {refundRequests.map((ref) => (
                  <li key={ref.refundId} className="py-2 flex items-center justify-between gap-2">
                    <span className="text-slate-700 tabular-nums">
                      {ref.refundId} &middot; {formatFc(ref.requestedAmountFc)}
                      {ref.status === 'completed' ? ` (net ${formatFc(ref.netRefundedFc)}, frais ${formatFc(ref.transferFeeFc)})` : ''}
                    </span>
                    <span className="font-semibold text-[#1D4ED8]">
                      {ref.status === 'requested'
                        ? 'En cours'
                        : ref.status === 'completed'
                          ? 'Exécuté'
                          : 'Refusé'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {creditLedger.length > 0 && (
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <h3 className="text-xs font-bold text-[#0B143D]">Journal de crédit</h3>
              <ul className="divide-y divide-slate-100 text-xs">
                {creditLedger.map((entry) => (
                  <li key={entry.entryId} className="py-2 flex items-start justify-between gap-3">
                    <span className="text-slate-600">{entry.description}</span>
                    <span
                      className={`font-bold tabular-nums whitespace-nowrap ${
                        entry.amountFc > 0
                          ? 'text-emerald-700'
                          : entry.amountFc < 0
                            ? 'text-red-600'
                            : 'text-slate-500'
                      }`}
                    >
                      {entry.amountFc > 0 ? `+${formatFc(entry.amountFc)}` : formatFc(entry.amountFc)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {section === 'payments' && (
        <section className="bg-white rounded-3xl border border-slate-200 p-6 space-y-3">
          <h2 className="text-base font-bold text-[#0B143D]">Mes paiements</h2>
          {confirmedOrders.length === 0 ? (
            <p className="text-sm text-slate-600">
              Aucun paiement confirmé n’a encore été enregistré sur ce compte. Les transactions apparaîtront ici dès confirmation effective par le serveur.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {confirmedOrders.map((order) => (
                <li key={order.orderId} className="py-3 flex items-center justify-between gap-3">
                  <div>
                    <p className="font-bold text-[#0B143D] tabular-nums">{order.orderId}</p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      Payé : {formatFc(order.amountReceivedFc ?? order.totalAmountFc)}
                      {order.creditAppliedFc ? ` (crédit utilisé : ${formatFc(order.creditAppliedFc)})` : ''}
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-emerald-700">Confirmé</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {section === 'notifications' && (
        <section className="bg-white rounded-3xl border border-slate-200 p-6">
          <h2 className="text-base font-bold text-[#0B143D] mb-2">Notifications</h2>
          {notifications.length === 0 ? (
            <p className="text-sm text-slate-600">Aucune notification pour le moment.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {notifications.map((n) => (
                <li key={n.notificationId} className="py-3 text-sm">
                  <p className="font-bold text-[#0B143D]">{n.title}</p>
                  <p className="text-slate-600 mt-0.5">{n.message}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {section === 'support' && (
        <section className="bg-white rounded-3xl border border-slate-200 p-6 space-y-2">
          <h2 className="text-base font-bold text-[#0B143D]">Assistance</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            Pour toute question sur une commande ou un transfert Mobile Money, préparez votre identifiant de commande affiché dans la section « Mes Commandes ».
          </p>
          <p className="text-xs text-slate-500">
            Bénéficiaire officiel : Genny Mampasu &middot; <span className="tabular-nums">0962159170</span> (Airtel Money).
          </p>
        </section>
      )}

      {/* Honest integration status */}
      <section className="bg-white rounded-3xl border border-slate-200 p-6 space-y-3">
        <h2 className="text-sm font-bold text-[#0B143D] flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" />
          État des intégrations
        </h2>
        <ul className="space-y-2 text-xs text-slate-600">
          <li>
            <strong className="text-slate-900">Authentification Google (Firebase Auth) :</strong> opérationnelle.
          </li>
          <li>
            <strong className="text-slate-900">Protection du PDF :</strong> active côté serveur (commande payée + code OTP vérifié requis).
          </li>
          <li>
            <strong className="text-slate-900">Passerelle MacroDroid / SMS :</strong>{' '}
            {gatewayInfo?.macroDroidUrlInvalid
              ? 'URL webhook invalide (vérifier MACRODROID_WEBHOOK_URL).'
              : gatewayInfo?.macroDroidConfigured
                ? 'URL webhook configurée.'
                : 'non encore connectée (MACRODROID_WEBHOOK_URL / MACRODROID_SECRET à configurer).'}
          </li>
          <li>
            <strong className="text-slate-900">Rapport quotidien 18h00 (Africa/Lubumbashi) :</strong>{' '}
            {gatewayInfo?.adminNumbersConfigured
              ? 'actif (numéros administrateurs configurés).'
              : 'planificateur prêt (ADMIN_SMS_NUMBERS à renseigner pour envoi SMS).'}
          </li>
          <li>
            <strong className="text-slate-900">Codes USSD opérateurs :</strong> à renseigner après vérification officielle auprès de chaque réseau RDC.
          </li>
        </ul>
      </section>
    </div>
  );
}
