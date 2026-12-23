# Librairie Kœur — Architecture, base Neon/PostgreSQL, migrations et hébergement

## 1. Architecture finale

```
Application React (navigateur)
        │  HTTPS + jeton Firebase (Google)
        ▼
Serveur Node.js / Express (permanent, 1 instance suffit)
        │  SQL + TLS vérifié
        ▼
Neon PostgreSQL  ←── source de vérité unique des données métier/financières
        ▲
        │  HTTPS (webhooks sortants + secret partagé)
MacroDroid (téléphone Android : SMS entrants Mobile Money + envoi des SMS)
```

Répartition des responsabilités :

- **Firebase Authentication** : connexion Google uniquement (le serveur vérifie
  les jetons via Firebase Admin). Aucune donnée métier dans Firebase/Firestore.
- **Neon PostgreSQL** : utilisateurs liés à l'application, catalogue (`books`),
  commandes, transactions Mobile Money, surplus/crédits (`credit_ledger`),
  remboursements, droits d'accès (`entitlements`), notifications, revues
  manuelles, rapports quotidiens et anomalies.
- **Serveur Node.js/Express** : logique métier transactionnelle, autorisations,
  génération/vérification des codes à 6 chiffres (hash scrypt + chiffrement
  AES-256-GCM pour la réémission), communication avec MacroDroid.
- **MacroDroid** : reçoit les événements `order_created`, `send_unlock_code`,
  `daily_report` (HTTP sortant depuis le serveur) et transmet les SMS entrants
  à `POST /api/macrodroid/payment-confirmed` (en-tête `X-MacroDroid-Secret`).
- **PDF** : fichiers privés sur disque (`private/books/`), servis uniquement
  après vérification d'un droit d'accès actif. Ils ne sont **pas** stockés
  dans Neon.

Le frontend ne contient **aucun** accès Firestore : toutes les données métier
passent par `/api/me/overview`, `/api/orders`, etc. (voir `src/lib/api.ts`).
Les préférences d'interface non sensibles (panier, opérateur préféré) restent
en `localStorage` et ne font jamais foi.

## 2. Base de données : schéma et migrations

Migrations versionnées dans `drizzle/` (fichiers `.sql` appliqués dans l'ordre
alphabétique, suivis par la table `schema_migrations` avec empreinte SHA-256,
chaque migration dans une transaction, aucune suppression destructive) :

| Fichier | Contenu |
|---|---|
| `0001_initial_financial_schema.sql` | `users`, `orders`, `mobile_money_transactions`, `entitlements`, `surplus_records`, `credit_ledger`, `refund_requests`, `notifications`, `manual_reviews`, `daily_reports`, `anomalies` |
| `0002_books_catalog.sql` | `books` (catalogue en base ; `private_file_name` jamais exposé par l'API) |

Garanties d'intégrité en base : clés uniques sur `(user_id, idempotency_key)`,
`transaction_ref`, `(user_id, book_id)` pour les droits d'accès,
`surplus_records.order_id`, `refund_requests.surplus_id`,
`credit_ledger.idempotency_tag` ; contraintes CHECK sur les formules
(`amount_due = subtotal - credit_applied`, `net_refunded = requested - fee`)
et les montants positifs ; verrous applicatifs `pg_advisory_xact_lock` par
utilisateur (crédits) et par référence de transaction (anti-doublon).

Procédure (nouvelle base Neon ou autre PostgreSQL) :

```bash
npm install
DATABASE_URL="postgresql://USER:PASSWORD@HOST/neondb?sslmode=require" npm run db:migrate
```

Au démarrage, le serveur valide `OTP_ENCRYPTION_KEY`, vérifie la connexion et
la présence des tables requises, puis sème la table `books` depuis le
catalogue intégré si elle est vide (idempotent, n'écrase jamais les lignes
existantes). Pour modifier le catalogue ensuite, mettez à jour la table
`books` directement en SQL.

> Ne lancez pas `drizzle-kit generate` contre `drizzle/` sans réconcilier les
> snapshots : le runner maison (`server/migrateSql.ts`) est la source de
> vérité des migrations. `src/db/drizzle.config.ts` sert uniquement à
> l'introspection et accepte désormais `DATABASE_URL`/`MIGRATION_DATABASE_URL`
> avec TLS vérifié.

## 3. Connexion TLS / SSL (Neon)

- **Neon (`DATABASE_URL`)** : URL `postgresql://...?sslmode=require`. Le serveur
  impose `ssl: { rejectUnauthorized: true }` et refuse `sslmode=no-verify` /
  `disable` sur les hôtes Neon (`src/db/index.ts`).
- **Cloud SQL / variables discrètes** : `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`,
  `SQL_DB_NAME` (+ `DB_SSL_MODE=verify-full` et éventuellement `DB_SSL_CA`).
- **Séparation des privilèges** : pour les migrations DDL, définissez
  `MIGRATION_DATABASE_URL` (compte disposant des droits DDL) ; le compte
  applicatif runtime n'a besoin que de SELECT/INSERT/UPDATE/DELETE.
- Pool centralisé (max 10 connexions, timeout 15 s), fermé proprement sur
  SIGTERM/SIGINT. Aucun identifiant dans le code : tout passe par
  l'environnement. Pour une compatibilité optimale avec le pooler Neon
  (PgBouncer en mode transaction), privilégiez l'URL « pooled » fournie par
  Neon pour le runtime et l'URL directe pour les migrations.

## 4. Importer d'anciennes données JSON

L'ancien fichier JSON (`private/data/store.json` par défaut, ou
`STORE_FILE_PATH`) n'est **jamais supprimé automatiquement**.

