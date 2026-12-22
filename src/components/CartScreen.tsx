import { ArrowRight, Lock, RotateCcw, ShoppingBag, Trash2 } from 'lucide-react';
import { formatFc } from '../data/catalog';
import type { ActiveCartLock, Book } from '../types/app';

interface CartScreenProps {
  selectedBooks: Book[];
  activeLock: ActiveCartLock | null;
  expiredSelectionAvailable: boolean;
  onRemoveBook: (bookId: string) => void;
  onClearCart: () => void;
  onProceedToPayment: () => void;
  onOpenLockedPayment: () => void;
  onRevalidateCart: () => void;
  onBrowseCatalog: () => void;
}

export function CartScreen({
  selectedBooks,
  activeLock,
  expiredSelectionAvailable,
  onRemoveBook,
  onClearCart,
  onProceedToPayment,
  onOpenLockedPayment,
  onRevalidateCart,
  onBrowseCatalog,
}: CartScreenProps) {
  const isLocked = Boolean(activeLock && !activeLock.expired);
  const totalFc = selectedBooks.reduce((sum, book) => sum + book.priceFc, 0);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-6 pb-28 md:pb-12">
      <div className="flex items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-[#0B143D] tracking-tight">
            Mon Panier
          </h1>
          <p className="text-sm text-slate-600 mt-0.5 tabular-nums">
            Livres sélectionnés : {selectedBooks.length}
          </p>
        </div>

        {selectedBooks.length > 0 && !isLocked && (
          <button
            type="button"
            onClick={onClearCart}
            className="min-h-[40px] px-3 py-2 rounded-xl text-xs font-semibold text-red-600 hover:bg-red-50 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            Vider
          </button>
        )}
      </div>

      {/* Expired Order Banner */}
      {expiredSelectionAvailable && !isLocked && (
        <div className="mb-6 rounded-2xl bg-amber-50 border border-amber-200 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-sm font-bold text-amber-950">Session de paiement expirée</h2>
            <p className="text-sm text-amber-900/85 mt-1">
              Le délai de 20 minutes s’est écoulé sans confirmation de paiement. Votre sélection de livres a été conservée pour vous permettre de créer une nouvelle commande.
            </p>
          </div>
          <button
            type="button"
            onClick={onRevalidateCart}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#6025E1] hover:bg-[#501bc4] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            Revalider mon panier
          </button>
        </div>
      )}

      {/* Locked Order Notice */}
      {isLocked && activeLock && (
        <div className="mb-6 rounded-2xl bg-[#EEF2FF] border border-indigo-200 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-[#1D4ED8] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-bold text-[#0B143D]">
                Panier verrouillé &middot; Commande {activeLock.orderId}
              </h2>
              <p className="text-sm text-slate-600 mt-1">
                Votre numéro Mobile Money (<span className="font-semibold tabular-nums">{activeLock.phoneNumber}</span>) a été validé. Ce panier ne peut plus être modifié pendant la session de paiement.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenLockedPayment}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#1D4ED8] hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Poursuivre le paiement
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Selected items list */}
        <div className="lg:col-span-7 space-y-3">
          {selectedBooks.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-8 sm:p-10 text-center">
              <ShoppingBag className="w-11 h-11 text-slate-300 mx-auto mb-3" />
              <h2 className="text-lg font-bold text-[#0B143D] mb-1">Votre panier est vide</h2>
              <p className="text-sm text-slate-500 mb-6">
                Parcourez le catalogue pour sélectionner un ou plusieurs livres numériques PDF.
              </p>
              <button
                type="button"
                onClick={onBrowseCatalog}
                className="min-h-[48px] px-6 py-3 rounded-2xl bg-[#1D4ED8] hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                Découvrir le catalogue
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            selectedBooks.map((book) => (
              <div
                key={book.id}
                className="bg-white rounded-2xl border border-slate-200 p-4 flex items-center gap-4"
              >
                <div className="w-16 aspect-[2/3] rounded-xl overflow-hidden bg-slate-100 shrink-0">
                  <img
                    src={book.coverUrl}
                    alt={`Couverture de ${book.title}`}
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-base font-bold text-[#0B143D] truncate">{book.title}</h3>
                  <p className="text-xs text-slate-500 truncate">{book.author}</p>
                  <p className="text-base font-extrabold text-[#6025E1] tabular-nums mt-1.5">
                    {formatFc(book.priceFc)}
                  </p>
                </div>
                {!isLocked && (
                  <button
                    type="button"
                    onClick={() => onRemoveBook(book.id)}
                    aria-label={`Retirer ${book.title}`}
                    className="min-w-[44px] min-h-[44px] rounded-xl text-red-500 hover:bg-red-50 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        {/* Summary & CTA */}
        <aside className="lg:col-span-5 bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 space-y-5">
          <div className="bg-[#F4F6FB] rounded-2xl p-4 text-center">
            <p className="text-sm font-medium text-slate-600 mb-1">Total à payer</p>
            <p className="text-3xl font-extrabold text-[#6025E1] tabular-nums">
              {formatFc(totalFc)}
            </p>
          </div>

          <button
            type="button"
            disabled={selectedBooks.length === 0}
            onClick={isLocked ? onOpenLockedPayment : onProceedToPayment}
            className="w-full min-h-[52px] px-6 py-3.5 rounded-2xl bg-[#6025E1] hover:bg-[#501bc4] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white font-semibold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <span>{isLocked ? 'Voir la session de paiement' : 'Acheter'}</span>
            <ArrowRight className="w-5 h-5" />
          </button>

          <div className="rounded-2xl bg-[#EEF2FF] p-4 flex items-start gap-3 text-xs text-[#0B143D]">
            <Lock className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              Votre panier sera verrouillé dès la validation de votre numéro Mobile Money. Vous disposerez alors de <strong>20 minutes</strong> pour effectuer le transfert.
            </p>
          </div>

          {!isLocked && selectedBooks.length > 0 && (
            <button
              type="button"
              onClick={onBrowseCatalog}
              className="w-full min-h-[44px] text-sm font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
            >
              Ajouter d’autres livres
            </button>
          )}
        </aside>
      </div>
    </div>
  );
}
