import {
  AlertCircle,
  Check,
  Clock,
  Copy,
  Info,
  Lock,
  ShieldAlert,
  Smartphone,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  BENEFICIARY_NAME,
  BENEFICIARY_NETWORK,
  BENEFICIARY_NUMBER,
  PAYMENT_WINDOW_MINUTES,
  formatFc,
} from '../data/catalog';
import { RDC_OPERATORS, detectOperatorByPhone, getOperatorById } from '../data/operators';
import type { ActiveCartLock, Book, GatewayInfo, MobileMoneyOperatorId } from '../types/app';
import { GoogleMark } from './GoogleMark';

interface PaymentScreenProps {
  selectedBooks: Book[];
  activeLock: ActiveCartLock | null;
  gatewayInfo: GatewayInfo | null;
  isSignedIn: boolean;
  authLoading: boolean;
  onGoogleSignIn: () => void;
  onValidatePhone: (phone: string, operator: MobileMoneyOperatorId) => Promise<void>;
  onOpenInstructions: (operator: MobileMoneyOperatorId) => void;
  onOpenVerifyCode: () => void;
  onExpireSession: () => void;
  onRevalidateCart: () => void;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function PaymentScreen({
  selectedBooks,
  activeLock,
  gatewayInfo,
  isSignedIn,
  authLoading,
  onGoogleSignIn,
  onValidatePhone,
  onOpenInstructions,
  onOpenVerifyCode,
  onExpireSession,
  onRevalidateCart,
}: PaymentScreenProps) {
  const [phone, setPhone] = useState(activeLock?.phoneNumber || '');
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(() =>
    activeLock && !activeLock.expired ? Math.max(0, activeLock.expiresAtMs - Date.now()) : PAYMENT_WINDOW_MINUTES * 60 * 1000
  );

  const isLocked = Boolean(activeLock && !activeLock.expired);
  const isExpired = Boolean(activeLock?.expired);
  const totalFc = isLocked && activeLock ? activeLock.totalAmountFc : selectedBooks.reduce((s, b) => s + b.priceFc, 0);

  useEffect(() => {
    if (!activeLock || activeLock.expired) return;
    const tick = () => {
      const diff = activeLock.expiresAtMs - Date.now();
      if (diff <= 0) {
        setRemainingMs(0);
        onExpireSession();
      } else {
        setRemainingMs(diff);
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [activeLock, onExpireSession]);

  const handlePhoneChange = (raw: string) => {
    // Strictly keep numeric characters only, max 10 digits
    const digitsOnly = raw.replace(/\D/g, '').slice(0, 10);
    setPhone(digitsOnly);
    setFormError(null);
  };

  const startsWithZero = phone.length === 0 || phone.startsWith('0');
  const detectedOperator = phone.length >= 3 ? detectOperatorByPhone(phone.padEnd(10, '0')) : null;
  const fullDetectedOperator = phone.length === 10 ? detectOperatorByPhone(phone) : null;
  const unsupportedPrefix = phone.length >= 3 && startsWithZero && !detectedOperator;

  const handleCopyNumber = async () => {
    try {
      await navigator.clipboard.writeText(BENEFICIARY_NUMBER);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!isSignedIn) {
      setFormError('Veuillez d’abord vous connecter avec Google pour sécuriser votre commande.');
      return;
    }
    if (selectedBooks.length === 0) {
      setFormError('Veuillez sélectionner au moins un livre dans le catalogue.');
      return;
    }
    if (!phone.startsWith('0')) {
      setFormError('Le numéro Mobile Money RDC doit obligatoirement commencer par 0.');
      return;
    }
    if (phone.length !== 10) {
      setFormError('Le numéro doit comporter exactement 10 chiffres.');
      return;
    }
    if (!fullDetectedOperator) {
      setFormError(
        `Le préfixe ${phone.slice(0, 3)} n’est pas reconnu. Utilisez un numéro Airtel, Vodacom, Orange ou Africell en RDC.`
      );
      return;
    }

    setSubmitting(true);
    try {
      await onValidatePhone(phone, fullDetectedOperator.id);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erreur lors de la validation du numéro.');
    } finally {
      setSubmitting(false);
    }
  };

  const lockedOperatorInfo = activeLock ? getOperatorById(activeLock.operator) : null;

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-6 pb-28 md:pb-12 space-y-6">
      {/* Countdown banner */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 text-center">
        <div className="w-12 h-12 rounded-2xl bg-[#EEF2FF] text-[#6025E1] flex items-center justify-center mx-auto mb-3">
          <Clock className="w-6 h-6" />
        </div>
        {isExpired ? (
          <>
            <h1 className="text-xl font-extrabold text-red-700 mb-1">Délai de 20 minutes expiré</h1>
            <p className="text-sm text-slate-600 mb-4">
              Cette commande ne peut plus être validée. Vos livres sélectionnés ont été conservés.
            </p>
            <button
              type="button"
              onClick={onRevalidateCart}
              className="min-h-[48px] px-6 py-3 rounded-2xl bg-[#6025E1] hover:bg-[#501bc4] text-white text-sm font-semibold cursor-pointer"
            >
              Revalider mon panier
            </button>
          </>
        ) : (
          <>
            <h1 className="text-lg sm:text-xl font-extrabold text-[#0B143D]">
              {isLocked
                ? 'Temps restant pour effectuer le paiement'
                : `Vous avez ${PAYMENT_WINDOW_MINUTES} minutes pour effectuer le paiement`}
            </h1>
            {isLocked && (
              <p className="text-4xl font-extrabold text-[#6025E1] tabular-nums mt-2 tracking-tight">
                {formatCountdown(remainingMs)}
              </p>
            )}
          </>
        )}

        <div className="mt-5 rounded-2xl bg-[#FDF2E3] border border-amber-200/70 px-5 py-3.5 inline-block min-w-[240px]">
          <p className="text-xs font-medium text-amber-900/80">Montant à payer</p>
          <p className="text-2xl sm:text-3xl font-extrabold text-[#6025E1] tabular-nums">
            {formatFc(totalFc)}
          </p>
        </div>
      </div>

      {/* Beneficiary card */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 text-center space-y-3">
        <p className="text-xs font-semibold text-slate-500">Numéro bénéficiaire ({BENEFICIARY_NETWORK})</p>
        <p className="text-xl sm:text-2xl font-extrabold text-[#0B143D]">{BENEFICIARY_NAME}</p>
        <p className="text-2xl sm:text-3xl font-extrabold text-emerald-700 tabular-nums tracking-wide">
          {BENEFICIARY_NUMBER}
        </p>

        <button
          type="button"
          onClick={handleCopyNumber}
          className="min-h-[48px] px-6 py-3 rounded-2xl bg-[#1D4ED8] hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
          <span>{copied ? 'Numéro copié !' : 'Copier le numéro'}</span>
        </button>
      </div>

      {/* Phone input form OR locked order actions */}
      {!isLocked && !isExpired ? (
        <form onSubmit={handleSubmit} className="bg-white rounded-3xl border border-slate-200 p-6 space-y-4">
          <div>
            <label htmlFor="rdc-phone" className="block text-sm font-bold text-[#0B143D] mb-1">
              Votre numéro Mobile Money RDC
            </label>
            <p className="text-xs text-slate-500 mb-3">
              10 chiffres exactement, commençant obligatoirement par 0 (exemple : 097XXXXXXX).
            </p>
            <div className="relative">
              <Smartphone className="w-5 h-5 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="rdc-phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                value={phone}
                onChange={(e) => handlePhoneChange(e.target.value)}
                placeholder="09XXXXXXXX"
                maxLength={10}
                className="w-full min-h-[52px] pl-12 pr-4 rounded-2xl border border-slate-300 bg-slate-50 text-lg font-bold text-[#0B143D] tabular-nums tracking-wider focus:bg-white focus:outline-none focus:border-[#6025E1] focus:ring-2 focus:ring-[#6025E1]/15"
              />
            </div>

            {/* Validation feedback */}
            <div className="mt-2.5 flex items-center justify-between text-xs gap-2">
              <span className="tabular-nums text-slate-500">{phone.length} / 10 chiffres</span>

              {!startsWithZero && (
                <span className="text-red-600 font-semibold flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  Doit commencer par 0
                </span>
              )}

              {unsupportedPrefix && (
                <span className="text-red-600 font-semibold flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  Préfixe non pris en charge
                </span>
              )}

              {detectedOperator && (
                <span className="inline-flex items-center gap-2 font-semibold text-[#0B143D]">
                  <img
                    src={detectedOperator.logoUrl}
                    alt={detectedOperator.logoAlt}
                    className="h-4 w-auto object-contain"
                  />
                  <span>{detectedOperator.name}</span>
                </span>
              )}
            </div>

            {detectedOperator?.prefixNote && (
              <p className="mt-2 text-xs text-slate-500 flex items-start gap-1.5">
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#1D4ED8]" />
                {detectedOperator.prefixNote}
              </p>
            )}
          </div>

          {!isSignedIn && (
            <div className="rounded-2xl bg-[#EEF2FF] border border-indigo-200 p-4 space-y-3">
              <p className="text-xs text-[#0B143D] leading-relaxed">
                Connectez-vous avec votre compte Google pour associer cette commande à votre espace personnel. Votre sélection sera intégralement conservée.
              </p>
              <button
                type="button"
                onClick={onGoogleSignIn}
                disabled={authLoading}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-900 font-semibold text-sm inline-flex items-center justify-center gap-2.5 cursor-pointer"
              >
                <GoogleMark className="w-4 h-4" />
                {authLoading ? 'Connexion…' : 'Se connecter avec Google'}
              </button>
            </div>
          )}

          {formError && (
            <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
              {formError}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !isSignedIn || selectedBooks.length === 0}
            className="w-full min-h-[52px] px-6 py-3.5 rounded-2xl bg-[#6025E1] hover:bg-[#501bc4] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white font-semibold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <Lock className="w-4 h-4" />
            <span>{submitting ? 'Création de la session…' : 'Valider mon numéro et verrouiller'}</span>
          </button>
        </form>
      ) : activeLock && !isExpired ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-6 space-y-4">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-[#1D4ED8] shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-bold text-[#0B143D]">
                Commande {activeLock.orderId} verrouillée
              </p>
              <p className="text-slate-600 mt-0.5">
                Numéro validé : <span className="font-semibold tabular-nums">{activeLock.phoneNumber}</span>
                {lockedOperatorInfo ? ` (${lockedOperatorInfo.name})` : ''}
              </p>
            </div>
          </div>

          {!gatewayInfo?.macroDroidConfigured && (
            <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <p className="leading-relaxed">
                La passerelle HTTP MacroDroid n’est pas encore connectée à ce serveur. Aucun paiement ne sera confirmé automatiquement tant que la passerelle externe n’aura pas été configurée.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => onOpenInstructions(activeLock.operator)}
              className="min-h-[48px] px-5 py-3 rounded-2xl bg-[#1D4ED8] hover:bg-blue-700 text-white text-sm font-semibold cursor-pointer"
            >
              Instructions de transfert
            </button>
            <button
              type="button"
              onClick={onOpenVerifyCode}
              className="min-h-[48px] px-5 py-3 rounded-2xl bg-[#6025E1] hover:bg-[#501bc4] text-white text-sm font-semibold cursor-pointer"
            >
              Saisir le code à 6 chiffres
            </button>
          </div>
        </div>
      ) : null}

      {/* Official operator logos selector for instructions */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6">
        <h2 className="text-sm font-bold text-[#0B143D] mb-4">
          Instructions selon votre opérateur
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {RDC_OPERATORS.map((op) => (
            <button
              key={op.id}
              type="button"
              onClick={() => onOpenInstructions(op.id)}
              className="min-h-[88px] p-3 rounded-2xl border border-slate-200 hover:border-[#1D4ED8] hover:bg-[#F8FAFF] bg-white flex flex-col items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <div className="h-9 w-full flex items-center justify-center">
                <img
                  src={op.logoUrl}
                  alt={op.logoAlt}
                  className="max-h-9 max-w-full object-contain"
                />
              </div>
              <span className="text-[11px] font-semibold text-slate-700 text-center leading-tight">
                {op.name}
              </span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => onOpenInstructions(activeLock?.operator || detectedOperator?.id || 'airtel')}
          className="mt-4 w-full min-h-[44px] rounded-xl bg-[#EEF2FF] hover:bg-indigo-100 text-[#1D4ED8] text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          <Info className="w-4 h-4" />
          Voir les étapes détaillées pour envoyer l’argent
        </button>
      </div>
    </div>
  );
}
