// ─── Export Blob / ZIP Utilities ─────────────────────────────
//
// Helpers for hashing the export blob and splitting / rebuilding a ZIP
// into its entries. Uses JSZip — the SAME library ZeroNeurone uses to
// produce (DEFLATE-compressed) export archives — so parse and rebuild are
// guaranteed compatible. Content is handled DECOMPRESSED: the content
// address is the hash of the plain entry bytes (stable across exports),
// and rebuilds re-compress with DEFLATE just like ZN.

import JSZip from 'jszip';
import { sha256Hex } from '../utils/hash.ts';

/**
 * SHA-256 (hex) of an export blob. Used as the snapshot integrity token
 * and as the content address for the whole-blob fallback.
 */
export async function computeBlobHash(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  return sha256Hex(buffer);
}

export interface ZipEntry {
  name: string;
  /** Decompressed entry content. */
  data: Uint8Array;
}

/**
 * Parse a ZIP archive into its (decompressed) file entries, in archive order.
 * Returns [] if the buffer is not a valid ZIP (caller falls back to whole-blob).
 */
export async function parseZipEntries(buffer: ArrayBuffer): Promise<ZipEntry[]> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    return []; // not a zip
  }

  const entries: ZipEntry[] = [];
  const files = Object.values(zip.files).filter(f => !f.dir);
  for (const f of files) {
    const data = await f.async('uint8array');
    entries.push({ name: f.name, data });
  }
  return entries;
}

/**
 * Rebuild a DEFLATE-compressed ZIP from entries (matching ZN's export format).
 */
export async function buildZip(entries: ZipEntry[]): Promise<Blob> {
  const zip = new JSZip();
  for (const e of entries) zip.file(e.name, e.data);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}
