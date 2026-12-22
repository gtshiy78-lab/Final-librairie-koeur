import {
  Bell,
  BookOpen,
  ChevronRight,
  CreditCard,
  HelpCircle,
  LogOut,
  RotateCcw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { useState } from 'react';
import { formatFc } from '../data/catalog';
import type {
  ActiveCartLock,
  GatewayInfo,
  NotificationRecord,
  OrderRecord,
  UserProfile,
} from '../types/app';
import { GoogleMark } from './GoogleMark';

interface AccountScreenProps {
  userProfile: UserProfile | null;
  orders: OrderRecord[];
  ownedCount: number;
  notifications: NotificationRecord[];
  gatewayInfo: GatewayInfo | null;
  activeLock: ActiveCartLock | null;
  authLoading: boolean;
  onGoogleSignIn: () => void;
  onSignOut: () => void;
  onOpenBooks: () => void;
  onOpenCart: () => void;
  onRevalidateCart: () => void;
}

type AccountSection = 'overview' | 'payments' | 'notifications' | 'support' | 'surplus';

const STATUS_LABELS: Record<OrderRecord['status'], { label: string; className: string }> = {
  pending_payment: { label: 'En attente', className: 'text-amber-700' },
  paid: { label: 'Payée', className: 'text-emerald-700' },
  expired: { label: 'Expirée', className: 'text-red-600' },
  cancelled: { label: 'Annulée', className: 'text-slate-500' },
};

export function AccountScreen({
  userProfile,
  orders,
  ownedCount,
  notifications,
  gatewayInfo,
  activeLock,
  authLoading,
  onGoogleSignIn,
  onSignOut,
  onOpenBooks,
  onOpenCart,
  onRevalidateCart,
}: AccountScreenProps) {
  const [section, setSection] = useState<AccountSection>('overview');
  const [surplusNotice, setSurplusNotice] = useState<string | null>(null);

  const greetingName = userProfile?.firstName?.trim() || 'Cher Client';
  const creditBalance = userProfile?.creditBalanceFc ?? 0;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-6 pb-28 md:pb-12 space-y-6">
      {/* Header profile banner matching reference navy identity */}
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

      {/* Mon Solde Crédit gradient card (matches reference) */}
      <div className="rounded-3xl bg-gradient-to-r from-[#6025E1] to-[#4338CA] text-white p-6 flex items-center justify-between gap-4 shadow-md">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
            <Wallet className="w-6 h-6" />
          </div>
          <div>
            <p className="text-sm text-indigo-100 font-medium">Mon Solde Crédit</p>
            <p className="text-3xl font-extrabold tabular-nums">{formatFc(creditBalance)}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSection(section === 'surplus' ? 'overview' : 'surplus')}
          className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
        >
          Surplus &amp; crédit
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
              return (
                <div
                  key={order.orderId}
                  className="px-6 py-4 flex items-center justify-between gap-4 text-sm"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-[#0B143D] tabular-nums">{order.orderId}</p>
                    <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      {order.quantity} livre{order.quantity > 1 ? 's' : ''} &middot; {formatFc(order.totalAmountFc)} &middot; {order.phoneNumber}
                    </p>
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
            Mes paiements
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
        <section className="bg-white rounded-3xl border border-slate-200 p-6 space-y-4">
          <h2 className="text-base font-bold text-[#0B143D]">Gestion des surplus de paiement</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            Si un montant reçu est supérieur au montant demandé (ex. 12 000 FC reçus pour 10 000 FC demandés, soit un surplus de 2 000 FC), le surplus vous appartient intégralement et n’est jamais conservé automatiquement comme bénéfice.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() =>
                setSurplusNotice(
                  'Option A (Utiliser mon crédit) : prête à être raccordée au système de gestion dès que les paiements réels seront connectés.'
                )
              }
              className="p-4 rounded-2xl border border-slate-200 hover:border-[#6025E1] text-left cursor-pointer transition-colors"
            >
              <p className="text-sm font-bold text-[#0B143D]">Option A : Utiliser mon crédit</p>
              <p className="text-xs text-slate-500 mt-1">
                Convertir le surplus en solde crédit pour acheter d’autres livres.
              </p>
            </button>
            <button
              type="button"
              onClick={() =>
                setSurplusNotice(
                  'Option B (Demander un remboursement) : prête à être raccordée au système de gestion. Les éventuels frais de transfert Mobile Money sont indiqués avant exécution.'
                )
              }
              className="p-4 rounded-2xl border border-slate-200 hover:border-[#1D4ED8] text-left cursor-pointer transition-colors"
            >
              <p className="text-sm font-bold text-[#0B143D]">Option B : Demander un remboursement</p>
              <p className="text-xs text-slate-500 mt-1">
                Demander le retour du surplus (d’éventuels frais de transfert peuvent s’appliquer).
              </p>
            </button>
          </div>
          {surplusNotice && (
            <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl p-3">
              {surplusNotice}
            </p>
          )}
        </section>
      )}

      {section === 'payments' && (
        <section className="bg-white rounded-3xl border border-slate-200 p-6">
          <h2 className="text-base font-bold text-[#0B143D] mb-2">Mes paiements</h2>
          <p className="text-sm text-slate-600">
            Aucun paiement confirmé n’a encore été enregistré sur ce compte. Les transactions apparaîtront ici dès la confirmation effective par le système de gestion externe.
          </p>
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
            <strong className="text-slate-900">Protection du PDF :</strong> active côté serveur (accès interdit sans autorisation vérifiée).
          </li>
          <li>
            <strong className="text-slate-900">Passerelle MacroDroid / SMS :</strong>{' '}
            {gatewayInfo?.macroDroidConfigured ? 'connectée.' : 'non encore connectée (points HTTP prêts).'}
          </li>
          <li>
            <strong className="text-slate-900">Codes USSD opérateurs :</strong> à renseigner après vérification officielle auprès de chaque réseau RDC.
          </li>
        </ul>
      </section>
    </div>
  );
}
