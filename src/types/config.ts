// ─── Vault Configuration Types ───────────────────────────────

export interface VaultConfig {
  vaultId: string;
  backendType: 's3' | 'webdav' | 'fs';
  /** Active backend config (used by adapters) */
  backendConfig: S3Config | WebDAVConfig | FSConfig;
  /** Stored configs per backend — preserved when switching */
  backendConfigs?: {
    s3?: S3Config;
    webdav?: WebDAVConfig;
    fs?: FSConfig;
  };
  encryptionMode: 'dek' | 'standalone';
  /** Base64-encoded 16B salt for VEK derivation (standalone mode) */
  vekSalt?: string;
  /** Base64-encoded HMAC check value (standalone mode) */
  vekCheck?: string;
  autoBackup: boolean;
  autoBackupIntervalMinutes: number;
}

export interface S3Config {
  /** e.g. "https://s3.gra.io.cloud.ovh.net" */
  endpoint: string;
  region: string;
  bucket: string;
  /** Namespace prefix in the bucket, e.g. "vaultneurone/" */
  prefix: string;
  /** Stored encrypted in pluginData */
  accessKeyId: string;
  /** Stored encrypted in pluginData */
  secretAccessKey: string;
}

export interface WebDAVConfig {
  /** e.g. "https://cloud.example.com/remote.php/dav/files/user/" */
  url: string;
  /** Sub-folder path */
  path: string;
  username: string;
  /** Stored encrypted in pluginData */
  password: string;
}

export interface FSConfig {
  /** Display name only — handle is re-requested each session */
  directoryName: string;
}
