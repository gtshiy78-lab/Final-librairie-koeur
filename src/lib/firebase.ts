import { initializeApp } from 'firebase/app';
import { GoogleAuthProvider, getAuth } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

// Firebase is used ONLY for Google Authentication in Librairie Kœur.
// All business/financial data (app users, orders, Mobile Money transactions,
// credits, entitlements, refunds, daily reports) lives in PostgreSQL (Neon)
// and is accessed exclusively through the Node.js/Express server API.
//
// Firestore is intentionally NOT initialized here anymore: the previous
// best-effort client-side mirror writes (order/profile copies) have been
// removed so PostgreSQL remains the single source of truth and no business
// data can diverge between two stores. See docs/MIGRATION.md.
const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
