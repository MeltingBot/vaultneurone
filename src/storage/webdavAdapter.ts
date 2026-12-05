// ─── WebDAV Storage Adapter ──────────────────────────────────
//
// Pure fetch()-based WebDAV client. No external library.
// Supports: Nextcloud, ownCloud, Synology, generic WebDAV.

import type { StorageAdapter } from './storageAdapter.ts';
import { VaultStorageError } from './storageAdapter.ts';
import { withRetry } from '../utils/retry.ts';
import { CONNECTION_TEST_TIMEOUT_MS, CHUNK_TIMEOUT_MS } from '../constants.ts';
import type { WebDAVConfig } from '../types/config.ts';

export class WebDAVAdapter implements StorageAdapter {
  private rootUrl: string;
  private baseUrl: string;
  private subPath: string;
  private headers: Record<string, string>;

  constructor(config: WebDAVConfig) {
    this.rootUrl = config.url.replace(/\/+$/, '');
    this.subPath = config.path ? config.path.replace(/^\/+|\/+$/g, '') : '';
    this.baseUrl = this.subPath
      ? this.rootUrl + '/' + this.subPath
      : this.rootUrl;

    // Basic auth + Nextcloud header
    const credentials = btoa(`${config.username}:${config.password}`);
    this.headers = {
      'Authorization': `Basic ${credentials}`,
      'OCS-APIREQUEST': 'true', // Required for Nextcloud
    };
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      const signal = AbortSignal.timeout(CONNECTION_TEST_TIMEOUT_MS);

      // 1. Create sub-folder if configured and doesn't exist
      if (this.subPath) {
        await this.ensureBaseDir(signal);
      }

      // 2. PROPFIND to check access
      await this.propfind('', signal);

      // 3. Write a test file
      const testPath = '.vaultneurone-test';
      const testData = new TextEncoder().encode('vault-connection-test');
      await this.putRaw(testPath, testData.buffer as ArrayBuffer, signal);

      // 3. Delete it
      await this.deleteRaw(testPath, signal);

      return { ok: true };
    } catch (err) {
      return { ok: false, error: this.formatError(err).message };
    }
  }

  async put(path: string, data: ArrayBuffer, signal?: AbortSignal): Promise<void> {
    await withRetry(async () => {
      // Ensure parent directories exist
      await this.mkcolRecursive(parentPath(path), signal);
      await this.putRaw(path, data, signal);
    });
  }

  async get(path: string, signal?: AbortSignal): Promise<ArrayBuffer> {
    return withRetry(async () => {
      const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
      const response = await fetch(this.fullUrl(path), {
        method: 'GET',
        headers: this.headers,
        signal: abortSignal,
      });

      if (!response.ok) {
        throw this.httpError(response.status, path);
      }

      return response.arrayBuffer();
    });
  }

  async delete(path: string, signal?: AbortSignal): Promise<void> {
    await withRetry(async () => {
      await this.deleteRaw(path, signal);
    });
  }

  async exists(path: string, signal?: AbortSignal): Promise<boolean> {
    // Only a 404 means "absent". Any other failure (network, timeout, 429,
    // 5xx, auth) is thrown: callers treat "absent" as a reason to drop an
    // index entry or to start from an empty index/manifest, which would
    // overwrite remote state on a transient error.
    return withRetry(async () => {
      const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
      let response: Response;
      try {
        response = await fetch(this.fullUrl(path), {
          method: 'HEAD',
          headers: this.headers,
          signal: abortSignal,
        });
      } catch (err) {
        throw this.formatError(err);
      }
      if (response.ok) return true;
      if (response.status === 404) return false;
      throw this.httpError(response.status, path);
    });
  }

  async list(prefix: string, signal?: AbortSignal): Promise<string[]> {
    const xml = await this.propfind(prefix, signal);
    return parsePropfindPaths(xml, this.baseUrl, prefix);
  }

  async getSize(path: string, signal?: AbortSignal): Promise<number> {
    const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
    const response = await fetch(this.fullUrl(path), {
      method: 'HEAD',
      headers: this.headers,
      signal: abortSignal,
    });

    if (!response.ok) {
      throw this.httpError(response.status, path);
    }

    const length = response.headers.get('content-length');
    return length ? parseInt(length, 10) : 0;
  }

  // ─── Internal helpers ─────────────────────────────────────

  /**
   * Create the configured sub-folder on the server via MKCOL.
   * Each segment is created individually (WebDAV doesn't support deep MKCOL).
   */
  private async ensureBaseDir(signal?: AbortSignal): Promise<void> {
    const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
    const segments = this.subPath.split('/').filter(Boolean);
    let url = this.rootUrl;

    for (const segment of segments) {
      url += '/' + segment;
      const response = await fetch(url + '/', {
        method: 'MKCOL',
        headers: this.headers,
        signal: abortSignal,
      });
      // 405 = already exists, 201 = created, 301 = redirect — all OK
      if (!response.ok && response.status !== 405 && response.status !== 201 && response.status !== 301) {
        // Ignore — will fail later on PROPFIND if really broken
      }
    }
  }

  private fullUrl(relativePath: string): string {
    if (!relativePath) return this.baseUrl + '/';
    return this.baseUrl + '/' + relativePath;
  }

  private async putRaw(path: string, data: ArrayBuffer, signal?: AbortSignal): Promise<void> {
    const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
    const response = await fetch(this.fullUrl(path), {
      method: 'PUT',
      headers: {
        ...this.headers,
        'Content-Type': 'application/octet-stream',
      },
      body: data,
      signal: abortSignal,
    });

    if (!response.ok && response.status !== 201 && response.status !== 204) {
      throw this.httpError(response.status, path);
    }
  }

  private async deleteRaw(path: string, signal?: AbortSignal): Promise<void> {
    const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
    const response = await fetch(this.fullUrl(path), {
      method: 'DELETE',
      headers: this.headers,
      signal: abortSignal,
    });

    // 404 is OK — already deleted
    if (!response.ok && response.status !== 404 && response.status !== 204) {
      throw this.httpError(response.status, path);
    }
  }

  private async propfind(path: string, signal?: AbortSignal): Promise<string> {
    const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
    const response = await fetch(this.fullUrl(path), {
      method: 'PROPFIND',
      headers: {
        ...this.headers,
        'Depth': '1',
        'Content-Type': 'application/xml',
      },
      body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getcontentlength/><d:resourcetype/></d:prop></d:propfind>',
      signal: abortSignal,
    });

    if (!response.ok && response.status !== 207) {
      throw this.httpError(response.status, path);
    }

    return response.text();
  }

  /**
   * Recursively create directories (MKCOL).
   * WebDAV requires each segment to exist before creating the next.
   */
  private async mkcolRecursive(path: string, signal?: AbortSignal): Promise<void> {
    if (!path) return;

    const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
    const segments = path.split('/').filter(Boolean);

    let current = '';
    for (const segment of segments) {
      current += segment + '/';
      const response = await fetch(this.fullUrl(current), {
        method: 'MKCOL',
        headers: this.headers,
        signal: abortSignal,
      });

      // 405 = already exists, 201 = created — both are fine
      if (!response.ok && response.status !== 405 && response.status !== 201) {
        // 409 = parent missing (shouldn't happen with recursive), skip
        if (response.status !== 409) {
          throw this.httpError(response.status, current);
        }
      }
    }
  }

  private httpError(status: number, path: string): VaultStorageError {
    if (status === 401 || status === 403) {
      return new VaultStorageError(`Auth failed (${status}) for ${path}`, 'auth');
    }
    if (status === 404) {
      return new VaultStorageError(`Not found: ${path}`, 'not_found');
    }
    if (status === 507) {
      return new VaultStorageError('Insufficient storage', 'quota');
    }
    return new VaultStorageError(`HTTP ${status} for ${path}`, 'unknown');
  }

  private formatError(err: unknown): VaultStorageError {
    if (err instanceof VaultStorageError) return err;
    const msg = err instanceof Error ? err.message : 'Unknown WebDAV error';

    if (msg.includes('CORS') || msg.includes('cross-origin')) {
      return new VaultStorageError(msg, 'cors', err);
    }
    if (msg.includes('timeout') || msg.includes('AbortError')) {
      return new VaultStorageError(msg, 'timeout', err);
    }
    if (msg.includes('fetch') || msg.includes('NetworkError') || msg.includes('TypeError')) {
      return new VaultStorageError(msg, 'network', err);
    }

    return new VaultStorageError(msg, 'unknown', err);
  }
}

