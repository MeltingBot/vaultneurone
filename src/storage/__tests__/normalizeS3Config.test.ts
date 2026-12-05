import { describe, it, expect } from 'vitest';
import { normalizeS3Config } from '../s3Adapter.ts';

describe('normalizeS3Config', () => {
  it('strips surrounding whitespace and newlines from every field', () => {
    const result = normalizeS3Config({
      endpoint: ' https://acct.r2.cloudflarestorage.com\n',
      region: ' auto ',
      bucket: 'vaultneurone ',
      prefix: '\tvn/ ',
      accessKeyId: ' AKID\n',
      secretAccessKey: 'SECRET \r\n',
    });
    expect(result).toEqual({
      endpoint: 'https://acct.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'vaultneurone',
      prefix: 'vn/',
      accessKeyId: 'AKID',
      secretAccessKey: 'SECRET',
    });
  });

  it('keeps inner characters untouched', () => {
    const result = normalizeS3Config({
      endpoint: 'https://s3.example.com', region: '', bucket: 'b', prefix: '',
      accessKeyId: 'a b', secretAccessKey: 'x+y/z=',
    });
    expect(result.accessKeyId).toBe('a b');
    expect(result.secretAccessKey).toBe('x+y/z=');
  });
});
