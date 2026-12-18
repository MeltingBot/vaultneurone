// ─── VaultBackupModal ────────────────────────────────────────
//
// Modal showing backup status, manual backup action,
// and a restore shortcut for the current dossier.
// Replaces the former panel:right approach.

import { useState, useCallback, useRef, useEffect } from 'react';
import { getHostAPI } from '../hostAPI.ts';
import { PLUGIN_ID, I18N_NS } from '../constants.ts';
import { useVaultConfig } from '../hooks/useVaultConfig.ts';
import { useBackupStatus, notifyBackupStateChanged } from '../hooks/useBackupStatus.ts';
import { ProgressBar } from './common/ProgressBar.tsx';
import { performFullBackup } from '../services/backupService.ts';
import { loadDossierManifest } from '../services/restoreService.ts';
import { deleteSnapshot } from '../services/snapshotService.ts';
import { prepareAdapter, isBackendReady, reconnectFsFolder } from '../storage/adapterFactory.ts';
import { createCryptoProvider, isVaultUnlocked, unlockVault, invalidateVEK } from '../crypto/cryptoFactory.ts';
import type { SnapshotEntry } from '../types/manifest.ts';

interface VaultBackupModalProps {
  onClose: () => void;
  onRestore?: () => void;
  /**
   * Start a backup as soon as the vault is ready (config loaded, vault
   * unlocked): opened from Ctrl+Shift+S or the canvas context menu.
   */
  autoStart?: boolean;
}

