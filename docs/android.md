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
