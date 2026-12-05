# VaultNeurone -- Sauvegarde securisee des enquetes

Plugin ZeroNeurone sous licence EUPL-1.2. Sauvegarde chiffree des dossiers d'investigation vers un stockage distant, avec restauration et synchronisation differentielle.

Philosophie : le coffre-fort propose, l'analyste dispose. Aucune donnee ne quitte le navigateur sans action explicite. Le serveur ne voit jamais les donnees en clair.

## 1. Positionnement

### 1.1 Probleme

Les donnees d'une enquete ZeroNeurone vivent dans IndexedDB et OPFS. Un crash navigateur, un reset de profil, un changement de machine, et tout est perdu. L'export ZIP manuel est possible mais personne ne le fait regulierement. Les analystes qui travaillent sur des dossiers sensibles ont besoin d'une sauvegarde automatisee sans compromettre la souverainete de leurs donnees.

### 1.2 Principes directeurs

- **Chiffrement cote client exclusivement** : le serveur de stockage recoit des blobs opaques. Jamais de cle sur le serveur.
- **BYOS (Bring Your Own Storage)** : l'analyste choisit sa destination. Pas de dependance a un cloud impose.
- **Zero metadonnee exploitable** : les noms de fichiers sur le serveur sont des hashes. Pas de nom d'enquete, pas de date lisible, pas de structure de dossier semantique.
- **Explicite par defaut** : la premiere sauvegarde est toujours manuelle. L'automatisation est opt-in et configurable.
- **Plugin unidirectionnel** : VaultNeurone importe depuis ZN core, ZN core ne sait rien de VaultNeurone.

### 1.3 Backends supportes

| Backend | Protocole | Cas d'usage |
|---------|-----------|-------------|
| S3-compatible | AWS SDK v3 (browser) | OVH, Scaleway, MinIO, AWS, Backblaze B2 |
| WebDAV | Requetes HTTP standard | Nextcloud, ownCloud, Synology, NAS personnel |
| Systeme de fichiers local | File System Access API | Cle USB, disque externe, NAS monte |

Le backend S3-compatible est prioritaire (couvre la majorite des cas). WebDAV et FS local suivent dans cet ordre.

## 2. Architecture

### 2.1 Schema general

```
┌─────────────────────────────────────────────────┐
│                  NAVIGATEUR                      │
│                                                  │
│  ┌─────────────┐     ┌────────────────────────┐  │
│  │ ZN Core     │     │ VaultNeurone           │  │
│  │             │     │                        │  │
│  │ IndexedDB ──┼────►│ Snapshot Engine        │  │
│  │ OPFS     ──┼────►│   │                    │  │
│  │             │     │   ▼                    │  │
│  │ export:hooks├────►│ Encrypt (AES-256-GCM)  │  │
│  │             │     │   │                    │  │
│  │ Encryption  │     │   ▼                    │  │
│  │  API ───────┼────►│ Chunker               │  │
│  └─────────────┘     │   │                    │  │
│                      │   ▼                    │  │
│                      │ Storage Adapter        │  │
│                      │  ├─ S3Adapter          │  │
│                      │  ├─ WebDAVAdapter      │  │
│                      │  └─ FSAdapter          │  │
│                      └───────┬────────────────┘  │
└──────────────────────────────┼────────────────────┘
                               │ HTTPS / FS API
                               ▼
                    ┌─────────────────────┐
                    │  Stockage distant    │
                    │  (blobs opaques)     │
                    └─────────────────────┘
```

### 2.2 Composants internes

