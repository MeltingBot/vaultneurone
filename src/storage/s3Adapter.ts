// ─── S3 Storage Adapter ──────────────────────────────────────
//
// Uses @aws-sdk/client-s3 browser build.
// Supports S3-compatible backends: AWS, OVH, Scaleway, MinIO, B2.

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';

import type { StorageAdapter } from './storageAdapter.ts';
import { VaultStorageError } from './storageAdapter.ts';
import { withRetry } from '../utils/retry.ts';
import { CONNECTION_TEST_TIMEOUT_MS, CHUNK_TIMEOUT_MS } from '../constants.ts';
import type { S3Config } from '../types/config.ts';

/**
 * Strip leading/trailing whitespace from every S3 field. Keys pasted from a
 * provider dashboard often carry a trailing space or newline, which yields an
 * invalid SigV4 signature (403) that the browser reports as a CORS error.
 */
export function normalizeS3Config(config: S3Config): S3Config {
  return {
    endpoint: config.endpoint.trim(),
    region: config.region.trim(),
    bucket: config.bucket.trim(),
    prefix: config.prefix.trim(),
    accessKeyId: config.accessKeyId.trim(),
    secretAccessKey: config.secretAccessKey.trim(),
  };
}

export class S3Adapter implements StorageAdapter {
  private client: S3Client;
  private bucket: string;
  private prefix: string;

  constructor(rawConfig: S3Config) {
    const config = normalizeS3Config(rawConfig);
    this.bucket = config.bucket;
    this.prefix = config.prefix.endsWith('/') ? config.prefix : config.prefix + '/';

    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region || 'us-east-1',
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      forcePathStyle: true, // Required for MinIO and most S3-compatible services
    });

    // Strip SDK-internal headers before Sigv4 signing so they are neither
    // included in the signature nor sent to the server (avoids CORS rejections
    // on backends like Garage that don't whitelist them).
    this.client.middlewareStack.add(
      (next: any) => async (args: any) => {
        if (args.request?.headers) {
          delete args.request.headers['amz-sdk-invocation-id'];
          delete args.request.headers['amz-sdk-request'];
        }
        return next(args);
      },
      { step: 'build', priority: 'low', name: 'stripSdkHeaders', override: true },
    );
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      const signal = AbortSignal.timeout(CONNECTION_TEST_TIMEOUT_MS);

      // 1. Check bucket exists and is accessible
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }), { abortSignal: signal });

      // 2. Write a test object
      const testPath = this.fullPath('.vaultneurone-test');
      const testData = new TextEncoder().encode('vault-connection-test');
      await this.client.send(new PutObjectCommand({
        Bucket: this.bucket,
        Key: testPath,
        Body: testData,
      }), { abortSignal: signal });

      // 3. Delete the test object
      await this.client.send(new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: testPath,
      }), { abortSignal: signal });

      return { ok: true };
    } catch (err) {
      return { ok: false, error: this.formatError(err).message };
    }
  }

  async put(path: string, data: ArrayBuffer, signal?: AbortSignal): Promise<void> {
    await withRetry(async () => {
      const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
      try {
        await this.client.send(new PutObjectCommand({
          Bucket: this.bucket,
          Key: this.fullPath(path),
          Body: new Uint8Array(data),
          ContentLength: data.byteLength,
        }), { abortSignal });
      } catch (err) {
        throw this.formatError(err);
      }
    });
  }

  async get(path: string, signal?: AbortSignal): Promise<ArrayBuffer> {
    return withRetry(async () => {
      const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
      try {
        const response = await this.client.send(new GetObjectCommand({
          Bucket: this.bucket,
          Key: this.fullPath(path),
        }), { abortSignal });

        if (!response.Body) {
          throw new VaultStorageError(`Empty response for ${path}`, 'unknown');
        }

        // Browser: Body is a ReadableStream or Blob
        const body = response.Body as any;
        if (body instanceof Blob) {
          return body.arrayBuffer();
        }
        if (typeof body.transformToByteArray === 'function') {
          const bytes: Uint8Array = await body.transformToByteArray();
          return bytes.buffer as ArrayBuffer;
        }
        throw new VaultStorageError(`Unexpected response body type for ${path}`, 'unknown');
      } catch (err) {
        if (err instanceof VaultStorageError) throw err;
        throw this.formatError(err);
      }
    });
  }

  async delete(path: string, signal?: AbortSignal): Promise<void> {
    await withRetry(async () => {
      const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
      try {
        await this.client.send(new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: this.fullPath(path),
        }), { abortSignal });
      } catch (err) {
        throw this.formatError(err);
      }
    });
  }

  async exists(path: string, signal?: AbortSignal): Promise<boolean> {
    const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
    try {
      await this.client.send(new HeadObjectCommand({
        Bucket: this.bucket,
        Key: this.fullPath(path),
      }), { abortSignal });
      return true;
    } catch (err: any) {
      if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NotFound') {
        return false;
      }
      throw this.formatError(err);
    }
  }

  async list(prefix: string, signal?: AbortSignal): Promise<string[]> {
    const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
    const results: string[] = [];
    let continuationToken: string | undefined;

    try {
      do {
        const response = await this.client.send(new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: this.fullPath(prefix),
          ContinuationToken: continuationToken,
        }), { abortSignal });

        if (response.Contents) {
          for (const obj of response.Contents) {
            if (obj.Key) {
              // Strip the adapter prefix to return relative paths
              results.push(obj.Key.slice(this.prefix.length));
            }
          }
        }

        continuationToken = response.NextContinuationToken;
      } while (continuationToken);

      return results;
    } catch (err) {
      throw this.formatError(err);
    }
  }

  async getSize(path: string, signal?: AbortSignal): Promise<number> {
    const abortSignal = signal ?? AbortSignal.timeout(CHUNK_TIMEOUT_MS);
    try {
      const response = await this.client.send(new HeadObjectCommand({
        Bucket: this.bucket,
        Key: this.fullPath(path),
      }), { abortSignal });
      return response.ContentLength ?? 0;
    } catch (err) {
      throw this.formatError(err);
    }
  }

  // ─── Helpers ──────────────────────────────────────────────

  private fullPath(relativePath: string): string {
    return this.prefix + relativePath;
  }

  private formatError(err: unknown): VaultStorageError {
    if (err instanceof VaultStorageError) return err;

    const error = err as any;
    const status = error?.$metadata?.httpStatusCode;
    const name = error?.name || '';
    const message = error?.message || 'Unknown S3 error';

    if (status === 403 || name === 'AccessDenied' || name === 'InvalidAccessKeyId') {
      return new VaultStorageError(message, 'auth', err);
    }
    if (status === 404 || name === 'NoSuchBucket' || name === 'NoSuchKey' || name === 'NotFound') {
      return new VaultStorageError(message, 'not_found', err);
    }
    if (status === 409 || name === 'SlowDown' || name === 'ServiceUnavailable') {
      return new VaultStorageError(message, 'quota', err);
    }
    if (name === 'TimeoutError' || name === 'AbortError' || message.includes('timeout')) {
      return new VaultStorageError(message, 'timeout', err);
    }
    if (name === 'NetworkError' || name === 'TypeError' || message.includes('fetch')) {
      // CORS errors often appear as TypeError from fetch
      if (message.includes('CORS') || message.includes('cross-origin')) {
        return new VaultStorageError(message, 'cors', err);
      }
      return new VaultStorageError(message, 'network', err);
    }

    return new VaultStorageError(message, 'unknown', err);
  }
}
