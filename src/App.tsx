import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AccountScreen } from './components/AccountScreen';
import { BookDetailsModal } from './components/BookDetailsModal';
import { CartScreen } from './components/CartScreen';
import { CatalogScreen } from './components/CatalogScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { InstructionsScreen } from './components/InstructionsScreen';
import { MyBooksScreen } from './components/MyBooksScreen';
import { MobileBottomNav, TopHeader } from './components/NavigationChrome';
import { PaymentScreen } from './components/PaymentScreen';
import { VerifyCodeScreen } from './components/VerifyCodeScreen';
import { WelcomeScreen } from './components/WelcomeScreen';
import { INITIAL_BOOKS, PAYMENT_WINDOW_MINUTES } from './data/catalog';
import { fetchCatalog, fetchGatewayStatus, notifyOrderCreated } from './lib/api';
import { auth, googleProvider, testConnection } from './lib/firebase';
import {
  createOrderInFirestore,
  ensureUserProfile,
  fetchUserEntitlements,
  fetchUserNotifications,
  fetchUserOrders,
  markOrderStatus,
} from './lib/firestoreService';
import {
  loadActiveLock,
  loadCartIds,
  loadPreferredOperator,
  loadSavedSelectionIds,
  saveActiveLock,
  saveCartIds,
  savePreferredOperator,
  saveSelectionBackup,
} from './lib/storage';
import type {
  ActiveCartLock,
  AppScreen,
  Book,
  EntitlementRecord,
  GatewayInfo,
  MobileMoneyOperatorId,
  NotificationRecord,
  OrderRecord,
  UserProfile,
} from './types/app';

function generateOrderId(): string {
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `LK-${stamp}${rand}`;
}

