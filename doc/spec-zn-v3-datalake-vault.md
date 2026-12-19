# Spec : le DataLake de la v3 dans l'API plugin (sauvegarde et restauration)

Évolutions de ZeroNeurone demandées par VaultNeurone pour que la sauvegarde et la restauration d'un dossier couvrent aussi son DataLake.

Date : 2026-12-18.

Code de référence :
- ZN : branche `v3`, 3.0.0, commit `a8d7cfe5` ;
- VaultNeurone : 1.1.0, branche `fix/v3-compat`.

## 1. Constat

En v3, l'API plugin dont se sert VaultNeurone n'a que des ajouts. Le plugin se charge, et le graphe de travail se sauvegarde et se restaure comme en v2.

Ce qui change, c'est le contenu de l'archive. `api.services.exportDossier()` appelle `exportToZip()` sans option. La masse importée (le DataLake) est donc incluse, dans le dossier `imported/` du ZIP (`massArchive.ts`). VaultNeurone la sauvegarde sans rien faire de spécial : il découpe le ZIP entrée par entrée, quels que soient les noms.

Trois points empêchent la restauration et la détection des changements de suivre. VaultNeurone ne peut pas corriger R1 et R2 de son côté. Pour R3, il dispose d'un repli partiel (§4).

| # | Point | Effet pour l'utilisateur |
|---|---|---|
| R1 | `importDossier({ replace: true })` ne vide pas le DataLake | Une restauration qui écrase un dossier garde l'ancien DataLake et ignore celui de la sauvegarde |
| R2 | `importDossier` ne transmet pas `askMove` | Sur une installation venue de la v2, le DataLake de la sauvegarde est abandonné |
| R3 | Une écriture dans le DataLake ne signale rien | La sauvegarde automatique et le badge d'état ne voient pas qu'un DataLake a changé |

Depuis la branche `fix/v3-compat`, VaultNeurone affiche les avertissements que l'import renvoie. Les cas R1 et R2 se voient donc. Les trois points sont maintenant traités dans ZN v3 (§2, §3, §4), et VaultNeurone s'appuie sur l'événement et sur `lakeChangedAt` (§4).

## 2. R1 : vider le DataLake quand `replace` est demandé

**Statut : fait dans ZN v3** (branche `fix/v3-import-replace-datalake`, commit `27d4bbd0`, le 2026-12-18). Détail et écarts dans `doc/spec-zn-importdossier-replace-datalake.md` §7.

Spec détaillée : `doc/spec-zn-importdossier-replace-datalake.md`. Elle fait foi ; cette section en garde le résumé.

### Code actuel

`src/plugins/pluginAPI.ts`, `services.importDossier` :

```ts
} else if (options?.replace) {
  // Clear existing content but keep the dossier shell (same ID)
  await storage().dossier(dossierId).clear();
  await fileService.deleteDossierAssets(dossierId);
  await db.pluginData.where({ dossierId }).delete();
}
```

`DossierStorage.clear()` (`src/db/neuronedbStorage.ts:626`) ne parcourt que `TABLE_NAMES` : `elements`, `links`, `views`, `reports`, `canvasTabs`, `savedQueries` et `comments`. Les collections `imported*` restent.

`restoreMassFromZip()` (`src/services/massArchive.ts:196-201`) saute alors chaque collection déjà présente (`skipped`). Seul l'avertissement `archive.massSkipped` le signale.

On obtient le graphe de la sauvegarde avec le DataLake local. Ce mélange ne correspond à aucun état réel du dossier.

Ne pas écraser un DataLake présent est un choix de ZN : `importMass` ne charge la masse que dans un dossier qui n'en a aucune collection, et `importDataLakeZip` refuse avec `DataLakePresentError`. Ce choix protège un import qui fusionne. La demande ne le remet pas en cause : elle ajoute une exception pour `replace: true`, où l'appelant demande explicitement de remplacer tout le contenu du dossier.

### Demande

Quand `replace` est vrai, vider aussi le DataLake du dossier, s'il en a un :

