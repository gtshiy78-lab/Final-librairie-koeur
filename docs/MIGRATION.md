# Procédure de migration — Librairie Kœur (PostgreSQL / Neon / Cloud SQL)

## 1. Appliquer les migrations SQL (schéma suivi et non destructif)

Avant de lancer le serveur en production ou sur une nouvelle base PostgreSQL (Neon ou Cloud SQL), exécutez :

```bash
npm run db:migrate
```

Fonctionnement :
- Crée la table de suivi `schema_migrations` si elle n’existe pas.
- Exécute uniquement les fichiers `drizzle/*.sql` qui n’ont **pas encore** été appliqués, dans l’ordre alphabétique.
- Vérifie l’empreinte SHA-256 de chaque migration déjà appliquée afin d’empêcher toute modification silencieuse de l’historique.
- Enveloppe chaque migration dans une transaction (`BEGIN` / `COMMIT` / `ROLLBACK`).
- N’exécute aucune suppression de table ou de données existantes.

- **Séparation des privilèges (Cloud SQL)** : le compte applicatif runtime (`SQL_USER`) n’a pas nécessairement les droits DDL (`CREATE TABLE`). `npm run db:migrate` utilise automatiquement `MIGRATION_DATABASE_URL`, puis `DATABASE_URL`, puis `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` s’ils sont définis. Dans AI Studio, le schéma Cloud SQL initial est appliqué par l’outil intégré de mise à jour de schéma.

Au démarrage (`npm start` / `npm run dev`), le serveur :
1. Valide `OTP_ENCRYPTION_KEY` (obligatoire en production : 32 octets hex ou base64).
2. Vérifie la connexion PostgreSQL avec `SELECT 1`.
3. Vérifie la présence de toutes les tables requises (si une table manque, le serveur refuse de démarrer et demande d’exécuter `npm run db:migrate`).

## 2. Connexion TLS / SSL (Neon & Cloud SQL)

- **Neon (`DATABASE_URL`)** : utilisez une URL `postgresql://...` avec `sslmode=require`. Le serveur impose automatiquement `ssl: { rejectUnauthorized: true }` et refuse explicitement `sslmode=no-verify` ou `sslmode=disable` sur les hôtes Neon.
- **Cloud SQL (`SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`)** : conserve la connexion discrète compatible AI Studio. Pour activer TLS vérifié, définissez `DB_SSL_MODE=verify-full` (et optionnellement `DB_SSL_CA` ou `PGSSLROOTCERT` si une autorité de certification privée est nécessaire).

## 3. Importer d’anciennes données JSON vers PostgreSQL

L’ancien fichier JSON (par défaut `private/data/store.json`, ou défini via `STORE_FILE_PATH`) n’est **jamais supprimé automatiquement**.

Procédure recommandée :
1. Effectuez une sauvegarde manuelle du fichier JSON source.
2. Assurez-vous que les migrations SQL sont appliquées (`npm run db:migrate`).
3. Lancez l’import non destructif et idempotent :
   ```bash
   npm run db:migrate-json
   # ou avec un chemin explicite :
   npm run db:migrate-json -- /chemin/vers/store.json
   ```
4. Le script insère uniquement les enregistrements absents (`ON CONFLICT DO NOTHING`) dans une transaction PostgreSQL et affiche un résumé des lignes insérées.
5. Vérifiez vos données dans PostgreSQL, puis archivez vous-même le fichier JSON si souhaité.

## 4. Exécuter les tests sur une base PostgreSQL dédiée

Pour éviter tout risque sur une base de production, configurez une base dédiée :

```bash
TEST_DATABASE_URL="postgresql://user:pass@host/librairie_koeur_test?sslmode=require" npm run db:migrate
TEST_DATABASE_URL="postgresql://user:pass@host/librairie_koeur_test?sslmode=require" npm test
```

Ou avec des variables discrètes : `TEST_SQL_HOST`, `TEST_SQL_DB_NAME`, `TEST_SQL_USER`, `TEST_SQL_PASSWORD`.

Par sécurité, `npm test` refuse de s’exécuter lorsque `NODE_ENV=production` sans base dédiée explicitement configurée, et nettoie uniquement les enregistrements créés avec son propre préfixe de test unique.
