-- Migration 0002 : catalogue des livres en base PostgreSQL (Neon / Cloud SQL)
-- Non destructive : CREATE TABLE IF NOT EXISTS, aucune donnée existante touchée.
-- Les lignes du catalogue sont semées de façon idempotente au démarrage du
-- serveur depuis server/catalog.ts (CANONICAL_BOOKS) lorsque la table est vide.
-- private_file_name reste strictement côté serveur et n'est jamais exposé par l'API publique.

CREATE TABLE IF NOT EXISTS books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  original_title TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  publisher TEXT NOT NULL DEFAULT '',
  first_published_year INTEGER NOT NULL DEFAULT 0,
  printing_info TEXT NOT NULL DEFAULT '',
  translator TEXT NOT NULL DEFAULT '',
  isbn TEXT NOT NULL DEFAULT '',
  page_count INTEGER NOT NULL DEFAULT 0 CHECK (page_count >= 0),
  price_fc INTEGER NOT NULL CHECK (price_fc > 0),
  category TEXT NOT NULL DEFAULT '',
  cover_url TEXT NOT NULL DEFAULT '',
  bible_version_note TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  chapters_json JSONB NOT NULL DEFAULT '[]',
  private_file_name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