export function VaultBackupModal({ onClose, onRestore, autoStart = false }: VaultBackupModalProps) {
  const api = getHostAPI();
  const t = (key: string, opts?: Record<string, unknown>) =>
    api.i18n.t(key, { ns: I18N_NS, ...opts });

  const dossierStore = api.stores.useDossierStore;
  const dossierId = dossierStore((s: any) => s.currentDossier?.id) ?? null;

  const { config, loading: configLoading } = useVaultConfig();
  const backupStatus = useBackupStatus(dossierId);

  const [backingUp, setBackingUp] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressMessage, setProgressMessage] = useState('');
  const [vaultPassword, setVaultPassword] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [vaultUnlocked, setVaultUnlocked] = useState(isVaultUnlocked());
  const [snapshots, setSnapshots] = useState<SnapshotEntry[]>([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotsError, setSnapshotsError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // FS backend: directory handle lost (page reload / browser restart)
  const [fsNeedsReconnect, setFsNeedsReconnect] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // Check if vault needs password (standalone mode, not unlocked)
  const needsUnlock = config?.encryptionMode === 'standalone' && !vaultUnlocked;

  const X = api.icons.X;
  const Archive = api.icons.Archive;
  const Clock = api.icons.Clock;
  const CloudUpload = api.icons.CloudUpload;
  const CircleAlert = api.icons.CircleAlert;
  const Check = api.icons.Check;
  const Download = api.icons.CloudDownload;
  const Trash2 = api.icons.Trash2;

  // Load snapshots from remote manifest
  useEffect(() => {
    if (!config || !dossierId) return;
    if (config.encryptionMode === 'standalone' && !vaultUnlocked) return;

    let cancelled = false;
    setSnapshotsLoading(true);
    setSnapshotsError(null);

    (async () => {
      try {
        const adapter = await prepareAdapter(config);
        // FS backend: the handle may be gone after a reload and the silent
        // restore (no user gesture) can fail — offer an explicit reconnect.
        if (!isBackendReady(config)) {
          if (!cancelled) { setFsNeedsReconnect(true); setSnapshotsLoading(false); }
          return;
        }
        if (!cancelled) setFsNeedsReconnect(false);
        const crypto = await createCryptoProvider(config);
        const { hashDossierId } = await import('../services/indexService.ts');
        const dossierHash = await hashDossierId(dossierId);
        const manifest = await loadDossierManifest(adapter, crypto, dossierHash);

        if (!cancelled) {
          setSnapshots(manifest ? [...manifest.snapshots].reverse() : []);
        }
      } catch (err) {
        if (!cancelled) {
          if (err instanceof DOMException || (err instanceof Error && err.message.includes('magic bytes'))) {
            invalidateVEK();
            setVaultUnlocked(false);
            setSnapshotsError(t('error_bad_password'));
          } else {
            setSnapshotsError(err instanceof Error ? err.message : 'Error');
          }
        }
      } finally {
        if (!cancelled) setSnapshotsLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [config, dossierId, backupStatus.lastBackupAt, vaultUnlocked, reloadKey]);

  const handleDeleteSnapshot = useCallback(async (snapshotId: string) => {
    if (!config || !dossierId || deletingId) return;

    setDeletingId(snapshotId);
    try {
      const adapter = await prepareAdapter(config);
      const crypto = await createCryptoProvider(config);
      await deleteSnapshot(dossierId, snapshotId, adapter, crypto);
      setSnapshots((prev) => prev.filter(s => s.snapshotId !== snapshotId));
      api.toast.success(t('delete') + ' OK');
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('error_unknown');
      api.toast.error(msg);
    } finally {
      setDeletingId(null);
    }
  }, [config, dossierId, deletingId, api, t]);

  const handleUnlock = useCallback(async () => {
    if (!config || !vaultPassword) return;
    setUnlocking(true);
    setUnlockError(null);
    try {
      await unlockVault(vaultPassword, config);
      setVaultPassword('');
      setVaultUnlocked(true);
    } catch {
      setUnlockError(t('error_bad_password'));
    } finally {
      setUnlocking(false);
    }
  }, [config, vaultPassword, t]);

  const handleReconnectFs = useCallback(async () => {
    if (!config) return;
    const ok = await reconnectFsFolder(config);
    if (ok) {
      setFsNeedsReconnect(false);
      setReloadKey((k) => k + 1);
    }
  }, [config]);

  const handleBackup = useCallback(async () => {
    if (!config || !dossierId || backingUp) return;

    setBackingUp(true);
    setProgress(0);
    setProgressMessage('');
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      let adapter = await prepareAdapter(config);
      // FS backend: if the handle wasn't recovered, prompt for the folder
      // now — we are inside a user gesture, so the picker is allowed.
      if (!isBackendReady(config)) {
        const ok = await reconnectFsFolder(config);
        if (!ok) {
          setBackingUp(false);
          abortRef.current = null;
          api.toast.error(t('fs_select_folder'));
          return;
        }
        setFsNeedsReconnect(false);
        adapter = await prepareAdapter(config);
      }
      const crypto = await createCryptoProvider(config);

      // Get dossier name from store
      let dossierName = 'Dossier';
      try {
        const store = api.stores.useDossierStore.getState();
        if (store.currentDossier?.name) {
          dossierName = store.currentDossier.name;
        }
      } catch { /* use default */ }

      const result = await performFullBackup(
        dossierId,
        dossierName,
        adapter,
        crypto,
        config.vaultId ?? PLUGIN_ID,
        (pct, msg) => {
          setProgress(pct);
          setProgressMessage(msg);
        },
        controller.signal,
      );

      if (result.success) {
        setVaultUnlocked(true);
        api.toast.success(t('backup_success'));
        notifyBackupStateChanged();
      } else {
        api.toast.error(result.error ?? t('backup_error'));
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'Backup cancelled') {
        // Silent on cancel
      } else if (err instanceof DOMException || (err instanceof Error && err.message.includes('magic bytes'))) {
        // Wrong password got through — invalidate VEK so user can retry
        invalidateVEK();
        setVaultUnlocked(false);
        api.toast.error(t('error_bad_password'));
      } else {
        const msg = err instanceof Error ? err.message : t('backup_error');
        api.toast.error(msg);
      }
    } finally {
      setBackingUp(false);
      abortRef.current = null;
    }
  }, [config, dossierId, backingUp, api, t]);

  // Auto-start once (Ctrl+Shift+S / context menu). A standalone vault that
  // is still locked waits for the password typed in this modal.
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (!autoStart || autoStartedRef.current) return;
    if (configLoading || !config || !dossierId || needsUnlock) return;
    autoStartedRef.current = true;
    void handleBackup();
  }, [autoStart, configLoading, config, dossierId, needsUnlock, handleBackup]);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleRestore = useCallback(() => {
    onClose();
    onRestore?.();
  }, [onClose, onRestore]);

  // Close on Escape
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !backingUp) onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose, backingUp]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={(e) => {
      if (e.target === e.currentTarget && !backingUp) onClose();
    }}>
      <div className="bg-bg-primary border border-border-default rounded shadow-lg w-full max-w-md flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <div className="flex items-center gap-2">
            <Archive size={16} />
            <span className="text-sm font-medium">{t('panel_title')}</span>
          </div>
          <button
            onClick={onClose}
            disabled={backingUp}
            className="text-text-tertiary hover:text-text-primary disabled:opacity-50"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1">
          {configLoading ? (
            <div className="flex items-center justify-center py-8 text-text-tertiary text-sm">...</div>
          ) : !config ? (
            <NotConfiguredContent t={t} Archive={Archive} />
          ) : !dossierId ? (
            <div className="px-4 py-8 flex flex-col items-center gap-3">
              <p className="text-sm text-text-tertiary">{t('no_dossier_open')}</p>
              {onRestore && (
                <button
                  onClick={handleRestore}
                  className="flex items-center gap-2 px-3 py-1.5 text-sm rounded border border-border-default text-text-secondary hover:bg-bg-secondary"
                >
                  <Download size={14} />
                  {t('restore')}
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Status */}
              <div className="px-4 py-3 border-b border-border-default">
                <StatusLine
                  status={backupStatus.status}
                  lastBackupAt={backupStatus.lastBackupAt}
                  lastError={backupStatus.lastError}
                  t={t}
                  icons={{ Check, CircleAlert, Clock, CloudUpload }}
                />
              </div>

              {/* FS reconnect prompt (directory handle lost after reload) */}
              {fsNeedsReconnect && !backingUp && (
                <div className="px-4 py-3 border-b border-border-default">
                  <div className="flex items-start gap-2 mb-2">
                    <CircleAlert size={14} className="text-warning mt-0.5 shrink-0" />
                    <p className="text-xs text-text-secondary">{t('fs_reconnect_hint')}</p>
                  </div>
                  <button
                    onClick={handleReconnectFs}
                    className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium rounded bg-accent text-white hover:bg-accent/90"
                  >
                    <api.icons.FolderOpen size={14} />
                    {t('fs_reconnect')}
                  </button>
                </div>
              )}

              {/* Unlock prompt (standalone mode, vault locked) */}
              {needsUnlock && !backingUp && (
                <div className="px-4 py-3 border-b border-border-default">
                  <p className="text-xs text-text-secondary mb-2">{t('vault_password')}</p>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      value={vaultPassword}
                      onChange={(e) => setVaultPassword(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') handleUnlock(); }}
                      placeholder={t('vault_password')}
                      className="flex-1 px-2 py-1.5 text-sm border border-border-default rounded bg-bg-primary text-text-primary"
                    />
                    <button
                      onClick={handleUnlock}
                      disabled={!vaultPassword || unlocking}
                      className="px-3 py-1.5 text-sm font-medium bg-accent text-white rounded hover:bg-accent/90 disabled:opacity-50"
                    >
                      {unlocking ? '...' : t('confirm')}
                    </button>
                  </div>
                  {unlockError && (
                    <p className="text-xs text-error mt-1">{unlockError}</p>
                  )}
                </div>
              )}

              {/* Actions */}
              <div className="px-4 py-3 border-b border-border-default">
                {backingUp ? (
                  <div className="space-y-2">
                    <ProgressBar percent={progress} message={progressMessage} />
                    <button
                      onClick={handleCancel}
                      className="flex items-center gap-1.5 text-xs text-text-secondary hover:text-error"
                    >
                      <X size={12} />
                      {t('cancel')}
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <button
                      onClick={handleBackup}
                      disabled={needsUnlock || backupStatus.status === 'backing-up'}
                      className="flex-1 flex items-center justify-center gap-2 px-3 py-1.5 text-sm font-medium rounded bg-accent text-white hover:bg-accent/90 disabled:opacity-50"
                    >
                      <CloudUpload size={14} />
                      {t('backup_now')}
                    </button>
                    {onRestore && (
                      <button
                        onClick={handleRestore}
                        disabled={needsUnlock}
                        className="flex items-center justify-center gap-2 px-3 py-1.5 text-sm rounded border border-border-default text-text-secondary hover:bg-bg-secondary disabled:opacity-50"
                      >
                        <Download size={14} />
                        {t('restore')}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Snapshots */}
              {!needsUnlock && !fsNeedsReconnect && (
                <div className="px-4 py-3 max-h-48 overflow-y-auto">
                  <h3 className="text-xs font-medium text-text-secondary uppercase tracking-wide mb-2">
                    {t('snapshots_title')}
                  </h3>
                  {snapshotsLoading ? (
                    <p className="text-xs text-text-tertiary">...</p>
                  ) : snapshotsError ? (
                    <div className="flex items-center gap-2">
                      <p className="text-xs text-error flex-1">{snapshotsError}</p>
                      <button
                        onClick={() => setReloadKey(k => k + 1)}
                        className="text-xs text-accent hover:underline shrink-0"
                      >
                        {t('restore')}
                      </button>
                    </div>
                  ) : snapshots.length === 0 ? (
                    <p className="text-xs text-text-tertiary">{t('never_backed_up')}</p>
                  ) : (
                    <div className="space-y-1">
                      {snapshots.map((snap) => (
                        <SnapshotRow
                          key={snap.snapshotId}
                          snapshot={snap}
                          t={t}
                          Clock={Clock}
                          Trash2={Trash2}
                          deleting={deletingId === snap.snapshotId}
                          onDelete={() => handleDeleteSnapshot(snap.snapshotId)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Sub-components ─────────────────────────────────────────

function NotConfiguredContent({
  t,
  Archive,
}: {
  t: (key: string) => string;
  Archive: React.ComponentType<{ size?: number }>;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-4 py-8">
      <div className="text-text-tertiary">
        <Archive size={32} />
      </div>
      <p className="text-sm text-text-secondary text-center">
        {t('not_configured')}
      </p>
    </div>
  );
}

function StatusLine({
  status,
  lastBackupAt,
  lastError,
  t,
  icons,
}: {
  status: string;
  lastBackupAt: string | null;
  lastError: string | null;
  t: (key: string, opts?: Record<string, unknown>) => string;
  icons: {
    Check: React.ComponentType<{ size?: number; className?: string }>;
    CircleAlert: React.ComponentType<{ size?: number; className?: string }>;
    Clock: React.ComponentType<{ size?: number; className?: string }>;
    CloudUpload: React.ComponentType<{ size?: number; className?: string }>;
  };
}) {
  if (status === 'error' && lastError) {
    return (
      <div className="flex items-start gap-2">
        <icons.CircleAlert size={14} className="text-error mt-0.5 shrink-0" />
        <div>
          <p className="text-sm text-error">{t('backup_error')}</p>
          <p className="text-xs text-text-secondary mt-0.5">{lastError}</p>
        </div>
      </div>
    );
  }

  if (status === 'backing-up') {
    return (
      <div className="flex items-center gap-2">
        <icons.CloudUpload size={14} className="text-warning animate-pulse" />
        <p className="text-sm text-text-secondary">{t('backup_in_progress')}</p>
      </div>
    );
  }

  if (lastBackupAt) {
    return (
      <div className="flex items-center gap-2">
        <icons.Check size={14} className="text-success" />
        <p className="text-sm text-text-secondary">
          {t('last_backup', { time: formatRelativeTime(lastBackupAt) })}
        </p>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <icons.Clock size={14} className="text-text-tertiary" />
      <p className="text-sm text-text-tertiary">{t('never_backed_up')}</p>
    </div>
  );
}

function SnapshotRow({
  snapshot,
  t,
  Clock,
  Trash2,
  deleting,
  onDelete,
}: {
  snapshot: SnapshotEntry;
  t: (key: string, opts?: Record<string, unknown>) => string;
  Clock: React.ComponentType<{ size?: number; className?: string }>;
  Trash2: React.ComponentType<{ size?: number; className?: string }>;
  deleting: boolean;
  onDelete: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const date = new Date(snapshot.timestamp);
  const sizeStr = formatBytes(snapshot.totalSize);

  // Reset confirm state after 3s
  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), 3000);
    return () => clearTimeout(timer);
  }, [confirming]);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (confirming) {
      onDelete();
      setConfirming(false);
    } else {
      setConfirming(true);
    }
  };

  return (
    <div className="flex items-center gap-2 py-1.5 px-2 rounded hover:bg-bg-secondary text-xs group">
      <Clock size={12} className="text-text-tertiary shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-text-primary truncate">
          {date.toLocaleDateString()} {date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </p>
        <p className="text-text-tertiary">
          {snapshot.type === 'full' ? t('snapshot_full') : t('snapshot_incremental')}
          {' · '}
          {sizeStr}
        </p>
      </div>
      {confirming ? (
        <button
          onClick={handleClick}
          disabled={deleting}
          className="px-1.5 py-0.5 rounded text-error bg-error/10 hover:bg-error/20 disabled:opacity-50 whitespace-nowrap"
        >
          {deleting ? '...' : t('confirm')}
        </button>
      ) : (
        <button
          onClick={handleClick}
          disabled={deleting}
          className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-error disabled:opacity-50 transition-opacity"
          title={t('delete')}
        >
          <Trash2 size={12} />
        </button>
      )}
    </div>
  );
}

// ─── Helpers ────────────────────────────────────────────────

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatRelativeTime(isoString: string): string {
  const date = new Date(isoString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMinutes = Math.floor(diffMs / 60_000);

  if (diffMinutes < 1) return 'a l\'instant';
  if (diffMinutes < 60) return `il y a ${diffMinutes}min`;

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `il y a ${diffHours}h`;

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `il y a ${diffDays}j`;

  return date.toLocaleDateString();
}
