# Mise à jour de `web.lock` dans tesla-rs

À chaque image `ghcr.io/jcollonville/tailsa-web` publiée depuis `main`, le job `weblock` de
`.github/workflows/publish.yml` ouvre (ou met à jour) **une** pull request dans
`jcollonville/tesla-rs`, branche `tailsa-web/web-lock`, qui épingle le nouveau digest dans
`web.lock`. Elle n'est **jamais** mergée automatiquement : la CI de tesla-rs tourne dessus, Jean
relit et merge.

## Secret attendu (créé et enregistré par Jean uniquement)

- Nom : `TESLA_RS_WEBLOCK_TOKEN`, secret Actions du dépôt `jcollonville/tailsa-app`.
- Type : jeton d'accès personnel **fine-grained**.
  - Propriétaire de la ressource : `jcollonville`.
  - Accès aux dépôts : « Only select repositories » → `jcollonville/tesla-rs` seulement.
  - Permissions de dépôt : **Contents : Read and write**, **Pull requests : Read and write**
    (Metadata : Read, ajouté d'office). Aucune autre permission, aucune permission de compte.
  - Expiration : courte (90 jours conseillés), à renouveler.
- Sans ce secret, le job écrit seulement le digest dans le résumé du run.

## Visibilité du paquet GHCR

Le build de l'image serveur de tesla-rs tire `tailsa-web` avec le `GITHUB_TOKEN` de tesla-rs. Après
la première publication (merge de tailsa-app #1), dans *Package settings* de `tailsa-web` :
- soit **Public** (le dépôt tailsa-app est déjà public, l'image ne contient que des fichiers statiques) ;
- soit privé, en ajoutant `jcollonville/tesla-rs` avec le rôle **Read** dans *Manage Actions access*.
