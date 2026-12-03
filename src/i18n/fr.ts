/**
 * French catalogue: the reference. Keys are grouped by area (`nav.*`, `common.*`, a screen's
 * name…). A value is a string, or a function for text with parameters. `en.ts` must have the
 * same keys with the same parameters (the type checker enforces it).
 */
export const fr = {
  // Shell and navigation
  "nav.skip": "Aller au contenu",
  "nav.home": "Accueil Tailsa",
  "nav.sections": "Sections",
  "nav.overview": "Vue d'ensemble",
  "nav.drives": "Trajets",
  "nav.charges": "Charges",
  "nav.stats": "Statistiques",
  "nav.fleet": "Flotte",
  "nav.connection": "Connexion Tesla",
  "nav.settings": "Réglages",
  "nav.system": "Système",
  "nav.security": "Sécurité",
  "nav.signOut": "Se déconnecter",
  "nav.menu": "Menu",
  "nav.account": (name: string) => `Compte ${name}`,
  "nav.close": "Fermer",
  "nav.car": "Voiture",
  "nav.allCars": "Toutes (flotte)",
  "nav.carN": (id: number) => `Voiture ${String(id)}`,
  "nav.back": "Retour",
  "nav.backTo": (page: string) => `Retour : ${page}`,

  // Boot states
  "boot.loading": "Chargement…",
  "boot.updateTitle": "Mise à jour nécessaire",
  "boot.reload": "Recharger la page",
  "boot.errorTitle": "Tailsa ne peut pas démarrer",
  "boot.retry": "Réessayer",
  "boot.missingTitle": "Page introuvable",
  "boot.missingText": "Cette adresse ne correspond à aucune page de Tailsa.",
  "boot.home": "Retour à l'accueil",

  // Shared screen text and errors
  "common.loading": "Chargement…",
  "common.busy": "Patientez, une action est en cours.",
  "common.liveFailed": (message: string) => `La mise à jour automatique a échoué. ${message}`,
  "common.err404": "Cette page n'existe pas ou a été supprimée.",
  "common.err403": "Vous n'avez pas accès à cette voiture.",
  "common.errStatus": (status: number) => `Le serveur a répondu par une erreur (${String(status)}).`,
  "common.errOffline": "Le serveur ne répond pas. Réessayez dans un instant.",
  "common.write403":
    "Action réservée : il faut être administrateur, avec le mode sudo actif pour certaines actions (à activer dans Sécurité).",
  "common.write404": "Cet élément n'existe plus ou n'est pas accessible.",
  "common.write400": "La demande n'est pas valide (texte trop long ou caractère interdit ?).",
  "common.writeStatus": (status: number) => `Le serveur a répondu par une erreur (${String(status)}). Rien n'a été modifié.`,
  "common.writeOffline": "Le serveur ne répond pas. Rien n'a été modifié ; réessayez dans un instant.",

  // Display preferences (Réglages, this device)
  "prefs.title": "Affichage",
  "prefs.hint": "Ces choix ne concernent que cet appareil.",
  "prefs.language": "Langue",
  "prefs.theme": "Thème",
  "prefs.system": "Celle du système",
  "prefs.themeSystem": "Celui du système",
  "prefs.light": "Clair",
  "prefs.dark": "Sombre",
  "prefs.fr": "Français",
  "prefs.en": "English",
};

type Catalog = typeof fr;

/** The shape every catalogue must have: same keys, same parameters. */
export type Messages = {
  [K in keyof Catalog]: Catalog[K] extends (...args: infer A) => string ? (...args: A) => string : string;
};
