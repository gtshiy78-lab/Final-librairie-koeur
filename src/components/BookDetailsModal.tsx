import { Check, Lock, Plus, X } from 'lucide-react';
import { formatFc } from '../data/catalog';
import type { Book } from '../types/app';

interface BookDetailsModalProps {
  book: Book | null;
  isSelected: boolean;
  isOwned: boolean;
  cartLocked: boolean;
  onClose: () => void;
  onToggleSelect: (bookId: string) => void;
  onOpenBooks: () => void;
}

export function BookDetailsModal({
  book,
  isSelected,
  isOwned,
  cartLocked,
  onClose,
  onToggleSelect,
  onOpenBooks,
}: BookDetailsModalProps) {
  if (!book) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="book-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-2xl bg-white rounded-t-3xl sm:rounded-3xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-100">
          <h2 id="book-modal-title" className="text-base sm:text-lg font-bold text-[#0B143D] truncate pr-4">
            Fiche du livre
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="min-w-[40px] min-h-[40px] rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-6">
          <div className="flex flex-col sm:flex-row gap-5">
            <div className="w-36 sm:w-40 aspect-[2/3] rounded-2xl overflow-hidden bg-slate-100 shrink-0 mx-auto sm:mx-0">
              <img
                src={book.coverUrl}
                alt={`Couverture officielle de ${book.title}`}
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            </div>

            <div className="flex-1 min-w-0">
              <p className="text-xs font-medium text-slate-500 mb-1">
                {book.category} &middot; {book.pageCount} pages &middot; PDF
              </p>
              <h3 className="text-2xl font-extrabold text-[#0B143D] leading-tight mb-1">
                {book.title}
              </h3>
              <p className="text-sm font-semibold text-[#1D4ED8] mb-3">{book.author}</p>
              <p className="text-sm text-slate-600 leading-relaxed mb-4">{book.description}</p>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-xs text-slate-600 pt-3 border-t border-slate-100">
                <div>
                  <dt className="text-slate-400">Titre original</dt>
                  <dd className="font-semibold text-slate-800">{book.originalTitle}</dd>
                </div>
                <div>
                  <dt className="text-slate-400">Éditeur</dt>
                  <dd className="font-semibold text-slate-800">{book.publisher}</dd>
                </div>
                <div>
                  <dt className="text-slate-400">Édition</dt>
                  <dd className="font-semibold text-slate-800">
                    {book.firstPublishedYear} ({book.printingInfo})
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Traduction</dt>
                  <dd className="font-semibold text-slate-800">{book.translator}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-slate-400">ISBN</dt>
                  <dd className="font-semibold text-slate-800 tabular-nums">{book.isbn}</dd>
                </div>
              </dl>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100">
            <h4 className="text-sm font-bold text-[#0B143D] mb-3">
              Table des chapitres (extrait du PDF)
            </h4>
            <ol className="divide-y divide-slate-100">
              {book.chapters.map((ch) => (
                <li key={ch.number} className="py-2.5 flex items-baseline justify-between gap-4 text-sm">
                  <span className="text-slate-700">
                    <span className="font-semibold text-[#0B143D] mr-2 tabular-nums">
                      {ch.number}.
                    </span>
                    {ch.title}
                  </span>
                  <span className="text-xs text-slate-400 tabular-nums shrink-0">p. {ch.page}</span>
                </li>
              ))}
            </ol>
          </div>

          <div className="rounded-2xl bg-slate-50 border border-slate-200 px-4 py-3 text-xs text-slate-600 flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
            <span>
              Le fichier PDF intégral ({book.pageCount} pages) est protégé côté serveur. Son accès est réservé aux comptes disposant d’un achat vérifié.
            </span>
          </div>
        </div>

        {/* Sticky footer CTA */}
        <div className="px-5 sm:px-6 py-4 bg-white border-t border-slate-100 flex items-center justify-between gap-4 pb-safe">
          <div>
            <p className="text-xs text-slate-500">Prix</p>
            <p className="text-xl font-extrabold text-[#0B143D] tabular-nums">{formatFc(book.priceFc)}</p>
          </div>

          {isOwned ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenBooks();
              }}
              className="min-h-[48px] px-6 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              <Check className="w-4 h-4" />
              Ouvrir dans Mes livres
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onToggleSelect(book.id)}
              disabled={cartLocked && !isSelected}
              className={`min-h-[48px] px-6 py-3 rounded-2xl text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50 ${
                isSelected
                  ? 'bg-[#6025E1] hover:bg-[#501bc4]'
                  : 'bg-[#1D4ED8] hover:bg-blue-700'
              }`}
            >
              {isSelected ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              {isSelected ? 'Retirer de la sélection' : 'Sélectionner ce livre'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
