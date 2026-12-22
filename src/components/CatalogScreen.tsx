import { BookOpen, Check, Info, Plus, Search, ShoppingBag } from 'lucide-react';
import { useMemo, useState } from 'react';
import { formatFc } from '../data/catalog';
import type { Book } from '../types/app';

interface CatalogScreenProps {
  books: Book[];
  selectedBookIds: string[];
  ownedBookIds: string[];
  cartLocked: boolean;
  onToggleSelect: (bookId: string) => void;
  onViewDetails: (book: Book) => void;
  onOpenCart: () => void;
  onOpenBooks: () => void;
}

export function CatalogScreen({
  books,
  selectedBookIds,
  ownedBookIds,
  cartLocked,
  onToggleSelect,
  onViewDetails,
  onOpenCart,
  onOpenBooks,
}: CatalogScreenProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('Tous');

  const categories = useMemo(() => {
    const unique = Array.from(new Set(books.map((b) => b.category)));
    return ['Tous', ...unique];
  }, [books]);

  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return books.filter((book) => {
      const matchCat = activeCategory === 'Tous' || book.category === activeCategory;
      if (!matchCat) return false;
      if (!q) return true;
      return (
        book.title.toLowerCase().includes(q) ||
        book.author.toLowerCase().includes(q) ||
        book.category.toLowerCase().includes(q) ||
        book.isbn.toLowerCase().includes(q)
      );
    });
  }, [books, searchQuery, activeCategory]);

  const selectedCount = selectedBookIds.length;
  const totalFc = books
    .filter((b) => selectedBookIds.includes(b.id))
    .reduce((sum, b) => sum + b.priceFc, 0);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-6 pb-28 md:pb-12">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-[#0B143D] tracking-tight">
            Catalogue des Livres
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Sélectionnez un ou plusieurs livres numériques au format PDF.
          </p>
        </div>

        {selectedCount > 0 && (
          <button
            type="button"
            onClick={onOpenCart}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#6025E1] hover:bg-[#501bc4] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
          >
            <ShoppingBag className="w-4 h-4" />
            <span>
              Voir ma sélection ({selectedCount}) &middot; <span className="tabular-nums">{formatFc(totalFc)}</span>
            </span>
          </button>
        )}
      </div>

      {/* Search bar */}
      <div className="relative mb-4">
        <Search className="w-5 h-5 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Rechercher un livre, un auteur ou un ISBN…"
          aria-label="Rechercher un livre"
          className="w-full min-h-[48px] pl-12 pr-4 rounded-2xl bg-white border border-slate-200 text-sm sm:text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 transition-colors"
        />
      </div>

      {/* Interactive Category Tabs */}
      <div
        role="tablist"
        aria-label="Catégories de livres"
        className="flex items-center gap-2 overflow-x-auto pb-2 mb-6"
      >
        {categories.map((cat) => {
          const active = cat === activeCategory;
          return (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveCategory(cat)}
              className={`min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'bg-[#1D4ED8] text-white'
                  : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
              }`}
            >
              {cat}
            </button>
          );
        })}
      </div>

      {cartLocked && (
        <div className="mb-6 rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3.5 text-sm text-amber-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <span>
            Une session de paiement est actuellement verrouillée. Finalisez-la ou attendez son expiration pour modifier votre panier.
          </span>
          <button
            type="button"
            onClick={onOpenCart}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-amber-900 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer hover:bg-amber-800 transition-colors"
          >
            Voir ma commande
          </button>
        </div>
      )}

      {/* Book Grid */}
      {filteredBooks.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-10 text-center">
          <BookOpen className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <h2 className="text-lg font-bold text-slate-900 mb-1">Aucun livre trouvé</h2>
          <p className="text-sm text-slate-500 mb-5">
            Essayez un autre mot-clé ou réinitialisez le filtre de catégorie.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setActiveCategory('Tous');
            }}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#1D4ED8] text-white text-sm font-semibold cursor-pointer hover:bg-blue-700 transition-colors"
          >
            Afficher tout le catalogue
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filteredBooks.map((book) => {
            const isSelected = selectedBookIds.includes(book.id);
            const isOwned = ownedBookIds.includes(book.id);

            return (
              <article
                key={book.id}
                className="bg-white rounded-3xl border border-slate-200/90 overflow-hidden shadow-sm hover:shadow-md transition-shadow flex flex-col"
              >
                <div className="flex flex-row md:flex-col gap-4 p-4 sm:p-5 flex-1">
                  {/* Cover */}
                  <button
                    type="button"
                    onClick={() => onViewDetails(book)}
                    className="w-28 sm:w-32 md:w-full aspect-[2/3] md:aspect-[3/4] rounded-2xl overflow-hidden bg-slate-100 shrink-0 cursor-pointer group"
                    aria-label={`Voir les détails de ${book.title}`}
                  >
                    <img
                      src={book.coverUrl}
                      alt={`Couverture officielle du livre ${book.title}`}
                      className="w-full h-full object-cover md:object-contain md:bg-[#F8FAFC] md:p-2 group-hover:scale-[1.02] transition-transform"
                      referrerPolicy="no-referrer"
                    />
                  </button>

                  {/* Bibliographic info */}
                  <div className="flex-1 min-w-0 flex flex-col">
                    <div className="text-xs text-slate-500 mb-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span>{book.category}</span>
                      <span aria-hidden="true">&middot;</span>
                      <span className="tabular-nums">{book.pageCount} pages</span>
                      <span aria-hidden="true">&middot;</span>
                      <span>PDF</span>
                    </div>

                    <h2 className="text-lg sm:text-xl font-bold text-[#0B143D] leading-snug mb-1">
                      {book.title}
                    </h2>

                    <p className="text-sm font-medium text-slate-600 mb-2">{book.author}</p>

                    <p className="text-xs text-slate-500 line-clamp-2 mb-4 hidden sm:block">
                      {book.publisher} &middot; {book.firstPublishedYear} &middot; ISBN {book.isbn}
                    </p>

                    <div className="mt-auto pt-3 border-t border-slate-100">
                      <div className="text-xl font-extrabold text-[#0B143D] tabular-nums mb-3">
                        {formatFc(book.priceFc)}
                      </div>

                      <div className="flex items-center gap-2">
                        {isOwned ? (
                          <button
                            type="button"
                            onClick={onOpenBooks}
                            className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <Check className="w-4 h-4 shrink-0" />
                            Débloqué
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onToggleSelect(book.id)}
                            disabled={cartLocked && !isSelected}
                            className={`flex-1 min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed ${
                              isSelected
                                ? 'bg-[#6025E1] hover:bg-[#501bc4] text-white'
                                : 'bg-[#1D4ED8] hover:bg-blue-700 text-white'
                            }`}
                          >
                            {isSelected ? (
                              <>
                                <Check className="w-4 h-4 shrink-0" />
                                Sélectionné
                              </>
                            ) : (
                              <>
                                <Plus className="w-4 h-4 shrink-0" />
                                Sélectionner
                              </>
                            )}
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => onViewDetails(book)}
                          aria-label={`Détails de ${book.title}`}
                          className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
                        >
                          <Info className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Honest note about extensible catalog */}
      <div className="mt-10 rounded-2xl bg-white border border-slate-200/80 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#0B143D]">Catalogue évolutif</h3>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            Seul le livre fourni (<span className="font-semibold">Comment prier</span> de Dag Heward-Mills) est référencé afin de garantir l’exactitude bibliographique. L’architecture est prête pour accueillir vos prochains titres PDF.
          </p>
        </div>
      </div>
    </div>
  );
}
