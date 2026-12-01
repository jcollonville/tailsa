# Parité avec la console (tesla-rs)

Inventaire des écrans de la console actuelle (rendu serveur, tesla-rs `534789b`) et état dans Tailsa.
Les écrans non portés restent accessibles depuis le menu utilisateur de Tailsa (même session).

| # | Écran console | URL console | Tailsa | État |
|---|---|---|---|---|
| 1 | Connexion (mot de passe, TOTP, passkey) | `/` | lien vers la console | reste dans la console (sécurité) |
| 2 | Première connexion | `/security/setup` | — | reste dans la console |
| 3 | Flotte | `/` | `/app/` | fait |
| 4 | Vue d'ensemble | `/v/{id}` | `/app/v/{id}` | fait |
| 5 | Trajets (liste) | `/v/{id}/drives` | `/app/v/{id}/drives` | partiel : jours, dates, pages, CSV ; manquent les filtres source, distance min., durée min., suspects et le tri |
| 6 | Détail d'un trajet | `/v/{id}/drives/{id}` | `/app/v/{id}/drives/{id}` | partiel : chiffres, carte, 4 courbes ; manquent le curseur synchronisé carte/courbes et les modifications (notes, lieux, découpage, fusion, corbeille, recalcul : lien console) |
| 7 | Trajets peut-être coupés | `/v/{id}/drives/split-candidates` | — | manquant (lien console) |
| 8 | Charges (liste) | `/v/{id}/charges` | `/app/v/{id}/charges` | partiel : manque la saisie manuelle |
| 9 | Détail d'une charge | `/v/{id}/charges/{id}` | `/app/v/{id}/charges/{id}` | partiel : lecture seule (modifier/supprimer : lien console) |
| 10 | Statistiques | `/v/{id}/stats` | `/app/v/{id}/stats` | partiel : 7 graphiques, tableau détaillé ; manquent la qualité des données, le CSV et le recalcul |
| 11 | Connexion Tesla | `/v/{id}/connection`, `/connection` | lien console | manquant |
| 12 | Réglages | `/settings` | lien console (admin) | manquant |
| 13 | Système | `/system` | lien console (admin) | manquant |
| 14 | Sécurité | `/security` | lien console | reste dans la console |
| 15 | Debug | `/debug` | lien console (admin) | manquant |
| 16 | Introuvable | toute URL inconnue | `/app/…` inconnue | fait |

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