```bash
# 1. Sauvegarde manuelle du fichier JSON source
# 2. Migrations appliquées (npm run db:migrate)
npm run db:migrate-json
# ou : npm run db:migrate-json -- /chemin/vers/store.json
```

Import non destructif et idempotent (`ON CONFLICT DO NOTHING`, une seule
transaction) avec résumé des lignes insérées. Ne migrez jamais de données de
test vers la production.

## 5. Hébergement du serveur (important)

**Cloudflare Pages seul ne peut pas exécuter ce serveur Express permanent**
(Pages = fonctions serverless ponctuelles, sans processus durable ni
planificateur). Il faut un hébergeur Node.js classique. Options économiques,
de la plus simple à la plus complète :

| Option | Principe | Coût indicatif |
|---|---|---|
| **Render** (recommandé pour démarrer) | Blueprint `render.yaml` fourni : service web Node gratuit, build `npm run build`, démarrage `npm start`, health check `/api/gateway/status` | Gratuit (service en veille après inactivité → premier chargement lent) ; ~7 $/mois pour toujours actif |
| **Railway / Fly.io** | Conteneur Node permanent, domaine HTTPS automatique | À partir de ~5 $/mois selon usage |
| **VPS (Hetzner, DigitalOcean…)** | `Dockerfile` fourni, reverse-proxy HTTPS à ajouter (Caddy/Traefik) | À partir de ~4–6 €/mois |

Étapes pour connecter Neon à l'hébergeur (ex. Render) :

1. Créez le projet Neon (offre gratuite, voir §7) et copiez la chaîne de
   connexion (`DATABASE_URL`, avec `sslmode=require`). **Ne la partagez
   jamais dans un chat ou un dépôt Git.**