```ts
} else if (options?.replace) {
  await storage().dossier(dossierId).clear();
  // Its DataLake too: a replacing import restores the archive's, not a mix
  const [{ withExistingDossierBase }, { massCollections }] = await Promise.all([
    import('../db/storageSelect'), import('../services/massArchive'),
  ]);
  await withExistingDossierBase(dossierId, async (base) => {
    // The collections an export puts in imported/: those a restore would skip
    for (const { name } of await massCollections(base)) await base.dropCollection(name);
    dossierMassChanged(dossierId);
  });
  await fileService.deleteDossierAssets(dossierId);
  await db.pluginData.where({ dossierId }).delete();
}
```

`emptyDataLake()` (`src/services/dataLakeEmpty.ts:10`) ne supprime que `importedLinks`, `importedElements`, `importedMeta` et `importedLayout`. Il laisse `importedIslands`, que l'export met dans l'archive : cette collection serait encore sautée.

Il faut donc supprimer exactement les collections que l'export met dans `imported/`, c'est-à-dire celles de `massCollections()` (`src/services/massArchive.ts:127`), sans en reprendre une liste à la main. Ce sont toutes les collections de la base, sauf les tables du graphe et les collections internes (`INTERNAL_COLLECTION_NAMES`, dont `znMeta`).

### Test

Prendre un dossier avec un DataLake A et l'exporter. Remplacer le DataLake par B. Appeler `importDossier(zip, { targetDossierId, replace: true })`. On doit retrouver A, et `warnings` ne doit pas contenir `archive.massSkipped`.

## 3. R2 : passer le dossier au nouveau stockage pendant `importDossier`

**Statut : fait dans ZN v3** (branche `feat/v3-import-askmove`, commit `4c224fb9`, le 2026-12-18), conforme à la demande ci-dessous. Sans l'option, ZN pose la question de sa fenêtre d'import, avec les mêmes textes, par-dessus la fenêtre du plugin. Une fenêtre fermée vaut un refus. Rien à changer dans VaultNeurone.

### Code actuel

`importDossier` appelle `importService.importFromZip(file, dossierId, options?.positionOffset)` sans `askMove`.

`baseReady()` (`importService.ts`) renvoie donc `false` dès que `needsMove(dossierId)` est vrai. La masse est abandonnée avec l'avertissement `archive.massNotMoved`.

`needsMove()` vaut vrai quand le dossier n'a pas de base et que l'utilisateur n'a pas accepté le déplacement (`agreed()`). `agreed()` est vrai sur une installation neuve, où Dexie est vide. Le cas concerne donc une installation venue de la v2, avant que l'utilisateur accepte le nouveau stockage. C'est justement le profil d'un utilisateur qui restaure une sauvegarde faite en v2 ou en v3 sur un autre poste.

### Demande

Ajouter une option à `importDossier` :

```ts
importDossier(blob, {
  targetDossierId?: string;
  positionOffset?: { x: number; y: number };
  suffix?: string;
  replace?: boolean;
  /**
   * The archive has a DataLake and the dossier is in the former storage:
   * called to ask whether to move it first. Absent: ZN asks with its own
   * dialog (the one of ImportModal). Returns false: the DataLake is left
   * out, with the warning archive.massNotMoved.
   */
  askMove?: () => Promise<boolean>;
})
```

Par défaut, quand l'option est absente, ZN montre la même question que l'`ImportModal` (`src/components/modals/ImportModal.tsx:138`). Une restauration lancée par l'utilisateur dans un plugin doit se comporter comme un import ZIP fait dans ZN.

VaultNeurone n'a pas besoin de passer l'option.

### Test

Sur une base Dexie qui contient un dossier v2 et sans consentement enregistré, appeler `importDossier(zipAvecMasse)` :
- question acceptée : la masse est importée ;
- question refusée : `warnings` contient `archive.massNotMoved`.

## 4. R3 : signaler les changements du DataLake

