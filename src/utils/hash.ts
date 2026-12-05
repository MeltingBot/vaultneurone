// ─── SHA-256 Helpers ─────────────────────────────────────────

/**
 * Compute SHA-256 of a buffer (ArrayBuffer or typed-array view),
 * return lowercase hex string.
 */
export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return Array.from(new Uint8Array(hash))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Compute SHA-256 of a UTF-8 string, return lowercase hex string.
 */
export async function sha256String(input: string): Promise<string> {
  const encoder = new TextEncoder();
  return sha256Hex(encoder.encode(input).buffer as ArrayBuffer);
}