function LibrairieKoeurApp() {
  const [screen, setScreen] = useState<AppScreen>('welcome');
  const [books, setBooks] = useState<Book[]>(INITIAL_BOOKS);
  const [selectedBookIds, setSelectedBookIds] = useState<string[]>(() => loadCartIds());
  const [savedSelectionIds, setSavedSelectionIds] = useState<string[]>(() => loadSavedSelectionIds());
  const [activeLock, setActiveLock] = useState<ActiveCartLock | null>(() => {
    const existing = loadActiveLock();
    if (!existing) return null;
    if (Date.now() >= existing.expiresAtMs) {
      return { ...existing, expired: true };
    }
    return existing;
  });
  const [selectedOperator, setSelectedOperator] = useState<MobileMoneyOperatorId>(() =>
    loadPreferredOperator()
  );
  const [detailsBook, setDetailsBook] = useState<Book | null>(null);

  // Auth & Firestore state
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [entitlements, setEntitlements] = useState<EntitlementRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [gatewayInfo, setGatewayInfo] = useState<GatewayInfo | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((curr) => (curr === message ? null : curr));
    }, 3500);
  }, []);

  // Boot: test Firestore connection, load canonical catalog & gateway status
  useEffect(() => {
    void testConnection();
    fetchCatalog()
      .then((list) => {
        if (list.length > 0) setBooks(list);
      })
      .catch(() => {
        // Keep bundled INITIAL_BOOKS for fast mobile resilience
      });
    fetchGatewayStatus()
      .then(setGatewayInfo)
      .catch(() => {
        setGatewayInfo(null);
      });
  }, []);

  // Persist non-sensitive cart selections
  useEffect(() => {
    saveCartIds(selectedBookIds);
  }, [selectedBookIds]);

  useEffect(() => {
    saveActiveLock(activeLock);
  }, [activeLock]);

  useEffect(() => {
    savePreferredOperator(selectedOperator);
  }, [selectedOperator]);

  // Real Firebase Auth session persistence
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      setAuthReady(true);

      if (!user) {
        setUserProfile(null);
        setOrders([]);
        setEntitlements([]);
        setNotifications([]);
        return;
      }

      try {
        const [profile, userOrders, userEntitlements, userNotifications] = await Promise.all([
          ensureUserProfile(user),
          fetchUserOrders(user.uid),
          fetchUserEntitlements(user.uid),
          fetchUserNotifications(user.uid),
        ]);
        setUserProfile(profile);
        setOrders(userOrders);
        setEntitlements(userEntitlements);
        setNotifications(userNotifications);

        // If user lands on welcome screen while already signed in, enter catalog cleanly
        setScreen((curr) => (curr === 'welcome' ? 'catalog' : curr));
      } catch (err) {
        console.error('Failed to hydrate user data:', err);
      }
    });
    return unsubscribe;
  }, []);

  const selectedBooks = useMemo(
    () => books.filter((b) => selectedBookIds.includes(b.id)),
    [books, selectedBookIds]
  );

  const ownedBookIds = useMemo(
    () => entitlements.filter((e) => e.status === 'active').map((e) => e.bookId),
    [entitlements]
  );

  const isCartLocked = Boolean(activeLock && !activeLock.expired);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    setAuthLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
      setScreen((curr) => (curr === 'welcome' ? 'catalog' : curr));
      showToast('Connexion Google réussie.');
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        setAuthError('Fenêtre de connexion Google fermée avant la fin.');
      } else if (code === 'auth/popup-blocked') {
        setAuthError('Le navigateur a bloqué la fenêtre Google. Autorisez les popups puis réessayez.');
      } else {
        setAuthError('Impossible de vous connecter avec Google pour le moment.');
      }
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await signOut(auth);
      setScreen('welcome');
      showToast('Vous êtes déconnecté.');
    } catch {
      showToast('Erreur lors de la déconnexion.');
    }
  };

  const handleToggleSelectBook = (bookId: string) => {
    if (isCartLocked) {
      showToast('Votre panier est verrouillé pendant la session de paiement en cours.');
      return;
    }
    setSelectedBookIds((prev) => {
      if (prev.includes(bookId)) {
        showToast('Livre retiré de votre sélection.');
        return prev.filter((id) => id !== bookId);
      }
      showToast('Livre ajouté à votre sélection.');
      return [...prev, bookId];
    });
  };

  const handleRemoveBook = (bookId: string) => {
    if (isCartLocked) return;
    setSelectedBookIds((prev) => prev.filter((id) => id !== bookId));
  };

  const handleClearCart = () => {
    if (isCartLocked) return;
    setSelectedBookIds([]);
  };

  const handleValidatePhone = async (phone: string, operator: MobileMoneyOperatorId) => {
    if (!firebaseUser) {
      throw new Error('Veuillez vous connecter avec Google pour créer votre commande.');
    }

    const orderId = generateOrderId();
    const nowMs = Date.now();
    const expiresAtMs = nowMs + PAYMENT_WINDOW_MINUTES * 60 * 1000;
    const createdAtIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(expiresAtMs).toISOString();

    const bookIds = selectedBooks.map((b) => b.id);
    if (bookIds.length === 0) {
      throw new Error('Aucun livre sélectionné.');
    }

    // 1. Validate server-side & prepare MacroDroid HTTP notification
    const gatewayResult = await notifyOrderCreated({
      orderId,
      phoneNumber: phone,
      bookIds,
      createdAtIso,
      expiresAtIso,
    });

    const authoritativeTotal =
      gatewayResult.totalAmountFc > 0
        ? gatewayResult.totalAmountFc
        : selectedBooks.reduce((s, b) => s + b.priceFc, 0);

    // 2. Persist locked pending order in Firestore
    await createOrderInFirestore({
      userId: firebaseUser.uid,
      orderId,
      phoneNumber: phone,
      operator,
      bookIds,
      totalAmountFc: authoritativeTotal,
      gatewayStatus: gatewayResult.gatewayStatus,
      expiresAtMs,
    });

    // Save selection backup so it can always be revalidated after expiration
    saveSelectionBackup(bookIds);
    setSavedSelectionIds(bookIds);
    setSelectedOperator(operator);

    const newLock: ActiveCartLock = {
      orderId,
      phoneNumber: phone,
      operator,
      bookIds,
      totalAmountFc: authoritativeTotal,
      expiresAtMs,
      gatewayStatus: gatewayResult.gatewayStatus,
      createdAtIso,
      expired: false,
    };
    setActiveLock(newLock);

    const updatedOrders = await fetchUserOrders(firebaseUser.uid);
    setOrders(updatedOrders);

    showToast(
      gatewayResult.gatewayStatus === 'sent'
        ? `Commande ${orderId} créée et transmise.`
        : `Commande ${orderId} enregistrée (passerelle MacroDroid non connectée).`
    );
  };

  const handleExpireSession = useCallback(() => {
    setActiveLock((prev) => {
      if (!prev || prev.expired) return prev;
      saveSelectionBackup(prev.bookIds);
      setSavedSelectionIds(prev.bookIds);
      setSelectedBookIds([]);
      if (firebaseUser) {
        void markOrderStatus(firebaseUser.uid, prev.orderId, 'expired')
          .then(() => fetchUserOrders(firebaseUser.uid))
          .then(setOrders)
          .catch(() => {
            // Keep UI expired state even if network dropped
          });
      }
      return { ...prev, expired: true };
    });
  }, [firebaseUser]);

  const handleRevalidateCart = () => {
    const restoreIds =
      activeLock?.bookIds.length
        ? activeLock.bookIds
        : savedSelectionIds.length
          ? savedSelectionIds
          : [];
    setSelectedBookIds(restoreIds);
    setActiveLock(null);
    setScreen('cart');
    showToast('Votre sélection a été restaurée. Vous pouvez créer une nouvelle commande.');
  };

  const headerMeta = useMemo(() => {
    switch (screen) {
      case 'cart':
        return { title: 'Mon Panier', showBack: true, onBack: () => setScreen('catalog') };
      case 'payment':
        return { title: 'Paiement', showBack: true, onBack: () => setScreen('cart') };
      case 'instructions':
        return { title: 'Instructions de paiement', showBack: true, onBack: () => setScreen('payment') };
      case 'verify':
        return { title: 'Confirmation du paiement', showBack: true, onBack: () => setScreen('payment') };
      case 'books':
        return { title: 'Mes livres', showBack: false };
      case 'account':
        return { title: 'Mon compte', showBack: false };
      default:
        return { title: 'Librairie Kœur', showBack: false };
    }
  }, [screen]);

  const expiredSelectionAvailable = Boolean(
    activeLock?.expired || (!activeLock && selectedBookIds.length === 0 && savedSelectionIds.length > 0)
  );

  if (screen === 'welcome') {
    return (
      <WelcomeScreen
        onGoogleSignIn={handleGoogleSignIn}
        onExplore={() => setScreen('catalog')}
        authLoading={authLoading || !authReady}
        authError={authError}
        isSignedIn={Boolean(firebaseUser)}
        userFirstName={userProfile?.firstName}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F4F6FB] text-[#0F172A] flex flex-col">
      <TopHeader
        currentScreen={screen}
        onNavigate={setScreen}
        cartCount={isCartLocked && activeLock ? activeLock.bookIds.length : selectedBookIds.length}
        isLocked={isCartLocked}
        isSignedIn={Boolean(firebaseUser)}
        userPhotoUrl={userProfile?.photoURL}
        title={headerMeta.title}
        showBack={headerMeta.showBack}
        onBack={headerMeta.onBack}
      />

      <main className="flex-1">
        {screen === 'catalog' && (
          <CatalogScreen
            books={books}
            selectedBookIds={selectedBookIds}
            ownedBookIds={ownedBookIds}
            cartLocked={isCartLocked}
            onToggleSelect={handleToggleSelectBook}
            onViewDetails={setDetailsBook}
            onOpenCart={() => setScreen(isCartLocked ? 'payment' : 'cart')}
            onOpenBooks={() => setScreen('books')}
          />
        )}

        {screen === 'cart' && (
          <CartScreen
            selectedBooks={selectedBooks}
            activeLock={activeLock}
            expiredSelectionAvailable={expiredSelectionAvailable}
            onRemoveBook={handleRemoveBook}
            onClearCart={handleClearCart}
            onProceedToPayment={() => setScreen('payment')}
            onOpenLockedPayment={() => setScreen('payment')}
            onRevalidateCart={handleRevalidateCart}
            onBrowseCatalog={() => setScreen('catalog')}
          />
        )}

        {screen === 'payment' && (
          <PaymentScreen
            selectedBooks={selectedBooks}
            activeLock={activeLock}
            gatewayInfo={gatewayInfo}
            isSignedIn={Boolean(firebaseUser)}
            authLoading={authLoading}
            onGoogleSignIn={handleGoogleSignIn}
            onValidatePhone={handleValidatePhone}
            onOpenInstructions={(op) => {
              setSelectedOperator(op);
              setScreen('instructions');
            }}
            onOpenVerifyCode={() => setScreen('verify')}
            onExpireSession={handleExpireSession}
            onRevalidateCart={handleRevalidateCart}
          />
        )}

        {screen === 'instructions' && (
          <InstructionsScreen
            selectedOperator={selectedOperator}
            amountFc={
              isCartLocked && activeLock
                ? activeLock.totalAmountFc
                : selectedBooks.reduce((sum, b) => sum + b.priceFc, 0)
            }
            onSelectOperator={setSelectedOperator}
            onGoToVerify={() => setScreen('verify')}
          />
        )}

        {screen === 'verify' && (
          <VerifyCodeScreen
            activeLock={activeLock}
            gatewayInfo={gatewayInfo}
            onGoToCart={() => setScreen('cart')}
            onGoToBooks={() => setScreen('books')}
          />
        )}

        {screen === 'books' && (
          <MyBooksScreen
            books={books}
            entitlements={entitlements}
            isSignedIn={Boolean(firebaseUser)}
            authLoading={authLoading}
            onGoogleSignIn={handleGoogleSignIn}
            onBrowseCatalog={() => setScreen('catalog')}
          />
        )}

        {screen === 'account' && (
          <AccountScreen
            userProfile={userProfile}
            orders={orders}
            ownedCount={ownedBookIds.length}
            notifications={notifications}
            gatewayInfo={gatewayInfo}
            activeLock={activeLock}
            authLoading={authLoading}
            onGoogleSignIn={handleGoogleSignIn}
            onSignOut={handleSignOut}
            onOpenBooks={() => setScreen('books')}
            onOpenCart={() => setScreen(isCartLocked ? 'payment' : 'cart')}
            onRevalidateCart={handleRevalidateCart}
          />
        )}
      </main>

      <MobileBottomNav currentScreen={screen} onNavigate={setScreen} />

      <BookDetailsModal
        book={detailsBook}
        isSelected={detailsBook ? selectedBookIds.includes(detailsBook.id) : false}
        isOwned={detailsBook ? ownedBookIds.includes(detailsBook.id) : false}
        cartLocked={isCartLocked}
        onClose={() => setDetailsBook(null)}
        onToggleSelect={handleToggleSelectBook}
        onOpenBooks={() => setScreen('books')}
      />

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-[92vw] px-4 py-2.5 rounded-xl bg-[#0B143D] text-white text-xs sm:text-sm font-medium shadow-xl border border-white/10"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <LibrairieKoeurApp />
    </ErrorBoundary>
  );
}
