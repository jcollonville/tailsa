# Parité avec la console (tesla-rs)

Inventaire des écrans de la console actuelle (rendu serveur, tesla-rs `534789b`, API complétée par jcollonville/tesla-rs#68) et état dans Tailsa.
Les écrans non portés restent accessibles depuis le menu utilisateur de Tailsa (même session).

| # | Écran console | URL console | Tailsa | État |
|---|---|---|---|---|
| 1 | Connexion (mot de passe, TOTP) | `/` | écran de connexion de Tailsa | fait : `POST /api/v1/session`, appareil mémorisé, retour sur la page demandée |
| 2 | Première connexion | `/security/setup` | écran de première connexion | fait : mot de passe, application d'authentification (QR), codes de secours |
| 3 | Flotte | `/` | `/app/` | fait, temps réel |
| 4 | Vue d'ensemble | `/v/{id}` | `/app/v/{id}` | fait, temps réel |
| 5 | Trajets (liste) | `/v/{id}/drives` | `/app/v/{id}/drives` | fait : dates, source, distance min., durée min., tri (date, distance, durée), suspects (0 km, sans énergie, non terminé), totaux, pages « Plus anciens », CSV filtré |
| 6 | Détail d'un trajet | `/v/{id}/drives/{id}` | `/app/v/{id}/drives/{id}` | fait : curseur clavier commun carte/courbes, note et étiquette, recalcul, découpage, corbeille/restauration, suppression définitive (admin + sudo) ; **reste** : changer les lieux de départ/arrivée (lien console) |
| 7 | Trajets peut-être coupés | `/v/{id}/drives/split-candidates` | `/app/v/{id}/drives/suspects` | fait (fusion confirmée) |
| 8 | Charges (liste) | `/v/{id}/charges` | `/app/v/{id}/charges` | fait : filtres, totaux, pages, CSV |
| 8b | Saisie manuelle d'une charge | `/v/{id}/charges/new` | `/app/v/{id}/charges/new` | fait |
| 9 | Détail d'une charge | `/v/{id}/charges/{id}` | `/app/v/{id}/charges/{id}` | fait : coût, DC, type de borne, note, suppression ; **reste** : changer le lieu (lien console) |
| 10 | Statistiques | `/v/{id}/stats` | `/app/v/{id}/stats` | fait : graphiques, tableau, qualité des données, CSV, recalcul |
| 11 | Connexion Tesla | `/v/{id}/connection`, `/connection` | `/app/v/{id}/connection`, `/app/connection` | fait : étapes, enregistrement partenaire, clé virtuelle (lien + QR), télémétrie, actualisation, déconnexion, suppression d'une voiture (admin + sudo, nom à retaper) ; la connexion OAuth Tesla elle-même reste `/auth/login` (console) |
| 12 | Réglages | `/settings` | `/app/settings` | fait : valeurs et sources pour tous, modification par un admin (même liste blanche, même audit) ; section « Véhicule » : jantes affichées sur le rendu officiel, par voiture (admin) |
| 13 | Système | `/system` | `/app/system` | fait : base, migrations, quotas Fleet, reprise, comptes Tesla (ajout/déconnexion avec sudo), curseurs d'import, lien sauvegarde (sudo) |
| 14 | Sécurité | `/security` | `/app/security` | fait : sudo, mot de passe, changement d'application, passkeys, appareils ; admin : sessions, jetons d'API, utilisateurs et accès, journal d'audit |
| 15 | Debug | `/debug` | lien console (admin) | **non porté** : outil de diagnostic brut, peu utile en dehors de la console |
| 16 | Introuvable | toute URL inconnue | `/app/…` inconnue | fait |

Les écritures passent par `/api/v1` (contrat OpenAPI) avec la session de la console : jeton CSRF,
origine vérifiée, mêmes règles admin/sudo. Les jetons d'API restent en lecture seule. Aucune
migration de base.

## Temps réel

- WebSocket `/api/v1/ws` (session, même origine) ; un changement d'activité, de batterie ou de
  kilométrage rafraîchit l'écran affiché **sur place** (au plus toutes les 10 s).
- Si la connexion tombe : sondage toutes les 60 s (pas quand l'onglet est caché) et reconnexion
  progressive (5 s à 5 min).
- Pas de retour à « Chargement… », focus et défilement conservés, titre non réannoncé ; une erreur
  de mise à jour garde les données affichées et n'est annoncée (`role="alert"`) que si son texte change.
- Les formulaires en cours d'édition ne sont jamais rafraîchis.

## Composants

| Console (`ui/`) | Tailsa |
|---|---|
| tl-battery | `ts-battery` |
| tl-car-image | `ts-car-image` |
| tl-vehicle-card | `ts-vehicle-card` |
| tl-mini-map | `ts-mini-map` |
| tl-drive-row, tl-charge-row | `ts-drive-row`, `ts-charge-row` |
| tl-day-group | sections par jour dans `screen-list` (titre `h2` + liste) |
| tl-recent-card | `ts-recent-card` |
| tl-summary-strip | `ts-summary-strip` |
| tl-period-chips, tl-tabs | `ts-tabs` (liens avec `aria-current`) |
| tl-chart | `ts-chart` (résumé texte, légende sans couleur seule, tableau des données) |
| carte MapLibre (`map.js`) | `ts-route-map` (MapLibre 6, chargé à la demande) |

## Accessibilité (socle)

- Thème clair/sombre selon `prefers-color-scheme`, jetons `--ts-*` définis une fois, contrastes testés (texte ≥ 4,5:1, éléments d'interface ≥ 3:1).
- Focus visible partout, lien d'évitement, cibles ≥ 44 px, utilisable dès 360 px de large, `prefers-reduced-motion` respecté.
- Libellés et champs dans la même racine shadow ; contrôles natifs (`a`, `button`, `input`, `select`) uniquement.
- Graphiques : titre et résumé lus par les lecteurs d'écran, données en tableau, séries distinguées par motif (tirets, hachures).
- Changement d'écran : titre du document mis à jour et annoncé, focus placé sur le contenu principal.
- Curseur du trajet : `input type=range` avec `aria-valuetext` (« 14 h 32, 87 km/h, 62 % ») ; flèches = un
  point, Page préc./suiv. = une minute ; valeur aussi affichée en texte à côté.
- Formulaires : libellé visible avec l'unité (kWh, €, %, s), erreur sous le champ reliée par
  `aria-describedby`, focus sur le premier champ en erreur, saisie conservée après une erreur ;
  nombres saisis avec virgule ou point.
- Toute suppression passe par une boîte de dialogue native qui nomme l'élément supprimé ; les
  suppressions définitives demandent de retaper le numéro ou le nom.