**Statut : fait dans ZN v3** (branche `feat/v3-datalake-changed-event`, commit `97c7f93c`, le 2026-12-18). Les deux ajouts sont faits, avec trois précisions :
- l'événement porte `meta: { change: 'rows' | 'corrected', at }` (`at` en ms) au lieu de `{ rows }` ;
- les corrections de lignes sont couvertes (`change: 'corrected'`, annuler et rétablir en `origin: 'undo'`) ;
- `lakeChangedAt` est local au poste : retiré à l'export, comme `importedFiles`, et sans effet sur `updatedAt`.

**Côté VaultNeurone : fait** (branche `feat/zn-v3-lake-event`, le 2026-12-19) :
- le badge, la sauvegarde automatique et « Tout sauvegarder » comparent à la dernière sauvegarde la plus récente des dates `updatedAt` et `lakeChangedAt` (`src/services/lastChange.ts`). Le badge lit `currentDossier.lakeChangedAt` dans le store, que ZN tient à jour ;
- la sauvegarde automatique écoute `dossier:dataLakeChanged` comme `dossier:updated`, et part 30 s après le changement. Avant la v3, l'événement n'existe pas et n'arrive jamais : rien à tester ;
- `lakeWatcher` est retiré, avec l'accès à `api.datalake` et la clé `lake-changed-at` de `pluginData` (une valeur déjà écrite reste, et n'est plus lue). Il ne servait qu'aux builds v3 qui avaient `api.datalake` sans l'événement ;
- correction liée : après une restauration qui écrase le même dossier (même id) avec son dernier instantané, `lastBackupAt` prend l'heure de fin de restauration. Avant, le renommage (`updatedAt`) puis le chargement du DataLake (`lakeChangedAt`) faisaient voir le dossier comme modifié, et la sauvegarde automatique le renvoyait. Une copie, un dossier recréé sous un autre id ou un instantané plus ancien gardent la date de l'instantané, et restent à sauvegarder ;
- autre correction liée : la sauvegarde automatique ne part plus pendant une restauration dans l'onglet (`src/services/restoreGuard.ts`). Sinon, l'événement émis en cours d'import pouvait la lancer 30 s plus tard sur un dossier à moitié chargé. Elle réessaie 30 s après ;
- e2e `tools/e2e-zn-v3/run.mjs` : 22/22 contre ZN `v3` (`cd3887a6`), dont `lakeChangedAt` lu par `dossierRepository.getAll()`, le badge encore « non sauvegardé » après rechargement, et le dossier à jour après restauration.

### Code actuel

Importer, corriger ou supprimer des lignes du DataLake (`massImport`, `dataLakeEdit`, `dataLakeEmpty`, `api.datalake`) ne change pas `dossier.updatedAt`.

La liste `PluginEventType` (`src/plugins/pluginEventBus.ts`) n'a pas d'événement pour le DataLake. Seul `dossier:imported` part quand la masse arrive dans un ZIP importé par l'`ImportModal` ou par `importDossier`. Un import de DataLake par l'import par colonnes (`JsonMappingImportModal`), une correction ou une suppression n'émettent rien sur ce bus.

VaultNeurone repère un dossier à sauvegarder en comparant `updatedAt` à la date de sa dernière sauvegarde, et en écoutant `dossier:updated`. Un dossier dont seul le DataLake a changé reste « à jour » : ni la sauvegarde automatique, ni le badge, ni « Tout sauvegarder » ne le reprennent.

### Repli côté VaultNeurone (retiré le 2026-12-19)

`api.datalake.onChange(dossierId, cb)` (`src/plugins/pluginDataLake.ts:527`) appelle `cb` à chaque appel de `dossierMassChanged()` pour le dossier.

VaultNeurone y a accès s'il a la permission `datalake:read`. C'est le cas si le `plugins/manifest.json` du déploiement est en v1 (sans `manifestVersion`), ou en v2 avec `trust: "trusted"`, car `resolvePermissions()` donne alors toutes les permissions. En v2 `community`, il faut déclarer `datalake:read` : les permissions par défaut (`DEFAULT_COMMUNITY_PERMISSIONS`) ne la contiennent pas.

