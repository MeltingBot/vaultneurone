import { describe, it, expect } from 'vitest';
import { splitIntoChunks, reassembleChunks, computeChunkHash, countChunks } from '../chunker.ts';

// ─── Helpers ─────────────────────────────────────────────────

function makeBlob(size: number, fillByte = 0x42): Blob {
  const data = new Uint8Array(size).fill(fillByte);
  return new Blob([data]);
}

async function collectChunks(blob: Blob, chunkSize?: number) {
  const chunks: { index: number; data: ArrayBuffer }[] = [];
  for await (const chunk of splitIntoChunks(blob, chunkSize)) {
    chunks.push(chunk);
  }
  return chunks;
}

// ─── Split / Reassemble ──────────────────────────────────────

describe('chunker', () => {
  it('splits a 10MB blob into 3 chunks (4+4+2)', async () => {
    const blob = makeBlob(10 * 1024 * 1024);
    const chunks = await collectChunks(blob, 4 * 1024 * 1024);

    expect(chunks.length).toBe(3);
    expect(chunks[0].data.byteLength).toBe(4 * 1024 * 1024);
    expect(chunks[1].data.byteLength).toBe(4 * 1024 * 1024);
    expect(chunks[2].data.byteLength).toBe(2 * 1024 * 1024);
    expect(chunks[0].index).toBe(0);
    expect(chunks[1].index).toBe(1);
    expect(chunks[2].index).toBe(2);
  });

  it('empty blob produces 0 chunks', async () => {
    const blob = new Blob([]);
    const chunks = await collectChunks(blob);
    expect(chunks.length).toBe(0);
  });

  it('blob exactly chunk size produces 1 chunk', async () => {
    const blob = makeBlob(4 * 1024 * 1024);
    const chunks = await collectChunks(blob, 4 * 1024 * 1024);

    expect(chunks.length).toBe(1);
    expect(chunks[0].data.byteLength).toBe(4 * 1024 * 1024);
  });

  it('1 byte blob produces 1 chunk', async () => {
    const blob = makeBlob(1);
    const chunks = await collectChunks(blob, 4 * 1024 * 1024);

    expect(chunks.length).toBe(1);
    expect(chunks[0].data.byteLength).toBe(1);
  });

  it('roundtrip split/reassemble preserves content', async () => {
    const original = new Uint8Array(10000);
    for (let i = 0; i < original.length; i++) {
      original[i] = i % 256;
    }
    const blob = new Blob([original]);

    const chunks = await collectChunks(blob, 3000);
    expect(chunks.length).toBe(4); // 3000+3000+3000+1000

    const reassembled = reassembleChunks(chunks.map(c => c.data));
    const result = new Uint8Array(await reassembled.arrayBuffer());

    expect(result).toEqual(original);
  });

  it('small chunk size works correctly', async () => {
    const blob = makeBlob(100);
    const chunks = await collectChunks(blob, 30);

    expect(chunks.length).toBe(4); // 30+30+30+10
    expect(chunks[3].data.byteLength).toBe(10);
  });
});

// ─── SHA-256 Hash ────────────────────────────────────────────

describe('computeChunkHash', () => {
  it('produces consistent hex hash', async () => {
    const data = new TextEncoder().encode('hello world');
    const hash1 = await computeChunkHash(data.buffer);
    const hash2 = await computeChunkHash(data.buffer);

    expect(hash1).toBe(hash2);
    expect(hash1).toMatch(/^[0-9a-f]{64}$/); // SHA-256 = 64 hex chars
  });

  it('different data produces different hash', async () => {
    const data1 = new TextEncoder().encode('hello');
    const data2 = new TextEncoder().encode('world');

    const hash1 = await computeChunkHash(data1.buffer);
    const hash2 = await computeChunkHash(data2.buffer);

    expect(hash1).not.toBe(hash2);
  });

  it('known SHA-256 value', async () => {
    // SHA-256 of empty string
    const hash = await computeChunkHash(new ArrayBuffer(0));
    expect(hash).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

// ─── countChunks ─────────────────────────────────────────────

describe('countChunks', () => {
  it('calculates correct chunk count', () => {
    expect(countChunks(0)).toBe(0);
    expect(countChunks(1)).toBe(1);
    expect(countChunks(4 * 1024 * 1024)).toBe(1);
    expect(countChunks(4 * 1024 * 1024 + 1)).toBe(2);
    expect(countChunks(10 * 1024 * 1024)).toBe(3);
  });
});
