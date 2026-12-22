import { ArrowLeft, BookOpen, Home, Lock, ShoppingCart, User } from 'lucide-react';
import type { AppScreen } from '../types/app';

interface NavigationChromeProps {
  currentScreen: AppScreen;
  onNavigate: (screen: AppScreen) => void;
  cartCount: number;
  isLocked: boolean;
  isSignedIn: boolean;
  userPhotoUrl?: string;
  title?: string;
  showBack?: boolean;
  onBack?: () => void;
}

export function TopHeader({
  currentScreen,
  onNavigate,
  cartCount,
  isLocked,
  title,
  showBack,
  onBack,
}: NavigationChromeProps) {
  return (
    <header className="sticky top-0 z-30 bg-[#0B143D] text-white border-b border-white/10">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4 lg:gap-8">
        {/* Zone 1: Brand or Back + Title */}
        <div className="flex items-center gap-2 min-w-0">
          {showBack && onBack ? (
            <button
              type="button"
              onClick={onBack}
              aria-label="Retour"
              className="min-w-[40px] min-h-[40px] -ml-2 rounded-xl flex items-center justify-center hover:bg-white/10 transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => onNavigate('catalog')}
            className="flex items-center gap-2.5 text-left min-w-0 cursor-pointer shrink-0"
          >
            {!showBack && (
              <span className="w-7 h-7 rounded-lg overflow-hidden shrink-0 ring-1 ring-white/15">
                <img
                  src="/src/assets/images/brand_logo_mark_1797969845385.jpg"
                  alt=""
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              </span>
            )}
            <span className="text-base sm:text-lg font-bold tracking-tight whitespace-nowrap truncate">
              {title || 'Librairie Kœur'}
            </span>
          </button>
        </div>

        {/* Zone 2: Desktop single-line nav links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-blue-100/85">
          <button
            type="button"
            onClick={() => onNavigate('catalog')}
            className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
              currentScreen === 'catalog'
                ? 'text-white border-[#8B5CF6]'
                : 'border-transparent hover:text-white'
            }`}
          >
            Catalogue
          </button>
          <button
            type="button"
            onClick={() => onNavigate('books')}
            className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
              currentScreen === 'books'
                ? 'text-white border-[#8B5CF6]'
                : 'border-transparent hover:text-white'
            }`}
          >
            Mes livres
          </button>
          <button
            type="button"
            onClick={() => onNavigate('account')}
            className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
              currentScreen === 'account'
                ? 'text-white border-[#8B5CF6]'
                : 'border-transparent hover:text-white'
            }`}
          >
            Mon compte
          </button>
        </nav>

        {/* Zone 3: Single primary cart action */}
        <button
          type="button"
          onClick={() => onNavigate(isLocked ? 'payment' : 'cart')}
          aria-label={`Ouvrir le panier (${cartCount} livre${cartCount > 1 ? 's' : ''})`}
          className="relative min-h-[40px] px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 flex items-center gap-2 text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          {isLocked ? <Lock className="w-4 h-4 text-amber-300" /> : <ShoppingCart className="w-4 h-4" />}
          <span className="hidden sm:inline">{isLocked ? 'Paiement' : 'Panier'}</span>
          <span className="tabular-nums text-xs bg-[#6025E1] text-white min-w-[20px] h-5 px-1.5 rounded-full inline-flex items-center justify-center font-bold">
            {cartCount}
          </span>
        </button>
      </div>
    </header>
  );
}

export function MobileBottomNav({
  currentScreen,
  onNavigate,
}: {
  currentScreen: AppScreen;
  onNavigate: (screen: AppScreen) => void;
}) {
  const isHome =
    currentScreen === 'catalog' ||
    currentScreen === 'cart' ||
    currentScreen === 'payment' ||
    currentScreen === 'instructions' ||
    currentScreen === 'verify';

  const items: { id: AppScreen; label: string; active: boolean; icon: typeof BookOpen }[] = [
    { id: 'catalog', label: 'Accueil', active: isHome, icon: Home },
    { id: 'books', label: 'Mes livres', active: currentScreen === 'books', icon: BookOpen },
    { id: 'account', label: 'Mon compte', active: currentScreen === 'account', icon: User },
  ];

  return (
    <nav
      aria-label="Navigation principale"
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe"
    >
      <div className="grid grid-cols-3 h-16 items-center max-w-lg mx-auto">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              className={`min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                item.active ? 'text-[#1D4ED8]' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className="w-5 h-5" strokeWidth={item.active ? 2.4 : 1.9} />
              <span className={`text-[11px] leading-none whitespace-nowrap ${item.active ? 'font-bold' : 'font-medium'}`}>
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
