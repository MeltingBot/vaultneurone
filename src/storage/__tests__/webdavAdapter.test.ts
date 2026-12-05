import { describe, it, expect, vi, afterEach } from 'vitest';

import { WebDAVAdapter } from '../webdavAdapter.ts';
import { VaultStorageError } from '../storageAdapter.ts';

function makeAdapter(): WebDAVAdapter {
  return new WebDAVAdapter({ url: 'https://dav.example.test', path: 'vault', username: 'u', password: 'p' });
}

function mockFetch(...steps: Array<number | Error>) {
  const fn = vi.fn();
  for (const s of steps) {
    if (s instanceof Error) fn.mockRejectedValueOnce(s);
    else fn.mockResolvedValueOnce(new Response(null, { status: s }));
  }
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('WebDAVAdapter.exists', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('returns true on 200 and false on 404', async () => {
    mockFetch(200, 404);
    const a = makeAdapter();
    expect(await a.exists('index.enc')).toBe(true);
    expect(await a.exists('index.enc')).toBe(false);
  });

  it('throws an auth error on 401 without retrying', async () => {
    const fetch = mockFetch(401);
    await expect(makeAdapter().exists('index.enc')).rejects.toMatchObject({ code: 'auth' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('retries a transient 503 and then answers', async () => {
    vi.useFakeTimers();
    const fetch = mockFetch(503, 200);
    const p = makeAdapter().exists('index.enc');
    await vi.runAllTimersAsync();
    expect(await p).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('throws instead of answering "absent" when the network keeps failing', async () => {
    vi.useFakeTimers();
    const err = new TypeError('Failed to fetch');
    mockFetch(err, err, err, err);
    const p = makeAdapter().exists('index.enc');
    const check = expect(p).rejects.toBeInstanceOf(VaultStorageError);
    await vi.runAllTimersAsync();
    await check;
  });
});
