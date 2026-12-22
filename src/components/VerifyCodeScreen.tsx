import { CheckCircle2, Lock, ShieldAlert } from 'lucide-react';
import { useRef, useState } from 'react';
import { verifyOrderCode } from '../lib/api';
import type { ActiveCartLock, GatewayInfo } from '../types/app';

interface VerifyCodeScreenProps {
  activeLock: ActiveCartLock | null;
  gatewayInfo: GatewayInfo | null;
  onUnlocked: () => Promise<void>;
  onGoToCart: () => void;
  onGoToBooks: () => void;
}

export function VerifyCodeScreen({
  activeLock,
  gatewayInfo,
  onUnlocked,
  onGoToCart,
  onGoToBooks,
}: VerifyCodeScreenProps) {
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  const code = digits.join('');

  const handleDigitChange = (index: number, raw: string) => {
    const clean = raw.replace(/\D/g, '');
    setErrorMsg(null);

    if (clean.length > 1) {
      const next = [...digits];
      for (let i = 0; i < 6; i++) {
        next[i] = clean[i] || '';
      }
      setDigits(next);
      inputRefs.current[Math.min(clean.length, 5)]?.focus();
      return;
    }

    const next = [...digits];
    next[index] = clean;
    setDigits(next);

    if (clean && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!activeLock) {
      setErrorMsg('Aucune commande active n’est sélectionnée pour valider un code.');
      return;
    }
    if (activeLock.expired) {
      setErrorMsg('Cette commande est expirée et ne peut plus être validée.');
      return;
    }
    if (code.length !== 6) {
      setErrorMsg('Veuillez saisir les 6 chiffres du code reçu par SMS.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await verifyOrderCode(activeLock.orderId, code);
      setSuccessMsg(result.message);
      setDigits(['', '', '', '', '', '']);
      await onUnlocked();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Code incorrect ou vérification temporairement indisponible.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto px-4 sm:px-6 pt-6 pb-28 md:pb-12">
      <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 text-center space-y-6">
        <div className="w-16 h-16 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto">
          <CheckCircle2 className="w-9 h-9" />
        </div>

        <div>
          <h1 className="text-2xl font-extrabold text-[#0B143D]">Validation du code SMS</h1>
          <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
            {activeLock
              ? `Commande ${activeLock.orderId} · Entrez le code aléatoire à 6 chiffres transmis après confirmation réelle du paiement.`
              : 'Entrez le code à 6 chiffres transmis par SMS après confirmation de votre paiement.'}
          </p>
        </div>

        {!gatewayInfo?.macroDroidConfigured && (
          <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 text-left text-xs text-amber-950 flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <strong>Passerelle non encore connectée :</strong> le système externe (MacroDroid / SMS) n’est pas configuré sur cette instance. Aucun code simulé n’est accepté afin de garantir la sécurité des PDF.
            </p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="grid grid-cols-6 gap-2 sm:gap-3" role="group" aria-label="Code à 6 chiffres">
            {digits.map((digit, index) => (
              <input
                key={index}
                ref={(el) => {
                  inputRefs.current[index] = el;
                }}
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={digit}
                aria-label={`Chiffre ${index + 1} sur 6`}
                onChange={(e) => handleDigitChange(index, e.target.value)}
                onKeyDown={(e) => handleKeyDown(index, e)}
                className="w-full aspect-square max-h-[60px] rounded-xl border-2 border-slate-200 focus:border-[#6025E1] focus:outline-none text-center text-2xl font-extrabold text-[#0B143D] tabular-nums bg-slate-50 focus:bg-white transition-colors"
              />
            ))}
          </div>

          {errorMsg && (
            <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700 text-left">
              {errorMsg}
            </div>
          )}

          {successMsg && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-800 space-y-3">
              <p>{successMsg}</p>
              <button
                type="button"
                onClick={onGoToBooks}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold cursor-pointer"
              >
                Accéder à Mes livres
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || code.length !== 6 || Boolean(successMsg)}
            className="w-full min-h-[52px] px-6 py-3.5 rounded-2xl bg-[#6025E1] hover:bg-[#501bc4] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white font-semibold text-base transition-colors cursor-pointer"
          >
            {submitting ? 'Vérification…' : 'Valider le code'}
          </button>
        </form>

        <div className="rounded-2xl bg-[#EEF2FF] p-4 text-left text-xs text-[#0B143D] flex items-start gap-2.5">
          <Lock className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            Ce code est strictement lié à cette commande, utilisable une seule fois, protégé par limitation de tentatives (5 essais max avant blocage temporaire de 15 minutes), et généré uniquement après confirmation réelle du paiement.
          </p>
        </div>

        <button
          type="button"
          onClick={onGoToCart}
          className="text-sm font-semibold text-[#1D4ED8] hover:underline cursor-pointer min-h-[40px]"
        >
          Retour au panier
        </button>
      </div>
    </div>
  );
}