| Composant | Responsabilite |
|-----------|---------------|
| SnapshotEngine | Produit un snapshot coherent de l'investigation (Dexie + OPFS). Reutilise la logique d'export ZIP de ZN core. |
| DiffEngine | Compare deux snapshots. Identifie les ajouts, modifications, suppressions depuis le dernier backup. |
| VaultCrypto | Chiffrement/dechiffrement des chunks. Cle derivee independante ou delegation au systeme DEK/KEK de ZN. |
| Chunker | Decoupe les gros fichiers en chunks de taille fixe (4 Mo par defaut). Chaque chunk chiffre independamment. |
| StorageAdapter | Interface abstraite. Un adaptateur par backend. |
| SchedulerService | Gere les sauvegardes automatiques (intervalle configurable, detection d'inactivite). |
| ConflictResolver | Detecte et gere les conflits lors de la restauration (investigation modifiee localement ET sur le backup). |

### 2.3 Relation avec le chiffrement ZN

Deux modes mutuellement exclusifs :

**Mode DEK (recommande)** : Si le chiffrement at-rest ZN est actif, VaultNeurone utilise la DEK existante via `api.encryption`. Les donnees sont deja chiffrees dans IndexedDB ; VaultNeurone exporte les blobs chiffres tels quels et ajoute une couche d'enveloppe (voir section 4). Avantage : pas de double chiffrement des champs Dexie.

**Mode standalone** : Si le chiffrement ZN est inactif, VaultNeurone genere sa propre cle de chiffrement (VEK -- Vault Encryption Key) derivee d'un mot de passe vault via PBKDF2-SHA256 (600k iterations). Le snapshot est chiffre integralement avant upload.

Dans les deux cas, le serveur de stockage ne recoit que des blobs opaques.

## 3. Modele de donnees

### 3.1 Manifest vault (stocke localement dans pluginData)

```typescript
interface VaultConfig {
  vaultId: string;              // UUID v4, identifiant unique du vault
  backendType: 's3' | 'webdav' | 'fs';
  backendConfig: S3Config | WebDAVConfig | FSConfig;
  encryptionMode: 'dek' | 'standalone';
  vekSalt?: Uint8Array;         // Salt pour derivation VEK (mode standalone)
  vekCheck?: Uint8Array;        // Hash de verification (mode standalone)
  autoBackup: boolean;
  autoBackupIntervalMinutes: number;  // defaut: 60
  lastBackupAt: string | null;        // ISO 8601
  lastBackupManifestHash: string | null;
}

interface S3Config {
  endpoint: string;           // ex: "https://s3.gra.io.cloud.ovh.net"
  region: string;
  bucket: string;
  prefix: string;             // ex: "vaultneurone/" -- namespace dans le bucket
  accessKeyId: string;        // stocke chiffre dans pluginData
  secretAccessKey: string;    // stocke chiffre dans pluginData
}

interface WebDAVConfig {
  url: string;                // ex: "https://cloud.example.com/remote.php/dav/files/user/"
  path: string;               // sous-dossier
  username: string;
  password: string;           // stocke chiffre dans pluginData
}

interface FSConfig {
  // Pas de config persistable -- le handle FS est demande a chaque session
  directoryName: string;      // pour affichage uniquement
}
```

### 3.2 Manifest distant (stocke sur le backend)

Chaque investigation sauvegardee a un manifest distant. Le manifest lui-meme est chiffre.

```typescript
interface RemoteManifest {
  version: '1.0.0';
  vaultId: string;
  investigationId: string;      // hash SHA-256 de l'ID reel (opaque)
  createdAt: string;            // ISO 8601
  snapshots: SnapshotEntry[];
}

interface SnapshotEntry {
  snapshotId: string;           // UUID v4
  timestamp: string;            // ISO 8601
  type: 'full' | 'incremental';
  parentSnapshotId: string | null;  // null pour full, ref pour incremental
  chunks: ChunkRef[];
  metadata: EncryptedBlob;      // contient le nombre d'elements, liens, taille -- chiffre
}

interface ChunkRef {
  chunkId: string;              // SHA-256 du contenu chiffre
  path: string;                 // chemin relatif sur le backend
  size: number;                 // taille en octets (chiffre)
  order: number;                // ordre de reassemblage
}
```

### 3.3 Structure sur le backend

```
{prefix}/
  index.enc                         # Liste des investigations (chiffre)
  {inv-hash-1}/
    manifest.enc                    # RemoteManifest chiffre
    snapshots/
      {snapshot-id}/
        chunk-0001.enc
        chunk-0002.enc
        ...
  {inv-hash-2}/
    manifest.enc
    snapshots/
      ...
```

Aucun nom lisible. Le `index.enc`, une fois dechiffre, contient la table de correspondance `investigationId -> inv-hash` et les metadonnees de base (nom, date de derniere sauvegarde).

## 4. Chiffrement

### 4.1 Enveloppe de chiffrement

Chaque chunk est chiffre independamment :

```
┌──────────────────────────────────────┐
│ Header (16 octets)                   │
│  magic: 0x564E (VN)                 │
│  version: 0x01                       │
│  reserved: 0x00                      │
│  iv: 12 octets (nonce AES-GCM)      │
├──────────────────────────────────────┤
│ Ciphertext (variable)                │
│  AES-256-GCM(plaintext, iv, key)     │
├──────────────────────────────────────┤
│ Auth tag (16 octets)                 │
└──────────────────────────────────────┘
```

- Algorithme : AES-256-GCM via Web Crypto API
- IV : 12 octets aleatoires par chunk (crypto.getRandomValues)
- Aucun padding necessaire (GCM est un mode stream)

### 4.2 Derivation de cle (mode standalone)

```
Mot de passe vault
      │
      ▼
PBKDF2-SHA256 (salt 16B, 600k iterations)
      │
      ▼
    VEK (256 bits)
```

Le salt est genere a la creation du vault et stocke dans `VaultConfig.vekSalt`. Un `vekCheck` (HMAC-SHA256 d'une constante connue avec la VEK) permet de verifier le mot de passe sans stocker la cle.

### 4.3 Derivation de cle (mode DEK)

La DEK de ZN est utilisee directement. Si la session ZN est verrouillee, VaultNeurone ne peut ni sauvegarder ni restaurer -- c'est le comportement attendu. VaultNeurone s'inscrit sur `api.encryption.onReady()` et `api.encryption.onLock()`.

### 4.4 Rotation de cle

Un changement de mot de passe vault (mode standalone) ou de DEK (mode DEK) necessite un re-chiffrement de tous les manifests et de l'index. Les chunks de donnees ne sont pas re-chiffres (ils sont immutables et adresses par contenu) -- seule la cle d'enveloppe des manifests change.

Pour gerer cela, les manifests contiennent un champ `keyVersion` et l'index stocke les enveloppes de cle pour chaque version. Lors de la rotation, l'ancienne cle dechiffre les manifests, la nouvelle les re-chiffre.

## 5. Sauvegarde

### 5.1 Sauvegarde complete (full)

1. Verifier que la DEK est disponible (mode DEK) ou demander le mot de passe vault (mode standalone)
2. Produire le snapshot via l'export ZIP de ZN (reutilise `ExportService.exportInvestigation()`)
3. Calculer le SHA-256 de chaque fichier du ZIP
4. Decouper en chunks de 4 Mo
5. Chiffrer chaque chunk
6. Uploader les chunks via l'adaptateur de stockage
7. Mettre a jour le manifest distant
8. Mettre a jour l'index distant
9. Mettre a jour `VaultConfig.lastBackupAt` localement

### 5.2 Sauvegarde incrementale

1. Charger le manifest distant de la derniere sauvegarde
2. Produire le snapshot local
3. Comparer les SHA-256 fichier par fichier avec le snapshot precedent
4. Ne chiffrer et uploader que les chunks modifies ou nouveaux
5. Enregistrer un `SnapshotEntry` de type `incremental` avec `parentSnapshotId`
6. Les chunks inchanges sont references par leur `chunkId` existant (deduplication par contenu)

Le diff porte sur les fichiers JSON (elements, links, views, reports, assets metadata) et les fichiers binaires (assets OPFS). Un fichier JSON modifie entraine le re-upload du fichier complet (pas de diff intra-fichier -- la complexite n'en vaut pas la peine pour des JSON de quelques Mo).

### 5.3 Sauvegarde automatique

Configurable dans les parametres du plugin :

- Intervalle minimum : 15 minutes
- Intervalle par defaut : 60 minutes
- Declenchement : uniquement si l'investigation a ete modifiee depuis le dernier backup (detection via `updatedAt` de l'investigation)
- Condition : navigateur actif (pas en arriere-plan), session deverrouillee
- Notification discrete (toast) a chaque sauvegarde automatique reussie
- En cas d'echec : retry exponentiel (1min, 5min, 15min), puis notification d'erreur et arret jusqu'a intervention manuelle

### 5.4 Retention

Politique de retention configurable :

| Parametre | Defaut | Description |
|-----------|--------|-------------|
| maxFullSnapshots | 5 | Nombre max de sauvegardes completes conservees |
| maxIncrementalsPerFull | 20 | Nombre max d'incrementaux entre deux full |
| forceFullAfterDays | 7 | Force une sauvegarde complete apres N jours d'incrementaux |
| autoCleanup | true | Supprimer automatiquement les anciens snapshots hors retention |

Le nettoyage ne supprime jamais le snapshot le plus recent. Les chunks non references par aucun snapshot sont supprimes (garbage collection).

## 6. Restauration

### 6.1 Lister les investigations disponibles

1. Telecharger et dechiffrer `index.enc`
2. Afficher la liste : nom d'investigation, date du dernier backup, nombre de snapshots
3. L'analyste choisit quelle investigation restaurer et quel snapshot (par defaut le plus recent)

### 6.2 Restaurer un snapshot

1. Telecharger et dechiffrer le manifest de l'investigation
2. Resoudre la chaine de snapshots (si incremental : remonter jusqu'au full parent)
3. Telecharger les chunks necessaires
4. Dechiffrer et reassembler
5. Importer via le service d'import ZN existant (`ImportService.importInvestigation()`)

### 6.3 Gestion des conflits

Si l'investigation existe deja localement et a ete modifiee depuis le dernier backup :

| Situation | Comportement |
|-----------|-------------|
| Locale plus recente que le backup | Proposer : "Ecraser le local" ou "Garder le local" ou "Importer comme copie" |
| Backup plus recent que le local | Proposer : "Restaurer" ou "Importer comme copie" |
| Meme timestamp | Comparer les hashes. Si identiques, rien a faire. Sinon, proposer les memes options. |

L'option "Importer comme copie" cree une nouvelle investigation avec un suffixe " (restauration YYYY-MM-DD)". C'est toujours l'option la plus sure.

Pas de merge automatique. La fusion de deux etats d'investigation est un probleme de CRDT qui depasse le scope de ce plugin. Si l'analyste a besoin de fusionner, il le fait manuellement avec les deux investigations ouvertes cote a cote.

## 7. Interface utilisateur

### 7.1 Slots utilises

| Slot | Usage |
|------|-------|
| `home:card` | Carte VaultNeurone sur la page d'accueil (configuration, statut global) |
| `home:actions` | Bouton "Restaurer depuis le vault" sur la page d'accueil |
| `panel:right` | Onglet "Vault" dans le panneau lateral (historique des backups de l'investigation courante) |
| `header:right` | Indicateur de statut (icone avec badge : vert = a jour, orange = backup en cours, rouge = echec) |
| `contextMenu:canvas` | "Sauvegarder dans le vault" |
| `keyboard:shortcuts` | Ctrl+Shift+S : sauvegarde manuelle |
| `export:hooks` | Inclure les metadonnees vault dans l'export ZIP |
| `import:hooks` | Proposer de reconfigurer le vault apres import |
| `app:global` | Service d'arriere-plan (scheduler, monitoring de connectivite) |

### 7.2 Page de configuration (via `onConfigure` de home:card)

Modale de configuration en 3 etapes :

**Etape 1 -- Choix du backend**
Trois cartes : S3-compatible, WebDAV, Dossier local. Selection d'une seule.

**Etape 2 -- Configuration du backend**
Formulaire specifique au backend choisi. Bouton "Tester la connexion" qui verifie les credentials et l'acces en ecriture.

**Etape 3 -- Chiffrement et automatisation**
- Mode de chiffrement (DEK si disponible, standalone sinon -- avec explication claire)
- Mot de passe vault (mode standalone uniquement)
- Activer/desactiver la sauvegarde automatique
- Intervalle

### 7.3 Panneau lateral (panel:right)

Contenu de l'onglet Vault quand une investigation est ouverte :

- Statut : "Derniere sauvegarde il y a 23 minutes" ou "Jamais sauvegardee"
- Bouton "Sauvegarder maintenant"
- Liste des snapshots (date, type full/incremental, taille)
- Bouton "Restaurer" par snapshot
- Bouton "Supprimer" par snapshot (avec confirmation)
- Indicateur de progression pendant upload/download

### 7.4 Indicateur header

Icone `CloudUpload` (Lucide) avec badge de statut :

| Etat | Badge | Tooltip |
|------|-------|---------|
| A jour | Vert (check) | "Toutes les enquetes sont sauvegardees" |
| Backup en cours | Orange (loader anime) | "Sauvegarde en cours..." |
| Modifications non sauvegardees | Jaune (point) | "3 enquetes avec des modifications non sauvegardees" |
| Erreur | Rouge (x) | "Echec de la derniere sauvegarde -- cliquer pour details" |
| Non configure | Gris (slash) | "VaultNeurone non configure" |

## 8. Adaptateurs de stockage

### 8.1 Interface commune

```typescript
interface StorageAdapter {
  // Test de connectivite et permissions
  testConnection(): Promise<{ ok: boolean; error?: string }>;

  // Operations sur les objets
  put(path: string, data: ArrayBuffer): Promise<void>;
  get(path: string): Promise<ArrayBuffer>;
  delete(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;

  // Listage (pour garbage collection)
  list(prefix: string): Promise<string[]>;

  // Metadata
  getSize(path: string): Promise<number>;
}
```

### 8.2 S3Adapter

Utilise le AWS SDK v3 pour navigateur (@aws-sdk/client-s3). Le SDK est bundle avec le plugin (pas de dependance sur ZN core).

Particularites :
- Multipart upload pour les chunks > 5 Mo (seuil S3)
- Retry automatique avec backoff exponentiel
- Support des endpoints S3-compatibles (OVH Object Storage, Scaleway, MinIO)
- Les credentials ne sont jamais envoyes au serveur ZN -- ils restent dans le navigateur

CORS : le bucket S3 doit etre configure pour autoriser les requetes depuis l'origine de ZN. La documentation du plugin inclut les configurations CORS pour chaque provider.

### 8.3 WebDAVAdapter

Requetes HTTP directes (PUT, GET, DELETE, PROPFIND, MKCOL).

Particularites :
- Authentification Basic (credentials en header Authorization)
- Creation recursive des repertoires (MKCOL)
- Gestion du CORS : Nextcloud necessite un header specifique (`OCS-APIREQUEST: true`)
- Limitation : certains serveurs WebDAV ont des limites de taille par requete. Le chunking s'adapte.

### 8.4 FSAdapter

Utilise la File System Access API (`showDirectoryPicker`).

Particularites :
- Le handle de repertoire n'est pas persistable entre les sessions (securite navigateur). L'analyste doit re-selectionner le repertoire a chaque ouverture de session.
- Permission `readwrite` demandee au premier acces.
- Fonctionne avec une cle USB, un disque externe, un dossier local, un dossier synchronise (Syncthing, Nextcloud client).
- Fallback : si la File System Access API n'est pas disponible (Firefox), le backend FS est desactive.

## 9. Securite

### 9.1 Modele de menace

| Menace | Mitigation |
|--------|-----------|
| Serveur de stockage compromis | Donnees chiffrees AES-256-GCM, cle jamais sur le serveur |
| Credentials stockes en clair dans IndexedDB | Credentials chiffres via le systeme pluginData de ZN (beneficie du chiffrement at-rest si actif) |
| Homme du milieu | HTTPS obligatoire pour S3 et WebDAV. Certificat verifie par le navigateur. |
| Brute force du mot de passe vault | PBKDF2 600k iterations. Rate limiting implicite (cote client). |
| Exfiltration via un plugin malveillant | VaultNeurone n'expose aucune API. Les credentials ne sont accessibles que par le plugin lui-meme via sa cle pluginData. |
| Perte du mot de passe vault | Les donnees sont irrecuperables. C'est un choix delibere -- pas de backdoor. Documentation claire a ce sujet. |
| Snapshot corrompu | Verification SHA-256 de chaque chunk au download. Si un chunk est corrompu, restauration en echec avec identification du chunk problematique. |

### 9.2 Ce que le serveur voit

- Des fichiers avec des noms hexadecimaux
- Des tailles de fichiers
- Des dates d'acces/modification (metadata S3/WebDAV)
- Le volume total de stockage

Le serveur ne peut pas determiner :
- Le nombre d'investigations
- Le nom d'une investigation
- Le contenu ou la structure du graphe
- Le nombre d'elements ou de liens
- Les dates reelles des donnees

### 9.3 Credentials

Les credentials backend (accessKeyId, secretAccessKey, password WebDAV) sont stockes dans `pluginData` avec la cle `vault-config`. Si le chiffrement at-rest ZN est actif, ils sont automatiquement chiffres par le middleware Dexie. Si le chiffrement est inactif, ils sont stockes en clair dans IndexedDB -- le plugin affiche un avertissement dans la configuration.

## 10. Gestion d'erreurs

| Erreur | Comportement |
|--------|-------------|
| Perte de connectivite pendant l'upload | Pause, retry automatique a la reconnexion. Les chunks deja uploades ne sont pas re-envoyes. |
| Bucket/dossier inexistant | Erreur claire a la configuration. Proposition de creer le dossier (WebDAV/FS). |
| Credentials invalides | Erreur a la configuration. Pas de retry en boucle. |
| Espace de stockage insuffisant | Detection avant upload (HEAD sur le quota si disponible). Erreur explicite. |
| Snapshot inconsistant | Verification d'integrite post-download. Si echec, proposer le snapshot precedent. |
| Session ZN verrouillee pendant un backup auto | Backup suspendu, reprise apres deverrouillage. |
| Backend lent (timeout) | Timeout configurable (defaut 30s par chunk). Retry avec backoff. Max 3 retries par chunk. |

## 11. Performance

### 11.1 Objectifs

| Metrique | Cible |
|----------|-------|
| Sauvegarde incrementale (investigation < 1000 elements, pas de nouveaux assets) | < 10s |
| Sauvegarde complete (investigation 5000 elements, 100 Mo d'assets) | < 5 min |
| Restauration complete (meme profil) | < 5 min |
| Impact memoire du scheduler en arriere-plan | < 5 Mo |

### 11.2 Optimisations

- Deduplication par contenu (SHA-256) : un asset identique entre deux investigations n'est stocke qu'une fois dans le vault
- Upload parallele : jusqu'a 3 chunks simultanement (configurable)
- Compression : les JSON sont compresses (gzip) avant chiffrement. Les assets binaires ne sont pas compresses (deja compresses en general).
- Cache local des hashes : evite de recalculer les SHA-256 si le fichier n'a pas change (compare `updatedAt`)

## 12. Limites connues

- Pas de synchronisation bidirectionnelle temps reel. VaultNeurone est un outil de backup/restore, pas un outil de sync multi-postes. Pour la collaboration, utiliser le relay WebSocket de ZN.
- Le backend FS (File System Access API) n'est pas disponible sur Firefox. L'UI le desactive proprement.
- Les sauvegardes automatiques ne fonctionnent que tant que l'onglet ZN est ouvert. Pas de Service Worker pour le backup en arriere-plan (les Service Workers n'ont pas acces a IndexedDB de maniere fiable pour les gros volumes).
- La taille maximale d'une investigation sauvegardable depend du stockage disponible cote backend. Pas de limite cote plugin.
- Le merge de deux etats divergents n'est pas supporte. Restauration = ecrasement ou copie.

## 13. Nouveaux slots requis dans ZN core

VaultNeurone fonctionne avec les slots existants. Aucun nouveau slot n'est necessaire dans ZN core.

Cependant, deux evolutions de l'API plugin seraient benefiques (non bloquantes -- VaultNeurone peut fonctionner sans) :

**1. Evenement `investigation:changed`** : Un callback dans l'API plugin notifie quand une investigation est modifiee. Actuellement, VaultNeurone doit poll `updatedAt` via le store. Un evenement serait plus propre.

**2. Acces a `ExportService` depuis l'API plugin** : Actuellement, le service d'export n'est pas expose dans `api`. VaultNeurone doit reimplementer la logique de serialisation. Exposer `exportInvestigation(id): Promise<Blob>` dans l'API simplifierait considerablement le code.

Ces deux points peuvent etre traites comme des evolutions de l'API plugin, pas comme des pre-requis.

## 14. Licence et distribution

VaultNeurone est distribué sous EUPL-1.2, sans clé de licence ni restriction de fonctionnalités. Le stockage n'est pas inclus : l'analyste fournit son propre backend (BYOS).

Le stockage n'est pas fourni par YPSI SAS. C'est un choix delibere : pas de responsabilite de sous-traitant, pas de risque RGPD sur les donnees hebergees, pas de cout d'infrastructure.

La documentation inclut des guides de configuration pas a pas pour les backends recommandes : OVH Object Storage (a partir de 0.01 EUR/Go/mois), Nextcloud auto-heberge, MinIO sur NAS.

## 15. Roadmap d'implementation

### Phase 1 -- MVP (4-6 semaines)

- Adaptateur S3 uniquement
- Sauvegarde complete (pas d'incremental)
- Chiffrement mode standalone
- UI : configuration, sauvegarde manuelle, restauration, panneau lateral
- Pas de sauvegarde automatique

### Phase 2 -- Robustesse (3-4 semaines)

- Sauvegarde incrementale
- Sauvegarde automatique avec scheduler
- Mode DEK (integration chiffrement ZN)
- Indicateur header
- Retention et garbage collection

### Phase 3 -- Backends additionnels (2-3 semaines)

- Adaptateur WebDAV
- Adaptateur File System Access API
- Tests multi-backends

### Phase 4 -- Polish (2 semaines)

- Documentation utilisateur (guides BYOS par provider)
- Gestion avancee des erreurs et retry
- Tests E2E
- Internationalisation (fr, en)
