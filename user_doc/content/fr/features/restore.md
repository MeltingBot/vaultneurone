---
title: "Restauration"
weight: 2
---

# Restauration

VaultNeurone permet de restaurer un dossier d'investigation depuis n'importe quel point de restauration disponible sur le backend.

## Restaurer un dossier

### Depuis la page d'accueil

1. Cliquez **Restaurer depuis le vault** sur la page d'accueil
2. La modale affiche la liste des dossiers sauvegardés sur le backend
3. Sélectionnez un dossier
4. Choisissez un point de restauration (le plus récent est sélectionné par défaut)
5. Cliquez **Restaurer**
6. La progression s'affiche (téléchargement, déchiffrement, import)

### Depuis la modale de sauvegarde

1. Ouvrez la modale Vault en cliquant sur le badge dans l'en-tête
2. Cliquez **Restaurer**
3. Sélectionnez un point de restauration
4. Confirmez la restauration

### Restauration globale

1. Depuis la page d'accueil, cliquez **Restaurer depuis le vault**
2. Si plusieurs dossiers sont sauvegardés, cliquez **Tout restaurer**
3. Choisissez la stratégie en cas de conflit : **Écraser** ou **Importer comme copie**
4. La restauration s'exécute séquentiellement, dossier par dossier

## Gestion des conflits

Quand un dossier portant le même nom existe déjà localement, VaultNeurone détecte le conflit et propose deux options :

| Option | Comportement |
|---|---|
| **Écraser le local** | Le dossier local est remplacé par la version distante |
| **Importer comme copie** | Le dossier distant est importé avec le suffixe " (restauré)" |

VaultNeurone compare les dates de modification locale et distante pour suggérer l'option la plus appropriée :

- Si la version distante est plus récente : recommande **Écraser le local**
- Si la version locale est plus récente : recommande **Importer comme copie**

## Processus technique

1. **Téléchargement** : les objets du point de restauration sont téléchargés en parallèle (3 simultanés maximum)
2. **Déchiffrement** : chaque objet est déchiffré (AES-256-GCM)
3. **Vérification** : chaque objet est vérifié contre son empreinte de contenu
4. **Reconstruction** : l'archive d'investigation est reconstituée à partir des objets
5. **Import** : le blob est importé via l'API ZeroNeurone

## Vérification d'intégrité

VaultNeurone vérifie l'intégrité des données à chaque restauration :

- **Par objet** : chaque fichier déchiffré est comparé à l'empreinte SHA-256
  enregistrée dans le manifeste. Une altération ou une corruption interrompt la
  restauration.
- **Globale** : pour les restaurations byte-identiques (blob entier, ou
  sauvegardes au format historique), le blob reconstitué est comparé au checksum
  enregistré lors de la sauvegarde.

En cas d'incohérence, l'import est **annulé avant écriture** : aucune donnée
corrompue n'est importée dans ZeroNeurone.

{{< hint info >}}
Les points de restauration créés par les versions de développement antérieures à
la 1.0 peuvent ne pas être restaurables. Refaites une sauvegarde après mise à
jour pour disposer d'un point de restauration valide.
{{< /hint >}}

## Intégrité de l'index

L'index distant maintient la liste des dossiers sauvegardés. Lors de la restauration, VaultNeurone effectue une vérification d'intégrité :

- Vérifie que les manifestes référencés existent encore sur le backend
- Supprime les entrées orphelines (manifeste manquant)
- Déduplique les entrées par nom de dossier

{{< hint info >}}
Si l'index est corrompu ou absent, VaultNeurone tente de le reconstruire à partir des manifestes trouvés sur le backend.
{{< /hint >}}

## Mot de passe vault

En mode standalone, le mot de passe vault est demandé avant la restauration. Si le mot de passe est incorrect, un message d'erreur explicite s'affiche.

En mode DEK, la session ZeroNeurone doit être déverrouillée pour déchiffrer les sauvegardes.

{{< hint danger >}}
Assurez-vous d'utiliser le **même mode de chiffrement** (DEK ou standalone) et le **même mot de passe** que lors de la sauvegarde. Un changement de configuration de chiffrement rend les anciennes sauvegardes inaccessibles.
{{< /hint >}}
