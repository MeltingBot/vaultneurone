# Changelog

## [1.1.1] - 2026-12-19

### Compatibilité ZeroNeurone v3

- Les avertissements de l'import sont affichés après une restauration, pour
  un dossier comme pour « Tout restaurer ». En v3, ZN peut importer le graphe
  et laisser de côté le DataLake ; ce n'était pas signalé.
- Un dossier dont seul le DataLake a changé est vu comme à sauvegarder
  (badge, sauvegarde automatique, « Tout sauvegarder »). ZN v3 ne change pas
  la date de modification du dossier dans ce cas, mais note celle du
  DataLake (`lakeChangedAt`) et émet `dossier:dataLakeChanged`. VaultNeurone
  compare la plus récente des deux dates à sa dernière sauvegarde. Tous les
  changements sont vus, corrections de lignes comprises, y compris ceux faits
  dans un autre onglet ou quand le plugin ne tournait pas. La permission
  `datalake:read` n'est plus nécessaire.
- La spec `doc/spec-zn-v3-datalake-vault.md` décrit les évolutions de ZN
  nécessaires pour que la restauration et la détection des changements
  couvrent le DataLake.

### Corrections

- Après une restauration qui écrase le dossier par son dernier instantané,
  le dossier était vu comme modifié, et la sauvegarde automatique le
  renvoyait dans le coffre. Il est maintenant marqué à jour. Une copie, un
  dossier recréé sous un autre identifiant ou un instantané plus ancien
  restent à sauvegarder.
- La sauvegarde automatique pouvait exporter un dossier en cours de
  restauration, à moitié chargé. Elle attend maintenant la fin de la
  restauration.
- « Tout restaurer » marquait comme restauré un dossier dont la restauration
  avait échoué.
- Ctrl+Shift+S et l'entrée « Sauvegarder maintenant » du menu du canvas
  ne faisaient rien. Ils ouvrent la fenêtre de sauvegarde et lancent la
  sauvegarde ; un coffre verrouillé attend le mot de passe.
- En cas de conflit, la recommandation (écraser ou copier) comparait une date
  à une chaîne et proposait toujours une copie.

## [1.1.0] - 2026-12-05

### Licence

- VaultNeurone passe sous **EUPL-1.2** (fichier `LICENSE`).
- Suppression de la gestion des clés de licence : plus de panneau
  « Licence » dans la configuration, plus de validation JWT, plus de
  script de génération de licences.
- Toutes les fonctionnalités sont accessibles à tous : backends S3 et
  WebDAV, bouton « Tout sauvegarder », snapshots illimités (fin de la
  limite à 2 snapshots par dossier).
- La documentation utilisateur ne mentionne plus de mode gratuit ou Pro.

## [1.0.0] - 2026-06-24

Premiere version stable. Consolide les iterations de developpement 0.2 a 0.5
(non publiees) et apporte la maturite production : sauvegarde incrementale
reelle, verification d'integrite et ecritures concurrentes sures.

### Sauvegarde incrementale (deduplication content-addressed)

- Le ZIP d'export est decoupe **par entree** (et non plus en chunks de taille
  fixe). Chaque entree est adressee par le hash SHA-256 de son contenu en clair
  et stockee une seule fois sous `objects/<hash>.enc`.
- Une sauvegarde ne televerse que les objets **absents** du backend : un dossier
  inchange n'envoie rien, un dossier dont un seul fichier change n'envoie que
  celui-la (dedup inter-snapshots).
- Lecture/ecriture ZIP via **JSZip** (la meme bibliotheque que ZeroNeurone),
  garantissant la compatibilite de format (DEFLATE).
- Manifeste **v2** auto-decrit : chaque snapshot liste son jeu complet de
  fichiers, plus besoin de chaine de parents pour restaurer.
- Repli automatique « blob entier » si l'export n'est pas un ZIP analysable.

### Integrite

