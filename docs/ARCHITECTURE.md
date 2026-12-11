# Architecture de Tailsa

Document de référence : briques, technologies, interfaces, conteneurs, routage, chaîne de release, sécurité.
Public : développeur. Les commandes sont en tête, sans pédagogie.

**Source** (état documenté) : `jcollonville/tailsa` (ex-`tesla-rs`, l'ancienne URL redirige) à `dfab6c0` (migrations `0001`–`0024`). Le front a été importé de `jcollonville/tailsa-app` (`3494d30`, avec son historique) dans `web/` par #124 ; `tailsa-app` n'évolue plus.
Tout ce qui suit vient des fichiers de ce dépôt, sauf la section [Production](#8-production), qui rapporte l'état déployé (dernier compte rendu de sysadmin : 2026-12-08 20:13, heure de Paris) et n'est pas versionné ici.
**Le dépôt et la production diffèrent sur le front** : le dépôt décrit le déploiement découplé ([§15](#15-déploiement-découplé-du-front)) ; la production tourne encore sur l'ancien sidecar construit sur l'hôte, jusqu'à la bascule unique.
Aucun secret, VIN, coordonnée GPS ni adresse IP n'apparaît ici ; `<domaine>` désigne la valeur de `TESLA_DOMAIN`.

Sommaire :
[1 Vue d'ensemble](#1-vue-densemble) ·
[2 Briques applicatives](#2-briques-applicatives) ·
[3 Routage et en-têtes](#3-routage-et-en-têtes-de-sécurité) ·
[4 Flux](#4-flux) ·
[5 Docker](#5-docker) ·
[6 Base de données](#6-postgresql) ·
[7 Chaîne de release](#7-chaîne-de-release) ·
[8 Production](#8-production) ·
[9 Dépendances](#9-dépendances) ·
[10 Sécurité](#10-modèle-de-sécurité) ·
[11 Observabilité](#11-observabilité-et-journaux) ·
[12 Configuration](#12-configuration-noms-des-variables) ·
[13 Ports](#13-ports) ·
[14 Écarts et points ouverts](#14-écarts-points-ouverts-et-documentation-périmée) ·
[15 Déploiement découplé du front](#15-déploiement-découplé-du-front)

---

## 1. Vue d'ensemble

Un seul dépôt (`jcollonville/tailsa`), un dossier par composant, des artefacts publiés et déployés **séparément** :

| Dossier | Composant | Artefact |
| --- | --- | --- |
| `server/` | `tailsa-server` : crate et binaire Rust (AGPL-3.0-only), API, ingestion, OAuth | image `ghcr.io/jcollonville/tailsa-server` (multi-arch), aussi publiée sous l'ancien nom `ghcr.io/jcollonville/tesla-logger` pendant la transition |
| `web/` | `tailsa-web` : SPA Lit + TypeScript (Vite) | image `ghcr.io/jcollonville/tailsa-web` (serveur statique Caddy autonome et durci, `/srv` = build Tailsa) |
| `app/android/` | app Android TWA `fr.b612.tailsa` (`app/ios/` prévu, non commencé) | APK/AAB signés |
| `ha/` | `@jcollonville/tailsa-ha` : composants de la carte Home Assistant (ex-`ui/`) | tarball, release `ha-v*` |
| `crates/`, `examples/` | 5 crates `tesla-*` (API Fleet de Tesla, `MIT OR Apache-2.0`), exemples | crates |
| `deploy/`, `dev/` | compose, `Caddyfile`, `install.sh` ; outils de développement | fichiers de release |

L'intégration Home Assistant (`ha-tesla-logger`, distribuée par HACS) reste un dépôt séparé : HACS exige `hacs.json` et `custom_components/` à la racine.

**Noms.** Le produit s'appelle Tailsa ; « tesla » ne reste que dans ce qui désigne l'API de Tesla (crates `tesla-*`, variables `TESLA_*`) et dans les identifiants à état persistant ou enregistrés à l'extérieur, **inchangés volontairement** : base et rôle Postgres `tesla_logger`, volumes, service Compose `tesla-logger`, conteneur de dev `tesla-logger-dev-db`, cookie `__Host-tl_session`, topics MQTT `tesla_logger/…` et ids de découverte HA, client id MQTT, chemins OAuth, sel de chiffrement des jetons, éléments `tl-*` et jetons `--tl-*`. Liste à jour : `CONTRIBUTING.md`, « Dépôt et noms ». Dans ce document, « le logger » désigne le service `tesla-logger`, qui exécute `tailsa-server`.

Depuis `d79bc91` le logger est une **API pure** : il ne sert plus aucun HTML. Tailsa tourne dans le service **`tailsa`**, qui exécute telle quelle l'image `tailsa-web` publiée, épinglée par digest dans `TAILSA_WEB_IMAGE` (`.env` de l'hôte). Une release front ne publie aucune image serveur et une release serveur aucune image web (workflows filtrés par chemins). Le reverse proxy envoie `/api/*` et les routes Tesla au logger, le reste au service `tailsa`.

```mermaid
flowchart LR
  subgraph Clients
    BR["Navigateur"]
    AND["App Android (TWA)<br/>fr.b612.tailsa"]
    HA["Home Assistant / scripts<br/>Bearer tl_…"]
  end

  subgraph Host["Hôte Docker"]
    FRONT["Reverse proxy<br/>(repo : Caddy · prod : nginx)<br/>TLS, 80/443"]
    SIDE["tailsa<br/>image tailsa-web (Caddy)<br/>:8080 · uid 10001<br/>/srv = dist Tailsa"]
    LOG["tesla-logger<br/>(tailsa-server)<br/>Rust · axum 0.8 · :4000<br/>télémétrie mTLS :4443"]
    PG[("PostgreSQL 17<br/>tesla_logger")]
    VOL[("logger-data → /data<br/>clé privée, secret.key,<br/>dem, renders, tuiles")]
    BKP["backup<br/>pg_dump quotidien"]
  end

  subgraph Tesla["Tesla"]
    OAUTH["auth.tesla.com<br/>OAuth 2.0 + PKCE"]
    FLEET["Fleet API<br/>(région na / eu / cn)"]
    CAR["Véhicule<br/>Fleet Telemetry"]
    ASSETS["static-assets.tesla.com<br/>compositeur de rendus"]
  end

  subgraph Tiers["Services tiers"]
    OFM["OpenFreeMap (tuiles)"]
    NOM["Nominatim (géocodage)"]
    AWS["AWS Terrain Tiles<br/>(fetch-dem, manuel)"]
    NTFY["ntfy / webhook"]
    MQTT["Broker MQTT"]
  end

  BR --> FRONT
  AND --> FRONT
  HA --> FRONT
  FRONT -- "/api, /auth, /tiles, /.well-known,<br/>/healthz, /v/N/*.csv|car.png" --> LOG
  FRONT -- "tout le reste" --> SIDE
  LOG --> PG
  LOG --- VOL
  BKP --> PG
  BKP -. "lecture seule" .-> VOL
  LOG <--> FLEET
  BR -. "redirection" .-> OAUTH
  LOG --> OAUTH
  CAR == "mTLS WebSocket :4443" ==> LOG
  LOG --> ASSETS
  LOG --> OFM
  LOG --> NOM
  LOG --> NTFY
  LOG --> MQTT
  AWS -. "cli fetch-dem" .-> LOG
```

---

## 2. Briques applicatives

| Brique | Technologie | Rôle | Interfaces | Parle à |
| --- | --- | --- | --- | --- |
| `tailsa-server` (service `tesla-logger`) | Rust 1.99.1 (édition 2024, MSRV 1.88), axum 0.8, tokio, sqlx 0.8 | Archive drives, charges, état ; poller Fleet API ; récepteur Fleet Telemetry ; API JSON ; OAuth ; tuiles ; commandes signées | HTTP/1.1 `:4000` ; WebSocket `/api/v1/ws` ; mTLS WebSocket `:4443` (optionnel) | Postgres, Fleet API, auth.tesla.com, Nominatim, OpenFreeMap, static-assets, ntfy, MQTT |
| PostgreSQL | `postgres:17` | Seul stockage métier | TCP 5432, réseau Compose | logger, backup |
| Tailsa web (`web/`) | Lit 3, TypeScript 5.9, Vite 8, MapLibre GL 6, openapi-fetch | SPA : toutes les pages | HTTP statique `:8080` dans l'image `tailsa-web` | logger via `/api/*` (même origine) |
| Image `tailsa-web` (service `tailsa`) | `caddy:2.11.9-alpine` épinglé par digest + `/srv` | Sert la SPA, pose CSP et en-têtes, repli SPA, cache | `:8080` interne | — |
| Tailsa Android (`app/android/`) | Trusted Web Activity (Bubblewrap 1.28, Gradle 8.11.1, AGP 8.9.1, `androidbrowserhelper` 2.8.0) | Coque plein écran de la SPA | HTTPS vers `<domaine>`, Digital Asset Links | logger (`/.well-known/assetlinks.json`) |
| Reverse proxy | Caddy 2 (repo) / nginx (prod) | TLS, routage, compression | 80, 443 (+443/udp en Caddy) | logger, conteneur `tailsa` |
| `backup` | `postgres:17`, shell | `pg_dump` périodique + copie de `secret.key` et `private-key.pem` | volume `./backups` | postgres |
| `telemetry-port` (profil `telemetry`) | `alpine/socat` | Relais TCP 4443 → `tesla-logger:4443` | `:4443` publié | logger |
| Crates `tesla-*` | Rust, `MIT OR Apache-2.0` | Clients Tesla réutilisables, sans dépendance au logger | — | — |
| `ha/` | JS/Vite, `@jcollonville/tailsa-ha` | Composants de la carte Home Assistant | tarball de release `ha-v*` | — |

### 2.1 `tailsa-server` (`server/`)

Binaire unique, sous-commande par défaut `serve` (`clap`). Sous-commandes : `serve`, `import-teslamate` (alias `import-tesla-mate`), `repair-drive-ends`, `rebuild-drive`, `rebuild-charge`, `recompute-drive`, `repair-drive-starts`, `prune-empty-positions`, `fill-drive-temps`, `fill-drive-elevation`, `fetch-dem`, `register-partner`, `notify-test`, `healthcheck`. Les commandes de réparation sont en dry-run sans `--apply` et ne tournent jamais depuis `serve`.

Démarrage de `serve` (`app.rs`) :

1. `configure(true)` : lit l'environnement (+ `.env` via `TESLA_LOGGER_ENV_FILE`), ouvre un pool Postgres (2 connexions), **applique les migrations** (`sqlx::migrate!("./migrations")`, embarquées dans le binaire), fusionne les réponses du wizard stockées dans `installation` (l'environnement l'emporte), puis vérifie ce qui manque. S'il manque l'application Tesla ou le premier compte, il sert l'API de setup (voir [4.3](#43-installation-initiale-setup)) et boucle jusqu'à complétion **dans le même processus**.
2. `build()` : génère `private-key.pem` s'il manque, charge la clé publique, ouvre le pool applicatif (10 connexions), rejoue les migrations, `identity::bootstrap`, importe une fois les anciens fichiers de tokens, construit le client OAuth (`tesla-auth`), `Archive`, `Geocoder`, `CarRenders`, `Basemap`, `RuntimeConfig`.
3. Tâches tokio, arrêtées ensemble par un canal `watch` sur SIGINT/SIGTERM :
   - poller Fleet (`ingest::run_poll`) ;
   - récepteur Fleet Telemetry (`telemetry::run`) ;
   - publication MQTT (`mqtt::run`) ;
   - notifications (`notify::run`) ;
   - échéance des trajets (`ingest::expire_drives`, tick de 15 s) ;
   - serveur HTTP axum, `into_make_service_with_connect_info` (le pair TCP sert à `TRUSTED_PROXIES`).

Un `broadcast` de `LiveEvent` (256) relie l'archive à `/api/v1/ws`, MQTT et ntfy.

Le serveur axum est compilé avec les seules features `http1`, `json`, `query`, `form`, `ws`, `tokio`, `macros` : pas de HTTP/2 côté serveur. TLS n'est jamais terminé dans ce processus pour HTTP.

#### Modules par responsabilité

| Domaine | Fichiers `server/src/` | Responsabilité |
| --- | --- | --- |
| Entrée / config | `main.rs`, `cli.rs`, `app.rs`, `config.rs`, `settings.rs`, `install.rs` | Commandes, boot, variables, surcharges à chaud (`settings`, `vehicle_settings`, canal `watch`), wizard |
| Ingestion | `ingest.rs`, `telemetry.rs`, `telemetry_config.rs`, `telemetry_health.rs`, `budget.rs`, `drive_gps.rs`, `temps.rs`, `status.rs` | Poller sans `wake_up`, budget `vehicle_data`, réception télémétrie, abonnement signé, fusion des observations |
| Domaine | `state.rs`, `persist.rs`, `edits.rs`, `geofence.rs`, `geocode.rs`, `dem.rs`, `elevation.rs`, `units.rs`, `rdp.rs` | Machine d'états trajet/charge, écriture Postgres, édition, lieux, altitude (tuiles HGT locales), simplification de tracé |
| Identité | `identity.rs`, `devices.rs`, `passkeys.rs`, `crypto.rs`, `qr.rs`, `accounts.rs`, `partner.rs`, `connection.rs` | Utilisateurs, sessions, TOTP, passkeys, appareils mémorisés, chiffrement au repos, comptes Tesla, enregistrement partenaire |
| HTTP | `http/mod.rs` (routeur, en-têtes, `require_bearer`), `api.rs`, `contract.rs`, `account.rs`, `admin.rs`, `writes.rs`, `commands.rs`, `wheels.rs`, `dark_wheels.rs`, `render.rs`, `car.rs`, `tiles.rs`, `trips.rs`, `stats.rs`, `overview.rs`, `viz.rs`, `ui.rs` (OAuth, CSV, backup), `auth.rs`, `forwarded.rs` | Routes, contrat JSON v2, rendus, proxy de tuiles |
| Sortie | `mqtt.rs`, `notify.rs`, `lang.rs` | Découverte Home Assistant, ntfy/webhook |
| Ops | `logs.rs`, `debug.rs`, `system.rs`, `import.rs`, `twa.rs` | Journal mémoire redacté, diagnostics admin, `pg_dump`, import TeslaMate, `assetlinks.json` |

`#![forbid(unsafe_code)]` sur le crate et sur le workspace (`unsafe_code = "forbid"`).

#### Machine d'états et ingestion

- `Activity` : `online`, `asleep`, `offline`, `driving`, `charging`, `updating`. `Presence` (liste Fleet) : `online`/`asleep`/`offline`.
- Sources de données, mutuellement exclusives selon la fraîcheur : **polling** (`vehicle_data`) ou **télémétrie** (`data_source=telemetry` seulement si un message est plus récent que `TELEMETRY_FRESH_SECS`, 900 s par défaut). Les deux convergent sur `ingest::apply_for_vin`.
- Le poller n'appelle jamais `wake_up` ; un `vehicle_data` live remet à zéro le minuteur de sommeil de la voiture et est facturé. Voiture garée : au plus `POLL_PARKED_LIVE_LIMIT` (1) snapshot, puis seulement la liste des véhicules toutes les `POLL_BACKOFF_SECS` (1800 s, minimum 1800).
- Budget (`budget.rs`, tables `fleet_usage`, `fleet_control`) : plafonds `FLEET_DATA_DAILY_CAP` (160) et `FLEET_DATA_MONTHLY_CAP` (5000), budget dynamique, pause et sonde sur 402/403 `EXCEEDED_LIMIT`. Au plafond, `vehicle_data` s'arrête ; la liste et la télémétrie continuent.
- Clôture d'un trajet : `DRIVE_END_GRACE_SECS` (300), `DRIVE_PARK_GRACE_SECS` (300), `DRIVE_P_CONFIRM_SECS` (60), `DRIVE_STOP_IN_GEAR_SECS` (1800).

#### Appels sortants

| Cible | Usage | Code |
| --- | --- | --- |
| Fleet API (`fleet-api.prd.{na,eu}.vn.cloud.tesla.com`, `…cn.vn.cloud.tesla.cn`, selon `TESLA_FLEET_AUDIENCE`) | `GET /api/1/vehicles` (liste complète), `vehicle_data`, `fleet_status`, config de télémétrie (création JWS, lecture, suppression), `POST /api/1/partner_accounts`, `signed_command` | `ingest.rs`, `telemetry_config.rs`, `partner.rs`, `http/ui.rs`, `http/commands.rs` |
| `auth.tesla.com` (`auth.tesla.cn`) | Code → tokens, refresh (rotation à usage unique) | `tesla-auth` |
| `tesla-http-proxy` (optionnel) | Signe la config de télémétrie quand `TELEMETRY_PROXY_URL` est défini ; `https` exige `TELEMETRY_PROXY_CA`, `http` seulement sur localhost | `telemetry_config.rs` |
| `static-assets.tesla.com` | Rendus officiels (codes d'options, jamais de VIN), cache `car-renders/` | `http/render.rs` |
| OpenFreeMap (`TILE_UPSTREAM`, HTTPS obligatoire) | Tuiles, styles, polices, sprites, via proxy même origine, cache `map-tiles/` | `http/tiles.rs` |
| Nominatim (`NOMINATIM_URL`, HTTPS) | Géocodage inverse, ≥ 1100 ms entre requêtes | `geocode.rs` |
| AWS Open Data Terrain Tiles | Tuiles HGT, **uniquement** `tailsa-server fetch-dem` | `dem.rs` |
| ntfy / webhook JSON | `charge_complete`, `charge_interrupted`, `low_battery`, `software_update`, `left_unlocked`, 1 par type et par voiture toutes les 10 min | `notify.rs` |
| Broker MQTT (clair) | Découverte Home Assistant, désactivé par défaut | `mqtt.rs` |

Commandes de véhicule : `POST /api/v1/vehicles/{id}/commands` signe en process avec la clé virtuelle (`tesla-vehicle-command`) et poste sur Fleet `signed_command` ; une voiture endormie est réveillée d'abord (facturé). Réservé à une session navigateur propriétaire du véhicule ou admin (les tokens API sont en lecture seule). Aucun `tesla-http-proxy` n'est requis pour les commandes ; il n'intervient que pour signer la config de télémétrie.

### 2.2 Crates bibliothèque (`crates/`)

Indépendantes du logger, `MIT OR Apache-2.0`, édition 2024, `missing_docs = warn`, clippy `pedantic`.

| Crate | Rôle |
| --- | --- |
| `tesla-auth` | OAuth 2.0 code + PKCE (S256), refresh, jetons partenaire (client credentials), `TokenStore` (fichier `0600` ou base), `Session` qui sérialise le refresh. Secrets en `secrecy::SecretString`, redirections HTTP désactivées |
| `tesla-fleet-api` | Client async Fleet API (`reqwest` rustls/HTTP2), politique de retry opt-in, 429 → `RateLimited`, jamais de `wake_up` implicite |
| `tesla-fleet-telemetry` | Décodage protobuf (`prost`), enveloppe FlatBuffers reconstruite, serveur mTLS WebSocket (`tokio-rustls` ring, TLS 1.2+, `tokio-tungstenite`), bundles CA Tesla vendorisés (commit `bb7c8a9` de `teslamotors/fleet-telemetry`) |
| `tesla-vehicle-command` | Protocole de commande signée : clé virtuelle P-256, handshake de session, MAC en temps constant, `FleetTransport` (BLE non implémenté) |
| `tesla-owner-api` | Owner API non officielle + stream legacy. **Plus utilisée** par le logger (absente de ses dépendances) |

### 2.3 Tailsa web (`web/`)

- **Stack** : Lit 3.3, TypeScript ~5.9, Vite 8 (`target es2022`, pas de sourcemap, `assetsInlineLimit: 0`), MapLibre GL 6.20.0 (chargé à la demande par les cartes), `openapi-fetch` + `openapi-typescript` (client typé généré depuis `../server/openapi.json` **du même commit** : pas de copie ni de synchronisation), police Geist.
- **Contrainte CSP** : aucun script, `<style>` ni gestionnaire inline ; `scripts/check-dist.ts` valide `dist/index.html` au build. Styles dynamiques via CSSOM (`src/lib/cssom.ts`), jamais d'attribut `style`.
- **Structure** : `src/app/` (shell `tailsa-app`, routeur, `boot.ts`, `live.ts`), `src/screens/` (une page par route : aperçu, trajets, charges, stats, carte, contrôles, pneus, connexion, système, utilisateurs, profil, wizard d'installation…), `src/components/` (`ts-*`), `src/api/` (client + `schema.d.ts` généré), `src/i18n/` (fr référence, en), `src/theme/` (tokens couleur light/dark), `sw/service-worker.js` (émis en `dist/sw.js`), `public/` (manifest, icônes).
- **Démarrage** (`boot.ts`) : `GET /api/v1/setup` (non nul → wizard d'installation) → `GET /api/v1/session` → `GET /api/v1/info` (refuse de tourner si `api_version` ≠ 2, `src/api/version.ts`) → `GET /api/v1/me` + liste des véhicules.
- **Client HTTP** : même origine, `credentials: "same-origin"`, en-tête `X-CSRF-Token` ajouté aux requêtes non sûres (jeton fourni par `GET /api/v1/session`), rejeu après renouvellement par appareil mémorisé.
- **Temps réel** : WebSocket `/api/v1/ws` (signal « cette voiture a changé », throttlé) ; repli sur polling si le socket ne s'ouvre pas.
- **Service worker** : cache de la coquille (`/`, manifest, icônes), des `/assets/*` et `/icons/*`. Jamais l'API, l'OAuth, les tuiles, les exports ni `.well-known` ; navigation « réseau d'abord ».
- **`dist/`** : `index.html`, `assets/*` (hachés), `sw.js`, `version.json` (version + `TAILSA_REVISION`), `manifest.webmanifest`, icônes.
- **Routes SPA** (résolues côté client, repli sur `index.html` par l'image `tailsa-web`) : `/`, `/profile`, `/settings`, `/system`, `/users`, `/connection`, `/v/{id}`, `/v/{id}/connection|location|controls|tyres|stats`, `/v/{id}/drives`, `/v/{id}/drives/{n}`, `/v/{id}/drives/suspects`, `/v/{id}/charges`, `/v/{id}/charges/{n}`, `/v/{id}/charges/new`. Ne pas confondre avec les fichiers `/v/{id}/drives.csv`, `/v/{id}/charges.csv`, `/v/{id}/car.png`, servis par le logger (d'où les regex du routage).
- **Tests** : `vitest` + `happy-dom` ; `e2e/` (Playwright + axe-core, données synthétiques, hors CI).

### 2.4 Image `tailsa-web` (service `tailsa`)

Serveur statique **autonome et durci**, construit depuis `web/` et publié par `web-image.yml`, déployé tel quel et épinglé par digest. L'ancien build de sidecar (`deploy/Dockerfile.tailsa`, `deploy/tailsa.Caddyfile`, `deploy/check-sidecar.sh`) est supprimé ; ses équivalents sont dans `web/docker/`.

```dockerfile
# web/Dockerfile
FROM caddy:2.11.9-alpine@sha256:003a9780…6836f0
ENV XDG_DATA_HOME=/tmp XDG_CONFIG_HOME=/tmp
COPY --chmod=0555 docker/entrypoint.sh /usr/local/bin/tailsa-entrypoint
COPY --chmod=0444 docker/Caddyfile /etc/caddy/Caddyfile
COPY dist/ /srv/
USER 10001:10001
EXPOSE 8080
HEALTHCHECK … CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/version.json"]
ENTRYPOINT ["/usr/local/bin/tailsa-entrypoint"]
```

- **Base** épinglée par digest (`caddy:2.11.9-alpine`). Aucun `RUN` : un seul build sert `linux/amd64` et `linux/arm64`.
- **Utilisateur** `10001:10001` ; port **8080** (non privilégié). À lancer en lecture seule, sans capacité, avec un tmpfs `/tmp` (le compose du dépôt le fait, voir [5.2](#52-services-compose-deploydocker-composeyml)).
- **`docker/entrypoint.sh`** refuse de démarrer (code 64) si `TESLA_DOMAIN` est vide ou n'est pas un nom d'hôte simple : la valeur finit dans la CSP.
- **`docker/Caddyfile`** (`:8080`, TLS au frontal) :
  - `admin off`, `auto_https off`, `persist_config off` ; en-tête `Server` supprimé ;
  - `encode zstd gzip`, `root * /srv`, `file_server` ;
  - en-têtes sur toutes les réponses : CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Strict-Transport-Security` (voir [3.3](#33-en-têtes-de-sécurité)) ;
  - cache : `/assets/*` → `public, max-age=31536000, immutable` ; le reste (index, `sw.js`, `version.json`) → `no-cache` ;
  - repli SPA : une URL sans fichier et sans extension est réécrite vers `/index.html` ; un fichier manquant avec extension reste un 404.
- **Contrôle** : `web/docker/check-sidecar.sh <url> <domaine>` (en-têtes, cache, repli SPA, 404, `version.json`, absence d'en-tête `Server`). Le job CI `web-image` construit l'image et l'exécute en lecture seule, sans capacité.

### 2.5 Tailsa Android (`app/android/`)

Pas de WebView embarquée ni de Capacitor : **Trusted Web Activity** générée par Bubblewrap (`@bubblewrap/core` 1.28) depuis `web/public/manifest.webmanifest` ; `app/android/twa-manifest.json` garde les réglages. `app/README.md` décrit ce qu'un futur `app/ios/` partagerait (manifest et icônes de `web/`, `server/src/twa.rs`, même origine). L'app (`applicationId` = `namespace` = `fr.b612.tailsa`, `minSdk 24`, `targetSdk 36`, `compileSdk 36`, repli `customtabs`) ouvre `https://<domaine>/` plein écran dans Chrome : l'interface se met à jour avec le déploiement, sans nouvel APK.

- **Digital Asset Links** : le logger sert `GET /.well-known/assetlinks.json` (public, `Cache-Control: public, max-age=300`, relation `delegate_permission/common.handle_all_urls`, namespace `android_app`) construit à partir de deux constantes de `server/src/twa.rs` : `PACKAGE` et `FINGERPRINTS` (SHA-256 du certificat de signature, format `AA:BB:…` ×32 ; plusieurs valeurs pendant une rotation). Sans correspondance, Android affiche la barre d'adresse. Changer de clé = une PR qui modifie `twa.rs` et `twa-manifest.json` (un test vérifie qu'ils concordent).
- **Workflow** `android.yml` : PR touchant `app/android/**`, manifest ou icônes → APK debug (artefact 14 j) ; `workflow_dispatch` ou tag `android-vX.Y.Z` → APK + AAB signés (environnement GitHub `tailsa`, quatre secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`), artefact 90 j. Sans secrets : APK debug, avertissement, pas d'échec.
- **Versions** : `versionCode` = numéro de run GitHub Actions (`-PversionCode`), `versionName` = version du tag ou `0.<run>` (`-debug` en suffixe pour les builds debug).
- **Garde-fou** : après `zipalign` + `apksigner`, le job échoue si le SHA-256 du certificat de l'APK n'est pas listé dans `twa-manifest.json` (`fingerprints`). Le keystore est décodé dans `$RUNNER_TEMP`, effacé juste après ; mots de passe passés par `env:`.
- Un update s'installe par-dessus s'il est signé de la même clé avec un `versionCode` supérieur ; un APK debug ne remplace pas un APK signé.

### 2.6 Reverse proxy

- **Dépôt** : Caddy 2 (`deploy/Caddyfile`), certificats Let's Encrypt automatiques, `encode zstd gzip`, **pas de journal d'accès** (le WebSocket peut porter un `read:live` en query string). Port 80 requis par ACME **et** par Tesla (clé publique `/.well-known/…`).
- **Production** : nginx (voir [8](#8-production)).
- Le logger ne croit `X-Forwarded-For` / `X-Forwarded-Proto` que du pair TCP listé dans `TRUSTED_PROXIES` (défaut `loopback,private` ; Compose : `private`). `forwarded::normalize` réécrit `X-Forwarded-For` en une seule adresse (entrée la plus à droite non fiable) et supprime `X-Forwarded-Proto` si le pair n'est pas de confiance : le throttling de login et l'audit voient la vraie adresse.

### 2.7 Services Tesla

| Service | Rôle | Particularités |
| --- | --- | --- |
| OAuth `auth.tesla.com` | Autorisation du compte | Redirect URI **toujours** `https://<TESLA_DOMAIN>/auth/callback` (jamais dérivée de `TESLA_PUBLIC_BASE_URL`) |
| Fleet API | Données, commandes signées, config télémétrie, partenaire | Région par `TESLA_FLEET_AUDIENCE` ; `vehicle_data` et `wake_up` facturés |
| Fleet Telemetry | Push voiture → logger | mTLS, la voiture compose `TELEMETRY_HOSTNAME:TELEMETRY_PORT` (4443). Ne jamais mettre un proxy HTTP devant |
| Clé publique partenaire | `GET /.well-known/appspecific/com.tesla.3p.public-key.pem` | Publique, servie par le logger, sans auth, y compris en mode setup |
| Appairage de clé virtuelle | `https://tesla.com/_ak/<TESLA_DOMAIN>` | QR dans l'assistant de connexion |
| `tesla-http-proxy` | Signature de la config de télémétrie (optionnel) | Hors Compose du dépôt ; sans lui, le logger signe un JWS `Tesla.SS256` avec sa clé |

Enregistrement du domaine : `tailsa-server register-partner` ou `POST /api/v1/connection/partner` → `POST /api/1/partner_accounts`.

### 2.8 Sauvegardes

Deux mécanismes distincts :

1. **Service `backup`** (Compose) : boucle shell, `pg_dump --format=custom` vers `./backups/tesla_logger-<UTC>.dump` (écriture atomique via fichier caché puis `mv`, `umask 077`), copie `secret.key` et `private-key.pem`, purge au-delà de `BACKUP_KEEP_DAYS` (14), pas `BACKUP_INTERVAL_SECS` (86400). Sans `secret.key` les tokens stockés sont illisibles ; sans `private-key.pem`, chaque voiture doit réapparier une clé virtuelle.
2. **`POST /api/v1/system/backup`** (admin + `current_password` dans le corps, mot de passe erroné compté comme échec de login) : exécute `pg_dump` (client PostgreSQL 17 embarqué dans l'image logger) et renvoie le SQL en pièce jointe `tailsa.sql`, `Cache-Control: no-store`. L'ancien lien `GET /system/backup` est **supprimé** (voir [14](#14-écarts-points-ouverts-et-documentation-périmée)).

Restauration (extrait de `deploy/README.md`) :

```sh
docker compose up -d postgres
docker compose run --rm -T backup \
  'pg_restore --clean --if-exists --no-owner -d tesla_logger /backups/tesla_logger-XXXX.dump'
docker compose run --rm --user 0 -v "$PWD/backups:/restore:ro" --entrypoint sh tesla-logger \
  -c 'cp /restore/secret.key /restore/private-key.pem /data/ && chown 10001:10001 /data/secret.key /data/private-key.pem && chmod 600 /data/secret.key /data/private-key.pem'
docker compose up -d
```

### 2.9 `ha/` et `examples/`

- `ha/` : paquet `@jcollonville/tailsa-ha` 0.2.0 (ex-`@jcollonville/tesla-logger-ui`, dossier `ui/` ; Vite 6, tests `node --test` + jsdom), bundle `dist/tailsa-ha.js`. `ha/dist` est **commité** ; la CI échoue si le build le change. Publié par le tag `ha-v*` (`ha-release.yml` : tarball + `SHA256SUMS`) ; les releases `ui-v*` antérieures gardent l'ancien nom. Consommé par `ha-tesla-logger` (tarball vendorisé), sans lien avec l'app web.
- `examples/` : `list-vehicles`, `lock-unlock` (`keygen`, `lock`, `unlock`), `telemetry-receiver`. Membres du workspace, hors `default-members`.

---

## 3. Routage et en-têtes de sécurité

### 3.1 Qui sert quoi

Règle du frontal (identique en Caddy dans `deploy/Caddyfile` et répliquée en nginx en prod) :

```mermaid
flowchart TD
  REQ["Requête HTTPS sur &lt;domaine&gt;"] --> M{"Chemin"}
  M -- "/api/*  /auth/*  /tiles/*<br/>/.well-known/*  /healthz  /system/backup" --> LOG["tesla-logger:4000"]
  M -- "regex ^/v/[0-9]+/(drives|charges)\.csv$" --> LOG
  M -- "regex ^/v/[0-9]+/car\.png$" --> LOG
  M -- "tout le reste" --> SIDE["tailsa (image tailsa-web) :8080"]
  SIDE --> F{"Fichier dans /srv ?"}
  F -- "oui" --> OK["200 (assets : immutable)"]
  F -- "non, sans extension<br/>(route SPA)" --> IDX["/index.html"]
  F -- "non, avec extension" --> NF["404"]
```

| Route | Servie par | Authentification | Notes |
| --- | --- | --- | --- |
| `GET /healthz` | logger | aucune | `200 ok` ; `503 database unavailable` si Postgres répond mal ; `200 setup` en mode setup. Non journalisée |
| `GET /.well-known/appspecific/com.tesla.3p.public-key.pem` | logger | aucune | clé publique P-256, `max-age=300`. Aussi servie en mode setup |
| `GET /.well-known/assetlinks.json` | logger | aucune | Digital Asset Links Android, `max-age=300` |
| `GET /api/openapi.json` | logger | aucune | **seul contrat** : généré par `utoipa`, 66 chemins, `info.version` = `2.1.0` (`<majeur>.<mineur>.0`), tags `meta`, `read`, `write`, `admin`, `setup`. L'ancien `GET /api/openapi.yaml` (écrit à la main) est supprimé (#122) : 404 |
| `GET/POST /api/v1/setup` | logger, **mode setup uniquement** | code de setup | absent du routeur normal : 404 `not found` une fois installé |
| `GET/POST /api/v1/session`, `/api/v1/session/logout`, `/api/v1/security/*`, `GET /api/v1/me`, `POST /api/v1/auth/refresh` | logger | selon la route (le handler vérifie lui-même) | hors `require_bearer` : connexion avant session |
| `/api/v1/vehicles…`, `/drives…`, `/charges…`, `/stats`, `/geofences`, `/fleet/usage`, `/settings…`, `/system…`, `/accounts…`, `/connection…`, `/debug`, `/info` | logger | Bearer `tl_…` **ou** session | écritures, commandes, admin : session navigateur seulement (les tokens sont en lecture) |
| `GET /api/v1/ws` | logger (WebSocket) | session (Origin obligatoire) ou Bearer `read`/`read:live` ou `?access_token=` avec `read:live` | trames `{"type":"state",…}` ; fermé dès que le credential est révoqué (contrôle toutes les 30 s) |
| `GET /auth/login`, `/auth/callback`, `/auth/callback/complete` | logger | session admin (sauf `/auth/callback`) | voir [4.1](#41-oauth-tesla) |
| `GET /tiles/p/{*path}` | logger | session | proxy OpenFreeMap, chemins restreints aux deux styles livrés, non journalisé |
| `GET /v/{id}/drives.csv`, `/v/{id}/charges.csv`, `/v/{id}/car.png` | logger | session ; sans session → **401** | rendu officiel de la voiture ; aussi `GET /api/v1/vehicles/{id}/car.png` (Bearer `read`) |
| `POST /api/v1/system/backup` | logger | session admin + `current_password` | dump SQL (voir [2.8](#28-sauvegardes)) |
| `/system/backup` | proxy (reste dans la liste) | — | **n'existe plus côté logger** (voir [14](#14-écarts-points-ouverts-et-documentation-périmée)) |
| tout le reste (`/`, `/assets/*`, `/sw.js`, `/version.json`, `/manifest.webmanifest`, `/icons/*`, routes SPA) | `tailsa` (image `tailsa-web`) | aucune | |

`require_bearer` (route_layer sur `/api/v1/*` protégés) : un `Authorization: Bearer tl_…` doit porter la portée `read` (ou `read:live` pour le WebSocket) ; un token en query string n'est accepté que pour `/api/v1/ws` avec `read:live`. Sans Bearer, le cookie de session est évalué, avec CSRF sur les méthodes non sûres.

### 3.2 Fonctionnement du routeur logger

Couches (de l'extérieur vers l'intérieur) : `forwarded::normalize` → `security_headers` → routes. Fallback : `404 not found`.
`security_headers` rejette en `403 cross-origin request rejected` toute méthode non `GET`/`HEAD`/`OPTIONS` dont `Sec-Fetch-Site` n'est pas `same-origin`/`none` ou dont `Origin` ne correspond pas à `TESLA_PUBLIC_BASE_URL` ou à l'hôte de la requête (`Origin: null` accepté seulement avec `Sec-Fetch-Site: same-origin`). Les WebSockets exigent un `Origin` explicite concordant.

### 3.3 En-têtes de sécurité

Deux émetteurs, chacun sur son périmètre, et **un seul par réponse** (le frontal n'en ajoute pas, voir [8](#8-production)).

| En-tête | Image `tailsa-web` (`docker/Caddyfile`) — SPA et assets | Logger (`security_headers`) — API, OAuth, CSV, tuiles |
| --- | --- | --- |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' wss://<domaine>; font-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'` | `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; connect-src 'self' <wss/ws de l'origine publique>` |
| `X-Content-Type-Options` | `nosniff` | `nosniff` |
| `X-Frame-Options` | `DENY` | `DENY` |
| `Referrer-Policy` | `same-origin` | `same-origin` (sauf si déjà posé ; pages OAuth : `no-referrer`) |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=()` | identique |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains`, toujours | même valeur, **seulement** si l'origine publique est `https://` ou `X-Forwarded-Proto: https` |
| `Cache-Control` | `/assets/*` : `public, max-age=31536000, immutable` ; reste : `no-cache` | `no-store` sur tout ce qui n'est ni `/api/`, ni `/healthz`, ni `/.well-known/`, sauf valeur déjà posée |

Pas de nonce : le build Tailsa n'a ni script ni style inline. La CSP de `tailsa-web` dépend de `TESLA_DOMAIN` (variable d'environnement du conteneur).

---

## 4. Flux

### 4.1 OAuth Tesla

Redirect URI enregistrée chez Tesla : `https://<domaine>/auth/callback`. Cookie de session `SameSite=Strict` : le retour cross-site depuis `auth.tesla.com` ne le porte pas, d'où un **saut** same-origin.

```mermaid
sequenceDiagram
  autonumber
  participant B as Navigateur (Tailsa)
  participant L as tesla-logger
  participant T as auth.tesla.com
  participant F as Fleet API

  B->>L: GET /auth/login (cookie __Host-tl_session)
  Note over L: session admin requise · PKCE S256 ·<br/>pending[state] = {verifier, SHA-256(session), t0}<br/>TTL 10 min, 32 entrées max
  L-->>B: 303 vers auth.tesla.com/authorize
  B->>T: authentification + consentement
  T-->>B: 302 vers https://domaine/auth/callback?code&state
  B->>L: GET /auth/callback (navigation cross-site : cookie Strict absent)
  Note over L: valide la forme (state ≤ 256, code ≤ 2048, pas de contrôle)
  L-->>B: 200 HTML meta refresh vers /auth/callback/complete?code&state<br/>(no-store, no-referrer, pas de 3xx)
  B->>L: GET /auth/callback/complete (même origine : cookie envoyé)
  Note over L: session + rôle admin · state connu ·<br/>SHA-256(session) égal (temps constant) · TTL
  L->>T: échange code + verifier
  T-->>L: access + refresh tokens
  Note over L: chiffrés AES-256-GCM dans tesla_accounts.tokens
  L-->>B: 303 vers /connection (page Tailsa)
  L->>F: enregistrement partenaire, télémétrie (étapes de l'assistant)
```

Le `pending` est en mémoire : un redémarrage le perd (`unknown oauth state`, recommencer). Les refresh tokens Tesla sont à usage unique ; `Session` sérialise le refresh dans le processus.

### 4.2 Sessions, jetons et protections navigateur

| Élément | Valeur |
| --- | --- |
| Cookie de session | `__Host-tl_session` ; `HttpOnly; Secure; Path=/; SameSite=Strict; Max-Age=43200` ; stocké haché (SHA-256) dans `sessions.id_hash` |
| Durées | inactivité 30 min, absolue 12 h |
| CSRF | double soumission : cookie `tl_csrf` + en-tête `X-CSRF-Token` (valeur fournie par `GET /api/v1/session`) sur toute écriture |
| Appareil mémorisé | `__Secure-tl_refresh` ; `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth/refresh` ; 256 bits, haché dans `device_tokens` ; `POST /api/v1/auth/refresh` exige `Origin` same-origin et `X-Tailsa-Refresh: 1`, fait tourner le jeton et ouvre une session ; 30 j d'inactivité, 90 j max ; réutilisation d'un jeton remplacé après 10 s → révocation de l'appareil (`device.reuse` dans l'audit) |
| Mot de passe | Argon2id |
| Second facteur | TOTP (secret chiffré AES-GCM), codes de secours, passkeys (`webauthn-rs`) ; `TOTP_REQUIRED` vaut `true` par défaut |
| Throttling | par adresse : verrou 15 min après 8 échecs ; par compte : jamais verrouillé, délai exponentiel plafonné à 60 s ; les mots de passe de confirmation erronés comptent |
| Jetons API | `tl_…`, affichés une fois, stockés hachés (`api_tokens`), portées `read`, `read:live`, `admin` ; lecture seule |
| Audit | `audit_log`, insertion seule, sans coordonnées |
| Rôles | `admin`, `user` ; accès par véhicule via `vehicle_access` (rôles `owner`, `viewer`) |

### 4.3 Installation initiale (setup)

Le logger démarre avec **seulement** `DATABASE_URL`. Tant que l'application Tesla (`TESLA_CLIENT_ID`, `TESLA_CLIENT_SECRET`, `TESLA_DOMAIN`, `TESLA_FLEET_AUDIENCE`) ou le premier compte manque, il ne sert **que** :

- `GET /api/v1/setup` → `Needs` (ce qui manque) ;
- `POST /api/v1/setup` → `204` (champs : `code`, `domain`, `region`, `client_id`, `client_secret`, `username`, `password`, `password_again`) ;
- `GET /healthz` → `setup` ;
- la clé publique Tesla ; tout le reste → 404.

```mermaid
flowchart TD
  S["Démarrage : DATABASE_URL seul"] --> MIG["Migrations"]
  MIG --> NEED{"installation + env<br/>complètes ?"}
  NEED -- "non" --> WIZ["Serveur de setup sur TESLA_LISTEN_ADDR<br/>code à 80 bits dans le journal<br/>(ou TESLA_SETUP_CODE ≥ 12 car.)"]
  WIZ --> POST["POST /api/v1/setup<br/>comparaison en temps constant,<br/>2 s de délai si faux, 429 après 20 erreurs"]
  POST -- "valide" --> STORE["Table installation :<br/>secrets scellés AES-256-GCM<br/>+ premier admin"]
  STORE --> NEED
  NEED -- "oui" --> RUN["Serveur normal :<br/>/api/v1/setup disparaît (404)"]
```

L'environnement l'emporte toujours sur une réponse stockée. Le code se retrouve par `docker compose logs tesla-logger | grep setup_code`. La complétion se fait **dans le même processus** (boucle de `configure`), sans redémarrage. Tailsa pilote l'assistant (`screen-install.ts`) et interroge `/healthz` jusqu'à la sortie du mode setup.

### 4.4 Données : sondage et télémétrie

```mermaid
flowchart LR
  subgraph Sources
    POLL["Poller<br/>GET /api/1/vehicles<br/>vehicle_data (budgété)"]
    TEL["Récepteur mTLS :4443<br/>WebSocket + FlatBuffers + protobuf"]
  end
  CAR["Véhicule"] == "push (Location 3 s / 5 m, Soc, Gear…)" ==> TEL
  FLEET["Fleet API"] --> POLL
  POLL --> APPLY["ingest::apply_for_vin"]
  TEL --> APPLY
  APPLY --> TRK["state.rs<br/>Tracker : trajet / charge / garé<br/>délais de grâce"]
  TRK --> PST["persist.rs"]
  PST --> PG[("PostgreSQL<br/>drives, charges, positions,<br/>vehicle_state…")]
  TRK --> EVT["broadcast LiveEvent"]
  EVT --> WS["/api/v1/ws"]
  EVT --> MQ["MQTT"]
  EVT --> NT["ntfy / webhook"]
  PST -. "adresses (best effort)" .-> NOM["Nominatim"]
  BUD[("fleet_usage<br/>fleet_control")] <--> POLL
```

Enregistrement de la souscription : `telemetry_config.rs` construit la config (champs, `minimum_delta`, `resend_interval`), la signe (JWS `Tesla.SS256` avec `private-key.pem`, ou via `tesla-http-proxy`) et la poste ; elle est relue toutes les `TELEMETRY_CONFIG_CHECK_SECS` (3600) et renvoyée si Tesla l'a perdue. Champs demandés : `DetailedChargeState`, `ChargeState`, `Gear`, `Location`, `Odometer`, `Soc`, `RatedRange`, `IdealBatteryRange`, `VehicleSpeed`, `ChargeLimitSoc`, champs de planification de charge, `ChargePortLatch`, `ChargingCableType`, `FastChargerType`, `ChargePortDoorOpen`, `TimeToFullCharge`, `ACChargingPower`, `DCChargingPower`, `DCChargingEnergyIn`, `PackVoltage`, `PackCurrent`, `InsideTemp`, `OutsideTemp`, `Version`, etc. (`pace(...)` dans `telemetry.rs`).
Le récepteur borne : `TELEMETRY_HANDSHAKE_TIMEOUT_SECS` (10), `TELEMETRY_IDLE_TIMEOUT_SECS` (300), `TELEMETRY_MAX_CONNECTIONS` (128).
Les tuiles d'altitude (DEM) comblent l'altitude manquante ; elles sont lues localement et jamais téléchargées en service.

### 4.5 Tuiles de carte

Le navigateur ne contacte que `/tiles/p/…`. Le logger récupère OpenFreeMap, met en cache (mémoire 128 entrées, disque `map-tiles/` à côté de `TESLA_TOKEN_STORE_PATH`, 4000 fichiers max, TTL 7 j pour les tuiles, 6 h pour les styles, 10 min pour les absences, 2 Mio max par réponse), réécrit les JSON de style pour rester sur l'origine, et refuse tout chemin hors des deux styles livrés (pas de proxy ouvert). `TILE_UPSTREAM=off` désactive tout appel sortant. Les chemins de tuiles ne sont pas journalisés (une coordonnée de tuile est un lieu).

---

## 5. Docker

### 5.1 Images

| Image | Registre / nom | Construction | Base | Utilisateur | Contenu |
| --- | --- | --- | --- | --- | --- |
| tailsa-server | `ghcr.io/jcollonville/tailsa-server` et, pendant la transition, `ghcr.io/jcollonville/tesla-logger` (même digest) | `server/Dockerfile`, contexte = racine du dépôt, `cargo build --release --locked -p tailsa-server` | `rust:1.99.1-bookworm` (build) → `debian:bookworm-slim` | `logger`, uid **10001**, home `/data` | binaire `/usr/local/bin/tailsa-server` + lien `tesla-logger`, `ca-certificates`, `postgresql-client-17` (dépôt signé PGDG ; `curl` purgé) |
| tailsa-web | `ghcr.io/jcollonville/tailsa-web` | `web/Dockerfile` (build `dist/` au préalable) | `caddy:2.11.9-alpine@sha256:003a9780…6836f0` | **10001:10001** | serveur statique : Caddy, `/srv` (build Tailsa), `/etc/caddy/Caddyfile`, `/usr/local/bin/tailsa-entrypoint` ; `:8080` |
| frontal du dépôt | `caddy:2@sha256:4851e54a…a75b` | — | — | — | — |
| base de données / backup | `postgres:17@sha256:97fb5337…f1a9` | — | — | — | — |
| relais télémétrie | `alpine/socat@sha256:0e7fa202…6771` | — | — | — | — |

Détails de l'image logger : `ARG TESLA_LOGGER_REVISION` (passé par la CI = sha du commit, exposé par `GET /api/v1/info`) ; `EXPOSE 4000` ; `ENV TESLA_LISTEN_ADDR=0.0.0.0:4000` ; `WORKDIR /data` ; `ENTRYPOINT ["tailsa-server"]`, `CMD ["serve"]` ; `HEALTHCHECK` toutes les 30 s (timeout 5 s, départ 20 s, 3 essais) via `tailsa-server healthcheck --url http://127.0.0.1:4000/healthz`. Le lien `/usr/local/bin/tesla-logger` garde valides les healthchecks et `exec` des compose existants (vérifié en CI). `.dockerignore` exclut `target`, `.git`, `web`, `app`, `ha/node_modules`, `*.pem`, `*.key`, `.env`. Plateformes : `linux/amd64` et `linux/arm64`, signature cosign keyless, SBOM et provenance.
Aucune UI dans l'image : la CI exécute `! test -e /usr/share/tailsa/web`.
`tailsa-web` est publiée en `linux/amd64,linux/arm64`, `provenance: false` ; `HEALTHCHECK` toutes les 30 s sur `/version.json`. Les images tierces du compose sont **épinglées par digest d'index** (tag d'origine en commentaire au-dessus de chaque ligne, #123) ; non épinglées : les images de build `rust:1.99.1-bookworm` et `debian:bookworm-slim` de `server/Dockerfile` (suivies par Dependabot).

### 5.2 Services Compose (`deploy/docker-compose.yml`)

Ancre `x-hardening` appliquée à tous les services sauf `telemetry-port`, qui les reprend en ligne : `security_opt: [no-new-privileges:true]`, `restart: unless-stopped`.

| Service | Image | Ports hôte | `depends_on` | Durcissement | tmpfs | Volumes | Santé |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `caddy` | `caddy:2@sha256:…` | `80`, `443`, `443/udp` | `tesla-logger`, `tailsa` (démarrage) | `cap_drop: ALL` + `NET_BIND_SERVICE` | — | `./Caddyfile:ro`, `caddy-data:/data`, `caddy-config:/config` | — |
| `tailsa` | `${TAILSA_WEB_IMAGE:?…}` = `ghcr.io/jcollonville/tailsa-web@sha256:<digest>`, **obligatoire, sans défaut** | aucun | — | `user: "10001:10001"`, `read_only`, `cap_drop: ALL` | `/tmp` 16 Mo | — | `wget` sur `http://127.0.0.1:8080/version.json`, 30 s / 3 s / 3 essais / départ 5 s |
| `tesla-logger` | `ghcr.io/jcollonville/tailsa-server:${TAILSA_SERVER_VERSION:-${TESLA_LOGGER_VERSION:?…}}`, **obligatoire, sans défaut** (l'ancien nom de variable reste lu) | aucun | `postgres` (`service_healthy`) | `read_only`, `cap_drop: ALL` | `/tmp` 64 Mo | `logger-data:/data` | `tailsa-server healthcheck`, 30 s / 5 s / 3 essais / départ 30 s |
| `postgres` | `postgres:17@sha256:…` | aucun | — | hardening seul | — | `postgres:/var/lib/postgresql/data` | `pg_isready -U tesla_logger -d tesla_logger`, 10 s / 5 s / 10 essais |
| `backup` | `postgres:17@sha256:…` | aucun | `postgres` (`service_healthy`) | hardening seul | — | `./backups:/backups`, `logger-data:/data:ro` | — |
| `telemetry-port` (profil `telemetry`) | `alpine/socat@sha256:…` | `4443` | — | `no-new-privileges`, `cap_drop: ALL` | — | — | — |

Variables d'environnement par service (noms seulement) :

- `caddy`, `tailsa` : `TESLA_DOMAIN` (obligatoire, `${TESLA_DOMAIN:?…}`).
- `tesla-logger` : `env_file: .env` + `DATABASE_URL` (construit depuis `POSTGRES_PASSWORD`), `TESLA_LISTEN_ADDR`, `TESLA_TOKEN_STORE_PATH=/data/tokens.json`, `TESLA_PRIVATE_KEY_PATH=/data/private-key.pem`, `TESLA_DEM_DIR=/data/dem`, `TRUSTED_PROXIES=private`.
- `postgres` : `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`.
- `backup` : `PGHOST`, `PGUSER`, `PGDATABASE`, `PGPASSWORD`, `BACKUP_KEEP_DAYS`, `BACKUP_INTERVAL_SECS`.

Réseau : un seul réseau Compose par défaut (aucune clé `networks:`), résolution par nom de service. **Seul `caddy` est publié** (plus `telemetry-port` si le profil est actif). Postgres (5432), le logger (4000) et `tailsa` (8080) ne sont joignables que sur ce réseau. `telemetry-port` relaie `TCP-LISTEN:4443,fork,reuseaddr,max-children=128` vers `tesla-logger:4443` (garder `max-children` ≥ `TELEMETRY_MAX_CONNECTIONS`) : la télémétrie est du mTLS, jamais derrière Caddy.

Volumes nommés : `caddy-data`, `caddy-config`, `logger-data`, `postgres`. `logger-data` (`/data`) contient `private-key.pem`, `secret.key`, `tokens.json` (import legacy), `dem/`, `car-renders/`, `map-tiles/`. Bind mounts : `./backups` (mode 0700), `./Caddyfile`.

Graphe de déploiement :

```mermaid
flowchart TB
  NET(("Internet")) -- "80 · 443 · 443/udp" --> caddy
  CAR(("Véhicule")) -- "4443 (mTLS)" --> tp

  subgraph Compose["réseau Compose par défaut"]
    caddy["caddy<br/>caddy:2@sha256"]
    tailsa["tailsa<br/>TAILSA_WEB_IMAGE (tailsa-web@sha256)<br/>read_only · uid 10001 · :8080"]
    logger["tesla-logger (tailsa-server)<br/>read_only · uid 10001 · :4000 / :4443"]
    pg["postgres<br/>postgres:17@sha256 · :5432"]
    bk["backup<br/>postgres:17@sha256"]
    tp["telemetry-port<br/>alpine/socat@sha256<br/>(profil telemetry)"]
  end

  caddy -- "/api, /auth, /tiles, … /v/N/*.csv|car.png" --> logger
  caddy -- "reste" --> tailsa
  tp --> logger
  logger -- "DATABASE_URL" --> pg
  bk -- "pg_dump" --> pg

  caddy --- v1[("caddy-data<br/>caddy-config")]
  logger --- v2[("logger-data /data")]
  bk -. "ro" .- v2
  pg --- v3[("postgres")]
  bk --- v4[("./backups 0700")]
```

Ordre de démarrage effectif : `postgres` (healthy) → `tesla-logger` et `backup` ; `caddy` attend seulement le démarrage de `tesla-logger` et `tailsa` (aucune condition `service_healthy` côté `caddy`, bien que les deux aient un healthcheck).

### 5.3 Installation (`deploy/install.sh`)

```sh
mkdir tailsa && cd tailsa
curl -fsSLO https://raw.githubusercontent.com/jcollonville/tailsa/main/deploy/install.sh
sh install.sh
```

Le script : vérifie `docker` et `docker compose` ; télécharge depuis `main` les fichiers manquants `docker-compose.yml` et `Caddyfile` (source surchargeable par `TAILSA_RAW`, ancien nom `TESLA_LOGGER_RAW` ; répertoire `TAILSA_INSTALL_DIR`, ancien `TESLA_LOGGER_DIR`) ; si `.env` n'existe pas, demande domaine et fuseau, écrit `.env` en `umask 077` (`TESLA_DOMAIN`, `TESLA_PUBLIC_BASE_URL`, `TESLA_TIMEZONE`, `POSTGRES_PASSWORD` aléatoire, `TAILSA_SERVER_VERSION=` et `TAILSA_WEB_IMAGE=` **vides**, `BACKUP_KEEP_DAYS=14`) ; crée `backups/` (0700) ; **aucun build** ; s'arrête si la version du serveur (`TAILSA_SERVER_VERSION` ou l'ancien `TESLA_LOGGER_VERSION`) manque, ou si `TAILSA_WEB_IMAGE` manque ou n'est pas un digest `ghcr.io/jcollonville/tailsa-web@sha256:<64 hex>` (un `.env` existant n'est jamais modifié) ; `docker compose pull && docker compose up -d` ; extrait `setup_code=` des journaux et l'affiche. Relançable.

Mise à jour : `docker compose pull && docker compose up -d`. Une release **front seul** : changer `TAILSA_WEB_IMAGE`, puis `docker compose pull tailsa && docker compose up -d tailsa` ([7.2](#72-étapes-en-ligne-de-commande)).

### 5.4 Autres compositions

- `server/docker-compose.yml` : stack minimale de développement/auto-hébergement (Postgres + logger, `4000:4000` publié, `private-key.pem` monté en lecture seule sur `/keys`, 4443 en commentaire). Construit l'image depuis le dépôt (`context: ..`), nom local `tailsa-server:local` (service `tesla-logger`) ; Postgres épinglé par digest.
- `dev/up.sh` : Postgres 17 (conteneur `tesla-logger-dev-db`, port hôte **55432**, données dans `.dev/pgdata`), `tailsa-server` en `127.0.0.1:4000` (`RUST_LOG` par défaut `info,tailsa_server=debug`), Vite (`web/`) sur `localhost:5173` (proxy HTTP de `/api`, `/tiles`, `/healthz` ; pas de WebSocket → Tailsa bascule en polling). `dev/seed.sh` charge des données synthétiques (VIN préfixés `DEVSEED`). `dev/check.sh` rejoue la CI.

---

## 6. PostgreSQL

Postgres 17, rôle `tesla_logger` (Compose) ; rôle `tesla` (CI, `CREATEDB`) ; les tests créent et détruisent des bases jetables (`DATABASE_URL` obligatoire en CI, `dev/check.sh` échoue sans). Client : `sqlx` 0.8 (`postgres`, `runtime-tokio`, `tls-rustls`, `migrate`, `macros`, `derive`, `chrono`, `json`), requêtes résolues à l'exécution (**pas** de mode offline, pas de `.sqlx/`). Pools : 2 connexions pendant `configure`, 10 en service.

### 6.1 Mécanisme de migration

- Fichiers `server/migrations/NNNN_nom.sql` (23, de `0001_init` à `0023_tpms_detail`), embarqués par `sqlx::migrate!("./migrations")`.
- Appliqués **au démarrage** de `tailsa-server` (dans `configure` puis `build`), avant toute écoute ; pas de commande séparée (`import-teslamate` migre aussi la base cible). Un échec empêche le démarrage ; l'orchestrateur relance.
- Suivi dans `_sqlx_migrations`. Une image plus ancienne refuse de démarrer si cette table contient une version qu'elle ne connaît pas.
- Règles du dépôt : numéro suivant libre (vérifier les collisions), en-tête = objet + impact + **rollback exécutable en transaction qui inclut `DELETE FROM _sqlx_migrations WHERE version = N;`** (modèle `0021`), relecture DBA **avant** le merge, migrations additives de préférence (exemple `0023` : 14 colonnes nullables sans défaut dans `vehicle_state`, `SET LOCAL lock_timeout` de 5 s).

### 6.2 Schéma par groupes de tables

| Groupe | Tables | Contenu |
| --- | --- | --- |
| Véhicules et état | `vehicles`, `vehicle_state`, `tesla_accounts` | une ligne `vehicle_state` par voiture (état courant, colonnes Fleet : portes, fenêtres, pneus `tpms_*`, planification de charge…) ; comptes Tesla (`kind`, `tokens` chiffrés, `status`, `last_error`) |
| Archive | `drives`, `charges`, `charge_samples`, `positions`, `addresses`, `geofences` | trajets et charges (index unique « un seul trajet ouvert » et « une seule charge ouverte » par véhicule, suppression logique `deleted_at`, `CHECK` sur les saisies) ; `positions` **partitionnée par mois** (`PARTITION BY RANGE (recorded_at)`, partitions `positions_YYYY_MM` de 2012-01 à 2035-12 + `positions_default`) ; `positions.source` est un texte libre (valeurs rencontrées : `poll`, `stream` hérité, `telemetry`, `teslamate` pour l'import) |
| Budget Fleet | `fleet_usage`, `fleet_control` | appels `vehicle_data` facturables par jour UTC ; pauses, sonde de déblocage |
| Identité | `users`, `vehicle_access`, `sessions`, `recovery_codes`, `login_throttle`, `audit_log`, `api_tokens`, `device_tokens`, `passkeys`, `passkey_challenges` | secrets hachés (sessions, jetons, codes de secours : SHA-256 ; mots de passe : Argon2id) |
| Configuration | `settings`, `vehicle_settings`, `installation` | surcharges non secrètes rechargées à chaud ; réponses du wizard (secrets scellés AES-256-GCM, `value` vide) |
| Import | `import_cursors`, `import_links` | reprise idempotente de l'import TeslaMate |

Unités stockées : km, km/h, °C, kWh, kW, m, bar. Les horodatages sont `TIMESTAMPTZ` (UTC) ; les statistiques par semaine/mois/année utilisent `TESLA_TIMEZONE`.
Pas de création de partition à l'exécution : au-delà de 2035-12, les lignes tombent dans `positions_default`.

---

## 7. Chaîne de release

Un dépôt, deux images publiées et déployées **séparément**, chacune par un workflow filtré par chemins. Conception et règles de compatibilité : [§15](#15-déploiement-découplé-du-front). **La production tourne encore sur l'ancien sidecar** construit sur l'hôte jusqu'à la bascule unique ([8](#8-production)).

### 7.1 Vue séquentielle

```mermaid
sequenceDiagram
  autonumber
  actor Dev as Développeur
  participant TR as tailsa (main)
  participant CI as GitHub Actions
  participant GH as ghcr.io
  participant OPS as Déploiement (sysadmin)

  Dev->>TR: PR (web/, server/ ou les deux)
  TR->>CI: ci : jobs choisis par chemins, contrat lu dans server/openapi.json du même commit, agrégat ci-ok
  Dev->>TR: merge (merge commit)

  rect rgb(240, 248, 255)
  Note over TR,OPS: web/ modifié
  CI->>GH: web-image.yml : tailsa-web main, <sha complet>
  Dev->>OPS: go explicite + digest d'index
  OPS->>OPS: TAILSA_WEB_IMAGE=<digest> (.env, par son propriétaire)
  OPS->>OPS: docker compose pull tailsa && up -d --no-deps tailsa
  end

  rect rgb(248, 255, 240)
  Note over TR,OPS: server/ ou crates/ modifiés
  CI->>GH: image.yml : tailsa-server et tesla-logger main, sha-<sha complet> (+ SBOM, cosign)
  Dev->>OPS: go explicite : TAILSA_SERVER_VERSION=sha-<sha>
  OPS->>OPS: sauvegardes, docker compose pull tesla-logger && up -d --no-deps tesla-logger
  end
```

Un changement de `web/` seul ne publie **aucune** image serveur et ne déclenche **aucun** build sur l'hôte. Une PR peut modifier le serveur et le front ensemble : la CI les vérifie sur le même contrat, mais le déploiement reste ordonné, serveur (rétrocompatible) d'abord, puis front ([15.5](#155-ordre-de-release)).

### 7.2 Étapes en ligne de commande

**Front seul** (`$P` = répertoire du compose sur l'hôte, `$DOM` = `TESLA_DOMAIN`) :

```sh
# 1. ci et web image verts sur le commit visé ; digest d'INDEX (pas celui d'une plateforme)
SHA=<sha long>
NEW=ghcr.io/jcollonville/tailsa-web@$(docker buildx imagetools inspect ghcr.io/jcollonville/tailsa-web:$SHA --format '{{json .Manifest}}' | jq -r .digest)

# 2. candidat : lecture seule, sans capacité, puis contrôle des en-têtes et des routes
docker pull "$NEW"
docker run -d --rm --name tailsa-try -p 127.0.0.1:18080:8080 -e TESLA_DOMAIN="$DOM" \
  --read-only --cap-drop ALL --tmpfs /tmp "$NEW"
sh web/docker/check-sidecar.sh http://127.0.0.1:18080 "$DOM"; docker stop tailsa-try

# 3. déployer (go explicite de Jean) : noter l'ancien digest, changer TAILSA_WEB_IMAGE dans le .env de l'hôte
OLD=$(docker compose -f $P/docker-compose.yml config --format json | jq -r .services.tailsa.image)   # à conserver
$EDITOR $P/.env                                  # TAILSA_WEB_IMAGE=$NEW (par son propriétaire)
docker compose -f $P/docker-compose.yml pull tailsa
docker compose -f $P/docker-compose.yml up -d --no-deps tailsa   # ni logger, ni postgres
curl -s http://127.0.0.1:8096/version.json       # révision attendue
```

Retour arrière front : remettre `OLD` dans `TAILSA_WEB_IMAGE`, puis les deux mêmes commandes (`pull tailsa`, `up -d --no-deps tailsa`).

**Serveur seul** : image `ghcr.io/jcollonville/tailsa-server:sha-<sha complet>` du commit fusionné (le même digest existe sous `tesla-logger`, utilisé par le compose de prod actuel), `TAILSA_SERVER_VERSION=sha-<sha complet>` dans le `.env` (ou `TESLA_LOGGER_VERSION`, toujours lu), `docker compose pull tesla-logger && docker compose up -d --no-deps tesla-logger`. Les versions publiées avant le renommage n'existent que sous `tesla-logger`.

**Plus de `web.lock`** (supprimé par #124) : la référence « testé ensemble » est le commit lui-même, qui contient le front, le serveur et le contrat.

### 7.3 Tags publiés

| Image | Tag | Quand |
| --- | --- | --- |
| `tailsa-server` et `tesla-logger` (mêmes digests) | `main` | push sur `main` touchant le serveur |
| | `sha-<sha complet>` | chaque publication |
| | `latest`, `X.Y.Z`, `X.Y`, `X` | tags `v*` seulement |
| `tailsa-web` | `main`, `<sha complet>` (sans préfixe), `X.Y.Z` | push `main` touchant `web/` / tags `v*` |
| release GitHub | `docker-compose.yml`, `Caddyfile`, `install.sh` | tags `v*` |
| `ha/` (`@jcollonville/tailsa-ha`) | tarball + `SHA256SUMS` | tags `ha-v*` (avant : `ui-v*`, `tesla-logger-ui`) |
| APK/AAB | artefact `tailsa-<version>` | tag `android-vX.Y.Z` ou `workflow_dispatch` |

`image.yml` (serveur) et `web-image.yml` (front) ne se déclenchent que sur push `main` filtré par chemins, et sur tags `v*` (sans filtre : un tag publie les deux). `android.yml` suit `app/android/**`, `ha-release.yml` les tags `ha-v*`. Rien n'est déployé automatiquement.

### 7.4 Intégration continue

`ci.yml` (PR et push `main`). Le job `changes` (`dorny/paths-filter`) choisit les jobs ; un job non concerné est sauté. **`ci-ok`** (`if: always()`) agrège : vert si `changes` a réussi et que chaque job est vert ou sauté. C'est le seul contrôle à rendre obligatoire.

| Filtre | Chemins |
| --- | --- |
| `server` | `server/**`, `crates/**`, `examples/**`, `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, `deny.toml`, `.cargo/**`, `deploy/**`, `.dockerignore`, `app/android/twa-manifest.json` (test de `twa.rs`), `ci.yml` |
| `web` | `web/**`, `app/android/**`, `server/openapi.json`, `ci.yml`, `android.yml` |
| `ha` | `ha/**`, `ci.yml` |

| Job | Filtre | Contenu |
| --- | --- | --- |
| `test` | server | Postgres 17 en service ; `cargo fmt --all --check` ; `cargo clippy --workspace --all-targets --locked -- -D warnings` ; `cargo test --workspace --all-targets --locked` ; `cargo doc` avec `RUSTDOCFLAGS=-D warnings` (toolchain 1.99.1) |
| `msrv` | server | `cargo +1.88.0 check --workspace --all-targets --locked` |
| `supply-chain` | server | `cargo deny check` et `cargo audit` |
| `docker` | server | build de l'image `tailsa-server` (`push: false`) ; « pas d'UI embarquée » ; l'ancien nom `tesla-logger` s'exécute encore ; le compose refuse un `TAILSA_WEB_IMAGE` ou une version serveur absents, lit `TESLA_LOGGER_VERSION` en repli et donne la priorité à `TAILSA_SERVER_VERSION`, n'a aucun `build:`, garde `tailsa` en lecture seule, uid 10001, et exige un digest sur toute image sauf celle du serveur |
| `ha` | ha | Node 22 : `npm ci`, `npm test`, `npm run build`, `git diff --exit-code -- ha/dist` |
| `web` | web | Node 24 : `npm ci`, `npm run api:check` (régénère `schema.d.ts` depuis `../server/openapi.json`, vérifie majeur et mineur contre `src/api/version.ts`, exige zéro diff), `lint` (ESLint 10 + plugins lit/lit-a11y), `typecheck`, `npm test` (vitest), `npm run build` (+ `check-dist.ts`), `npm audit --omit=dev --audit-level=high` |
| `web-image` | web | construit `tailsa-web`, vérifie uid 10001, le refus de démarrer sans `TESLA_DOMAIN` valide, les en-têtes et routes (`web/docker/check-sidecar.sh`, lecture seule, `--cap-drop ALL`), le healthcheck |

Le contrat est vérifié **dans le même commit** : une PR qui casse ce que le front utilise est rouge avant le merge. Il n'y a plus de contrôle quotidien contre une autre branche.

Local : `dev/check.sh` enchaîne les mêmes contrôles (options `--skip-docker`, `--skip-msrv`, `--skip-ha`, `--skip-web`) ; hook `dev/hooks/pre-push` optionnel.

### 7.5 Retour arrière

Conventions observées lors des déploiements du 2026-12-08 (exécutées par sysadmin ; non codées dans le dépôt) : avant chaque déploiement, (a) `pg_dump` nommé `tesla_logger-pre-<sha>-<date>-<heure>.dump`, (b) copie du compose `.bak-<date>-<heure>`, (c) tag local `rollback-<sha précédent>` sur l'image en service.

Retour arrière = remettre l'ancien tag ou digest du serveur (`TAILSA_SERVER_VERSION`, ou `TESLA_LOGGER_VERSION` sur la prod actuelle) et/ou l'ancien digest du front (`TAILSA_WEB_IMAGE`), puis `docker compose up -d --no-deps <service>`. Un retour arrière du front seul ne touche ni le logger ni la base. Points de contrôle :

- **migrations** : une migration additive déjà appliquée est inoffensive pour l'ancienne image seulement si `_sqlx_migrations` est nettoyée — exécuter le rollback SQL de l'en-tête de la migration (il se termine par `DELETE FROM _sqlx_migrations WHERE version = N;`), sinon l'ancienne image refuse de démarrer ;
- **données** : restauration par `pg_restore` (voir [2.8](#28-sauvegardes)) ; chaque rollback ou réparation de données exige l'accord explicite de Jean.

---

## 8. Production

> Cette section rapporte l'état déployé d'après sysadmin : dernier compte rendu, 2026-12-08 20:13 (heure de Paris) : logger `45f0c7f`, Tailsa `dd89073` (minimap). Rien de tout cela n'est versionné dans le dépôt ni vérifiable depuis les dépôts.
>
> **Bascule non faite.** La production utilise encore l'**ancien sidecar** `tesla-logger-tailsa:local` (Caddy + `/dist` copié de l'ancienne image `tailsa-web`, construit sur l'hôte depuis l'ancien `web.lock`, port 80 du conteneur). Le déploiement découplé ([§15](#15-déploiement-découplé-du-front)) est mergé dans le dépôt (`f73b1ba`, #120) mais pas appliqué sur le serveur. **Avant cette bascule, un redéploiement depuis `main` ne marcherait plus** : le dépôt n'a plus de quoi construire l'ancien sidecar, et le compose exige `TAILSA_WEB_IMAGE` et une version serveur. Le compose de prod tire `ghcr.io/jcollonville/tesla-logger` : il reçoit toujours les nouvelles versions grâce à la double publication.

La production **n'utilise pas** `deploy/docker-compose.yml` ni Caddy tel quel :

| Aspect | Dépôt (`deploy/`) | Production |
| --- | --- | --- |
| Composition | `deploy/docker-compose.yml` | compose propre à la prod |
| Frontal | Caddy 2 (TLS ACME, ports 80/443) | **nginx** en frontal à la place de Caddy |
| Routage | `deploy/Caddyfile` | nginx **réplique les mêmes routes** (`/api/*`, `/auth/*`, `/tiles/*`, `/.well-known/*`, `/healthz`, `/system/backup`, `/v/N/` CSV et PNG → logger ; reste → sidecar) |
| Front (`tailsa`) | service `tailsa` = image `tailsa-web` publiée, `${TAILSA_WEB_IMAGE}` (digest), `:8080`, uid 10001 | **ancien sidecar** `tesla-logger-tailsa:local`, construit sur l'hôte, port 80 du conteneur, lié à `127.0.0.1:8096` (jusqu'à la bascule) |
| En-têtes de sécurité | image `tailsa-web` (SPA) + logger (API) | posés **une seule fois**, par le conteneur front/l'application ; l'ancien snippet nginx `security-headers` est retiré (sinon doublons et CSP contradictoires) |
| `/v/N/drives.csv` sans session | 401 (code actuel) | **401** ; l'ancienne version répondait 303 |
| Exposition | seul le frontal est publié | services internes joignables **uniquement par OpenVPN** ; Postgres non exposé |

Conséquences d'exploitation :

- nginx doit proxifier la part « reste » vers `127.0.0.1:8096` et la part « API » vers le logger, avec les mêmes expressions que le Caddyfile (`^/v/[0-9]+/(drives|charges)\.csv$`, `^/v/[0-9]+/car\.png$`).
- Le conteneur front a besoin de `TESLA_DOMAIN` dans son environnement (CSP `connect-src … wss://<domaine>`) ; avec une valeur erronée, le live WebSocket est bloqué par la CSP.
- Pour que `X-Forwarded-For`/`-Proto` soient crus, le pair TCP du logger (nginx, ou la passerelle du réseau Docker) doit être couvert par `TRUSTED_PROXIES`.
- Déployer (dépôt) = un artefact par composant : serveur (`TAILSA_SERVER_VERSION=sha-<sha complet>`, ou `TESLA_LOGGER_VERSION`) et/ou front (`TAILSA_WEB_IMAGE=<digest>`) ([7](#7-chaîne-de-release)). En production, tant que la bascule n'est pas faite, une release front passe encore par la reconstruction de l'ancien sidecar.

Non déterminé depuis les dépôts : activation de Fleet Telemetry en prod (`TELEMETRY_ENABLED`), présence d'un `tesla-http-proxy`, valeurs de `TRUSTED_PROXIES`, port côté hôte du logger, publication éventuelle de `4443`.

---

## 9. Dépendances

### 9.1 Rust (workspace, édition 2024)

Toolchain de la CI et de `rust-toolchain.toml` : **1.99.1** (`rustfmt`, `clippy`). **MSRV 1.88** (`rust-version`, job `msrv`). `Cargo.lock` commité, `--locked` partout. Versions résolues dans `Cargo.lock` à `98f7542`.

| Rôle | Crates (version minimale du manifeste → résolue) |
| --- | --- |
| Serveur HTTP / WebSocket | `axum` 0.8 → 0.8.9 (`http1`, `json`, `query`, `form`, `ws`, `tokio`, `macros`), `tokio` 1.44 → 1.54.1, `tokio-tungstenite` 0.26 → 0.26.2 |
| Clients HTTP / TLS | `reqwest` 0.12 → 0.12.28 (`rustls-tls`, `http2`, `json` ; redirections désactivées dans les crates Tesla), `rustls` 0.23 → 0.23.46 (`ring`, TLS 1.2+), `tokio-rustls` 0.26 → 0.26.6 |
| Base de données | `sqlx` 0.8 → 0.8.6 (Postgres seul, `tls-rustls`, `migrate`, `chrono`, `json`) |
| Cryptographie / secrets | `aes-gcm` 0.10, `argon2` 0.5, `p256` 0.14 (`ecdh`, `pem`, `arithmetic`), `sha2` 0.10, `sha1` 0.10, `hmac` 0.12, `subtle` 2.6, `getrandom` 0.2, `base64` 0.22, `secrecy` 0.10, `zeroize` 1, `webauthn-rs` 0.5 |
| Protocoles Tesla | `prost` / `prost-types` 0.13 (+ `prost-build`, `protoc-bin-vendored` : aucun `protoc` système), `x509-parser` 0.16, `url` 2, `httpdate` 1 |
| Contrat d'API | `utoipa` 6 (OpenAPI généré), `serde` 1, `serde_json` 1 |
| Temps, géo, fichiers | `chrono` 0.4, `chrono-tz` 0.10, `flate2` 1 (tuiles DEM), `png` 0.18, `qrcode` 0.14 |
| Sorties | `rumqttc` 0.25 (MQTT) |
| CLI / observabilité / erreurs | `clap` 4, `tracing` 0.1, `tracing-subscriber` 0.3 (`env-filter`), `thiserror` 2, `hex` 0.4, `uuid` 1 |
| Tests | `wiremock` 0.6, `rcgen` 0.13, `tower` 0.5, `http-body-util` 0.1, `futures-util` 0.3 |

Lints du workspace : `unsafe_code = forbid`, `missing_docs = warn`, `clippy::pedantic = warn` (avec une liste d'exceptions explicites), `-D warnings` en CI.

Chaîne d'approvisionnement :

- `cargo deny check` (`deny.toml`) : advisories v2 (`yanked = warn`), licences autorisées (Apache-2.0 (+LLVM), BSD-3-Clause, CDLA-Permissive-2.0, ISC, MIT, MPL-2.0, Unicode-3.0, Zlib ; exception AGPL pour `tailsa-server`), `multiple-versions = warn`, `unknown-registry = deny`, `unknown-git = deny`, seul registre : crates.io.
- `cargo audit` (`.cargo/audit.toml`) : scanne tout `Cargo.lock`, y compris `sqlx-mysql`/`sqlx-sqlite`/`rsa`/`libsqlite3-sys` que Cargo verrouille sans les compiler ; quatre advisories ignorés et motivés (`RUSTSEC-2023-0071`, `RUSTSEC-2026-0459`, `RUSTSEC-2026-0543`, `RUSTSEC-2026-0555`), mêmes entrées dans `deny.toml`.
- Dependabot hebdomadaire (`.github/dependabot.yml`) : cargo (mineurs/patchs groupés), npm `/ha` et `/web`, gradle `/app/android`, docker `/server`, github-actions. Dans le dépôt, les actions GitHub sont épinglées par SHA de commit (`tailsa-app` : `ci.yml` et `publish.yml` par tag majeur, `android.yml` par SHA ; pas de Dependabot dans `tailsa-app`).
- Images signées cosign (keyless) avec SBOM et provenance ; vérification :

```sh
cosign verify ghcr.io/jcollonville/tailsa-server:<tag> \
  --certificate-identity-regexp '^https://github.com/jcollonville/(tailsa|tesla-rs)/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

### 9.2 JavaScript / TypeScript

| Dépôt | Exécution | Outillage |
| --- | --- | --- |
| `web/` (Node ≥ 22 requis, CI en Node 24) | `lit` ^3.3.3, `maplibre-gl` 6.20.0 (exact), `openapi-fetch` ^0.17, `@fontsource-variable/geist` ^5.3 | `vite` ^8.4, `typescript` ~5.9, `vitest` ^5.1, `happy-dom` ^21, `eslint` ^10 + `typescript-eslint`, `eslint-plugin-lit`, `eslint-plugin-lit-a11y`, `openapi-typescript` ^7.13 ; e2e : `playwright`, `@axe-core/playwright` |
| `ha/` (Node ≥ 20, CI en 22) | aucune dépendance d'exécution | `vite` ^6.4, `jsdom` ^26 |

Pas de dépendance JavaScript dans l'image du logger ni dans `tailsa-web` (fichiers statiques + Caddy).

### 9.3 Conteneurs et outils de build

`rust:1.99.1-bookworm`, `debian:bookworm-slim`, `postgresql-client-17` (apt PGDG), `caddy:2` et `postgres:17` et `alpine/socat` (épinglés par digest dans le compose), `caddy:2.11.9-alpine` (base de `tailsa-web`, épinglée) ; Android : JDK 17 (Temurin), Gradle 8.11.1, Android Gradle Plugin 8.9.1, `androidbrowserhelper` 2.8.0.

---

## 10. Modèle de sécurité

| Domaine | Mécanisme |
| --- | --- |
| Surface réseau | frontal TLS seul exposé ; Postgres, logger, conteneur `tailsa` sur réseau privé ; services internes via OpenVPN en prod |
| Secrets Tesla | tokens et client secret chiffrés au repos (AES-256-GCM) ; clé = `TESLA_TOKEN_ENCRYPTION_KEY` ou `secret.key` généré (0600) dans le volume ; types `SecretString`, `Debug` redacté, redirections HTTP désactivées côté Tesla, HTTPS obligatoire sauf loopback |
| Clé virtuelle | P-256, `private-key.pem` généré au premier démarrage (0600) ; scalaire et clé de session zéroïsés au drop ; MAC en temps constant |
| Authentification | local par défaut (`AUTH_MODE`: `local`, `oidc`, `proxy` accepté par la config) ; Argon2id, TOTP requis par défaut, codes de secours, passkeys, throttling ([4.2](#42-sessions-jetons-et-protections-navigateur)) |
| Sessions | `__Host-` + `Secure` + `HttpOnly` + `SameSite=Strict`, hachées en base, CSRF double soumission, contrôle `Sec-Fetch-Site`/`Origin` sur les écritures, `Origin` obligatoire sur le WebSocket |
| OAuth | `state` lié au hachage de la session, TTL 10 min, 32 entrées, saut same-origin pour le cookie Strict, 303 final ; les pages OAuth sont `no-store` + `no-referrer` |
| Rôles | `admin` / `user` ; accès véhicule `owner` / `viewer` ; jetons API en lecture seule ; commandes véhicule réservées à une session propriétaire ou admin ; les 5 actions sensibles redemandent le mot de passe (`current_password`) : jeton API `admin`, reset du mot de passe ou du 2FA d'autrui, suppression de compte, remplacement de son propre 2FA, sauvegarde. Le mode sudo est supprimé |
| Last admin | modifications d'admin sous verrou des lignes admin ; rétrogradation ou reset ⇒ jetons API révoqués dans la même transaction |
| Setup | code à 80 bits, comparaison en temps constant, délai de 2 s, blocage après 20 erreurs, route absente après installation |
| Navigateur | CSP stricte sans inline ([3.3](#33-en-têtes-de-sécurité)), HSTS, XFO, nosniff, Permissions-Policy ; tuiles et rendus servis en même origine (le navigateur ne contacte aucun tiers) |
| Mandataires | `X-Forwarded-*` crus seulement de `TRUSTED_PROXIES` |
| Conteneurs | `no-new-privileges`, `cap_drop: ALL`, racine en lecture seule (logger, `tailsa`), utilisateur 10001 (logger et `tailsa`) ; images tierces épinglées par digest |
| Journaux | redaction avant stockage ; pas de journal d'accès Caddy ; tuiles non journalisées ; pas de `sqlx=trace` en production |
| Chaîne de build | actions épinglées par SHA (tous les workflows), images signées, SBOM/provenance, `cargo deny`/`audit`, `npm audit` (Tailsa), `unsafe` interdit |
| Android | garde-fou CI sur l'empreinte du certificat, keystore jamais dans le dépôt (`*.jks`, `*.keystore`, `*.p12`, `*.pfx` ignorés) |
| Signalement | `SECURITY.md` : rapport privé GitHub ; seule la dernière version est supportée |

---

## 11. Observabilité et journaux

- `tracing` + `tracing-subscriber` : couche `fmt` (sortie par défaut de `tracing-subscriber`, donc `docker compose logs tesla-logger`) filtrée par `RUST_LOG` (défaut `info,sqlx=warn,hyper=warn,h2=warn,rumqttc=warn,reqwest=warn`). La cible du crate est `tailsa_server` (ex-`tesla_logger`) : un `RUST_LOG=…tesla_logger=debug` hérité ne filtre plus rien. Le `setup_code` est aussi écrit sur stderr.
- Ligne de démarrage `fleet data source` avec `data_source=polling|telemetry` ; version du binaire au boot.
- Une ligne `request` par requête (méthode, chemin, statut), sauf `/healthz`, la clé publique et `/tiles/*`.
- Tampon mémoire de 400 lignes redactées (`logs.rs`), vide après redémarrage, exposé aux admins par `GET /api/v1/debug` avec l'état des sous-systèmes et les derniers appels Fleet (sans tokens ni VIN).
- `GET /api/v1/info` (`api_version`, `api_minor`, `server_version`, `server_revision` = sha du build), `GET /api/v1/system`, `GET /api/v1/fleet/usage` (consommation, coût estimé, plafonds, pause), santé de la télémétrie par véhicule (`telemetry_health.rs`, codes mots par Tailsa).
- `audit_log` pour les événements d'identité et d'administration (`device.reuse`, `vehicle.command`, …).
- Santé : `/healthz` + `HEALTHCHECK`/healthcheck Compose du logger, `pg_isready` pour Postgres ; Caddy n'a pas de sonde ; `tailsa` a un healthcheck (`/version.json`).
- Notifications ntfy/webhook : `tailsa-server notify-test`.

---

## 12. Configuration (noms des variables)

Le logger lit l'environnement puis un dotenv (`TESLA_LOGGER_ENV_FILE`, sinon `./.env`, fichier absent ignoré, variable du processus prioritaire). Réponses du wizard (`installation`) et surcharges runtime (`settings`, `vehicle_settings`) complètent, l'environnement l'emporte. Seul `DATABASE_URL` est obligatoire au démarrage. Valeurs, bornes et défauts : [`README.md`](../README.md#run-tailsa-server).

| Groupe | Variables |
| --- | --- |
| Base et processus | `DATABASE_URL`, `TESLA_LISTEN_ADDR`, `TESLA_LOGGER_ENV_FILE`, `RUST_LOG`, `TESLA_TIMEZONE`, `TRUSTED_PROXIES` |
| Application Tesla | `TESLA_CLIENT_ID`, `TESLA_CLIENT_SECRET`, `TESLA_FLEET_AUDIENCE`, `TESLA_DOMAIN`, `TESLA_PUBLIC_BASE_URL` |
| Clés et fichiers | `TESLA_PRIVATE_KEY_PATH`, `TESLA_TOKEN_STORE_PATH`, `TESLA_TOKEN_ENCRYPTION_KEY`, `TESLA_DEM_DIR`, `TESLA_DEM_BASE_URL` |
| Authentification | `TESLA_SETUP_CODE`, `TESLA_LOGGER_UI_PASSWORD`, `TOTP_REQUIRED`, `AUTH_MODE`, `AUTH_PROXY_ALLOWLIST` |
| Sondage Fleet | `POLL_DRIVE_FALLBACK_SECS`, `POLL_CHARGE_SECS`, `POLL_PARKED_SECS`, `POLL_ASLEEP_SECS`, `POLL_BACKOFF_SECS`, `POLL_PARKED_LIVE_LIMIT`, `POLL_GPS_FALLBACK_SECS`, `POLL_TELEMETRY_FALLBACK_SECS` |
| Budget Fleet | `FLEET_DATA_DAILY_CAP`, `FLEET_DATA_MONTHLY_CAP`, `FLEET_DATA_DYNAMIC_BUDGET`, `FLEET_DATA_MONTH_SEED`, `FLEET_DATA_MONTH_SEED_MONTH`, `FLEET_BLOCKED_PROBE_SECS` |
| Détection des trajets | `DRIVE_END_GRACE_SECS`, `DRIVE_PARK_GRACE_SECS`, `DRIVE_P_CONFIRM_SECS`, `DRIVE_STOP_IN_GEAR_SECS` |
| Télémétrie | `TELEMETRY_ENABLED`, `TELEMETRY_BIND`, `TELEMETRY_HOSTNAME`, `TELEMETRY_PORT`, `TELEMETRY_CERT_PATH`, `TELEMETRY_KEY_PATH`, `TELEMETRY_FRESH_SECS`, `TELEMETRY_CONFIG_CHECK_SECS`, `TELEMETRY_HANDSHAKE_TIMEOUT_SECS`, `TELEMETRY_IDLE_TIMEOUT_SECS`, `TELEMETRY_MAX_CONNECTIONS`, `TELEMETRY_PROXY_URL`, `TELEMETRY_PROXY_CA` |
| Services annexes | `NOMINATIM_ENABLED`, `NOMINATIM_URL`, `NOMINATIM_CONTACT`, `NOMINATIM_MIN_INTERVAL_MS`, `CAR_RENDERS_ENABLED`, `TILE_UPSTREAM`, `ENERGY_PRICE_PER_KWH` |
| Notifications | `NOTIFY_URL`, `NOTIFY_TARGET`, `NOTIFY_TOKEN`, `NOTIFY_EVENTS`, `NOTIFY_LOW_BATTERY_PCT`, `NOTIFY_UNLOCKED_AFTER_SECS`, `NOTIFY_LANGUAGE` |
| MQTT | `MQTT_ENABLED`, `MQTT_HOST`, `MQTT_PORT`, `MQTT_USERNAME`, `MQTT_PASSWORD`, `MQTT_TOPIC_PREFIX` |
| Import | `TESLAMATE_DATABASE_URL` (sous-commande `import-teslamate`) |
| Build | `TESLA_LOGGER_REVISION` (ARG Docker, sha du commit) |
| Compose seulement | `POSTGRES_PASSWORD`, `TAILSA_SERVER_VERSION` (**obligatoire**, `sha-<sha complet>` ou digest ; ancien nom `TESLA_LOGGER_VERSION` lu en repli), `TAILSA_WEB_IMAGE` (**obligatoire**, `ghcr.io/jcollonville/tailsa-web@sha256:<digest>`), `BACKUP_KEEP_DAYS`, `BACKUP_INTERVAL_SECS` |
| Conteneur `tailsa` | `TESLA_DOMAIN` (validé au démarrage) |
| Tailsa (build / dev) | `TAILSA_REVISION` (build, `version.json` et nom de cache du service worker), `TAILSA_DEV_SERVER` (cible du proxy Vite), `VITE_TAILSA_LIGHT_DOM` |
| `install.sh` | `TAILSA_RAW`, `TAILSA_INSTALL_DIR` (anciens noms `TESLA_LOGGER_RAW`, `TESLA_LOGGER_DIR` lus en repli) |
| `dev/up.sh` | voir [`dev/README.md`](../dev/README.md) |

Ignorées avec avertissement : `OWNER_STREAM_ENABLED`, `TESLA_OWNER_TOKEN_STORE_PATH` (stream Owner supprimé).

---

## 13. Ports

| Port | Où | Protocole | Exposition |
| --- | --- | --- | --- |
| 80, 443 (+ 443/udp) | frontal (Caddy du dépôt ; nginx en prod) | HTTP, HTTPS, HTTP/3 (Caddy) | publique ; 80 requis par ACME et par Tesla |
| 4000 | `tesla-logger` (`tailsa-server`) | HTTP/1.1 + WebSocket | réseau Compose seulement ; `4000:4000` publié par `server/docker-compose.yml` (dev) |
| 4443 | `tesla-logger` (récepteur) / `telemetry-port` | TCP, mTLS, WebSocket | publié par `telemetry-port` (profil `telemetry`), jamais derrière un proxy HTTP |
| 8080 | `tailsa` (image `tailsa-web`) | HTTP | réseau Compose ; prod après bascule : `127.0.0.1:8096:8080` (aujourd'hui l'ancien sidecar écoute sur 80 : `127.0.0.1:8096:80`) |
| 5432 | `postgres` | PostgreSQL | réseau Compose ; non publié |
| 55432 | Postgres de `dev/up.sh` | PostgreSQL | hôte de développement |
| 5173 | Vite (Tailsa en dev) | HTTP | poste de développement |
| 8734 | `examples/list-vehicles`, `lock-unlock` | HTTP loopback (callback OAuth) | `127.0.0.1` |
| 1883 | broker MQTT (`MQTT_PORT`) | MQTT clair | sortant depuis le logger |

---

## 14. Écarts, points ouverts et documentation périmée

Constats faits en lisant les dépôts. Corrigés depuis la première version de ce document : le défaut `latest` du logger (#123, version obligatoire), les tags flottants du compose (#123, épinglés par digest), les deux documents OpenAPI (#122, `openapi.yaml` supprimé), le sidecar root sans healthcheck (#30, image `tailsa-web` en uid 10001 avec healthcheck), la release GitHub incomplète (le compose ne dépend plus de fichiers de build du sidecar), les commentaires périmés de `web.lock` (fichier supprimé, #124), la description OpenAPI qui nommait « tesla-rs logger » (#132).

**Code et configuration**

1. **`/system/backup` fantôme.** Le logger n'a plus que `POST /api/v1/system/backup` ; l'ancien `GET /system/backup` est supprimé. Le chemin reste dans `deploy/Caddyfile` (liste `@api`) et, d'après le principe « mêmes routes », dans la réplique nginx. Sans effet fonctionnel (retombe sur le 404 du logger).
2. **Description OpenAPI de `POST /api/v1/setup`** : « the logger restarts », alors que le code reboucle dans le même processus (`app::configure`).
3. **Commentaire périmé dans `twa.rs`** : « Android opens `/app` » ; l'URL de démarrage du TWA est `/`.
4. **`positions` : partitions jusqu'en 2035-12**, pas de création à l'exécution.
5. **WebSocket `/api/v1/ws` absent de `openapi.json`** : il n'était décrit que dans le YAML supprimé.
6. **Aucun détecteur automatique de changement incompatible** côté serveur (type `oasdiff`) : la discipline de bump de version d'API repose sur la revue ([15.4](#154-règles-de-compatibilité)).
7. **Commentaire périmé dans `web-image.yml`** : « a server change publishes tesla-logger (image.yml) » ; l'image serveur s'appelle `tailsa-server` (et `tesla-logger` pendant la transition).
8. **Prérequis GHCR** : le paquet `tailsa-web` a été créé par `tailsa-app` ; tant que `jcollonville/tailsa` n'y a pas l'accès Actions en écriture, `web-image.yml` échoue sur `main` (`permission_denied: write_package`). Même vérification à faire pour `tailsa-server` et `tesla-logger`.

**Documentation à mettre à jour** :

- `README.md` racine : « Open `http://127.0.0.1:4000/` », mot de passe `TESLA_LOGGER_UI_PASSWORD`, page `/logs` (le logger ne sert plus d'UI) ; `README.md` de `server/` : « Vehicle commands are not part of this server » (faux : `commands.rs`), page de statut et `/logs`.
- `web/` (importé de `tailsa-app`) : `vite.config.ts` et `scripts/csp.ts` (CSP serveur avec `nonce`), `e2e/README.md` (`TAILSA_WEB_DIR`).
- `README.md` racine : titre de document `Tesla Logger` dans la procédure de vérification.

**Dépôt contre production** : voir [8](#8-production). Le dépôt est passé au déploiement découplé puis au monorepo ; la production tourne encore sur l'ancien sidecar et l'ancien nom d'image jusqu'à la bascule unique.

---

## 15. Déploiement découplé du front

**Statut : mergé, pas encore appliqué en production.** Historique (les liens `tesla-rs` redirigent vers `tailsa`) : [tesla-rs#120](https://github.com/jcollonville/tesla-rs/pull/120) (compose, `install.sh`, CI, `api_minor`, `web.lock`), [tailsa-app#30](https://github.com/jcollonville/tailsa-app/pull/30) (image serveur), [tailsa-app#31](https://github.com/jcollonville/tailsa-app/pull/31) (contrôle de contrat, bandeau) ; puis [tesla-rs#122](https://github.com/jcollonville/tesla-rs/pull/122) (`openapi.yaml` supprimé) et [tesla-rs#123](https://github.com/jcollonville/tesla-rs/pull/123) (tags épinglés, version obligatoire) ; enfin [#124](https://github.com/jcollonville/tailsa/pull/124) (monorepo : front importé dans `web/`, CI filtrée par chemins, `web.lock` supprimé) et [#132](https://github.com/jcollonville/tailsa/pull/132) (arborescence `server/ web/ app/ ha/`, noms Tailsa). Les sections [2.4](#24-image-tailsa-web-service-tailsa), [5](#5-docker) et [7](#7-chaîne-de-release) décrivent cet état. **La production tourne encore sur l'ancien sidecar** jusqu'à la bascule unique ([15.6](#156-ce-qui-change-pour-sysadmin)).

### 15.1 Couplage d'avant (dépôt avant #120 ; production jusqu'à la bascule)

(Historique : à l'époque, deux dépôts, `tesla-rs` et `tailsa-app`.)

Un changement front ne pouvait pas atteindre la production sans passer par tesla-rs :

1. `tailsa-web` est `FROM scratch` : il ne sert rien, il ne contient que `/dist`.
2. `deploy/Dockerfile.tailsa` copie ce `/dist` dans `caddy:2-alpine` + `tailsa.Caddyfile` : le serveur et les en-têtes de sécurité du front vivent **dans tesla-rs**.
3. `web.lock` (digest d'index) est lu par ce build, sur l'hôte et en CI → un nouveau front = un commit tesla-rs.
4. Ce commit sur `main` relance la CI complète de tesla-rs et **publie une nouvelle image `tesla-logger:sha-…`** (sans aucun changement de code logger).
5. Sur l'hôte : `docker build` du sidecar local (`tesla-logger-tailsa:local`), puis `compose up`.

Coût d'une release front : PR `web.lock` à la main (le secret `TESLA_RS_WEBLOCK_TOKEN` manque), CI Rust (fmt, clippy, tests, msrv, audit), build d'image logger multi-arch, build local du sidecar. Aucune garantie vérifiée en CI que le front et l'API s'accordent : seul le contrôle `api:check` de Tailsa compare sa copie `api/openapi.json` à elle-même.

### 15.2 Conception retenue (mergée)

```mermaid
flowchart LR
  subgraph TR["jcollonville/tailsa (un commit)"]
    OAS[("server/openapi.json<br/>info.version = majeur.mineur.0")]
    PR["PR"] --> CI["ci : jobs par chemins<br/>web : <b>contrat du même commit</b><br/>ci-ok"]
    OAS -.-> CI
    CI --> PUB["web-image.yml"]
    CI --> LIMG["image.yml<br/>tailsa-server:sha-…<br/>(+ tesla-logger)"]
  end
  PUB --> WEB["ghcr.io/…/tailsa-web@sha256:…<br/>serveur Caddy durci :8080, uid 10001<br/>CSP + en-têtes posés ici"]
  subgraph HOST["Hôte (compose)"]
    NGX["nginx"] -->|"/api, /auth, /tiles, …"| LOG["tesla-logger :4000<br/>(tailsa-server)"]
    NGX -->|"le reste"| SIDE["tailsa :8080<br/>image = TAILSA_WEB_IMAGE"]
  end
  LIMG -->|"TAILSA_SERVER_VERSION"| LOG
  WEB -->|"TAILSA_WEB_IMAGE (digest)"| SIDE
  SIDE -. "GET /api/v1/info : majeur, mineur" .-> LOG
```

- `tailsa-web` est un **serveur statique complet** (Caddy, base épinglée par digest, `USER 10001`, `:8080`, `HEALTHCHECK`, `admin off`, pas d'`auto_https`, pas d'en-tête `Server`) qui porte son `Caddyfile` (CSP, HSTS, `nosniff`, cache immuable sur `/assets/*`, repli SPA) et son script `docker/check-sidecar.sh`. Variable requise : `TESLA_DOMAIN`, validée au démarrage (elle finit dans la CSP). Le logger n'envoie toujours aucun en-tête de sécurité sur l'UI : **un seul émetteur, le conteneur front**.
- Le compose exécute l'image **telle quelle**, épinglée par digest : `${TAILSA_WEB_IMAGE}`, sans valeur par défaut, aucun `build:`. Les routes nginx ne changent pas.
- Plus de `web.lock` (#124) : front, serveur et contrat vivent dans le même commit, qui est la référence « testé ensemble ». Une nouvelle installation reçoit son premier digest `tailsa-web` à la main (résumé du run `web image`).
- Le contrat d'API porte une version `majeur.mineur` (15.4) lue à l'exécution par le front et vérifiée en CI dans la même PR.

### 15.3 Commandes

Release **front seul** (aucune image logger, aucune base touchée). `$P` = répertoire du compose sur l'hôte, `$DOM` = valeur de `TESLA_DOMAIN`.

```sh
# 1. ci et web image verts sur le commit visé. Digest d'index :
SHA=<sha long>
NEW=ghcr.io/jcollonville/tailsa-web@$(docker buildx imagetools inspect ghcr.io/jcollonville/tailsa-web:$SHA --format '{{json .Manifest}}' | jq -r .digest)

# 2. candidat : démarre en lecture seule, sans capacité, puis contrôle en-têtes et routes
docker pull "$NEW"
docker run -d --rm --name tailsa-try -p 127.0.0.1:18080:8080 -e TESLA_DOMAIN="$DOM" \
  --read-only --cap-drop ALL --tmpfs /tmp "$NEW"
sh web/docker/check-sidecar.sh http://127.0.0.1:18080 "$DOM"; docker stop tailsa-try

# 3. déployer (go explicite de Jean) : noter l'ancien digest, changer TAILSA_WEB_IMAGE dans le .env de l'hôte
OLD=$(docker compose -f $P/docker-compose.yml config --format json | jq -r .services.tailsa.image)   # à conserver
$EDITOR $P/.env                                  # TAILSA_WEB_IMAGE=$NEW (par son propriétaire)
docker compose -f $P/docker-compose.yml pull tailsa
docker compose -f $P/docker-compose.yml up -d --no-deps tailsa   # ni logger, ni postgres
curl -s http://127.0.0.1:8096/version.json       # revision attendue
```

Retour arrière (quelques secondes, rien à reconstruire) : remettre `OLD` dans `TAILSA_WEB_IMAGE`, puis les deux mêmes commandes `pull tailsa` et `up -d --no-deps tailsa`. Les navigateurs gardent l'ancien shell du service worker jusqu'au prochain rechargement : d'où la règle 15.4 (additif seulement à l'intérieur d'un majeur).

Release **back puis front** (changement qui touche les deux) :

```sh
# serveur, rétrocompatible : image du sha fusionné
docker compose pull tesla-logger && docker compose up -d --no-deps tesla-logger   # TAILSA_SERVER_VERSION=sha-<sha>
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8095/api/v1/info        # api_version, api_minor attendus
# front : digest tailsa-web du même commit (ou d'un commit postérieur) ; étapes 1 à 3 ci-dessus
```

Une seule PR peut porter le serveur et le front (relever `API_MINOR` dans `web/src/api/version.ts` dans cette PR) ; seul le **déploiement** reste en deux temps.

### 15.4 Règles de compatibilité

La version d'API est `API_VERSION.API_MINOR` (`server/src/http/contract.rs`). Elle est exposée par `GET /api/v1/info` (`api_version`, `api_minor`) et dans `info.version` de `server/openapi.json` (`2.1.0`). **`server/openapi.json` est le contrat** : généré depuis le code (`utoipa`), testé contre le fichier committé, lu directement par `web/` (`../server/openapi.json`). L'ancien `server/openapi.yaml` (écrit à la main, jamais versionné ni contrôlé) et sa route `GET /api/openapi.yaml` sont supprimés (#122).

| Changement | Nature | Version |
| --- | --- | --- |
| Nouvelle route, nouveau champ de réponse, paramètre ou champ d'entrée optionnel | additif | `API_MINOR` +1 |
| Nouvelle valeur d'enum **en entrée** | additif | `API_MINOR` +1 |
| Nouvelle valeur d'enum **en sortie** | additif seulement si Tailsa l'ignore proprement ; sinon incompatible | mineur ou majeur |
| Suppression ou renommage de route ou de champ ; champ d'entrée devenu requis ; type, unité ou sémantique modifiés ; route restreinte (nouvelle authentification) | incompatible | `API_VERSION` +1, `API_MINOR` = 0 |
| Champ déprécié encore servi | additif | inchangé |

Procédure de bump : modifier la constante dans `contract.rs`, puis `UPDATE_OPENAPI=1 cargo test -p tailsa-server committed_openapi_json`, puis `cd web && npm run api:check` (le test échoue tant que le fichier committé n'est pas régénéré), et indiquer le mineur dans la PR.

Côté Tailsa (`src/api/version.ts`) : `API_VERSION` est le majeur parlé ; `API_MINOR` est la plus ancienne révision additive acceptée, à relever **dans le changement qui utilise une nouveauté**. Elle ne dépasse jamais le mineur de `server/openapi.json` (`api:check`).

| Situation au démarrage (`/api/v1/info`) | Comportement |
| --- | --- |
| même majeur, `api_minor` ≥ `API_MINOR` | rien |
| même majeur, `api_minor` < `API_MINOR` (champ absent = 0) | bandeau `role="status"`, l'application reste utilisable |
| majeur différent | écran « Mise à jour nécessaire » (inchangé : l'app ne peut pas fonctionner) |

Contrôle en CI : le job `web` (`npm run api:check`) lit `server/openapi.json` **du même commit**, vérifie majeur et mineur, régénère les types puis `typecheck` et `test`. Il passe au rouge quand une PR casse ce que le front utilise, ou quand le front utilise ce que le serveur du même commit n'a pas. L'ordre « serveur d'abord » ne porte plus que sur le **déploiement** : la CI garantit l'accord dans le commit, pas entre deux versions déployées.

Autres règles :

- Un changement incompatible se fait en deux temps (étendre puis contracter) : le back accepte l'ancien et le nouveau, le front passe au nouveau, puis un nouveau majeur retire l'ancien.
- À l'intérieur d'un majeur, le back n'enlève rien : un front ancien (service worker, appli Android qui ouvre la même URL) doit continuer à marcher jusqu'à son rechargement.
- Le front ignore les champs inconnus.

### 15.5 Ordre de release

| Cas | Ordre |
| --- | --- |
| Front seul | PR (`web/`) → `ci-ok` vert → merge → `web image` → contrôle du candidat → go de Jean → digest sur l'hôte |
| Serveur seul | PR (`server/`) → `ci-ok` vert → merge → image `sha-…` → go de Jean → `up -d tesla-logger` |
| Serveur + front, additif | une PR (ou deux) ; merge ; serveur déployé **d'abord**, puis front |
| Incompatible | étendre (serveur) → déployer ; front → déployer ; contracter (nouveau majeur) |

Chaque déploiement garde son go explicite et sa sauvegarde (dump avant tout changement du logger ; un front seul ne touche pas la base).

### 15.6 Ce qui change pour sysadmin

| Avant | Après |
| --- | --- |
| `image: tesla-logger-tailsa:local` (build local depuis l'ancien `web.lock`, contexte `tailsa/` avec `Dockerfile.tailsa` et `tailsa.Caddyfile`) | `image: ${TAILSA_WEB_IMAGE}` (digest ghcr) ; plus de build, plus de contexte `tailsa/` sur l'hôte |
| `ports: "127.0.0.1:8096:80"` | `ports: "127.0.0.1:8096:8080"` |
| conteneur root dans l'image, `read_only`, `cap_drop: [ALL]` | idem + `user: "10001:10001"` explicite, healthcheck |
| `TAILSA_IMAGE` (défaut du compose du dépôt ; l'hôte écrit l'image en dur) | variable **`TAILSA_WEB_IMAGE`** dans `$P/.env`, sans valeur par défaut |
| release front : `docker build`, tag de retour, `up -d tailsa` | `pull tailsa` + `up -d --no-deps tailsa` ; retour arrière = ancien digest |
| `TESLA_DOMAIN` | inchangé, mais l'image refuse de démarrer s'il est vide ou invalide |
| nginx (`proxy_pass http://127.0.0.1:8096`), routes logger, en-têtes | **inchangés** |

Mise en place, une seule fois (go de Jean ; le `.env` est modifié par son propriétaire, jamais par un bot) :

1. image candidate : `ghcr.io/jcollonville/tailsa-web@sha256:f1306cf5…c8a1` (Tailsa `3494d30`, dernier digest publié par `tailsa-app`, contenu identique à l'import dans `web/`), ou un digest plus récent publié par `web-image.yml` une fois l'accès GHCR donné ; aucune image publiée avant tailsa-app#30 ne démarre ;
2. `.env` de prod (par son propriétaire) : ajouter `TAILSA_WEB_IMAGE=ghcr.io/jcollonville/tailsa-web@sha256:f1306cf5fa420b23266b07008739bbfbc1f24e33dd2e8f42f8dd28c593f0c8a1` ; vérifier que `TESLA_LOGGER_VERSION` est renseigné (plus de défaut depuis #123 ; reste valide, `TAILSA_SERVER_VERSION` le remplace quand le compose de prod passe à `tailsa-server`) ; adapter un éventuel `RUST_LOG=…tesla_logger=…` en `tailsa_server` ;
3. contrôler le candidat sur un port à part (`check-sidecar.sh`, [15.3](#153-commandes)) ;
4. dump de sauvegarde, copie du compose et du `.env` ;
5. compose de prod : bloc `tailsa` (image `${TAILSA_WEB_IMAGE}`, `user: "10001:10001"`, `ports: "127.0.0.1:8096:8080"`, healthcheck) ; retirer l'ancien bloc de build ;
6. `docker compose up -d --no-deps tailsa` ; vérifier `/version.json` (`3494d30`), CSP unique, `/`, `/healthz`, `/api/v1/info`, `docker ps` (healthy) ;
7. garder `tesla-logger-tailsa:local` comme retour d'urgence : il écoute sur 80, donc rétablir aussi le mapping `8096:80` pour y revenir.

### 15.7 Risques et questions ouvertes

- **Bascule de prod non faite** : tant qu'elle ne l'est pas, la prod tourne sur l'ancien sidecar et un redéploiement depuis `main` ne marcherait plus ([8](#8-production)).
- **Digests anciens** : aucune image `tailsa-web` publiée avant #30 ne démarre. À ne jamais coller dans `TAILSA_WEB_IMAGE`.
- **Majeur différent = écran bloquant**, pas un simple avertissement (l'app ne peut pas marcher sur une API incompatible) : conservé sur décision de Jean. L'ordre « back d'abord » et les règles 15.4 doivent le rendre inatteignable.
- **Images de build** (`rust:1.99.1-bookworm`, `debian:bookworm-slim` dans `server/Dockerfile`) : non épinglées par digest ; suivies par Dependabot. Les images du compose sont épinglées (#123).
- **404 sans CSP** : la réponse 404 du serveur statique (corps vide) ne porte pas les en-têtes ; identique à l'ancien sidecar.
- **Aucun détecteur automatique de changement incompatible** côté serveur (type `oasdiff`) : la discipline de bump repose sur la revue ; le contrôle de types de Tailsa n'attrape que ce que Tailsa utilise. Suite possible : `oasdiff breaking` dans `ci.yml`, exigeant `API_VERSION`+1 quand le diff est incompatible.
- **Accès GHCR** : `web-image.yml` échoue sur `main` tant que `jcollonville/tailsa` n'a pas l'accès Actions en écriture au paquet `tailsa-web` ([14](#14-écarts-points-ouverts-et-documentation-périmée)).
- **Double nom d'image serveur** : `tesla-logger` est publié tant que la prod l'utilise ; le retirer de `image.yml` après la bascule de la prod sur `tailsa-server`.
- **`tailsa-app`** : à archiver ; le secret `TESLA_RS_WEBLOCK_TOKEN` n'a plus d'usage.
