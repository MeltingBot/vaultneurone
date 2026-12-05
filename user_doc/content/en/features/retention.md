---
title: "Retention"
weight: 4
---

# Retention

The retention policy controls the number of snapshots kept and cleans up old ones to free up space.

## Default policy

| Parameter | Value |
|---|---|
| Maximum full backups | 5 |
| Maximum incrementals per full backup | 20 |

## How it works

The retention service:

1. **Counts** snapshots for the relevant dossier
2. **Identifies** snapshots exceeding the configured limits
3. **Deletes** the oldest snapshots first (FIFO)
4. **Garbage collection**: deletes orphaned chunks (not referenced by any remaining manifest)

## Garbage collection

Chunks are shared between snapshots through content-based deduplication (same SHA-256 hash = same chunk). The garbage collector only deletes a chunk when **no** remaining manifest references it.

## Manual deletion

You can also delete snapshots individually from the backup modal: open the restore points list and click the delete button next to the desired snapshot.

{{< hint warning >}}
Snapshot deletion is **irreversible**. Deleted restore points cannot be recovered.
{{< /hint >}}
