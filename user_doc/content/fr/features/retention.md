---
title: "Retention"
weight: 4
---

# Rétention

La politique de rétention contrôle le nombre de snapshots conservés et nettoie les anciens pour libérer de l'espace.

## Politique par défaut

| Paramètre | Valeur |
|---|---|
| Nombre maximum de sauvegardes complètes | 5 |
| Nombre maximum d'incrémentaux par sauvegarde complète | 20 |

## Fonctionnement

Le service de rétention :

1. **Compte** les snapshots pour le dossier concerné
2. **Identifie** les snapshots qui dépassent les limites configurées
3. **Supprime** les snapshots les plus anciens en premier (FIFO)
4. **Ramasse-miettes** : supprime les chunks orphelins (non référencés par aucun manifeste restant)

## Ramasse-miettes

Les chunks sont partagés entre snapshots grâce à la déduplication par contenu (même empreinte SHA-256 = même chunk). Le ramasse-miettes ne supprime un chunk que lorsqu'**aucun** manifeste restant ne le référence.

## Suppression manuelle

Vous pouvez aussi supprimer des snapshots individuellement depuis la modale de sauvegarde : ouvrez la liste des points de restauration et cliquez le bouton de suppression à côté du snapshot souhaité.

{{< hint warning >}}
La suppression de snapshots est **irréversible**. Les points de restauration supprimés ne peuvent pas être récupérés.
{{< /hint >}}
