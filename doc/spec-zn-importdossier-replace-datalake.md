# Spec : `importDossier({ replace: true })` remplace aussi le DataLake du dossier

Évolution de ZeroNeurone demandée par VaultNeurone. Elle détaille le point R1 de `doc/spec-zn-v3-datalake-vault.md` §2.

Date : 2026-12-18.

Code de référence :
- ZN : branche `v3`, 3.0.0, commit `a8d7cfe5` ;
- VaultNeurone : `main`, merge `920b247`.

## 1. Constat

`api.services.importDossier(blob, { targetDossierId, replace: true })` doit remplacer tout le contenu d'un dossier par celui de l'archive, en gardant le même identifiant. VaultNeurone l'appelle ainsi quand l'utilisateur choisit « Écraser le local » à la restauration.

En v3, le graphe est remplacé, mais le DataLake ne l'est pas.

Le test `tools/e2e-zn-v3/run.mjs` de VaultNeurone le montre dans ZN v3 :

1. sauvegarde d'un dossier dont le DataLake a 2 éléments ;
2. ajout d'un 3e élément au DataLake ;
3. restauration de la sauvegarde avec `replace: true` ;
4. résultat : le DataLake a toujours 3 éléments, et l'import renvoie l'avertissement « DataLake déjà présent : importedElements, importedLinks, importedMeta ».

On obtient le graphe de la sauvegarde avec le DataLake local. Ce mélange ne correspond à aucun état réel du dossier.

### Cause

`src/plugins/pluginAPI.ts`, `services.importDossier` :

```ts
} else if (options?.replace) {
  // Clear existing content but keep the dossier shell (same ID)
  await storage().dossier(dossierId).clear();
  await fileService.deleteDossierAssets(dossierId);
  await db.pluginData.where({ dossierId }).delete();
}
```

- `DossierStorage.clear()` (`src/db/neuronedbStorage.ts:626`) ne parcourt que `TABLE_NAMES` : `elements`, `links`, `views`, `reports`, `canvasTabs`, `savedQueries` et `comments`. Les collections du DataLake restent dans la base.
- `restoreMassFromZip()` (`src/services/massArchive.ts:196-201`) saute ensuite chaque collection de l'archive déjà présente dans la base (`skipped`). `importMass()` en fait l'avertissement `archive.massSkipped`.

Ne pas écraser un DataLake présent est un choix voulu de ZN : il protège un import qui fusionne. `importDataLakeZip()` refuse de même avec `DataLakePresentError`. Cette spec ne change pas ce choix. Elle ajoute une exception pour `replace: true`, où l'appelant demande explicitement de remplacer tout le contenu.

## 2. Comportement attendu

| Cas | Attendu |
|---|---|
| `replace: true`, l'archive a un DataLake | Après l'import, le DataLake du dossier est exactement celui de l'archive. Pas d'avertissement `archive.massSkipped`. |
| `replace: true`, l'archive n'a pas de DataLake | Après l'import, le dossier n'a plus de DataLake. |
| `replace: true`, le dossier n'a pas encore de base NeuroneDB (dossier resté dans Dexie) | Rien à supprimer. L'import se comporte comme aujourd'hui. |
| `replace: true`, la base du dossier est tenue par un autre onglet | `importDossier` rejette **avant toute suppression** : graphe, DataLake, médias et `pluginData` restent intacts. |
| `replace` absent ou `false` | Inchangé : le DataLake présent est conservé, avec l'avertissement actuel. |
| Import par l'`ImportModal` de ZN | Inchangé : elle n'utilise pas ce chemin. |

## 3. Modification proposée

### 3.1 Une fonction qui vide la masse d'un dossier

Dans `src/services/massArchive.ts`, à côté de `massCollections()` :

```ts
/**
 * Drops every collection of the dossier's imported mass: those an export
 * puts in imported/ (massCollections), so that a restore of an archive
 * finds none of them present. Nothing when the dossier has no base.
 * Returns the number of collections dropped.
 */
export async function dropDossierMass(dossierId: DossierId): Promise<number> {
  const { withExistingDossierBase } = await import('../db/storageSelect');
  const dropped = await withExistingDossierBase(dossierId, async (base) => {
    const names = (await massCollections(base)).map((c) => c.name);
    for (const name of names) await base.dropCollection(name);
    return names.length;
  });
  return dropped ?? 0;
}
```

Elle doit supprimer **exactement** `massCollections(base)`, et ne pas réutiliser `emptyDataLake()` (`src/services/dataLakeEmpty.ts:10`) :
- `emptyDataLake()` ne supprime que `importedLinks`, `importedElements`, `importedMeta` et `importedLayout` ;
- elle laisse `importedIslands`, que l'export met dans l'archive : cette collection serait encore sautée à la restauration ;
- `massCollections()` prend toutes les collections de la base, sauf les tables du graphe et les collections internes (`INTERNAL_COLLECTION_NAMES`, dont `znMeta`). C'est l'ensemble que l'export écrit, donc celui que la restauration doit trouver vide.