// ─── XML parsing helpers ────────────────────────────────────

/**
 * Parse PROPFIND XML response to extract file paths.
 * Filters out directories and the prefix itself.
 */
function parsePropfindPaths(xml: string, baseUrl: string, prefix: string): string[] {
  const paths: string[] = [];

  // Extract href values from <d:href> or <D:href> tags
  const hrefRegex = /<(?:d|D):href>([^<]+)<\/(?:d|D):href>/g;
  // Detect collections (directories)
  const responses = xml.split(/<(?:d|D):response>/);

  for (const block of responses) {
    // Skip collections (directories)
    if (block.includes('<d:collection') || block.includes('<D:collection')) continue;

    const match = hrefRegex.exec(block);
    hrefRegex.lastIndex = 0; // Reset regex state
    if (!match) continue;

    let href = decodeURIComponent(match[1]);

    // Strip the base URL path to get relative path
    try {
      const baseUrlPath = new URL(baseUrl).pathname;
      if (href.startsWith(baseUrlPath)) {
        href = href.slice(baseUrlPath.length);
      }
    } catch {
      // If URL parsing fails, try simple prefix stripping
    }

    // Strip leading slash and prefix
    href = href.replace(/^\/+/, '');
    if (prefix && href.startsWith(prefix)) {
      href = href.slice(prefix.length);
    }
    href = href.replace(/^\/+/, '');

    if (href) {
      // Return the full relative path (prefix + file)
      paths.push(prefix ? prefix + '/' + href : href);
    }
  }

  return paths;
}

function parentPath(path: string): string {
  const parts = path.split('/');
  parts.pop();
  return parts.join('/');
}
