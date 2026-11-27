# Orange LiveNet — Network APIs Demo

Application Express / Google Functions Framework, conteneur Node.js 22.
Les sept fichiers sources sont conservés à la racine pour respecter les imports et les routes HTML. La cible HTTP reste `orangewebdemo` et le framework écoute sur `PORT` (8080 par défaut).

## Déploiement continu GitHub → Cloud Run

1. Créer un dépôt GitHub privé et y déposer le contenu de ce dossier, y compris les fichiers cachés.
2. Dans Google Cloud Console, sélectionner le projet `prj-callbot-demos-assurance`, puis Cloud Run. Créer un service ou configurer le déploiement continu du service existant `networkapidemo`.
3. Connecter le dépôt GitHub via Cloud Build, choisir la branche `main`, le type Dockerfile et le chemin `Dockerfile` à la racine. Région suggérée : `europe-west1`.
4. Configurer le port 8080, le compte de service et les variables de `.env.example` dans les paramètres du service. Laisser la commande de démarrage du conteneur par défaut.
5. Injecter `GENESYS_CLIENT_ID` et `GENESYS_CLIENT_SECRET` via Secret Manager. Ne jamais committer les secrets.
6. Conserver un accès authentifié (IAM/IAP selon votre architecture). Le code existant expose des routes CRM, callback et transcription sans authentification applicative ; ne pas rendre le service public sans protection appropriée. Les éventuels services externes appelants doivent disposer des autorisations nécessaires.
7. Vérifier `/health`, `/`, `/networkapi/crm` et `/i18n.js`.

Le workflow GitHub Actions inclus vérifie la construction Docker et ces routes sans appeler Genesys ni modifier le CRM. Le déploiement automatique lui-même est assuré par le déclencheur Cloud Build à configurer dans GCP.

## Permissions du compte de service Cloud Run

- `roles/logging.viewer` dans le projet Dialogflow ; selon le type de logs, des droits supplémentaires peuvent être nécessaires.
- `roles/storage.objectUser` sur le bucket CRM (lecture, création et remplacement du fichier).
- `roles/secretmanager.secretAccessor` sur les secrets Genesys.
- Utiliser Application Default Credentials via le compte de service, sans fichier de clé dans le conteneur.
- Vérifier les droits OAuth Genesys sur la liste de contacts et la disponibilité du Playground externe.

## Test local

```sh
docker build -t networkapidemo .
docker run --rm -p 8080:8080 networkapidemo
curl http://localhost:8080/health
```

Pour les appels réels, créer un fichier `.env` à partir de `.env.example`, renseigner les secrets et fournir des ADC valides, puis utiliser `docker run --env-file .env ...`. Ne pas publier les ADC.

## Déploiement manuel alternatif (Cloud Shell)

Depuis la racine du dépôt :

```sh
gcloud run deploy networkapidemo --source . \
  --project prj-callbot-demos-assurance \
  --region europe-west1 --port 8080 --no-allow-unauthenticated
```

Cette commande construit le Dockerfile via Cloud Build. Configurer ensuite les variables et secrets si le service est nouveau. Sur un service existant, vérifier la politique d'accès avant de la modifier.

## Limites et validation

- Les quatre fichiers JavaScript ont passé `node --check`.
- Le registre npm était inaccessible dans l'environnement de préparation : aucun lockfile généré ; le Dockerfile utilise `npm install` en son absence. Générer et committer `package-lock.json` avec Node 22 (`npm install --package-lock-only`) pour figer les dépendances, puis les builds utiliseront `npm ci`.
- Docker et les intégrations réelles n'ont pas été exécutés ici. Le workflow CI réalise le smoke test HTTP au premier push.
- Les URL externes du frontend, la logique métier, les traductions et la configuration existante sont conservées. Les identifiants de région et liste Genesys sont désormais également configurables par variables d'environnement.
- Le CRM Excel utilise des opérations lecture/modification/écriture non transactionnelles ; éviter les modifications simultanées pour cette démo. Le cache de logs est local à chaque instance. Pour une démo mono-instance, limiter le nombre d'instances à 1 si pertinent.
- Auditer les dépendances et la sécurité avant un usage en production ; la version XLSX existante a été conservée pour compatibilité.
