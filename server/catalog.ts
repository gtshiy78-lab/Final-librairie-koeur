import type { CanonicalBook } from './types';

export const BENEFICIARY_NAME = 'Genny Mampasu';
export const BENEFICIARY_NUMBER = '0962159170';
export const BENEFICIARY_NETWORK = 'Airtel Money';
export const PAYMENT_WINDOW_MINUTES = 20;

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