À vérifier à l'implémentation : que le handle donné par `withExistingDossierBase()` expose `collections()` et `dropCollection()`. `emptyDataLake()` utilise déjà `dropCollection()` sur la base d'un dossier.

### 3.2 L'appel dans `importDossier`

```ts
} else if (options?.replace) {
  // Clear existing content but keep the dossier shell (same ID), its DataLake
  // included: a replacing import restores the archive's DataLake, not a mix
  // (restoreMassFromZip skips the collections already present)
  await storage().dossier(dossierId).clear();
  if (await dropDossierMass(dossierId)) forgetDossierLake(dossierId);
  await fileService.deleteDossierAssets(dossierId);
  await db.pluginData.where({ dossierId }).delete();
}
```

L'ordre ne change pas le cas « base tenue par un autre onglet » : `storage().dossier(dossierId).clear()` a besoin de la base et rejette en premier, avant toute suppression. Ce point est à confirmer par le test du §5.

### 3.3 Ce que l'onglet oublie du DataLake supprimé

`forgetDossierLake()` fait ce que fait déjà le vidage du DataLake depuis le panneau (`ImportedDataPanel.tsx:432-436`) :

```ts
function forgetDossierLake(dossierId: string): void {
  // The dossier open here: its DataLake views and query read nothing any more
  if (_useDossierStore.getState().currentDossier?.id === dossierId) {
    useImportedZone.getState().close();
    useMassQuery.getState().clear();
    useTabStore.getState().setDataLake(null);
  }
  // Caches of its size and queries, and api.datalake.onChange
  dossierMassChanged(dossierId);
}
```

En pratique, VaultNeurone restaure depuis l'accueil. Mais l'API ne l'impose pas, et un dossier ouvert ne doit pas garder des vues sur des collections supprimées.

### 3.4 Prévenir après le chargement de la masse

`importMass()` (`src/services/importService.ts:533`) n'appelle pas `dossierMassChanged()` une fois la masse de l'archive chargée. Seul `importDataLakeZip()` le fait (ligne 514).

Les caches de taille et de requêtes du dossier, et `api.datalake.onChange`, ne sont donc pas prévenus de la masse restaurée. Le défaut existe déjà aujourd'hui pour tout import ZIP avec masse, mais le remplacement le rend visible : le DataLake vient d'être vidé, et les vues de l'onglet le croiraient vide.

Demande : appeler `dossierMassChanged(dossierId)` à la fin de `importMass()`, dès que `restored.docs > 0`, comme le fait `importDataLakeZip()`. La correction vaut aussi pour l'`ImportModal`.

### 3.5 Signaler le nouveau comportement aux plugins

Ajouter un drapeau dans `pluginAPI.features` :

```ts
/** importDossier({ replace: true }) replaces the dossier's DataLake too (ZN 3.0.x+) */
importReplacesDataLake: true,
```

Le sens de `replace` change pour un plugin qui l'utilisait déjà : son DataLake local disparaît désormais. Le drapeau lui permet de le savoir, et VaultNeurone pourra adapter le texte de sa confirmation « Écraser le local ».

## 4. Points à décider

**D1. Les fichiers importés notés sur le dossier (`dossier.importedFiles`).**
- `importedFiles.ts` les garde en local seulement : jamais exportés, jamais partagés. Ils servent à comparer l'empreinte d'un fichier importé avec celle notée à l'export.
- Après un remplacement, la liste décrit des fichiers dont le contenu a été supprimé.
- Recommandation : la vider avec `replace: true`, puisque tout le contenu est remplacé. Autre possibilité : la laisser, si elle doit garder la trace de ce que l'analyste a importé sur ce poste.

**D2. Supprimer avant d'avoir vérifié l'archive.**
- Aujourd'hui, le graphe est vidé avant que `importFromZip()` lise l'archive. Une archive illisible ou refusée laisse le dossier vide.
- Avec cette spec, le DataLake est vidé lui aussi. Il peut contenir des millions de lignes, longues à réimporter.
- Recommandation : avant toute suppression, charger le ZIP, lire `dossier.json` et le manifeste de masse (`readMassManifest()`), et contrôler les limites (`maxArchiveBytes()`). Cela peut faire l'objet d'une évolution séparée, mais elle devient plus importante avec cette spec.

**D3. Le compteur du DataLake gardé à la fermeture (`storageBases.lake`).**
- La liste des dossiers l'affiche quand la base est fermée (`dossierRepository.getStats()`).
- À vérifier : qu'il est bien recalculé à la fermeture qui suit le remplacement, et qu'il ne garde pas l'ancien nombre.

## 5. Tests

### Unitaires (ZN)

Dans `src/plugins/pluginDataLake.test.ts`, ou dans un nouveau `importDossier.replace.test.ts` :

