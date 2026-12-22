import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { INITIAL_BOOKS } from './data/catalog';
import {
  cancelOrderServer,
  chooseSurplusOption,
  createOrderServer,
  fetchCatalog,
  fetchGatewayStatus,
  fetchMyOverview,
  retryOrderNotification,
} from './lib/api';
import { auth, googleProvider, testConnection } from './lib/firebase';
import {
  createOrderInFirestore,
  ensureUserProfile,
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
  CreditLedgerEntry,
  EntitlementRecord,
  GatewayInfo,
  MobileMoneyOperatorId,
  NotificationRecord,
  OrderRecord,
  RefundRequestRecord,
  SurplusRecord,
  UserProfile,
} from './types/app';

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `idem_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `idem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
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

  // Per-attempt idempotency key so retries never create duplicate orders
  const pendingAttemptRef = useRef<{ signature: string; key: string } | null>(null);

  // Auth & authoritative server state
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [entitlements, setEntitlements] = useState<EntitlementRecord[]>([]);
  const [surplusRecords, setSurplusRecords] = useState<SurplusRecord[]>([]);
  const [refundRequests, setRefundRequests] = useState<RefundRequestRecord[]>([]);
  const [creditLedger, setCreditLedger] = useState<CreditLedgerEntry[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [creditBalanceFc, setCreditBalanceFc] = useState(0);
  const [gatewayInfo, setGatewayInfo] = useState<GatewayInfo | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((curr) => (curr === message ? null : curr));
    }, 3800);
  }, []);

  const hydrateFromServer = useCallback(async () => {
    const overview = await fetchMyOverview();
    setOrders(overview.orders);
    setEntitlements(overview.entitlements);
    setSurplusRecords(overview.surplusRecords);
    setRefundRequests(overview.refundRequests);
    setCreditLedger(overview.creditLedger);
    setNotifications(overview.notifications);
    setCreditBalanceFc(overview.creditBalanceFc);
    setUserProfile((prev) =>
      prev ? { ...prev, creditBalanceFc: overview.creditBalanceFc } : prev
    );

    // Reconcile any cached UI lock with authoritative server order status
    setActiveLock((prev) => {
      if (!prev) {
        const pending = overview.orders.find(
          (o) => o.status === 'pending_payment' && o.expiresAtMs > Date.now()
        );
        if (!pending) return null;
        return {
          orderId: pending.orderId,
          phoneNumber: pending.phoneNumber,
          operator: pending.operator,
          bookIds: pending.bookIds,
          subtotalFc: pending.subtotalFc,
          creditAppliedFc: pending.creditAppliedFc,
          amountDueFc: pending.amountDueFc,
          totalAmountFc: pending.totalAmountFc,
          expiresAtMs: pending.expiresAtMs,
          gatewayStatus: pending.gatewayStatus,
          gatewayLastError: pending.gatewayLastError,
          smsDeliveryStatus: pending.smsDeliveryStatus,
          hasOtpGenerated: pending.hasOtpGenerated,
          status: pending.status,
          createdAtIso: pending.createdAtIso || new Date().toISOString(),
          expired: false,
        };
      }

      const match = overview.orders.find((o) => o.orderId === prev.orderId);
      if (!match) return prev;
      if (match.status === 'cancelled') return null;
      if (match.status === 'paid' && match.otpUsed) return null;
      if (match.status === 'expired' || (match.status === 'pending_payment' && Date.now() >= match.expiresAtMs)) {
        saveSelectionBackup(match.bookIds);
        setSavedSelectionIds(match.bookIds);
        return {
          ...prev,
          status: 'expired',
          expired: true,
          gatewayStatus: match.gatewayStatus,
          gatewayLastError: match.gatewayLastError,
        };
      }
      return {
        ...prev,
        status: match.status,
        gatewayStatus: match.gatewayStatus,
        gatewayLastError: match.gatewayLastError,
        smsDeliveryStatus: match.smsDeliveryStatus,
        hasOtpGenerated: match.hasOtpGenerated,
        subtotalFc: match.subtotalFc,
        creditAppliedFc: match.creditAppliedFc,
        amountDueFc: match.amountDueFc,
        totalAmountFc: match.totalAmountFc,
        expiresAtMs: match.expiresAtMs,
        expired: false,
      };
    });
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

  // Persist non-sensitive UI preferences & cart selections
  useEffect(() => {
    saveCartIds(selectedBookIds);
  }, [selectedBookIds]);

  useEffect(() => {
    saveActiveLock(activeLock);
  }, [activeLock]);

  useEffect(() => {
    savePreferredOperator(selectedOperator);
  }, [selectedOperator]);

  // Real Firebase Auth session persistence + authoritative server hydration
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      setAuthReady(true);

      if (!user) {
        setUserProfile(null);
        setOrders([]);
        setEntitlements([]);
        setSurplusRecords([]);
        setRefundRequests([]);
        setCreditLedger([]);
        setNotifications([]);
        setCreditBalanceFc(0);
        return;
      }

      try {
        const profile = await ensureUserProfile(user);
        setUserProfile(profile);
        await hydrateFromServer();
        setScreen((curr) => (curr === 'welcome' ? 'catalog' : curr));
      } catch (err) {
        console.error('Failed to hydrate user data:', err);
      }
    });
    return unsubscribe;
  }, [hydrateFromServer]);

  const selectedBooks = useMemo(
    () => books.filter((b) => selectedBookIds.includes(b.id)),
    [books, selectedBookIds]
  );

  const ownedBookIds = useMemo(
    () => entitlements.filter((e) => e.status === 'active').map((e) => e.bookId),
    [entitlements]
  );

  const isCartLocked = Boolean(
    activeLock && !activeLock.expired && activeLock.status !== 'paid'
  );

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
      pendingAttemptRef.current = null;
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
    pendingAttemptRef.current = null;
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
    pendingAttemptRef.current = null;
    setSelectedBookIds((prev) => prev.filter((id) => id !== bookId));
  };

  const handleClearCart = () => {
    if (isCartLocked) return;
    pendingAttemptRef.current = null;
    setSelectedBookIds([]);
  };

  const handleValidatePhone = async (
    phone: string,
    operator: MobileMoneyOperatorId,
    operatorConfirmedByUser: boolean,
    applyCreditFc: number
  ) => {
    if (!firebaseUser) {
      throw new Error('Veuillez vous connecter avec Google pour créer votre commande.');
    }

    const bookIds = selectedBooks.map((b) => b.id);
    if (bookIds.length === 0) {
      throw new Error('Aucun livre sélectionné.');
    }

    // Reuse the same idempotencyKey if the user retries the exact same checkout submission
    const signature = `${firebaseUser.uid}|${phone}|${operator}|${applyCreditFc}|${[...bookIds].sort().join(',')}`;
    if (!pendingAttemptRef.current || pendingAttemptRef.current.signature !== signature) {
      pendingAttemptRef.current = { signature, key: makeIdempotencyKey() };
    }
    const idempotencyKey = pendingAttemptRef.current.key;

    // 1. PERSIST-FIRST on authoritative server (validates phone, operator, canonical prices, credits, idempotency)
    //    Server then dispatches MacroDroid HTTP notification strictly AFTER persistence succeeds.
    const result = await createOrderServer({
      phoneNumber: phone,
      operator,
      operatorConfirmedByUser,
      bookIds,
      idempotencyKey,
      applyCreditFc: applyCreditFc > 0 ? applyCreditFc : undefined,
    });

    pendingAttemptRef.current = null;
    const serverOrder = result.order;

    // 2. Best-effort non-authoritative mirror to Firestore (never blocks order truth)
    if (serverOrder.status === 'pending_payment' && !result.idempotentReplay) {
      void createOrderInFirestore({
        userId: firebaseUser.uid,
        orderId: serverOrder.orderId,
        phoneNumber: serverOrder.phoneNumber,
        operator: serverOrder.operator,
        bookIds: serverOrder.bookIds,
        totalAmountFc: serverOrder.totalAmountFc,
        gatewayStatus: serverOrder.gatewayStatus,
        expiresAtMs: serverOrder.expiresAtMs,
      }).catch(() => {
        // Non-blocking mirror failure
      });
    }

    saveSelectionBackup(serverOrder.bookIds);
    setSavedSelectionIds(serverOrder.bookIds);
    setSelectedOperator(serverOrder.operator);

    if (serverOrder.status === 'paid' && serverOrder.otpUsed) {
      // Paid 100% with verified client credit
      setActiveLock(null);
      setSelectedBookIds([]);
      await hydrateFromServer();
      setScreen('books');
      showToast(result.message || 'Commande réglée avec votre crédit client.');
      return;
    }

    const newLock: ActiveCartLock = {
      orderId: serverOrder.orderId,
      phoneNumber: serverOrder.phoneNumber,
      operator: serverOrder.operator,
      bookIds: serverOrder.bookIds,
      subtotalFc: serverOrder.subtotalFc,
      creditAppliedFc: serverOrder.creditAppliedFc,
      amountDueFc: serverOrder.amountDueFc,
      totalAmountFc: serverOrder.totalAmountFc,
      expiresAtMs: serverOrder.expiresAtMs,
      gatewayStatus: serverOrder.gatewayStatus,
      gatewayLastError: serverOrder.gatewayLastError,
      smsDeliveryStatus: serverOrder.smsDeliveryStatus,
      hasOtpGenerated: serverOrder.hasOtpGenerated,
      status: serverOrder.status,
      createdAtIso: serverOrder.createdAtIso || new Date().toISOString(),
      expired: false,
    };
    setActiveLock(newLock);
    await hydrateFromServer();
    showToast(result.message || `Commande ${serverOrder.orderId} enregistrée.`);
  };

  const handleRetryNotification = async (orderId: string) => {
    const res = await retryOrderNotification(orderId);
    await hydrateFromServer();
    if (res.gatewayStatus === 'sent') {
      showToast('Notification MacroDroid relancée avec succès.');
    } else if (res.gatewayStatus === 'not_configured') {
      showToast('Passerelle MacroDroid non encore configurée sur le serveur.');
    } else {
      showToast(`Échec de relance : ${res.error || 'passerelle indisponible'}`);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    await cancelOrderServer(orderId);
    pendingAttemptRef.current = null;
    if (firebaseUser) {
      void markOrderStatus(firebaseUser.uid, orderId, 'cancelled').catch(() => {
        // Non-blocking mirror failure
      });
    }
    setActiveLock(null);
    await hydrateFromServer();
    showToast('Commande annulée. Tout crédit réservé a été restauré.');
  };

  const handleExpireSession = useCallback(() => {
    pendingAttemptRef.current = null;
    setActiveLock((prev) => {
      if (!prev || prev.expired) return prev;
      saveSelectionBackup(prev.bookIds);
      setSavedSelectionIds(prev.bookIds);
      setSelectedBookIds([]);
      if (firebaseUser) {
        void markOrderStatus(firebaseUser.uid, prev.orderId, 'expired').catch(() => {
          // Non-blocking mirror failure
        });
        void hydrateFromServer().catch(() => {
          // Keep UI expired state even if network dropped
        });
      }
      return { ...prev, status: 'expired', expired: true };
    });
  }, [firebaseUser, hydrateFromServer]);

  const handleRevalidateCart = () => {
    const restoreIds =
      activeLock?.bookIds.length
        ? activeLock.bookIds
        : savedSelectionIds.length
          ? savedSelectionIds
          : [];
    pendingAttemptRef.current = null;
    setSelectedBookIds(restoreIds);
    setActiveLock(null);
    setScreen('cart');
    showToast('Votre sélection a été restaurée. Vous pouvez créer une nouvelle commande.');
  };

  const handleOtpUnlocked = useCallback(async () => {
    setActiveLock(null);
    setSelectedBookIds([]);
    await hydrateFromServer();
    showToast('Code validé ! Vos livres sont disponibles dans Mes livres.');
  }, [hydrateFromServer, showToast]);

  const handleChooseSurplus = async (
    surplusId: string,
    choice: 'use_credit' | 'request_refund'
  ) => {
    const result = await chooseSurplusOption(surplusId, choice);
    await hydrateFromServer();
    showToast(result.message);
    return result;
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
            creditBalanceFc={creditBalanceFc}
            isSignedIn={Boolean(firebaseUser)}
            authLoading={authLoading}
            onGoogleSignIn={handleGoogleSignIn}
            onValidatePhone={handleValidatePhone}
            onRetryNotification={handleRetryNotification}
            onCancelOrder={handleCancelOrder}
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
            onUnlocked={handleOtpUnlocked}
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
            creditBalanceFc={creditBalanceFc}
            orders={orders}
            ownedCount={ownedBookIds.length}
            surplusRecords={surplusRecords}
            refundRequests={refundRequests}
            creditLedger={creditLedger}
            notifications={notifications}
            gatewayInfo={gatewayInfo}
            activeLock={activeLock}
            authLoading={authLoading}
            onGoogleSignIn={handleGoogleSignIn}
            onSignOut={handleSignOut}
            onOpenBooks={() => setScreen('books')}
            onOpenCart={() => setScreen(isCartLocked ? 'payment' : 'cart')}
            onRevalidateCart={handleRevalidateCart}
            onChooseSurplus={handleChooseSurplus}
            onOpenVerifyCode={() => setScreen('verify')}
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
