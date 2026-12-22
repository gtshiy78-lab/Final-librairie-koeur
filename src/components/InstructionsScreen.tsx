import { AlertTriangle, CheckCircle2, Copy, Check } from 'lucide-react';
import { useState } from 'react';
import { BENEFICIARY_NAME, BENEFICIARY_NETWORK, BENEFICIARY_NUMBER, formatFc } from '../data/catalog';
import { RDC_OPERATORS, getOperatorById } from '../data/operators';
import type { MobileMoneyOperatorId } from '../types/app';

interface InstructionsScreenProps {
  selectedOperator: MobileMoneyOperatorId;
  amountFc: number;
  onSelectOperator: (op: MobileMoneyOperatorId) => void;
  onGoToVerify: () => void;
}

export function InstructionsScreen({
  selectedOperator,
  amountFc,
  onSelectOperator,
  onGoToVerify,
}: InstructionsScreenProps) {
  const [copied, setCopied] = useState(false);
  const op = getOperatorById(selectedOperator);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(BENEFICIARY_NUMBER);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-6 pb-28 md:pb-12 space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-[#0B143D] tracking-tight">
          Instructions de paiement
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Sélectionnez votre opérateur pour afficher la procédure vers {BENEFICIARY_NETWORK}.
        </p>
      </div>

      {/* Operator Tabs with authentic logos */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {RDC_OPERATORS.map((item) => {
          const active = item.id === selectedOperator;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectOperator(item.id)}
              className={`min-h-[82px] p-3 rounded-2xl border-2 bg-white flex flex-col items-center justify-center gap-2 transition-colors cursor-pointer ${
                active ? 'border-[#1D4ED8] bg-[#F8FAFF]' : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="h-8 w-full flex items-center justify-center">
                <img
                  src={item.logoUrl}
                  alt={item.logoAlt}
                  className="max-h-8 max-w-full object-contain"
                />
              </div>
              <span className="text-[11px] font-semibold text-slate-800 whitespace-nowrap">
                {item.shortName}
              </span>
            </button>
          );
        })}
      </div>

      {/* Selected Operator Details Card */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-4">
            <div className="h-12 w-24 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-center p-2 shrink-0">
              <img src={op.logoUrl} alt={op.logoAlt} className="max-h-full max-w-full object-contain" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-[#0B143D]">Si vous utilisez {op.name}</h2>
              <p className="text-xs text-slate-500">Préfixes ARPTC : {op.prefixes.join(', ')}</p>
            </div>
          </div>

          <div className="text-left sm:text-right">
            <p className="text-xs text-slate-500">Montant exact</p>
            <p className="text-xl font-extrabold text-[#6025E1] tabular-nums">{formatFc(amountFc)}</p>
          </div>
        </div>

        {/* Cross-network / honest disclaimer */}
        <p className="text-sm text-slate-700 leading-relaxed">{op.crossNetworkNote}</p>

        {!op.instructionsConfigured && (
          <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-950 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <strong>Procédure USSD à vérifier :</strong> aucun code USSD n’a été inventé. Cette trame numérotée est prête à recevoir les codes exacts après vérification officielle auprès de {op.name} RDC.
            </p>
          </div>
        )}

        {/* Numbered Steps */}
        <ol className="space-y-3">
          {op.stepsTemplate.map((step, index) => (
            <li key={index} className="flex items-start gap-3.5 text-sm text-slate-800 leading-relaxed">
              <span className="w-7 h-7 rounded-full bg-[#1D4ED8] text-white text-xs font-bold flex items-center justify-center shrink-0 tabular-nums mt-0.5">
                {index + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>

        {/* Beneficiary quick copy box */}
        <div className="rounded-2xl bg-[#F4F6FB] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-xs text-slate-500">Bénéficiaire {BENEFICIARY_NETWORK}</p>
            <p className="text-base font-extrabold text-[#0B143D]">
              {BENEFICIARY_NAME} &middot; <span className="tabular-nums">{BENEFICIARY_NUMBER}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-[#0B143D] inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copié' : 'Copier'}
          </button>
        </div>

        <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-900 flex items-start gap-2.5">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          <span>
            Après confirmation effective du paiement par le système de gestion, un code unique à 6 chiffres vous sera envoyé par SMS pour débloquer vos livres.
          </span>
        </div>

        <button
          type="button"
          onClick={onGoToVerify}
          className="w-full min-h-[52px] px-6 py-3.5 rounded-2xl bg-[#6025E1] hover:bg-[#501bc4] text-white font-semibold text-base transition-colors cursor-pointer"
        >
          J’ai reçu mon code à 6 chiffres
        </button>
      </div>
    </div>
  );
}