2. Sur Neon, exécutez les migrations une première fois depuis votre machine :
   `DATABASE_URL=... npm run db:migrate` (ou via la console SQL Neon en
   collant les fichiers de `drizzle/` dans l'ordre).
3. Dans le tableau de bord de l'hébergeur, définissez les variables
   d'environnement secrètes : `DATABASE_URL`, `OTP_ENCRYPTION_KEY`
   (`openssl rand -hex 32`, à conserver précieusement : la changer rend les
   codes en attente de réémission illisibles), `MACRODROID_WEBHOOK_URL`,
   `MACRODROID_SECRET`, `ADMIN_API_SECRET`, `ADMIN_EMAILS`,
   `ADMIN_SMS_NUMBERS`. Voir `.env.example`.
4. Déployez : `npm install && npm run build && npm start`
   (le build produit le frontend `dist/` et le bundle serveur
   `dist-server/server.mjs`).
5. Dans MacroDroid, configurez le webhook entrant vers
   `https://VOTRE-DOMAINE/api/macrodroid/payment-confirmed` avec l'en-tête
   `X-MacroDroid-Secret`, et l'URL du webhook MacroDroid côté serveur
   (`MACRODROID_WEBHOOK_URL`). Vérifiez `/api/gateway/status`.
6. Dans Firebase Console (Authentication → Settings → Authorized domains),
   ajoutez le domaine de l'hébergeur pour que la connexion Google fonctionne.

Note MacroDroid : le téléphone doit pouvoir joindre le serveur en HTTPS
24 h/24 (MacroDroid envoie les SMS entrants au serveur). Le serveur appelle
MacroDroid via son URL de webhook publique (HTTPS) ; pensez à une IP/
connexion stable pour le téléphone.

### 5.1 Rapport quotidien de 18 h et mise en veille (Render Free)

Le rapport quotidien est prévu à **18 h 00, heure de Lubumbashi**
(`Africa/Lubumbashi`). Sur **Render Free**, le service web est mis en veille
après ~15 minutes sans trafic HTTP entrant et se réveille à la requête
suivante (~1 minute). Conséquence : un simple `setInterval` JavaScript qui
attendrait « 18 h 00 précises » **ne suffit pas** — si le processus est en
veille à 18 h, il n'existe pas et le rapport serait perdu.

Le serveur applique donc un **rattrapage idempotent adossé à PostgreSQL**
(`server/dailyReport.ts`) :

- **au démarrage** (donc à chaque réveil après mise en veille),
- **toutes les 30 secondes** tant que le processus est actif (le rapport
  part dès 18 h 00 et peut être rattrapé toute la soirée),
- **à chaque appel à `GET /healthz`** (en arrière-plan, sans ralentir la
  réponse) : un moniteur externe gratuit qui « ping » cette route réveille
  le service et déclenche le contrôle de rattrapage.

Politique de rattrapage (`ensureDailyReportCaughtUp`) : le rapport du jour
est dû à partir de 18 h 00 ; celui de la veille reste rattrapable jusqu'à
06 h 00 le lendemain (fenêtre limitée pour ne jamais envoyer un rapport
vieux de plusieurs jours par accident). L'envoi reste **exactement une
fois** par date grâce au bail atomique SQL (`daily_reports`, test 9) ;
le rattrapage ne fait que vérifier l'état en base avant de déclencher
(tests 14 et 16).

Alternatives comparées (sans service payant inutile) :

| Option | Principe | Fiabilité / coût |
|---|---|---|
| **Rattrapage au réveil + ping externe gratuit (implémenté)** | Contrôle à chaque démarrage/tick/ping ; un moniteur gratuit (ex. UptimeRobot, plan gratuit) appelle `/healthz` toutes les ~5 min | Gratuit. Le rapport part au plus tard au premier trafic après 18 h ; avec un ping toutes les 5 min, écart maximal ~5 min + temps de réveil (~1 min). |
| GitHub Actions (workflow planifié) | Un cron GitHub appelle `/healthz` (réveil) vers 18 h Lubumbashi | Gratuit pour un dépôt public, mais les planifications GitHub peuvent dériver de plusieurs minutes et sont parfois retardées/supprimées en cas d'inactivité du dépôt ; utile en complément, pas comme seule garantie. |
| MacroDroid sur le téléphone Android | Le téléphone (déjà requis pour les SMS Mobile Money) déclenche un appel HTTP vers `/healthz` à 18 h | Gratuit, mais dépend du téléphone (batterie, réseau, économies d'énergie Android) ; complément raisonnable. |
| Render Cron Job séparé | Petit job Render planifié qui appelle le service à 18 h | **Payant** (minimum ~1 $/mois par Cron Job, facturé à la minute) : inutile ici, le rattrapage suffit. |
| Render Starter / service toujours actif | Le processus ne dort jamais, le tick de 30 s suffit | ~7 $/mois : fiable mais payant ; seulement si un envoi à la minute près devient indispensable. |

Recommandation : rester sur **Render Free + rattrapage + un ping externe
gratuit toutes les ~5 minutes** vers `/healthz`. Aucun nouveau secret
n'est requis : `/healthz` est publique mais ne renvoie que
`{"status":"ok","time":...}`, et le rattrapage n'envoie le rapport qu'une
seule fois grâce au bail SQL (côté serveur ; voir §5.2 pour la limite
côté téléphone).

### 5.2 Santé, statut interne et protection anti-abus

Séparation des routes :

- **`GET /healthz` (publique, minimale)** : `{"status":"ok","time":...}`.
  Aucune donnée commerciale, aucun numéro, aucune configuration. C'est
  cette route que les moniteurs externes et le health check Render
  doivent pinger. Le ping déclenche le rattrapage en arrière-plan, mais
  un visiteur ne peut ni lire d'information interne ni forcer un doublon
  (bail SQL + garde en vol).
- **`GET /api/gateway/status` (administrateurs uniquement)** : diagnostic
  de configuration MacroDroid. Auparavant publique, elle exposait le
  nom/numéro du bénéficiaire et l'état des secrets ; elle exige désormais
  la même autorisation que les autres routes admin (`ADMIN_API_SECRET`
  ou e-mail admin vérifié).
- **`GET /api/payment-info` (utilisateurs connectés)** : nom/numéro du
  bénéficiaire et fenêtre de paiement, nécessaires à l'écran de paiement,
  désormais servis uniquement après authentification Google.

Rate limiting (`server/rateLimit.ts`) : compteurs **PostgreSQL**
(fenêtres fixes atomiques, clés hachées SHA-256 — aucun numéro/IP en clair
en base), donc effectifs entre redémarrages et entre instances, sans
service payant. Dépassement → **HTTP 429** + en-tête `Retry-After`.
Limites par IP sauf indication contraire :

| Route | Limite |
|---|---|
| `POST /api/orders`, `/api/macrodroid/order-created` | 30 / 10 min |
| `POST /api/orders/:id/verify-code` | 30 / 10 min (en plus du verrouillage OTP existant : 5 échecs → 15 min) |
| `POST /api/orders/:id/retry-notification` | 20 / 10 min |
| `POST /api/macrodroid/payment-confirmed` | 300 / min |
| `POST /api/operators/detect` | 120 / min |
| `GET /api/catalog` | 600 / min |
| `GET /healthz` | 120 / min |
| `GET /api/gateway/status` (admin) | 60 / min |
| `GET /api/payment-info`, `GET /api/me/overview` | 120 / min, 300 / min |

En cas d'erreur d'infrastructure du limiteur, le serveur **laisse passer**
la requête (fail-open) : la base étant de toute façon requise par les
handlers, bloquer reviendrait à transformer un incident du limiteur en
panne totale.

### 5.3 Déduplication du rapport quotidien côté MacroDroid — configuration et limites

Le bail SQL garantit **une seule réservation** d'envoi par date côté
serveur ; il ne peut pas prouver **un seul SMS** côté téléphone. Le
serveur envoie donc une clé d'idempotence **stable**
(`X-Idempotency-Key: daily-report-<YYYY-MM-DD>`, réutilisée à chaque
nouvelle tentative) et MacroDroid doit dédupliquer sur cette clé.

**Configuration exacte dans MacroDroid** (macro qui reçoit l'événement
`daily_report`) :

1. Lire l'en-tête `X-Idempotency-Key` du webhook dans une variable locale
   (action « Définir une variable » depuis les données du déclencheur
   webhook, nom suggéré : `report_key`).
2. Lire la variable **persistante** `last_daily_report_key` (variable
   MacroDroid sauvegardée, pas une variable volatile de macro).
3. Condition : si `report_key == last_daily_report_key`, **arrêter la
   macro sans envoyer de SMS** (déjà traité).
4. Sinon : envoyer le SMS du rapport, puis définir
   `last_daily_report_key = report_key` **après** l'envoi réussi.
5. Répondre au webhook par HTTP 200 uniquement après ces étapes.

**Limites résiduelles (honnêtes)** : si le téléphone crashe entre l'envoi
du SMS et l'enregistrement de `last_daily_report_key`, un doublon reste
possible ; si MacroDroid n'est pas configuré pour dédupliquer, la clé
serveur ne suffit pas à elle seule. Le risque maximal est **un SMS
administratif en double** dans le cas rare d'un crash dans cette fenêtre :
aucun impact financier (le rapport est informatif ; l'idempotence des
commandes et des paiements, elle, est garantie en base). Aucune
garantie « exactement une fois » de bout en bout n'est donc revendiquée.

## 6. Tests

```bash
# Base dédiée obligatoire en production ; en local, PostgreSQL local accepté :
TEST_DATABASE_URL="postgresql://user:pass@localhost:5432/librairie_koeur_test" npm run db:migrate
TEST_DATABASE_URL="postgresql://user:pass@localhost:5432/librairie_koeur_test" npm test
npm run lint   # vérification TypeScript
npm run build  # build frontend + bundle serveur
```

La suite (`tests/api.test.ts`, 17 tests) couvre : catalogue sans fuite du nom
de fichier privé, détection d'opérateur, validation financière stricte,
création de commande idempotente (persist-first), rejet des SMS non probants
par le webhook MacroDroid, confirmation unique sous concurrence, accès PDF +
verrouillage OTP + usage unique, surplus/remboursements/annulations
concurrentes, rapport quotidien (bail atomique anti-doublon), migration JSON
idempotente, TLS Neon strict, clé OTP obligatoire en production,
connectivité/migrations, et rattrapage du rapport quotidien après mise en
veille (politique d'échéance, envoi au réveil, aucun doublon), santé
publique minimale et statut interne protégé, et rate limiting PostgreSQL
(appels normaux acceptés, dépassement → HTTP 429).

## 7. Coûts indicatifs (vérifiés en décembre 2026)

- **Neon Free** : 100 CU-heures de calcul/mois par projet, ~0,5–1 Go de
  stockage par projet (20 Go par compte), autosuspend après inactivité
  (redémarrage ~0,5–1 s). Largement suffisant pour démarrer Librairie Kœur.
  Au-delà : plans payants à l'usage (~0,106 $/CU-heure) ou Launch (~19 $/mois).
- **Hébergement Node** : gratuit chez Render (avec mise en veille) ; ~5–7 $/mois
  pour un service toujours actif (Render Starter, Railway, Fly.io) ou
  ~4–6 €/mois pour un petit VPS.
- **Firebase Authentication (Google)** : gratuit pour ce volume d'usage.

Vérifiez toujours les limites actuelles sur neon.tech/pricing avant de
souscrire quoi que ce soit.
