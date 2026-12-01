# Essai navigateur (Chromium headless)

Vérifie Tailsa servie par un tesla-rs local, avec des données **synthétiques** (VIN factices,
coordonnées autour de (0, 0)) : parcours principaux, curseur au clavier, formulaires, suppressions,
360 px, thème sombre, cibles de 44 px, axe-core (WCAG 2.1 AA), aucune violation CSP ni erreur JS.

1. Postgres vide, tesla-rs lancé avec `MQTT_ENABLED=false`, `TELEMETRY_ENABLED=false`,
   `NOMINATIM_ENABLED=false`, `TESLA_PUBLIC_BASE_URL=http://localhost:4100`,
   `TESLA_LISTEN_ADDR=127.0.0.1:4100` et `TAILSA_WEB_DIR` pointant sur `dist/` (`npm run build`).
2. `psql "$DATABASE_URL" -f seed.sql` (après le premier démarrage, qui applique les migrations).
3. `npm install && npm run check` dans ce dossier. Le rapport JSON s'affiche ; code de sortie 1 en cas d'échec.

Sessions de test : jetons fixes dans `seed.sql`, valables un jour, base locale uniquement.
Le fond de carte passe par le cache même origine du serveur (`/tiles/p/…`, style réécrit) :
le serveur local doit pouvoir joindre `TILE_UPSTREAM` (OpenFreeMap par défaut, HTTPS obligatoire),
sinon les deux vérifications « carte » échouent.