VaultNeurone l'a fait de la branche `fix/v3-compat` jusqu'au 2026-12-19 (`src/services/lakeWatcher.ts`, retiré depuis). Il notait la date du dernier changement du DataLake dans son `pluginData` (`lake-changed-at`), et la comparait à sa dernière sauvegarde. Limites :
- il faut s'abonner dossier par dossier (`onChange` prend un `dossierId`) ;
- seuls les changements faits dans cet onglet pendant que le plugin tourne sont vus ;
- seuls les chemins d'écriture qui appellent `dossierMassChanged()` sont vus. C'est le cas de l'import par colonnes (`JsonMappingImportModal`), de l'import d'une archive DataLake, du vidage et de la suppression de lignes (`ImportedDataPanel`, `QueryMassResults`), de la récupération d'une base (`DossierRecovery`) et des écritures de `api.datalake`.
- **les corrections de lignes ne sont pas vues** : `DataLakeElementEditor`, `DataLakeBulkEditModal` et `dataLakeEdit.ts` n'appellent pas `dossierMassChanged()`. Les y ajouter, ou émettre l'événement demandé ci-dessous, les couvrirait.

### Demande

Deux ajouts, qui répondent chacun à un cas :

1. **Un champ `lakeChangedAt?: Date` sur l'enregistrement du dossier** (`db.dossiers`). Il est mis à jour à chaque écriture qui change le DataLake du dossier. Il sert quand le plugin n'était pas à l'écoute : un autre onglet, un import pendant que la sauvegarde automatique était en pause, ou un dossier fermé.
   - Ce n'est pas `updatedAt`, pour garder le choix fait avec `setHiddenInDiscreet` : le dossier ne doit pas remonter dans la liste pour une écriture qui ne touche pas son graphe.
   - Si remonter est voulu, `updatedAt` peut suffire, et ce champ n'est plus utile.
2. **Un événement `dossier:dataLakeChanged`** (`dossierId`, `meta: { rows?: number }`), émis là où `dossierMassChanged()` est appelé pour un dossier. Pas pour un référentiel : `lakeKey(…, { kind: 'referential' })`.

VaultNeurone comparera alors `max(updatedAt, lakeChangedAt)` à la date de sa dernière sauvegarde, et écoutera les deux événements.

Avec le repli ci-dessus, la demande devient moins urgente. Elle reste utile pour les changements faits hors de l'écoute du plugin, et pour ne pas dépendre d'un abonnement par dossier.

## 5. À discuter (pas demandé pour l'instant)

### 5.1 Taille des archives

En v3, une archive avec masse peut atteindre 2 Go compressés et 16 Go décompressés (`ZIP_LIMITS.MAX_ZIP_SIZE_WITH_MASS`, `MAX_DECOMPRESSED_SIZE_WITH_MASS`).

`exportDossier()` renvoie un seul `Blob`. VaultNeurone le lit en entier (`blob.arrayBuffer()`), puis décompresse chaque entrée en mémoire pour la hacher (`backupService.ts:68-77`). Sur un gros DataLake, l'onglet risque de manquer de mémoire. Ce risque n'a pas été mesuré.

Piste côté ZN : un export entrée par entrée, sans ZIP, qui évite de compresser puis de décompresser :

```ts
exportDossierEntries(dossierId, onEntry: (name: string, data: Uint8Array) => Promise<void>): Promise<void>
```

L'import symétrique serait à prévoir. À décider après une mesure sur un DataLake réel.

### 5.2 Référentiels (DataLakes partagés)

Un référentiel (`znref-<uuid>`, `docs/datalake-commun-v1.md`) n'est pas dans l'export d'un dossier : l'archive ne fait que le nommer (`ExportData.referentials`). VaultNeurone ne le sauvegarde donc pas.

Restauré sur un autre poste, un dossier garde les éléments copiés d'un référentiel, mais pas le référentiel lui-même. L'import le signale avec `archive.referentialsMissing`.

Le couvrir demanderait de lister et d'exporter les référentiels (`dataLakeArchive.ts` sait déjà produire l'archive d'un DataLake seul). Ce serait une fonction nouvelle de VaultNeurone, hors de la compatibilité.
