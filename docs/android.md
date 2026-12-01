# Application Android (TWA)

Tailsa sur Android est une *Trusted Web Activity* : une petite appli (`fr.b612.tailsa`)
qui ouvre `https://tsla.b-612.fr/app/` en plein écran dans Chrome. Elle n'embarque pas
l'interface : chaque déploiement de tesla-rs la met à jour, sans republier l'APK.
Le projet `android/` a été généré par Bubblewrap (`@bubblewrap/core` 1.28) à partir de
`public/manifest.webmanifest` ; `android/twa-manifest.json` en garde les réglages.

## Construire

Workflow **android** (`.github/workflows/android.yml`), sur GitHub Actions :

- **Pull request** qui touche `android/`, le manifeste ou les icônes : APK de debug,
  pour vérifier la compilation (artefact `tailsa-debug-apk`).
- **Lancement manuel** (Actions → android → Run workflow) ou **tag `android-vX.Y.Z`** :
  APK et AAB signés avec la clé de Jean, artefact `tailsa-<version>` (90 jours).
  `versionCode` = numéro du run, `versionName` = version du tag (ou `0.<run>`).
  - Les secrets sont dans l'environnement GitHub `tailsa` :
    `ANDROID_KEYSTORE_BASE64` (`base64 -w0 tailsa-release.jks`), `ANDROID_KEYSTORE_PASSWORD`,
    `ANDROID_KEY_ALIAS` (`tailsa`), `ANDROID_KEY_PASSWORD` (le même que le keystore en PKCS12).
  - Sans ces secrets, le job construit l'APK de debug et l'indique, sans échouer.
  - Le keystore est décodé dans `$RUNNER_TEMP`, effacé juste après la signature ; les mots
    de passe passent par l'environnement (`env:`), jamais en argument.
  - Le job **échoue** si le certificat de l'APK signé (`apksigner verify --print-certs`)
    n'est pas l'empreinte listée dans `android/twa-manifest.json` (`fingerprints`).

En local (facultatif, JDK 17 et SDK Android) : `cd android && ./gradlew assembleDebug`.

## Écran de lancement clair ou sombre

Le fond de l'écran de lancement suit le thème du téléphone :

- thème clair : `#F4F4F4`, le fond clair de l'appli (`themes.light.bg`), pris de
  `backgroundColor` dans `android/twa-manifest.json` (via `resValue` dans `app/build.gradle`) ;
- thème sombre : `#111318`, le fond sombre (`themes.dark.bg`), dans
  `app/src/main/res/values-night/colors.xml`.

Android choisit la ressource au lancement. Avant Android 10 (pas de thème sombre
système), c'est toujours le clair. Le manifeste web n'a qu'une `background_color` :
la claire, comme `theme_color` et le thème par défaut de l'appli, pour qu'une
régénération Bubblewrap remette la bonne couleur dans `twa-manifest.json`.

## Régénérer avec Bubblewrap

`android/` vient de Bubblewrap, mais quelques fichiers sont modifiés à la main. Après
une régénération (`bubblewrap update` ou nouveau projet), vérifier que ces points sont
toujours là ; `scripts/manifest.test.ts` en contrôle la plupart.

| Fichier (`android/…`) | Modification à garder |
| --- | --- |
| `app/src/main/res/values-night/colors.xml` | `backgroundColor` sombre `#111318` (fichier ajouté) |
| `app/src/main/res/values/styles.xml` | style `LauncherTheme`, parent `Theme.Translucent.NoTitleBar` (fichier ajouté) |
| `app/src/main/res/values-v31/styles.xml` | `LauncherTheme` avec `android:windowSplashScreenBackground` = `@color/backgroundColor`, pour l'écran de lancement du système à partir d'Android 12 (fichier ajouté) |
| `app/src/main/AndroidManifest.xml` | `android:theme="@style/LauncherTheme"` sur `<application>` (Bubblewrap remet `@android:style/Theme.Translucent.NoTitleBar`) |
| `app/build.gradle` | `versionCode` / `versionName` lus de `-PversionCode` / `-PversionName` (CI) |
| `build.gradle` | `mavenCentral()` au lieu de `jcenter()` |

Ne pas définir `backgroundColor` dans `res/values/` : il est déjà généré par `resValue`
et Gradle refuserait le doublon. La couleur claire se change dans `twa-manifest.json`
**et** `app/build.gradle` (les deux viennent du même réglage Bubblewrap), et dans
`public/manifest.webmanifest`.

## Installer

1. Télécharger l'artefact du run (Actions → run → *Artifacts*), le dézipper.
2. Copier `tailsa-<version>.apk` sur le téléphone et l'ouvrir ; autoriser l'installation
   depuis cette source quand Android le demande. Ou, téléphone branché :
   `adb install -r tailsa-<version>.apk`.
3. Ouvrir Tailsa, se connecter. Sans barre d'adresse, la liaison avec le site est bonne ;
   si la barre apparaît, vérifier `https://tsla.b-612.fr/.well-known/assetlinks.json`.

Une mise à jour s'installe par-dessus si elle est signée avec la même clé et a un
`versionCode` plus grand. L'APK de debug, signé avec une clé de debug, ne peut pas
remplacer l'APK signé (il faut le désinstaller d'abord) et garde la barre d'adresse.

## Clé de signature

- Fichier `tailsa-release.jks` et mots de passe : dans Vaultwarden (pièce jointe), jamais
  dans le dépôt (`.gitignore` refuse `*.jks`, `*.keystore`, `*.p12`, `*.pfx`).
- Empreinte SHA-256 publique : `android/twa-manifest.json` et `server/src/twa.rs`
  (`FINGERPRINTS`) dans tesla-rs, qui la sert dans `/.well-known/assetlinks.json`.

### Faire tourner la clé

Une appli installée n'accepte une mise à jour que signée par la même clé. Changer de clé,
c'est donc désinstaller puis réinstaller sur chaque téléphone.

1. Créer la nouvelle clé :
   `keytool -genkeypair -v -keystore tailsa-release-2.jks -alias tailsa -keyalg RSA -keysize 4096 -validity 10000`,
   la ranger dans Vaultwarden, lire son empreinte (`keytool -list -v … | grep SHA256`).
2. PR tesla-rs : **ajouter** la nouvelle empreinte à `FINGERPRINTS` (garder l'ancienne),
   puis déployer.
3. PR tailsa-app : ajouter la nouvelle empreinte dans `fingerprints` de
   `android/twa-manifest.json` ; remplacer les 4 secrets de l'environnement `tailsa`.
4. Lancer le workflow, installer le nouvel APK (après désinstallation de l'ancien).
5. Quand plus aucun téléphone n'a l'ancienne appli : retirer l'ancienne empreinte des deux
   dépôts.
