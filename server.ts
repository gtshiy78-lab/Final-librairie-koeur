import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PRIVATE_BOOKS_DIR = path.resolve(__dirname, 'private', 'books');
const PORT = Number(process.env.PORT || 3000);
const BENEFICIARY_NAME = 'Genny Mampasu';
const BENEFICIARY_NUMBER = '0962159170';
const PAYMENT_WINDOW_MINUTES = 20;

interface FirebaseAppletConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
}

const firebaseConfigPath = path.resolve(__dirname, 'firebase-applet-config.json');
const firebaseConfig: FirebaseAppletConfig = JSON.parse(
  fs.readFileSync(firebaseConfigPath, 'utf-8')
);

interface CanonicalBook {
  id: string;
  title: string;
  originalTitle: string;
  author: string;
  publisher: string;
  firstPublishedYear: number;
  printingInfo: string;
  translator: string;
  isbn: string;
  pageCount: number;
  priceFc: number;
  category: string;
  coverUrl: string;
  bibleVersionNote: string;
  description: string;
  chapters: { number: number; title: string; page: number }[];
  privateFileName: string;
}

// Canonical catalog kept on the server so prices and private PDF mappings cannot be tampered with.
const CANONICAL_BOOKS: CanonicalBook[] = [
  {
    id: 'comment-prier-dhm',
    title: 'Comment prier',
    originalTitle: 'How to Pray',
    author: 'Dag Heward-Mills',
    publisher: 'Parchment House',
    firstPublishedYear: 2013,
    printingInfo: '7ème impression en 2018',
    translator: 'Professional Translations, Inc.',
    isbn: '978-9988-8552-4-6',
    pageCount: 129,
    priceFc: 1000,
    category: 'Spiritualité',
    coverUrl: '/assets/aistudio/IMG_fe2b7203-b6ef-462f-8755-c081cc507a3e_b3b6b91a.jpg',
    bibleVersionNote: 'Sauf indication contraire, toutes les citations bibliques sont tirées de la version Louis Segond de la Bible.',
    description:
      'Ouvrage pratique de Dag Heward-Mills consacré aux principes, aux formules et aux étapes bibliques de la prière.',
    chapters: [
      { number: 1, title: 'Si vous êtes trop occupé pour prier, alors vous êtes trop occupé', page: 4 },
      { number: 2, title: 'Pourquoi la prière est mystérieuse', page: 17 },
      { number: 3, title: 'Que se passe-t-il quand vous ne priez pas', page: 32 },
      { number: 4, title: 'Comment parler à un personnage très important', page: 45 },
      { number: 5, title: 'Comment prier en langues peut vous aider', page: 60 },
      { number: 6, title: 'Les trois plus grands sujets de prière', page: 69 },
      { number: 7, title: 'Comment prier avec toutes sortes de prières', page: 95 },
      { number: 8, title: 'Dieu exauce-t-Il toutes nos prières ?', page: 103 },
      { number: 9, title: 'Douze étapes pour une prière exaucée à cent pour cent', page: 105 },
    ],
    privateFileName: 'Comment_prier__dff46ee3.pdf',
  },
];

const PUBLIC_BOOKS = CANONICAL_BOOKS.map(({ privateFileName: _hidden, ...publicFields }) => publicFields);

function isValidSafeId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

function isValidRdcPhone(value: unknown): value is string {
  return typeof value === 'string' && /^0[0-9]{9}$/.test(value);
}

function detectOperator(phone: string): 'airtel' | 'vodacom' | 'orange' | 'africell' | null {
  if (!isValidRdcPhone(phone)) return null;
  const prefix = phone.slice(0, 3);
  if (['096', '097', '098', '099'].includes(prefix)) return 'airtel';
  if (['081', '082', '083'].includes(prefix)) return 'vodacom';
  if (['080', '084', '085', '089'].includes(prefix)) return 'orange';
  if (['090', '091'].includes(prefix)) return 'africell';
  return null;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 20 ? token : null;
}

async function verifyFirebaseIdToken(idToken: string): Promise<{ uid: string; email?: string } | null> {
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { users?: { localId?: string; email?: string; emailVerified?: boolean }[] };
    const user = data.users?.[0];
    if (!user?.localId || !isValidSafeId(user.localId)) return null;
    return { uid: user.localId, email: user.email };
  } catch {
    return null;
  }
}

async function checkFirestoreEntitlement(uid: string, bookId: string, idToken: string): Promise<boolean> {
  try {
    const url =
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseConfig.projectId)}` +
      `/databases/${encodeURIComponent(firebaseConfig.firestoreDatabaseId)}` +
      `/documents/users/${encodeURIComponent(uid)}/entitlements/${encodeURIComponent(bookId)}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) return false;
    const doc = (await res.json()) as { fields?: { status?: { stringValue?: string } } };
    return doc.fields?.status?.stringValue === 'active';
  } catch {
    return false;
  }
}

function isSafeWebhookUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  // 1. Public canonical catalog (never exposes private file paths)
  app.get('/api/catalog', (_req: Request, res: Response) => {
    res.json({ books: PUBLIC_BOOKS });
  });

  // 2. Gateway status (honestly reports whether MacroDroid HTTP webhook is configured)
  app.get('/api/gateway/status', (_req: Request, res: Response) => {
    const webhookRaw = (process.env.MACRODROID_WEBHOOK_URL || '').trim();
    const secretConfigured = Boolean((process.env.MACRODROID_SECRET || '').trim());
    const validWebhook = webhookRaw ? Boolean(isSafeWebhookUrl(webhookRaw)) : false;
    res.json({
      macroDroidConfigured: validWebhook,
      webhookSecretConfigured: secretConfigured,
      paymentWindowMinutes: PAYMENT_WINDOW_MINUTES,
      beneficiaryName: BENEFICIARY_NAME,
      beneficiaryNumber: BENEFICIARY_NUMBER,
    });
  });

  // 3. Protected PDF streaming endpoint (STRICTLY requires verified Firebase Auth + active Firestore entitlement)
  app.get('/api/books/:bookId/pdf', async (req: Request, res: Response) => {
    const bookId = req.params.bookId;
    if (!isValidSafeId(bookId)) {
      res.status(400).json({ error: 'Identifiant de livre invalide.' });
      return;
    }

    const book = CANONICAL_BOOKS.find((b) => b.id === bookId);
    if (!book) {
      res.status(404).json({ error: 'Livre introuvable.' });
      return;
    }

    const idToken = extractBearerToken(req);
    if (!idToken) {
      res.status(401).json({
        error: 'Connexion Google requise pour accéder au document PDF.',
      });
      return;
    }

    const verifiedUser = await verifyFirebaseIdToken(idToken);
    if (!verifiedUser) {
      res.status(401).json({
        error: 'Session expirée ou invalide. Veuillez vous reconnecter avec Google.',
      });
      return;
    }

    const entitled = await checkFirestoreEntitlement(verifiedUser.uid, book.id, idToken);
    if (!entitled) {
      res.status(403).json({
        error:
          "Accès refusé : aucun achat vérifié n'est associé à ce compte pour ce livre. Le paiement doit être confirmé par le système de gestion.",
      });
      return;
    }

    const resolvedPath = path.resolve(PRIVATE_BOOKS_DIR, book.privateFileName);
    if (!resolvedPath.startsWith(PRIVATE_BOOKS_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
      res.status(404).json({ error: 'Fichier numérique indisponible sur le serveur.' });
      return;
    }

    const download = req.query.download === '1';
    const safeFilename = `${book.id}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `${download ? 'attachment' : 'inline'}; filename="${safeFilename}"`
    );

    const stream = fs.createReadStream(resolvedPath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Erreur lors de la lecture du document PDF.' });
      }
    });
    stream.pipe(res);
  });

  // 4. MacroDroid outgoing event: order created (validates input & recomputes canonical total)
  app.post('/api/macrodroid/order-created', async (req: Request, res: Response) => {
    const idToken = extractBearerToken(req);
    if (!idToken) {
      res.status(401).json({ error: 'Connexion Google requise.' });
      return;
    }

    const verifiedUser = await verifyFirebaseIdToken(idToken);
    if (!verifiedUser) {
      res.status(401).json({ error: 'Session utilisateur invalide.' });
      return;
    }

    const { orderId, phoneNumber, bookIds, createdAtIso, expiresAtIso } = req.body ?? {};
    if (!isValidSafeId(orderId) || !isValidRdcPhone(phoneNumber)) {
      res.status(400).json({ error: 'Identifiant de commande ou numéro Mobile Money invalide.' });
      return;
    }

    const operator = detectOperator(phoneNumber);
    if (!operator) {
      res.status(400).json({ error: 'Préfixe Mobile Money RDC non pris en charge.' });
      return;
    }

    if (!Array.isArray(bookIds) || bookIds.length === 0 || bookIds.length > 20) {
      res.status(400).json({ error: 'La commande doit contenir entre 1 et 20 livres.' });
      return;
    }

    const uniqueBookIds = Array.from(new Set(bookIds.filter((id) => isValidSafeId(id))));
    const selectedBooks = uniqueBookIds
      .map((id) => CANONICAL_BOOKS.find((b) => b.id === id))
      .filter((b): b is CanonicalBook => Boolean(b));

    if (selectedBooks.length === 0 || selectedBooks.length !== uniqueBookIds.length) {
      res.status(400).json({ error: 'Un ou plusieurs livres sélectionnés sont invalides.' });
      return;
    }

    const totalAmountFc = selectedBooks.reduce((sum, b) => sum + b.priceFc, 0);
    const payload = {
      event: 'order_created',
      orderId,
      userId: verifiedUser.uid,
      customerPhone: phoneNumber,
      customerOperator: operator,
      books: selectedBooks.map((b) => ({ id: b.id, title: b.title, priceFc: b.priceFc })),
      quantity: selectedBooks.length,
      totalAmountFc,
      beneficiaryName: BENEFICIARY_NAME,
      beneficiaryNumber: BENEFICIARY_NUMBER,
      createdAt: typeof createdAtIso === 'string' ? createdAtIso : new Date().toISOString(),
      expiresAt:
        typeof expiresAtIso === 'string'
          ? expiresAtIso
          : new Date(Date.now() + PAYMENT_WINDOW_MINUTES * 60 * 1000).toISOString(),
    };

    const webhookRaw = (process.env.MACRODROID_WEBHOOK_URL || '').trim();
    const webhookUrl = webhookRaw ? isSafeWebhookUrl(webhookRaw) : null;
    if (!webhookUrl) {
      res.json({
        gatewayStatus: 'not_configured',
        message:
          "La passerelle HTTP MacroDroid n'est pas encore configurée. La commande est enregistrée localement dans votre compte, mais aucun transfert externe n'a été envoyé.",
        totalAmountFc,
        operator,
      });
      return;
    }

    try {
      const secret = (process.env.MACRODROID_SECRET || '').trim();
      const response = await fetch(webhookUrl.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(secret ? { 'X-MacroDroid-Secret': secret } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(7000),
      });
      if (!response.ok) {
        res.status(502).json({
          gatewayStatus: 'failed',
          message: 'La passerelle MacroDroid a retourné une erreur lors de la notification.',
          totalAmountFc,
          operator,
        });
        return;
      }
      res.json({
        gatewayStatus: 'sent',
        message: 'Commande transmise à la passerelle MacroDroid.',
        totalAmountFc,
        operator,
      });
    } catch {
      res.status(502).json({
        gatewayStatus: 'failed',
        message: 'Impossible de joindre la passerelle MacroDroid configurée.',
        totalAmountFc,
        operator,
      });
    }
  });

  // 5. MacroDroid incoming webhook endpoint (prepared for external payment confirmation)
  app.post('/api/macrodroid/payment-confirmed', (req: Request, res: Response) => {
    const configuredSecret = (process.env.MACRODROID_SECRET || '').trim();
    if (!configuredSecret) {
      res.status(503).json({
        error:
          "Passerelle de confirmation non configurée (MACRODROID_SECRET absent). Aucun paiement n'a été confirmé.",
      });
      return;
    }

    const providedSecret = String(req.headers['x-macrodroid-secret'] || '');
    if (!providedSecret || !constantTimeEqual(providedSecret, configuredSecret)) {
      res.status(401).json({ error: 'Signature webhook invalide.' });
      return;
    }

    const { orderId, customerPhone, amountReceivedFc, transactionRef, confirmedAt } = req.body ?? {};
    if (
      !isValidSafeId(orderId) ||
      !isValidRdcPhone(customerPhone) ||
      typeof amountReceivedFc !== 'number' ||
      amountReceivedFc <= 0
    ) {
      res.status(400).json({ error: 'Données de confirmation de paiement incomplètes.' });
      return;
    }

    // Prepared contract: writing entitlements & generating the single-use 6-digit SMS code
    // must be performed by the connected backend management system with server privileges.
    res.status(501).json({
      status: 'awaiting_management_backend',
      received: {
        orderId,
        customerPhone,
        amountReceivedFc,
        transactionRef: typeof transactionRef === 'string' ? transactionRef : null,
        confirmedAt: typeof confirmedAt === 'string' ? confirmedAt : new Date().toISOString(),
      },
      message:
        'Webhook reçu et authentifié. Le raccordement au système de gestion externe pour émettre le code à 6 chiffres et débloquer le livre reste à activer.',
    });
  });

  // 6. 6-digit verification code endpoint (NEVER fakes or hardcodes a valid code!)
  app.post('/api/orders/:orderId/verify-code', async (req: Request, res: Response) => {
    const idToken = extractBearerToken(req);
    if (!idToken) {
      res.status(401).json({ error: 'Connexion Google requise pour vérifier votre code.' });
      return;
    }

    const verifiedUser = await verifyFirebaseIdToken(idToken);
    if (!verifiedUser) {
      res.status(401).json({ error: 'Session expirée ou invalide.' });
      return;
    }

    const orderId = req.params.orderId;
    const { code } = req.body ?? {};
    if (!isValidSafeId(orderId) || typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) {
      res.status(400).json({
        error: 'Veuillez saisir un code valide composé exactement de 6 chiffres.',
      });
      return;
    }

    const webhookConfigured = Boolean(
      (process.env.MACRODROID_WEBHOOK_URL || '').trim() && (process.env.MACRODROID_SECRET || '').trim()
    );
    if (!webhookConfigured) {
      res.status(503).json({
        error:
          "Vérification impossible pour le moment : la passerelle de confirmation de paiement (MacroDroid / SMS) n'est pas encore connectée. Aucun code ne peut être validé sans confirmation réelle du paiement.",
      });
      return;
    }

    // When connected to an external verification backend, call it here with constant-time code check.
    res.status(503).json({
      error:
        "Le service externe de validation des codes à usage unique n'est pas encore raccordé à cette instance.",
    });
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'Route API introuvable.' });
        return;
      }
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Librairie Kœur server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
