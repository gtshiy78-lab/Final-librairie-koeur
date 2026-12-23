import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { books as booksTable } from '../src/db/schema.ts';
import type { CanonicalBook } from './types';

export const BENEFICIARY_NAME = 'Genny Mampasu';
export const BENEFICIARY_NUMBER = '0962159170';
export const BENEFICIARY_NETWORK = 'Airtel Money';
export const PAYMENT_WINDOW_MINUTES = 20;

// Bundled fallback catalog. PostgreSQL (`books` table) is the runtime source
// of truth once seeded; this constant is only used (a) to seed the table
// idempotently and (b) as a safety net if the table cannot be read.
export const CANONICAL_BOOKS: CanonicalBook[] = [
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
    bibleVersionNote:
      'Sauf indication contraire, toutes les citations bibliques sont tirées de la version Louis Segond de la Bible.',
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

export const PUBLIC_BOOKS = CANONICAL_BOOKS.map(({ privateFileName: _hidden, ...publicFields }) => publicFields);

export function findCanonicalBook(bookId: string): CanonicalBook | undefined {
  return CANONICAL_BOOKS.find((b) => b.id === bookId);
}

type BookRow = typeof booksTable.$inferSelect;

function mapBookRow(row: BookRow): CanonicalBook {
  return {
    id: row.id,
    title: row.title,
    originalTitle: row.originalTitle,
    author: row.author,
    publisher: row.publisher,
    firstPublishedYear: row.firstPublishedYear,
    printingInfo: row.printingInfo,
    translator: row.translator,
    isbn: row.isbn,
    pageCount: row.pageCount,
    priceFc: row.priceFc,
    category: row.category,
    coverUrl: row.coverUrl,
    bibleVersionNote: row.bibleVersionNote,
    description: row.description,
    chapters: row.chaptersJson ?? [],
    privateFileName: row.privateFileName,
  };
}

function toPublicBook(book: CanonicalBook) {
  const { privateFileName: _hidden, ...publicFields } = book;
  return publicFields;
}

/**
 * Idempotently seeds the `books` table from the bundled catalog.
 * Existing rows are NEVER overwritten (ON CONFLICT DO NOTHING), so price or
 * catalog edits made directly in PostgreSQL survive restarts.
 */
export async function seedBooksCatalogIfEmpty(): Promise<number> {
  const existing = await db.select({ id: booksTable.id }).from(booksTable).limit(1);
  if (existing.length > 0) return 0;

  let inserted = 0;
  for (const book of CANONICAL_BOOKS) {
    const rows = await db
      .insert(booksTable)
      .values({
        id: book.id,
        title: book.title,
        originalTitle: book.originalTitle,
        author: book.author,
        publisher: book.publisher,
        firstPublishedYear: book.firstPublishedYear,
        printingInfo: book.printingInfo,
        translator: book.translator,
        isbn: book.isbn,
        pageCount: book.pageCount,
        priceFc: book.priceFc,
        category: book.category,
        coverUrl: book.coverUrl,
        bibleVersionNote: book.bibleVersionNote,
        description: book.description,
        chaptersJson: book.chapters,
        privateFileName: book.privateFileName,
        isActive: true,
      })
      .onConflictDoNothing({ target: booksTable.id })
      .returning({ id: booksTable.id });
    inserted += rows.length;
  }
  return inserted;
}

/**
 * Returns the active public catalog from PostgreSQL.
 * Falls back to the bundled catalog only if the table is empty/unreadable,
 * so the storefront never breaks because of a transient DB issue.
 * `privateFileName` is never included.
 */
export async function listPublicBooksFromDb() {
  try {
    const rows = await db
      .select()
      .from(booksTable)
      .where(eq(booksTable.isActive, true));
    if (rows.length === 0) return PUBLIC_BOOKS;
    return rows.map((row) => toPublicBook(mapBookRow(row)));
  } catch (err) {
    console.error(
      '[catalog] Lecture de la table books impossible, repli sur le catalogue intégré :',
      err instanceof Error ? err.message : err
    );
    return PUBLIC_BOOKS;
  }
}

/**
 * Resolves a canonical book by id from PostgreSQL (active rows only),
 * falling back to the bundled catalog. Used for order pricing and PDF
 * streaming so that the authoritative price/file always come from the DB
 * when available.
 */
export async function findBookByIdFromDb(bookId: string): Promise<CanonicalBook | undefined> {
  try {
    const rows = await db
      .select()
      .from(booksTable)
      .where(eq(booksTable.id, bookId))
      .limit(1);
    const row = rows[0];
    if (row) {
      return row.isActive ? mapBookRow(row) : undefined;
    }
  } catch (err) {
    console.error(
      '[catalog] Lecture du livre en base impossible, repli sur le catalogue intégré :',
      err instanceof Error ? err.message : err
    );
  }
  return findCanonicalBook(bookId);
}
