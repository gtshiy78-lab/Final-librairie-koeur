import { BookOpen, Download, Lock, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchProtectedBookPdf } from '../lib/api';
import type { Book, EntitlementRecord } from '../types/app';
import { GoogleMark } from './GoogleMark';

interface MyBooksScreenProps {
  books: Book[];
  entitlements: EntitlementRecord[];
  isSignedIn: boolean;
  authLoading: boolean;
  onGoogleSignIn: () => void;
  onBrowseCatalog: () => void;
}

export function MyBooksScreen({
  books,
  entitlements,
  isSignedIn,
  authLoading,
  onGoogleSignIn,
  onBrowseCatalog,
}: MyBooksScreenProps) {
  const [readerTitle, setReaderTitle] = useState<string | null>(null);
  const [readerUrl, setReaderUrl] = useState<string | null>(null);
  const [busyBookId, setBusyBookId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (readerUrl) URL.revokeObjectURL(readerUrl);
    };
  }, [readerUrl]);

  const unlockedBooks = books.filter((b) =>
    entitlements.some((e) => e.bookId === b.id && e.status === 'active')
  );

  const handleOpenPdf = async (book: Book, download: boolean) => {
    setErrorMsg(null);
    setBusyBookId(book.id);
    try {
      const blob = await fetchProtectedBookPdf(book.id, download);
      const url = URL.createObjectURL(blob);
      if (download) {
        const a = document.createElement('a');
        a.href = url;
        a.download = `${book.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      } else {
        if (readerUrl) URL.revokeObjectURL(readerUrl);
        setReaderTitle(book.title);
        setReaderUrl(url);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Accès refusé au document PDF.');
    } finally {
      setBusyBookId(null);
    }
  };

  const closeReader = () => {
    if (readerUrl) URL.revokeObjectURL(readerUrl);
    setReaderUrl(null);
    setReaderTitle(null);
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 pb-28 md:pb-12">
      <div className="mb-6">
        <h1 className="text-2xl sm:text-3xl font-extrabold text-[#0B143D] tracking-tight">
          Mes livres
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Retrouvez ici vos livres numériques achetés et vérifiés.
        </p>
      </div>

      {errorMsg && (
        <div role="alert" className="mb-6 rounded-2xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {errorMsg}
        </div>
      )}

      {!isSignedIn ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-8 sm:p-12 text-center max-w-lg mx-auto">
          <Lock className="w-11 h-11 text-[#1D4ED8] mx-auto mb-3" />
          <h2 className="text-lg font-bold text-[#0B143D] mb-2">
            Connectez-vous pour accéder à vos livres
          </h2>
          <p className="text-sm text-slate-600 mb-6 leading-relaxed">
            L’accès aux fichiers PDF est protégé et vérifié côté serveur à partir de votre compte Google.
          </p>
          <button
            type="button"
            onClick={onGoogleSignIn}
            disabled={authLoading}
            className="min-h-[48px] px-6 py-3 rounded-2xl bg-[#6025E1] hover:bg-[#501bc4] text-white font-semibold text-sm inline-flex items-center justify-center gap-3 cursor-pointer"
          >
            <span className="w-7 h-7 rounded-full bg-white flex items-center justify-center shrink-0">
              <GoogleMark className="w-4 h-4" />
            </span>
            {authLoading ? 'Connexion…' : 'Se connecter avec Google'}
          </button>
        </div>
      ) : unlockedBooks.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-8 sm:p-12 text-center max-w-lg mx-auto">
          <BookOpen className="w-11 h-11 text-slate-300 mx-auto mb-3" />
          <h2 className="text-lg font-bold text-[#0B143D] mb-2">
            Aucun livre débloqué pour le moment
          </h2>
          <p className="text-sm text-slate-600 mb-6 leading-relaxed">
            Dès que votre paiement Mobile Money sera confirmé et vérifié par le système de gestion, vos fichiers PDF apparaîtront automatiquement ici.
          </p>
          <button
            type="button"
            onClick={onBrowseCatalog}
            className="min-h-[48px] px-6 py-3 rounded-2xl bg-[#1D4ED8] hover:bg-blue-700 text-white font-semibold text-sm cursor-pointer"
          >
            Explorer le catalogue
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {unlockedBooks.map((book) => (
            <article
              key={book.id}
              className="bg-white rounded-3xl border border-slate-200 p-5 flex flex-col gap-4"
            >
              <div className="flex gap-4 sm:flex-col">
                <div className="w-24 sm:w-full aspect-[2/3] sm:aspect-[3/4] rounded-2xl overflow-hidden bg-slate-100 shrink-0">
                  <img
                    src={book.coverUrl}
                    alt={`Couverture de ${book.title}`}
                    className="w-full h-full object-cover sm:object-contain sm:p-2"
                    referrerPolicy="no-referrer"
                  />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-slate-500">
                    {book.category} &middot; {book.pageCount} pages
                  </p>
                  <h2 className="text-lg font-bold text-[#0B143D] mt-0.5">{book.title}</h2>
                  <p className="text-sm text-slate-600">{book.author}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 mt-auto">
                <button
                  type="button"
                  disabled={busyBookId === book.id}
                  onClick={() => handleOpenPdf(book, false)}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#1D4ED8] hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <BookOpen className="w-4 h-4" />
                  Lire
                </button>
                <button
                  type="button"
                  disabled={busyBookId === book.id}
                  onClick={() => handleOpenPdf(book, true)}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#EEF2FF] hover:bg-indigo-100 text-[#0B143D] text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Download className="w-4 h-4" />
                  PDF
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Authenticated PDF Viewer Modal */}
      {readerUrl && (
        <div className="fixed inset-0 z-50 bg-[#0B143D]/95 flex flex-col">
          <div className="h-14 px-4 flex items-center justify-between text-white border-b border-white/10">
            <h2 className="text-sm sm:text-base font-bold truncate pr-4">{readerTitle}</h2>
            <button
              type="button"
              onClick={closeReader}
              aria-label="Fermer le lecteur"
              className="min-w-[40px] min-h-[40px] rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <iframe
            src={readerUrl}
            title={readerTitle || 'Lecteur PDF'}
            className="flex-1 w-full bg-white"
          />
        </div>
      )}
    </div>
  );
}
