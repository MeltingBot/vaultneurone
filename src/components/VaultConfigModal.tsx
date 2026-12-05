// ─── VaultConfigModal ────────────────────────────────────────
//
// 3-step configuration wizard:
// 1. Backend selection (S3 only for MVP)
// 2. Backend credentials + connection test
// 3. Encryption mode + vault password

import { useState, useCallback } from 'react';
import { getHostAPI } from '../hostAPI.ts';
import { I18N_NS, PLUGIN_ID, DEFAULT_AUTO_BACKUP_INTERVAL_MINUTES } from '../constants.ts';
import { S3Adapter, normalizeS3Config } from '../storage/s3Adapter.ts';
import { WebDAVAdapter } from '../storage/webdavAdapter.ts';
import { FSAdapter } from '../storage/fsAdapter.ts';
import { deriveVEK, generateSalt, generateVekCheck, bufferToBase64, base64ToBuffer } from '../crypto/keyDerivation.ts';
import { unlockVault } from '../crypto/cryptoFactory.ts';
import { createAdapter, getFsAdapter, clearFsAdapter } from '../storage/adapterFactory.ts';
import { loadVaultMeta, saveVaultMeta } from '../services/indexService.ts';
import { wipeVault } from '../services/maintenanceService.ts';
import type { VaultConfig, S3Config, WebDAVConfig } from '../types/config.ts';

interface VaultConfigModalProps {
  existingConfig?: VaultConfig | null;
  onSave: (config: VaultConfig) => void;
  onClose: () => void;
}

