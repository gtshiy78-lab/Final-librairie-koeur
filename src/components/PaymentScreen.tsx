import {
  AlertCircle,
  Check,
  Clock,
  Copy,
  Info,
  Lock,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Wallet,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  BENEFICIARY_NAME,
  BENEFICIARY_NETWORK,
  BENEFICIARY_NUMBER,
  PAYMENT_WINDOW_MINUTES,
  formatFc,
} from '../data/catalog';
import { RDC_OPERATORS, analyzeRdcPrefix, getOperatorById } from '../data/operators';
import type { ActiveCartLock, Book, GatewayInfo, MobileMoneyOperatorId } from '../types/app';
import { GoogleMark } from './GoogleMark';

interface PaymentScreenProps {
  selectedBooks: Book[];
  activeLock: ActiveCartLock | null;
  gatewayInfo: GatewayInfo | null;
  creditBalanceFc: number;
  isSignedIn: boolean;
  authLoading: boolean;
  onGoogleSignIn: () => void;
  onValidatePhone: (
    phone: string,
    operator: MobileMoneyOperatorId,
    operatorConfirmedByUser: boolean,
    applyCreditFc: number
  ) => Promise<void>;
  onRetryNotification: (orderId: string) => Promise<void>;
  onCancelOrder: (orderId: string) => Promise<void>;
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
  creditBalanceFc,
  isSignedIn,
  authLoading,
  onGoogleSignIn,
  onValidatePhone,
  onRetryNotification,
  onCancelOrder,
  onOpenInstructions,
  onOpenVerifyCode,
  onExpireSession,
  onRevalidateCart,
}: PaymentScreenProps) {
  const [phone, setPhone] = useState(activeLock?.phoneNumber || '');
  const [manualOperator, setManualOperator] = useState<MobileMoneyOperatorId | null>(null);
  const [showPortabilityPicker, setShowPortabilityPicker] = useState(false);
  const [applyCredit, setApplyCredit] = useState(false);
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(() =>
    activeLock && !activeLock.expired
      ? Math.max(0, activeLock.expiresAtMs - Date.now())
      : PAYMENT_WINDOW_MINUTES * 60 * 1000
  );

  const isLocked = Boolean(activeLock && !activeLock.expired);
  const isExpired = Boolean(activeLock?.expired);
  const subtotalFc = isLocked && activeLock
    ? activeLock.subtotalFc ?? activeLock.totalAmountFc
    : selectedBooks.reduce((s, b) => s + b.priceFc, 0);

  const creditToApplyFc = isLocked && activeLock
    ? activeLock.creditAppliedFc ?? 0
    : applyCredit && isSignedIn
      ? Math.min(creditBalanceFc, subtotalFc)
      : 0;

  const amountDueFc = isLocked && activeLock
    ? activeLock.amountDueFc ?? activeLock.totalAmountFc
    : Math.max(0, subtotalFc - creditToApplyFc);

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
    const digitsOnly = raw.replace(/\D/g, '').slice(0, 10);
    setPhone(digitsOnly);
    setManualOperator(null);
    setFormError(null);
  };

  const startsWithZero = phone.length === 0 || phone.startsWith('0');
  const analysis = useMemo(
    () => (phone.length >= 3 && startsWithZero ? analyzeRdcPrefix(phone) : null),
    [phone, startsWithZero]
  );

  const requiresManualSelection = Boolean(
    analysis && (analysis.requiresConfirmation || showPortabilityPicker)
  );

  const resolvedOperatorId: MobileMoneyOperatorId | null = useMemo(() => {
    if (manualOperator) return manualOperator;
    if (analysis && !analysis.requiresConfirmation && analysis.detectedOperator) {
      return analysis.detectedOperator;
    }
    return null;
  }, [manualOperator, analysis]);

  const resolvedOperatorInfo = resolvedOperatorId ? getOperatorById(resolvedOperatorId) : null;

  const allowedOperatorOptions = useMemo(() => {
    if (showPortabilityPicker) return RDC_OPERATORS;
    if (analysis && analysis.alternatives.length > 0) {
      return RDC_OPERATORS.filter((op) => analysis.alternatives.includes(op.id));
    }
    return RDC_OPERATORS;
  }, [analysis, showPortabilityPicker]);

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
    if (!resolvedOperatorId) {
      setFormError(
        analysis?.note || 'Veuillez confirmer manuellement votre opérateur Mobile Money avant de valider.'
      );
      return;
    }

    const confirmedByUser = Boolean(
      manualOperator || analysis?.requiresConfirmation || showPortabilityPicker
    );

    setSubmitting(true);
    try {
      await onValidatePhone(phone, resolvedOperatorId, confirmedByUser, creditToApplyFc);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erreur lors de la validation du numéro.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetryClick = async () => {
    if (!activeLock) return;
    setRetrying(true);
    try {
      await onRetryNotification(activeLock.orderId);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Échec lors de la relance MacroDroid.');
    } finally {
      setRetrying(false);
    }
  };

  const handleCancelClick = async () => {
    if (!activeLock) return;
    setCancelling(true);
    try {
      await onCancelOrder(activeLock.orderId);
      setConfirmingCancel(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Impossible d’annuler cette commande.');
    } finally {
      setCancelling(false);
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
          <p className="text-xs font-medium text-amber-900/80">
            {creditToApplyFc > 0 ? 'Reste à payer (Mobile Money)' : 'Montant à payer'}
          </p>
          <p className="text-2xl sm:text-3xl font-extrabold text-[#6025E1] tabular-nums">
            {formatFc(amountDueFc)}
          </p>
          {creditToApplyFc > 0 && (
            <p className="text-[11px] text-amber-900/80 mt-1 tabular-nums">
              Sous-total {formatFc(subtotalFc)} &minus; Crédit {formatFc(creditToApplyFc)}
            </p>
          )}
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
            <div className="mt-2.5 flex items-center justify-between text-xs gap-2 flex-wrap">
              <span className="tabular-nums text-slate-500">{phone.length} / 10 chiffres</span>

              {!startsWithZero && (
                <span className="text-red-600 font-semibold flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  Doit commencer par 0
                </span>
              )}

              {resolvedOperatorInfo && !analysis?.requiresConfirmation && (
                <span className="inline-flex items-center gap-2 font-semibold text-[#0B143D]">
                  <img
                    src={resolvedOperatorInfo.logoUrl}
                    alt={resolvedOperatorInfo.logoAlt}
                    className="h-4 w-auto object-contain"
                  />
                  <span>{resolvedOperatorInfo.name}</span>
                </span>
              )}

              {analysis?.requiresConfirmation && (
                <span className="text-amber-700 font-semibold flex items-center gap-1">
                  <Info className="w-3.5 h-3.5" />
                  Confirmation manuelle requise
                </span>
              )}
            </div>

            {analysis?.note && (
              <p className="mt-2 text-xs text-slate-600 flex items-start gap-1.5">
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#1D4ED8]" />
                <span>{analysis.note}</span>
              </p>
            )}

            {/* Explicit operator confirmation / portability override */}
            {phone.length >= 3 && startsWithZero && (
              <div className="mt-3 space-y-2.5">
                {!analysis?.requiresConfirmation && !showPortabilityPicker && (
                  <button
                    type="button"
                    onClick={() => setShowPortabilityPicker(true)}
                    className="text-xs font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                  >
                    Ce numéro a été porté vers un autre réseau ? Changer d’opérateur
                  </button>
                )}

                {requiresManualSelection && (
                  <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-bold text-[#0B143D]">
                        Confirmez votre opérateur Mobile Money :
                      </p>
                      {showPortabilityPicker && !analysis?.requiresConfirmation && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowPortabilityPicker(false);
                            setManualOperator(null);
                          }}
                          className="text-[11px] font-semibold text-slate-500 hover:underline cursor-pointer"
                        >
                          Fermer
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {allowedOperatorOptions.map((op) => {
                        const selected = manualOperator === op.id || (!manualOperator && analysis?.detectedOperator === op.id && showPortabilityPicker);
                        return (
                          <button
                            key={op.id}
                            type="button"
                            onClick={() => {
                              setManualOperator(op.id);
                              setFormError(null);
                            }}
                            className={`min-h-[60px] p-2 rounded-xl border text-center flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                              selected
                                ? 'border-[#6025E1] bg-[#EEF2FF] text-[#0B143D]'
                                : 'border-slate-200 bg-white hover:border-[#1D4ED8] text-slate-700'
                            }`}
                          >
                            <img
                              src={op.logoUrl}
                              alt={op.logoAlt}
                              className="h-5 max-w-full object-contain"
                            />
                            <span className="text-[11px] font-semibold leading-tight">{op.shortName}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Optional customer credit deduction (Option A) */}
          {isSignedIn && creditBalanceFc > 0 && selectedBooks.length > 0 && (
            <label className="flex items-start gap-3 rounded-2xl bg-[#EEF2FF] border border-indigo-200 p-4 cursor-pointer">
              <input
                type="checkbox"
                checked={applyCredit}
                onChange={(e) => setApplyCredit(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#6025E1]"
              />
              <div className="text-xs text-[#0B143D] leading-relaxed">
                <span className="font-bold inline-flex items-center gap-1.5">
                  <Wallet className="w-3.5 h-3.5 text-[#6025E1]" />
                  Appliquer mon solde crédit ({formatFc(creditBalanceFc)} disponible)
                </span>
                <p className="text-slate-600 mt-0.5">
                  Déduction automatique vérifiée côté serveur. Montant restant à payer :{' '}
                  <strong className="tabular-nums">
                    {formatFc(Math.max(0, subtotalFc - Math.min(creditBalanceFc, subtotalFc)))}
                  </strong>
                  .
                </p>
              </div>
            </label>
          )}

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
            <span>
              {submitting
                ? 'Création sécurisée…'
                : amountDueFc === 0 && creditToApplyFc > 0
                  ? 'Régler avec mon solde crédit'
                  : 'Valider mon numéro et verrouiller'}
            </span>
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
              {activeLock.status === 'paid' && (
                <p className="text-emerald-700 font-semibold mt-1">
                  Paiement confirmé ! Saisissez votre code SMS à 6 chiffres pour débloquer vos livres.
                </p>
              )}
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

          {activeLock.gatewayStatus === 'failed' && (
            <div className="rounded-2xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-800 space-y-2.5">
              <p className="leading-relaxed">
                <strong>Notification MacroDroid échouée :</strong> votre commande est bien enregistrée sans doublon, mais le relais externe n’a pas répondu ({activeLock.gatewayLastError || 'erreur réseau'}).
              </p>
              <button
                type="button"
                disabled={retrying}
                onClick={handleRetryClick}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
                {retrying ? 'Relance…' : 'Relancer la notification MacroDroid'}
              </button>
            </div>
          )}

          {formError && (
            <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
              {formError}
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

          {activeLock.status !== 'paid' && (
            <div className="pt-2 border-t border-slate-100">
              {!confirmingCancel ? (
                <button
                  type="button"
                  onClick={() => setConfirmingCancel(true)}
                  className="text-xs font-semibold text-slate-500 hover:text-red-600 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Annuler cette commande
                </button>
              ) : (
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-700">Confirmer l’annulation de {activeLock.orderId} ?</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmingCancel(false)}
                      className="min-h-[34px] px-3 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold cursor-pointer"
                    >
                      Retour
                    </button>
                    <button
                      type="button"
                      disabled={cancelling}
                      onClick={handleCancelClick}
                      className="min-h-[34px] px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer disabled:opacity-60"
                    >
                      {cancelling ? 'Annulation…' : 'Oui, annuler'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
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
          onClick={() => onOpenInstructions(activeLock?.operator || resolvedOperatorId || 'airtel')}
          className="mt-4 w-full min-h-[44px] rounded-xl bg-[#EEF2FF] hover:bg-indigo-100 text-[#1D4ED8] text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          <Info className="w-4 h-4" />
          Voir les étapes détaillées pour envoyer l’argent
        </button>
      </div>
    </div>
  );
}
