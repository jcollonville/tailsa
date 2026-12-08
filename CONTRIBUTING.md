# Développement

Travail sur `tesla-rs` / tesla-logger depuis un poste Ubuntu.
Déploiement production : [`deploy/README.md`](deploy/README.md).
Variables de `dev/up.sh` et `dev/seed.sh` : [`dev/README.md`](dev/README.md).

## Environnement local (Ubuntu 24.04 LTS)

```bash
sudo apt-get update
sudo apt-get install -y build-essential pkg-config curl git ca-certificates
```

`build-essential` fournit le linker C. Les crates protobuf embarquent leur `protoc` : pas de paquet protobuf système. sqlx et reqwest passent par rustls : `libssl-dev` n'est pas requis aujourd'hui.

Docker Engine + plugin Compose : dépôt officiel Docker, pas le paquet `docker.io`. Voir [l'installation Ubuntu](https://docs.docker.com/engine/install/ubuntu/). Ajouter son utilisateur au groupe `docker` et refermer la session.

Node.js 22 ou plus (job CI `ui`, et Vite pour Tailsa). La CI installe Node 22 ; `ui/package.json` déclare `>=20`.

[gh](https://github.com/cli/cli/blob/trunk/docs/install_linux.md), authentifié (`gh auth login`).

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
# rust-toolchain.toml installe 1.99.1 + rustfmt et clippy au premier cargo dans le dépôt
rustup toolchain install 1.88.0 --profile minimal   # job MSRV de la CI
cargo install cargo-deny cargo-audit --locked
```

MSRV du workspace : 1.88 (`rust-version` dans `Cargo.toml`). La CI et `rust-toolchain.toml` pinent 1.99.1.

```bash
git clone https://github.com/jcollonville/tesla-rs.git   # serveur (server/, crates/) et Tailsa (web/)
cd tesla-rs
```

## Stack de dev

`dev/up.sh` démarre Postgres 17 (conteneur `tesla-logger-dev-db`, **port hôte 55432**, pas 5432), compile `tesla-logger`, lance le serveur sur `127.0.0.1:4000`, et Vite sur `http://localhost:5173` (hot reload, proxy HTTP vers l'API ; les WebSockets ne passent pas, le live bascule sur le polling).

Ctrl-C arrête le serveur et Vite. Le conteneur Postgres reste (données dans `.dev/pgdata`), sauf `STOP_DB_ON_EXIT=true`.

```bash
dev/up.sh
# autre terminal :
dev/seed.sh
```

Ouvrir `http://localhost:5173` — `localhost`, pas `127.0.0.1` : le cookie de session est `Secure`, accepté en HTTP clair seulement sur `localhost`.

Comptes de démo (réinitialisés à chaque seed ; VIN préfixés `DEVSEED` uniquement). Jamais de données, VIN, GPS ou secrets de production dans cet environnement.

- `admin` (toutes les voitures) ou `reader` (Orion, lecture)
- mot de passe `tailsa-dev-password`
- 2e étape : un code `dev-code-01` … `dev-code-10` (à usage unique jusqu'au prochain seed)

`up.sh` injecte des identifiants Tesla factices et pointe `TESLA_LOGGER_ENV_FILE` vers un fichier inexistant : rien n'est envoyé à Tesla, tout `.env` du dépôt est ignoré. Pour lancer le binaire à la main, copier [`server/.env.example`](server/.env.example) vers `server/.env` (gitignoré) et le remplir. Ne pas commiter `.env`, `*.pem`, `*.key`, ni de fichiers de tokens.

### Postgres des tests

Distinct du 55432 de `up.sh`. La CI utilise :

```bash
export DATABASE_URL=postgres://tesla:tesla@localhost:5432/tesla_logger
```

Postgres 17, rôle `tesla` avec `CREATEDB`. Les tests créent des bases jetables et les détruisent. Sans `DATABASE_URL`, les tests base de `tesla-logger` sont sautés hors CI — insuffisant avant un push. `dev/check.sh` échoue dans ce cas.

On peut pointer `DATABASE_URL` vers le Postgres de `up.sh` (`postgres://tesla_logger:tesla-logger-dev@127.0.0.1:55432/tesla_logger`) : ce rôle est superutilisateur du conteneur, les tests n'écrasent pas la base seedée.

Il n'y a pas de mode sqlx offline (pas de répertoire `.sqlx/`). Les requêtes sont résolues à l'exécution ; `sqlx::migrate!("./migrations")` embarque les fichiers au compile. `cargo build` n'a pas besoin de `DATABASE_URL`. Les migrations sont appliquées au démarrage du serveur, pas par une commande à part.

`ui/` est le paquet de composants pour la carte Home Assistant, pas Tailsa. Il entre dans la CI de ce dépôt (`npm test` / `npm run build`, `ui/dist` commité).

## Workflow

Ne pas pousser sur `main`. Deux push directs récents (`wip`, `611c329`) ont cassé la CI et contourné la relecture DBA de la migration 0022.

1. Partir de `main` à jour, branche courte, un sujet : `feat/…`, `fix/…`, `docs/…`.
2. TDD : un test qui échoue, le minimum pour le faire passer, puis refactor. Les tests ne contactent pas Tesla (serveur mock).
3. Commits descriptifs, dans le style du journal existant (`fix(ci): …`, `web: …`, `Télémétrie : …`). Pas de `wip` sur une branche destinée à la revue.
4. Avant chaque push : `dev/check.sh` (mêmes jobs que `.github/workflows/ci.yml`).
5. PR vers `main`, description en français, CI verte (check `ci-ok`), **squash merge** (exception : une PR qui importe un historique avec `git subtree` se fusionne par **merge commit**, sinon l'historique importé est perdu).

Hook pre-push optionnel :

```bash
ln -sf ../../dev/hooks/pre-push .git/hooks/pre-push
# SKIP_DOCKER=1 git push    # saute le build d'image, toujours exécuté par la CI
```

### `dev/check.sh`

Enchaîne, dans l'ordre de la CI :

- `cargo fmt --all --check`
- `cargo clippy --workspace --all-targets --locked -- -D warnings`
- `cargo test --workspace --all-targets --locked` (`DATABASE_URL` obligatoire)
- `RUSTDOCFLAGS=-D warnings cargo doc --workspace --no-deps --locked`
- `cargo +1.88.0 check --workspace --all-targets --locked`
- dans `ui/` : `npm ci`, `npm test`, `npm run build`, puis `git diff --exit-code -- ui/dist`
- `cargo deny check` et `cargo audit`
- dans `web/` : `npm ci`, `npm run api:check` (types et contrat depuis `server/openapi.json`), `lint`, `typecheck`, `test`, `build`
- build local de l'image logger et contrôle du compose (`push: false`), comme le job `docker` de la CI ; puis l'image `tailsa-web` et `docker/check-sidecar.sh`, comme le job `web-image`

Options : `--skip-docker`, `--skip-msrv`, `--skip-ui`, `--skip-web`.

### Migrations sqlx

Fichiers `server/migrations/NNNN_snake_name.sql`, numéro suivant libre (vérifier les collisions avant merge). Appliquées automatiquement au démarrage de `tesla-logger`.

En tête du fichier : objet, impact sur les données, et un rollback exécutable, dans une transaction, qui inclut `DELETE FROM _sqlx_migrations WHERE version = N;` (sans ce `DELETE`, l'image précédente refuse de démarrer). Modèle : `0021_vehicle_wheel_render_local.sql`.

Toute migration passe par le DBA (salle Tailsa) **avant** le merge.

## Tailsa (`web/`) : déploiement indépendant et version d'API

Tailsa vit dans `web/` (importé de `jcollonville/tailsa-app` avec son historique, `git subtree`) : SPA Lit + TypeScript, `web/Dockerfile`, `web/docker/` (Caddyfile, entrypoint, `check-sidecar.sh`), application Android TWA dans `web/android/`. `ui/` reste le paquet npm des composants Home Assistant.

tesla-logger ne sert pas l'UI. Le front de production est l'image `ghcr.io/jcollonville/tailsa-web` (serveur statique autonome et durci, publiée par [`.github/workflows/web-image.yml`](.github/workflows/web-image.yml)), déployée telle quelle par le service Compose `tailsa`, **épinglée par digest** dans `TAILSA_WEB_IMAGE` (`.env` de l'hôte, sans valeur par défaut). Une release front = changer ce digest et `docker compose up -d tailsa` ; retour arrière = le digest précédent. En local, `dev/up.sh` (mode `vite`) sert `web/`.

Contrat : `web/` n'a pas de copie de l'OpenAPI. `npm run api:check` régénère `web/src/api/schema.d.ts` depuis `server/openapi.json` **du même commit** (aucune différence admise) et vérifie majeur et mineur contre `web/src/api/version.ts`. Un changement d'API côté serveur doit donc régénérer `schema.d.ts` dans la même PR (`cd web && npm run api:generate`), et la CI web tourne dès que `server/openapi.json` change.

Version d'API (`server/src/http/contract.rs`, publiée par `GET /api/v1/info` et dans `info.version` de `server/openapi.json`) :

- changement **additif** (route, champ de réponse, paramètre ou champ d'entrée optionnel, valeur d'enum en entrée ; en sortie seulement si Tailsa la tolère) : incrémenter `API_MINOR`, puis `UPDATE_OPENAPI=1 cargo test -p tesla-logger committed_openapi_json` ;
- changement **incompatible** (suppression ou renommage, champ requis ajouté en entrée, type ou sémantique modifiés, route restreinte) : incrémenter `API_VERSION` et remettre `API_MINOR` à 0 ; à éviter, préférer ajouter puis déprécier ;
- ordre : une modification qui touche le back et le front se fait dans **une seule PR**, mais se déploie **back d'abord** (rétrocompatible), puis le front : un navigateur peut garder l'ancien front et un front peut précéder un logger pas encore redéployé.

## CI et filtres de chemins

Un seul workflow, [`.github/workflows/ci.yml`](.github/workflows/ci.yml). Le job `changes` (`dorny/paths-filter`, épinglé par SHA) classe le diff :

| Filtre | Chemins | Jobs |
| --- | --- | --- |
| `server` | `server/**`, `crates/**`, `examples/**`, `Cargo.*`, `rust-toolchain.toml`, `deny.toml`, `.cargo/**`, `deploy/**`, `.dockerignore`, `web/android/twa-manifest.json`, `ci.yml` | `test`, `msrv`, `supply-chain`, `docker` |
| `ui` | `ui/**`, `ci.yml` | `ui` |
| `web` | `web/**`, **`server/openapi.json`**, `ci.yml`, `android.yml` | `web`, `web-image` |

Les autres jobs sont sautés. Le job **`ci-ok`** tourne toujours : rouge si un job a échoué ou a été annulé, vert si tout est vert ou sauté. C'est **le seul check à rendre obligatoire** dans la protection de `main` (nom : `ci-ok`). `android.yml` est filtré au niveau du workflow (`web/android/**`…) : jamais obligatoire.

## Images publiées

Un push de branche ou une PR ne publie rien. Sur `main`, chaque image n'est publiée que par les commits qui la touchent (filtres `paths` du workflow ; les tags `v*` publient toujours les deux) :

- [`image.yml`](.github/workflows/image.yml) → `ghcr.io/jcollonville/tesla-logger` (`server/**`, `crates/**`, `Cargo.*`, `rust-toolchain.toml`, `.dockerignore`) ;
- [`web-image.yml`](.github/workflows/web-image.yml) → `ghcr.io/jcollonville/tailsa-web` (`web/**` sauf `web/android/**`, `web/e2e/**`, `web/docs/**`, `*.md`) ; tags `main`, `<sha complet>` sans préfixe, `X.Y.Z` sur `v*` ; digest d'index dans le résumé du run.

Conséquence : `tesla-logger:sha-<sha>` n'existe que pour un commit qui change le serveur, `tailsa-web:<sha>` que pour un commit qui change le front.

### tesla-logger

Build natif `linux/amd64` et `linux/arm64`, manifest multi-arch, attestations SBOM/provenance, signature cosign keyless. Un échec d'architecture annule le lot (`fail-fast`).

| Tag | Quand |
| --- | --- |
| `main` | push sur `main` qui touche le serveur |
| `sha-<sha complet>` | chaque publication |
| `latest`, semver (`1.2.3`, `1.2`, `1`) | uniquement les tags `v*` |
| Release GitHub (fichiers `deploy/`) | tags `v*` |

`latest` ne bouge pas à chaque merge sur `main`. Pour un déploiement courant : `:main`, `:sha-<sha>`, ou le digest d'index du manifest.

```bash
gh run list -R jcollonville/tesla-rs --workflow=image --branch=main --limit 5
gh run view <id> -R jcollonville/tesla-rs
# digest d'index multi-arch (celui à épingler au déploiement) :
docker buildx imagetools inspect ghcr.io/jcollonville/tesla-logger:sha-$(git rev-parse HEAD)
# front :
gh run list -R jcollonville/tesla-rs --workflow=web-image --branch=main --limit 5
docker buildx imagetools inspect ghcr.io/jcollonville/tailsa-web:$(git rev-parse HEAD)
```

Rien n'est déployé automatiquement. Le déploiement est du ressort de sysadmin, après un go.