- Chaque snapshot stocke le hash et la taille du blob d'export (`blobHash`,
  `blobSize`).
- A la restauration, chaque objet est verifie contre son empreinte de contenu,
  et la reconstruction byte-identique (blob entier / format v1) est verifiee
  contre son checksum. Toute incoherence interrompt l'import avant ecriture.

### Fiabilite des ecritures concurrentes

- **Index** et **manifeste** distants proteges par concurrence optimiste
  (compteur `revision` + fusion sur la derniere version). Deux sauvegardes
  simultanees (onglets/machines) ne s'ecrasent plus, et une suppression de
  snapshot ne peut plus etre annulee par une sauvegarde en vol.
- **Reparation du vault** : nettoyage des objets orphelins laisses par une
  sauvegarde interrompue (bouton dedie + passe ciblee au demarrage du
  planificateur pour les dossiers en erreur).
- Suppression d'un snapshot : collecte des objets exclusifs basee sur le
  manifeste **apres** commit, et reprise/merge en cas de course.

### Backends

- S3-compatible (OVH, Scaleway, AWS, MinIO, Backblaze B2), **WebDAV**
  (Nextcloud, ownCloud, Synology) et **dossier local** (File System Access API).

### Migration

- Les anciens snapshots v1 (chunk-based) restent **restaurables** : la
  restauration detecte le format et reconstruit le blob byte-identique. Les
  nouvelles sauvegardes ecrivent en v2.

### Qualite

- Suite de tests (mocks adaptateur/crypto/host) : round-trip backup→restore,
  dedup incrementale, integrite, concurrence index/manifeste, reparation.
- Typecheck du plugin isole de la peer-dependency ZeroNeurone.
- Correctif : double enregistrement du plugin en mode workspace (garde-fou
  source/copie compilee).

## [0.1.0] - 2026-03-30

### Phase 1 - MVP

#### Ajouts
- Chiffrement standalone (PBKDF2 + AES-256-GCM) avec format chunk VN
- Bridge DEK pour utilisation de la cle de session ZeroNeurone
- Adaptateur S3-compatible (OVH, Scaleway, AWS, MinIO, Backblaze B2)
- Sauvegarde complete d'un dossier (export -> chunk -> encrypt -> upload)
- Restauration unitaire (download -> decrypt -> reassemble -> import)
- Restauration globale avec gestion des conflits (ecrasement / copie)
- Sauvegarde globale de tous les dossiers depuis la page d'accueil
- Index distant chiffre (index.enc) pour lister les sauvegardes
- Manifest chiffre par dossier (manifest.enc) avec historique des snapshots
- Modal de configuration 3 etapes (backend, identifiants, chiffrement)
- Modal de restauration avec selection de dossier et point de restauration
- Modal de sauvegarde avec progression et historique
- Icone de statut dans le header (vert/orange/rouge/gris)
- Bouton "Restaurer" sur la page d'accueil et la liste des dossiers
- Bouton "Tout sauvegarder" sur la liste des dossiers
- Detection de conflits par ID puis par nom
- Mode replace dans importDossier (conservation de l'ID en ecrasement)
- Nettoyage des entrees d'index orphelines via marqueur restored-from
- Raccourci clavier Ctrl+Shift+S pour sauvegarde manuelle
- Menu contextuel "Sauvegarder dans le vault"
- Internationalisation FR/EN complete
- Test de connexion au backend depuis la configuration
- Icones cloud (CloudUpload/CloudDownload) distinctes de l'import/export

#### Architecture
- Plugin ES module charge par le systeme de plugins ZN
- Unidirectionnel : VN importe depuis ZN, jamais l'inverse
- Singleton hostAPI pour acces aux APIs ZN a l'execution
- Adapters de stockage avec interface commune (StorageAdapter)
- Crypto provider abstrait (standalone ou DEK)
- Retry avec backoff exponentiel (max 3 tentatives)
- Support AbortSignal pour annulation des operations