export function VaultConfigModal({ existingConfig, onSave, onClose }: VaultConfigModalProps) {
  const api = getHostAPI();
  const t = (key: string) => api.i18n.t(key, { ns: I18N_NS });
  const icons = api.icons;

  const [step, setStep] = useState(1);
  const [backendType, setBackendType] = useState<'s3' | 'webdav' | 'fs'>(existingConfig?.backendType ?? 's3');

  // S3 fields — read from backendConfigs (preserved) or active backendConfig
  const existingS3 = (existingConfig?.backendConfigs?.s3)
    ?? (existingConfig?.backendType === 's3' ? existingConfig.backendConfig as S3Config : undefined);
  const [endpoint, setEndpoint] = useState(existingS3?.endpoint ?? '');
  const [region, setRegion] = useState(existingS3?.region ?? '');
  const [bucket, setBucket] = useState(existingS3?.bucket ?? '');
  const [prefix, setPrefix] = useState(existingS3?.prefix ?? 'vaultneurone/');
  const [accessKeyId, setAccessKeyId] = useState(existingS3?.accessKeyId ?? '');
  const [secretAccessKey, setSecretAccessKey] = useState(existingS3?.secretAccessKey ?? '');

  // WebDAV fields
  const existingWebDAV = (existingConfig?.backendConfigs?.webdav)
    ?? (existingConfig?.backendType === 'webdav' ? existingConfig.backendConfig as WebDAVConfig : undefined);
  const [webdavUrl, setWebdavUrl] = useState(existingWebDAV?.url ?? '');
  const [webdavPath, setWebdavPath] = useState(existingWebDAV?.path ?? 'vaultneurone');
  const [webdavUsername, setWebdavUsername] = useState(existingWebDAV?.username ?? '');
  const [webdavPassword, setWebdavPassword] = useState(existingWebDAV?.password ?? '');

  // FS fields
  const existingFS = (existingConfig?.backendConfigs?.fs)
    ?? (existingConfig?.backendType === 'fs' ? existingConfig.backendConfig as import('../types/config.ts').FSConfig : undefined);
  const [fsDirectoryName, setFsDirectoryName] = useState(existingFS?.directoryName ?? '');
  const fsSupported = FSAdapter.isSupported();

  // Connection test
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'ok' | 'error'>(existingConfig ? 'ok' : 'idle');
  const [testError, setTestError] = useState('');

  // Encryption
  const znEncryptionEnabled = api.encryption.isEnabled();
  const [encryptionMode, setEncryptionMode] = useState<'dek' | 'standalone'>(
    existingConfig?.encryptionMode ?? (znEncryptionEnabled ? 'dek' : 'standalone'),
  );
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const hasExistingStandaloneKey = !!(existingConfig?.vekSalt && existingConfig?.vekCheck);
  // "Forgot password" reset: wipe the remote vault and start a fresh one
  // with a brand-new salt/VEK. Old backups are permanently lost.
  const [resetMode, setResetMode] = useState(false);

  // Auto-backup
  const [autoBackup, setAutoBackup] = useState(existingConfig?.autoBackup ?? false);
  const [autoBackupInterval, setAutoBackupInterval] = useState(
    existingConfig?.autoBackupIntervalMinutes ?? DEFAULT_AUTO_BACKUP_INTERVAL_MINUTES,
  );

  // ─── Connection Test ──────────────────────────────────────

  const testConnection = useCallback(async () => {
    setTestStatus('testing');
    setTestError('');

    try {
      let adapter;
      if (backendType === 's3') {
        adapter = new S3Adapter({ endpoint, region, bucket, prefix, accessKeyId, secretAccessKey });
      } else if (backendType === 'webdav') {
        adapter = new WebDAVAdapter({ url: webdavUrl, path: webdavPath, username: webdavUsername, password: webdavPassword });
      } else {
        // FS — adapter must already have a handle set via requestAccess
        adapter = getFsAdapter({ backendType: 'fs', backendConfig: { directoryName: fsDirectoryName } } as any);
      }
      const result = await adapter.testConnection();

      if (result.ok) {
        setTestStatus('ok');
      } else {
        setTestStatus('error');
        setTestError(result.error ?? t('connection_error'));
      }
    } catch (err) {
      setTestStatus('error');
      setTestError(err instanceof Error ? err.message : t('connection_error'));
    }
  }, [backendType, endpoint, region, bucket, prefix, accessKeyId, secretAccessKey, webdavUrl, webdavPath, webdavUsername, webdavPassword, t]);

  // ─── Save ─────────────────────────────────────────────────

  // Clear every dossier's local backup state so a fresh vault re-uploads
  // everything (old snapshots on the remote are gone).
  const resetLocalBackupState = useCallback(async () => {
    try {
      const dossiers = await api.repositories.dossierRepository.getAll();
      for (const d of dossiers) {
        await api.pluginData.remove(PLUGIN_ID, d.id, 'backup-state').catch(() => {});
        await api.pluginData.remove(PLUGIN_ID, d.id, 'restored-from').catch(() => {});
      }
    } catch { /* non-critical */ }
  }, [api]);

  const handleSave = useCallback(async () => {
    setSaving(true);

    try {
      const s3Config: S3Config = normalizeS3Config({ endpoint, region, bucket, prefix, accessKeyId, secretAccessKey });
      const webdavConfig: WebDAVConfig = { url: webdavUrl, path: webdavPath, username: webdavUsername, password: webdavPassword };
      const fsConfig = { directoryName: fsDirectoryName };

      const backendConfig = backendType === 's3' ? s3Config
        : backendType === 'webdav' ? webdavConfig
        : fsConfig;

      const config: VaultConfig = {
        vaultId: existingConfig?.vaultId ?? api.generateUUID(),
        backendType,
        backendConfig,
        backendConfigs: {
          s3: s3Config.endpoint ? s3Config : existingConfig?.backendConfigs?.s3,
          webdav: webdavConfig.url ? webdavConfig : existingConfig?.backendConfigs?.webdav,
          fs: fsConfig.directoryName ? fsConfig : existingConfig?.backendConfigs?.fs,
        },
        encryptionMode,
        autoBackup,
        autoBackupIntervalMinutes: autoBackupInterval,
      };

      // Derive VEK check for standalone mode
      if (encryptionMode === 'standalone') {
        // Forgot-password reset: purge the remote vault and start fresh with
        // a new salt/VEK. Old backups are unrecoverable (their VEK is gone)
        // and MUST be deleted so content-addressed paths don't collide with
        // stale, undecryptable objects.
        if (resetMode && password) {
          const adapter = createAdapter(config);
          await wipeVault(adapter);
          await resetLocalBackupState();

          const salt = generateSalt();
          const vek = await deriveVEK(password, salt);
          const check = await generateVekCheck(vek);
          config.vekSalt = bufferToBase64(salt);
          config.vekCheck = check;
          // fall through to onSave / unlock / vault-meta below
        } else {

        // Priority for salt: local config > remote vault-meta > generate new
        let existingSalt: string | undefined = existingConfig?.vekSalt;

        // If no local salt, check the remote for vault-meta.json
        // (new machine connecting to an existing vault)
        if (!existingSalt && password) {
          try {
            const adapter = createAdapter(config);
            const meta = await loadVaultMeta(adapter);
            if (meta?.vekSalt) {
              existingSalt = meta.vekSalt;
            }
          } catch { /* remote unreachable — will generate new */ }
        }

        if (password && existingSalt) {
          // Re-derive with existing salt (same machine or new machine)
          const salt = base64ToBuffer(existingSalt);
          const vek = await deriveVEK(password, salt);
          const check = await generateVekCheck(vek);
          config.vekSalt = existingSalt;
          config.vekCheck = check;
        } else if (password) {
          // First-time setup, no remote salt: generate new
          const salt = generateSalt();
          const vek = await deriveVEK(password, salt);
          const check = await generateVekCheck(vek);
          config.vekSalt = bufferToBase64(salt);
          config.vekCheck = check;
        } else if (hasExistingStandaloneKey) {
          // Editing config without changing password: preserve existing
          config.vekSalt = existingConfig!.vekSalt;
          config.vekCheck = existingConfig!.vekCheck;
        }
        } // end else (non-reset path)
      }

      onSave(config);

      // Cache VEK in memory so backup works immediately after config
      if (encryptionMode === 'standalone' && password) {
        await unlockVault(password, config);
      }

      // Persist vault-meta.json on the remote (non-encrypted)
      // so other machines can derive the same VEK/DEK with the password.
      // vekCheck is NOT stored remotely — password is verified by
      // attempting to decrypt index.enc (AES-GCM auth tag).
      try {
        const adapter = createAdapter(config);
        // In DEK mode, include recovery metadata so the standalone
        // recovery tool can decrypt backups with the ZN master password.
        let dekRecovery: { salt: string; encryptedDEK: string; dekIV: string; version: number } | undefined;
        if (config.encryptionMode === 'dek') {
          const meta = await api.encryption.getRecoveryMeta();
          if (meta) dekRecovery = meta;
        }
        await saveVaultMeta(adapter, {
          version: '1.0.0',
          vaultId: config.vaultId,
          encryptionMode: config.encryptionMode,
          vekSalt: config.vekSalt,
          dekRecovery,
        });
      } catch { /* non-critical — will retry on next config save */ }
    } catch (err) {
      api.toast.error(err instanceof Error ? err.message : 'Configuration error');
    } finally {
      setSaving(false);
    }
  }, [existingConfig, backendType, endpoint, region, bucket, prefix, accessKeyId, secretAccessKey, webdavUrl, webdavPath, webdavUsername, webdavPassword, fsDirectoryName, encryptionMode, password, passwordConfirm, autoBackup, autoBackupInterval, hasExistingStandaloneKey, resetMode, resetLocalBackupState, api, onSave]);

  // ─── Validation ───────────────────────────────────────────

  const s3Valid = endpoint && bucket && accessKeyId && secretAccessKey;
  const webdavValid = webdavUrl && webdavUsername && webdavPassword;
  const fsValid = !!fsDirectoryName;
  const credentialsValid = backendType === 's3' ? !!s3Valid : backendType === 'webdav' ? !!webdavValid : fsValid;
  const insecureEndpoint = (backendType === 's3' && endpoint.startsWith('http://'))
    || (backendType === 'webdav' && webdavUrl.startsWith('http://'));
  const passwordValid = encryptionMode === 'dek'
    // Reset mode always requires a fresh, confirmed password
    || (resetMode && password.length >= 8 && password === passwordConfirm)
    || (!resetMode && hasExistingStandaloneKey && !password) // editing without changing password
    || (!resetMode && password.length >= 8 && password === passwordConfirm);
  const canTestConnection = credentialsValid;
  const canProceedStep2 = testStatus === 'ok';
  const canSave = passwordValid && !saving;

  // ─── Render ───────────────────────────────────────────────

  const X = icons.X;
  const Check = icons.Check;
  const AlertCircle = icons.CircleAlert;
  const Loader = icons.LoaderCircle;
  const ChevronRight = icons.ChevronRight;
  const ChevronLeft = icons.ChevronLeft;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="w-full max-w-lg rounded bg-bg-primary shadow-lg border border-border-default">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border-default px-4 py-3">
          <h2 className="text-sm font-semibold text-text-primary">{t('config_title')}</h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-bg-secondary">
            <X size={16} />
          </button>
        </div>

        {/* Steps indicator */}
        <div className="flex gap-1 px-4 pt-3">
          {[1, 2, 3].map(s => (
            <div
              key={s}
              className={`h-1 flex-1 rounded ${s <= step ? 'bg-accent' : 'bg-bg-secondary'}`}
            />
          ))}
        </div>

        <div className="px-4 py-4 space-y-4">
          {/* ─── Step 1: Backend Selection ───────────────────── */}
          {step === 1 && (
            <div className="space-y-3">
              <p className="text-xs text-text-secondary font-medium uppercase tracking-wider">
                {t('step_backend')}
              </p>

              <button
                onClick={() => setBackendType('s3')}
                className={`w-full text-left p-3 rounded border-2 ${
                  backendType === 's3' ? 'border-accent bg-bg-secondary' : 'border-border-default'
                }`}
              >
                <div className="text-sm font-medium text-text-primary">{t('backend_s3')}</div>
                <div className="text-xs text-text-secondary">{t('backend_s3_desc')}</div>
              </button>

              <button
                onClick={() => setBackendType('webdav')}
                className={`w-full text-left p-3 rounded border-2 ${
                  backendType === 'webdav' ? 'border-accent bg-bg-secondary' : 'border-border-default'
                }`}
              >
                <div className="text-sm font-medium text-text-primary">{t('backend_webdav')}</div>
                <div className="text-xs text-text-secondary">{t('backend_webdav_desc')}</div>
              </button>

              <button
                onClick={() => fsSupported && setBackendType('fs')}
                disabled={!fsSupported}
                className={`w-full text-left p-3 rounded border-2 ${
                  backendType === 'fs' ? 'border-accent bg-bg-secondary' : 'border-border-default'
                } ${!fsSupported ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                <div className="text-sm font-medium text-text-primary">{t('backend_fs')}</div>
                <div className="text-xs text-text-secondary">{t('backend_fs_desc')}</div>
                {!fsSupported && (
                  <div className="text-xs text-error mt-1">{t('fs_not_supported')}</div>
                )}
              </button>
            </div>
          )}

          {/* ─── Step 2: Credentials ────────────────────── */}
          {step === 2 && (
            <div className="space-y-3">
              <p className="text-xs text-text-secondary font-medium uppercase tracking-wider">
                {t('step_credentials')}
              </p>

              {/* S3 fields */}
              {backendType === 's3' && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-text-secondary mb-1">{t('s3_endpoint')}</label>
                      <input
                        type="text"
                        value={endpoint}
                        onChange={e => setEndpoint(e.target.value)}
                        placeholder={t('s3_endpoint_placeholder')}
                        className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-text-secondary mb-1">{t('s3_region')}</label>
                      <input
                        type="text"
                        value={region}
                        onChange={e => setRegion(e.target.value)}
                        placeholder={t('s3_region_placeholder')}
                        className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-text-secondary mb-1">{t('s3_bucket')}</label>
                      <input
                        type="text"
                        value={bucket}
                        onChange={e => setBucket(e.target.value)}
                        placeholder={t('s3_bucket_placeholder')}
                        className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-text-secondary mb-1">{t('s3_prefix')}</label>
                      <input
                        type="text"
                        value={prefix}
                        onChange={e => setPrefix(e.target.value)}
                        placeholder={t('s3_prefix_placeholder')}
                        className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs text-text-secondary mb-1">{t('s3_access_key')}</label>
                    <input
                      type="password"
                      autoComplete="off"
                      value={accessKeyId}
                      onChange={e => setAccessKeyId(e.target.value)}
                      className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-xs text-text-secondary mb-1">{t('s3_secret_key')}</label>
                    <input
                      type="password"
                      value={secretAccessKey}
                      onChange={e => setSecretAccessKey(e.target.value)}
                      className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none font-mono"
                    />
                  </div>
                </>
              )}

              {/* WebDAV fields */}
              {backendType === 'webdav' && (
                <>
                  <div>
                    <label className="block text-xs text-text-secondary mb-1">{t('webdav_url')}</label>
                    <input
                      type="text"
                      value={webdavUrl}
                      onChange={e => setWebdavUrl(e.target.value)}
                      placeholder={t('webdav_url_placeholder')}
                      className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs text-text-secondary mb-1">{t('webdav_path')}</label>
                    <input
                      type="text"
                      value={webdavPath}
                      onChange={e => setWebdavPath(e.target.value)}
                      placeholder={t('webdav_path_placeholder')}
                      className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs text-text-secondary mb-1">{t('webdav_username')}</label>
                    <input
                      type="text"
                      value={webdavUsername}
                      onChange={e => setWebdavUsername(e.target.value)}
                      className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs text-text-secondary mb-1">{t('webdav_password')}</label>
                    <input
                      type="password"
                      value={webdavPassword}
                      onChange={e => setWebdavPassword(e.target.value)}
                      className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none"
                    />
                  </div>
                </>
              )}

              {/* FS fields */}
              {backendType === 'fs' && (
                <div className="space-y-3">
                  <button
                    onClick={async () => {
                      try {
                        clearFsAdapter();
                        const adapter = getFsAdapter({ backendType: 'fs', backendConfig: { directoryName: '' } } as any);
                        const handle = await adapter.requestAccess();
                        setFsDirectoryName(handle.name);
                        setTestStatus('idle');
                      } catch {
                        // User cancelled picker
                      }
                    }}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 text-sm rounded border border-border-default hover:bg-bg-secondary"
                  >
                    <icons.FolderOpen size={14} />
                    {fsDirectoryName ? fsDirectoryName : t('fs_select_folder')}
                  </button>
                  {fsDirectoryName && (
                    <p className="text-xs text-text-tertiary">{t('fs_reselect_info')}</p>
                  )}
                </div>
              )}

              {/* TLS warning */}
              {insecureEndpoint && (
                <p className="text-xs text-warning flex items-center gap-1">
                  <AlertCircle size={14} /> {t('insecure_endpoint_warning')}
                </p>
              )}

              {/* Connection test */}
              <div className="flex items-center gap-2">
                <button
                  onClick={testConnection}
                  disabled={!canTestConnection || testStatus === 'testing'}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded border border-border-default hover:bg-bg-secondary disabled:opacity-50"
                >
                  {testStatus === 'testing' && <Loader size={14} className="animate-spin" />}
                  {t('test_connection')}
                </button>
                {testStatus === 'ok' && (
                  <span className="flex items-center gap-1 text-xs text-success">
                    <Check size={14} /> {t('connection_ok')}
                  </span>
                )}
                {testStatus === 'error' && (
                  <span className="flex items-center gap-1 text-xs text-error">
                    <AlertCircle size={14} /> {testError}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* ─── Step 3: Encryption ───────────────────────── */}
          {step === 3 && (
            <div className="space-y-3">
              <p className="text-xs text-text-secondary font-medium uppercase tracking-wider">
                {t('step_encryption')}
              </p>

              {znEncryptionEnabled ? (
                <div className="space-y-2">
                  {/* DEK mode */}
                  <button
                    onClick={() => setEncryptionMode('dek')}
                    className={`w-full text-left p-3 rounded border-2 ${
                      encryptionMode === 'dek'
                        ? 'border-accent bg-bg-secondary'
                        : 'border-border-default'
                    }`}
                  >
                    <div className="text-sm font-medium text-text-primary">{t('encryption_dek')}</div>
                    <div className="text-xs text-text-secondary">{t('encryption_dek_desc')}</div>
                  </button>

                  {/* Standalone mode */}
                  <button
                    onClick={() => setEncryptionMode('standalone')}
                    className={`w-full text-left p-3 rounded border-2 ${
                      encryptionMode === 'standalone'
                        ? 'border-accent bg-bg-secondary'
                        : 'border-border-default'
                    }`}
                  >
                    <div className="text-sm font-medium text-text-primary">{t('encryption_standalone')}</div>
                    <div className="text-xs text-text-secondary">{t('encryption_standalone_desc')}</div>
                  </button>
                </div>
              ) : (
                <div className="p-3 rounded bg-bg-secondary border border-border-default">
                  <p className="text-xs text-text-secondary">{t('encryption_zn_not_active')}</p>
                </div>
              )}

              {/* Password fields (standalone mode only) */}
              {encryptionMode === 'standalone' && (
                <div className="space-y-3">
                  {resetMode && (
                    <div className="p-3 rounded border border-error/40 bg-error/5 space-y-1">
                      <p className="text-xs font-medium text-error flex items-center gap-1">
                        <AlertCircle size={14} /> {t('reset_vault_title')}
                      </p>
                      <p className="text-xs text-text-secondary">{t('reset_vault_warning')}</p>
                    </div>
                  )}
                  {hasExistingStandaloneKey && !resetMode && (
                    <p className="text-xs text-text-tertiary">{t('password_keep_existing')}</p>
                  )}
                  <div>
                    <label className="block text-xs text-text-secondary mb-1">
                      {resetMode ? t('new_vault_password') : t('vault_password')}
                    </label>
                    <input
                      type="password"
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      placeholder={hasExistingStandaloneKey && !resetMode ? t('password_unchanged') : ''}
                      className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none"
                    />
                    {password.length > 0 && password.length < 8 && (
                      <p className="text-xs text-error mt-1">{t('vault_password_too_short')}</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs text-text-secondary mb-1">{t('vault_password_confirm')}</label>
                    <input
                      type="password"
                      value={passwordConfirm}
                      onChange={e => setPasswordConfirm(e.target.value)}
                      className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none"
                    />
                    {passwordConfirm.length > 0 && password !== passwordConfirm && (
                      <p className="text-xs text-error mt-1">{t('vault_password_mismatch')}</p>
                    )}
                  </div>
                  {hasExistingStandaloneKey && (
                    <button
                      type="button"
                      onClick={() => {
                        setResetMode(!resetMode);
                        setPassword('');
                        setPasswordConfirm('');
                      }}
                      className="text-xs text-text-tertiary hover:text-text-secondary underline"
                    >
                      {resetMode ? t('reset_vault_cancel') : t('forgot_password')}
                    </button>
                  )}
                </div>
              )}

              {/* Auto-backup */}
              <div className="pt-3 border-t border-border-default space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoBackup}
                    onChange={e => setAutoBackup(e.target.checked)}
                    className="accent-accent"
                  />
                  <span className="text-sm text-text-primary">{t('auto_backup')}</span>
                </label>
                {autoBackup && (
                  <div className="flex items-center gap-2 ml-6">
                    <label className="text-xs text-text-secondary">{t('auto_backup_interval')}</label>
                    <input
                      type="number"
                      min={15}
                      max={1440}
                      value={autoBackupInterval}
                      onChange={e => setAutoBackupInterval(Math.max(15, parseInt(e.target.value) || 15))}
                      className="w-20 px-2 py-1 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:border-accent outline-none"
                    />
                  </div>
                )}
              </div>

            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-between border-t border-border-default px-4 py-3">
          <div>
            {step > 1 && (
              <button
                onClick={() => setStep(step - 1)}
                className="flex items-center gap-1 px-3 py-1.5 text-sm rounded border border-border-default hover:bg-bg-secondary"
              >
                <ChevronLeft size={14} /> {t('previous')}
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="px-3 py-1.5 text-sm rounded border border-border-default hover:bg-bg-secondary"
            >
              {t('cancel')}
            </button>
            {step < 3 ? (
              <button
                onClick={() => setStep(step + 1)}
                disabled={step === 2 && !canProceedStep2}
                className="flex items-center gap-1 px-3 py-1.5 text-sm rounded bg-accent text-white hover:opacity-90 disabled:opacity-50"
              >
                {t('next')} <ChevronRight size={14} />
              </button>
            ) : (
              <button
                onClick={handleSave}
                disabled={!canSave}
                className={`px-3 py-1.5 text-sm font-medium text-white rounded hover:opacity-90 disabled:opacity-50 ${resetMode ? 'bg-error' : 'bg-accent'}`}
              >
                {saving ? t('saving') : resetMode ? t('reset_vault_confirm') : t('save_config')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