1. Un dossier a un DataLake A (2 éléments). Exporter le dossier, écrire un 3e élément, puis appeler `importDossier(zip, { targetDossierId, replace: true })`. On doit compter 2 éléments, et `warnings` ne doit pas contenir `archive.massSkipped`.
2. Restaurer, avec `replace: true`, l'archive d'un dossier sans DataLake dans un dossier qui en a un. Le DataLake doit être vide, et `api.datalake.available()` doit renvoyer `'empty'`.
3. Une archive avec `importedIslands` doit retrouver cette collection après restauration. C'est le test de non-régression pour la différence avec `emptyDataLake()`.
4. Sans `replace`, comportement inchangé : le DataLake présent est conservé, avec l'avertissement `archive.massSkipped`.
5. Un abonné à `api.datalake.onChange(dossierId)` est appelé après le chargement de la masse par un import ZIP (§3.4).
6. Base tenue par un autre onglet (si les outils de test du pool le permettent) : `importDossier` rejette, et le graphe comme le DataLake sont intacts.

### Bout en bout (VaultNeurone)

L'étape 7 de `tools/e2e-zn-v3/run.mjs` constate aujourd'hui le défaut : elle attend 3 éléments après restauration. Une fois l'évolution faite dans ZN, il faut inverser ce contrôle : attendre 2 éléments, et la fin de restauration sans avertissement.

## 6. Effets pour VaultNeurone

- Aucun changement de code n'est nécessaire : VaultNeurone passe déjà `replace: true` quand l'utilisateur écrase le dossier local.
- La fenêtre de restauration n'affichera plus « DataLake déjà présent ».
- `lakeWatcher` verra le changement, par `dossierMassChanged()` (§3.3 et §3.4). Le dossier restauré apparaîtra donc comme modifié depuis la sauvegarde restaurée. C'est déjà le cas aujourd'hui, à cause de `updatedAt` qui change au renommage.
- Avec le drapeau `features.importReplacesDataLake`, la confirmation « Écraser le local » pourra préciser que le DataLake local sera remplacé.

## 7. Réalisation dans ZN

Fait le 2026-12-18 dans ZN v3 : branche `fix/v3-import-replace-datalake`, commit `27d4bbd0`.

### Ce qui a été fait

- `dropMass()` et `dropDossierMass()` dans `massArchive.ts` suppriment exactement `massCollections()`, `importedIslands` compris (§3.1).
- Le vidage passe par un rappel `emptyFirst` d'`importFromZip()`, et non plus avant son appel. Il est appelé une fois `dossier.json`, les tailles, les nombres et le manifeste du DataLake contrôlés, avant la première écriture. L'ordre interne suit le §3.2 : la base du dossier d'abord, puis le DataLake, les médias, `pluginData` et les fichiers importés.
- `forgetDossierLake()` est dans `src/services/dataLakeForget.ts` (§3.3).
- `importMass()` appelle `dossierMassChanged()` dès que des lignes sont chargées (§3.4).
- `features.importReplacesDataLake: true`, avec le contrat `plugin-api.d.ts` et la doc des plugins (§3.5).

### Décisions

- **D1** : la liste `importedFiles` est vidée.
- **D2** : fait dans le même lot. Une archive refusée par les contrôles d'avant écriture laisse le dossier intact. Deux refus restent après le vidage :
  - des médias trop volumineux (taille totale, taux de compression) font échouer l'import, le dossier déjà vidé ;
  - un DataLake qui ne se charge pas donne l'avertissement `archive.massFailed`, avec `success: true`, et l'ancien DataLake est perdu.
- **D3** : rien à changer. Le compteur `lake` est remis à zéro à l'ouverture de la base et recalculé à sa fermeture (`neuronedbPool.ts`, `closeEntry`).

### Écarts avec la spec

- Une archive de DataLake seul, sans `dossier.json`, est refusée avec `replace: true`, avant toute suppression.
- `replace: true` avec un `positionOffset` restaure aussi le DataLake. Sans ce correctif, le DataLake local était supprimé, et celui de l'archive écarté avec `archive.massNotMerged`.

### Tests

- Unitaires : `src/plugins/importDossier.replace.test.ts`, 7 cas, sur le moteur en mémoire :
  - restauration avec `importedIslands` ;
  - archive sans DataLake ;
  - import sans `replace` ;
  - import avec placement ;
  - `onChange` après le chargement ;
  - trois archives refusées sans suppression ;
  - `importedFiles` vidée.
- Base tenue par un autre onglet (test 6) : pas de test. Le client NeuroneDB rejette tout de suite (BUSY), et `clear()` passe en premier. L'erreur ressort de `importDossier`.
- Bout en bout : l'étape 7 de `tools/e2e-zn-v3/run.mjs` attend maintenant 2 éléments et une fin sans avertissement (19/19 contre la branche).
