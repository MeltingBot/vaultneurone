// ─── Chunker ─────────────────────────────────────────────────
//
// Split blobs into fixed-size chunks and reassemble them.
// SHA-256 hashing for content-addressable storage.

import { CHUNK_SIZE } from '../constants.ts';

/**
 * Split a Blob into chunks of the given size.
 * Yields { index, data } pairs in order.
 */
export async function* splitIntoChunks(
  blob: Blob,
  chunkSize: number = CHUNK_SIZE,
): AsyncGenerator<{ index: number; data: ArrayBuffer }> {
  const total = blob.size;
  let offset = 0;
  let index = 0;

  while (offset < total) {
    const end = Math.min(offset + chunkSize, total);
    const slice = blob.slice(offset, end);
    const data = await slice.arrayBuffer();
    yield { index, data };
    offset = end;
    index++;
  }
}

/**
 * Reassemble ordered chunks into a single Blob.
 */
export function reassembleChunks(chunks: ArrayBuffer[]): Blob {
  return new Blob(chunks);
}

/**
 * Compute SHA-256 hash of an ArrayBuffer.
 * Returns lowercase hex string.
 */
export async function computeChunkHash(data: ArrayBuffer): Promise<string> {
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = new Uint8Array(hashBuffer);
  return Array.from(hashArray)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Count the number of chunks a blob will produce.
 */
export function countChunks(blobSize: number, chunkSize: number = CHUNK_SIZE): number {
  if (blobSize === 0) return 0;
  return Math.ceil(blobSize / chunkSize);
}
