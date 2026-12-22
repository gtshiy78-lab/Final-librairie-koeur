import { ArrowRight, BookOpen, ShieldCheck, Smartphone } from 'lucide-react';
import { GoogleMark } from './GoogleMark';

interface WelcomeScreenProps {
  onGoogleSignIn: () => void;
  onExplore: () => void;
  authLoading: boolean;
  authError: string | null;
  isSignedIn: boolean;
  userFirstName?: string;
}

export function WelcomeScreen({
  onGoogleSignIn,
  onExplore,
  authLoading,
  authError,
  isSignedIn,
  userFirstName,
}: WelcomeScreenProps) {
  return (
    <div className="min-h-screen bg-[#0B143D] text-white flex flex-col justify-between relative overflow-hidden">
      {/* Subtle atmospheric glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-32 left-1/2 -translate-x-1/2 w-[720px] h-[720px] rounded-full bg-[#6025E1]/20 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute bottom-0 right-0 w-[420px] h-[420px] rounded-full bg-[#1D4ED8]/20 blur-3xl"
      />

      <main className="relative z-10 flex-1 w-full max-w-6xl mx-auto px-6 py-10 lg:py-16 flex flex-col lg:flex-row lg:items-center lg:gap-16 justify-center">
        {/* Brand & Actions column */}
        <div className="flex-1 flex flex-col items-center lg:items-start text-center lg:text-left">
          <div className="w-20 h-20 lg:w-24 lg:h-24 rounded-2xl overflow-hidden bg-[#0B143D] mb-6 shadow-lg shadow-black/30 ring-1 ring-white/10">
            <img
              src="/src/assets/images/brand_logo_mark_1797969845385.jpg"
              alt="Emblème Librairie Kœur"
              className="w-full h-full object-cover"
              referrerPolicy="no-referrer"
            />
          </div>

          <h1
            className="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-white mb-3"
            style={{ textWrap: 'balance' }}
          >
            Librairie Kœur
          </h1>

          <p className="text-base sm:text-lg text-blue-100/90 mb-3 max-w-md leading-relaxed">
            Votre librairie numérique en RDC.
          </p>

          <p className="font-editorial italic text-xl sm:text-2xl text-violet-200 tracking-wide mb-8">
            Lire &bull; Apprendre &bull; Réussir
          </p>

          {/* Primary Mobile Hero visual shown between tagline and CTAs on phones */}
          <div className="lg:hidden w-full max-w-[260px] aspect-square rounded-3xl overflow-hidden mb-8 ring-1 ring-white/10 shadow-2xl shadow-black/40">
            <img
              src="/src/assets/images/hero_open_book_1797969845983.jpg"
              alt="Livre numérique ouvert illuminé"
              className="w-full h-full object-cover"
              referrerPolicy="no-referrer"
            />
          </div>

          <div className="w-full max-w-sm space-y-3.5">
            {isSignedIn ? (
              <button
                type="button"
                onClick={onExplore}
                className="w-full min-h-[52px] px-6 py-3.5 rounded-2xl bg-[#6025E1] hover:bg-[#521dc8] text-white font-semibold text-base flex items-center justify-center gap-2.5 shadow-lg shadow-[#6025E1]/30 transition-colors cursor-pointer"
              >
                <span className="whitespace-nowrap">
                  {userFirstName ? `Continuer (${userFirstName})` : 'Accéder à la librairie'}
                </span>
                <ArrowRight className="w-5 h-5 shrink-0" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onGoogleSignIn}
                  disabled={authLoading}
                  className="w-full min-h-[52px] px-6 py-3.5 rounded-2xl bg-[#6025E1] hover:bg-[#521dc8] disabled:opacity-60 text-white font-semibold text-base flex items-center justify-center gap-3 shadow-lg shadow-[#6025E1]/35 transition-colors cursor-pointer"
                >
                  <span className="w-8 h-8 rounded-full bg-white flex items-center justify-center shrink-0">
                    <GoogleMark className="w-4 h-4" />
                  </span>
                  <span className="whitespace-nowrap">
                    {authLoading ? 'Connexion en cours…' : 'Se connecter avec Google'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onExplore}
                  className="w-full min-h-[52px] px-6 py-3.5 rounded-2xl bg-transparent hover:bg-white/10 text-white font-semibold text-base border border-white/35 flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span className="whitespace-nowrap">Découvrir la librairie</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>
              </>
            )}

            {authError && (
              <div
                role="alert"
                className="rounded-xl bg-red-500/15 border border-red-300/30 px-4 py-3 text-sm text-red-100 text-left"
              >
                {authError}
              </div>
            )}
          </div>

          {/* Concise platform highlights */}
          <div className="mt-10 hidden sm:flex items-center gap-6 text-xs text-blue-100/80">
            <span className="inline-flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-violet-300" />
              Livres numériques PDF
            </span>
            <span className="inline-flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-violet-300" />
              Mobile Money RDC
            </span>
            <span className="inline-flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-violet-300" />
              Accès vérifié par compte
            </span>
          </div>
        </div>

        {/* Desktop luminous open book visual */}
        <div className="hidden lg:flex flex-1 justify-end items-center">
          <div className="w-full max-w-[460px] aspect-square rounded-[2rem] overflow-hidden ring-1 ring-white/15 shadow-2xl shadow-black/50 bg-[#070E2B]">
            <img
              src="/src/assets/images/hero_open_book_1797969845983.jpg"
              alt="Livre numérique ouvert illuminé sur fond bleu nuit"
              className="w-full h-full object-cover"
              referrerPolicy="no-referrer"
            />
          </div>
        </div>
      </main>

      <footer className="relative z-10 py-6 text-center text-xs text-blue-200/75">
        Librairie Kœur &middot; Votre librairie numérique en RDC
      </footer>
    </div>
  );
}
