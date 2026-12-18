// ─── VaultBackupAllModal ─────────────────────────────────────
//
// Modal for backing up all dossiers at once. Shows per-dossier
// status and runs backups sequentially.

import { useState, useCallback, useRef, useEffect } from 'react';
import { getHostAPI } from '../hostAPI.ts';
import { PLUGIN_ID, I18N_NS } from '../constants.ts';
import { useVaultConfig } from '../hooks/useVaultConfig.ts';
import { notifyBackupStateChanged } from '../hooks/useBackupStatus.ts';
import { ProgressBar } from './common/ProgressBar.tsx';
import { performFullBackup } from '../services/backupService.ts';
import { repairVault } from '../services/maintenanceService.ts';
import { getLakeChangedAt, latestChange } from '../services/lakeWatcher.ts';
import { prepareAdapter } from '../storage/adapterFactory.ts';
import { createCryptoProvider, isVaultUnlocked, unlockVault } from '../crypto/cryptoFactory.ts';

type DossierStatus = 'up_to_date' | 'needs_backup' | 'backing_up' | 'done' | 'error';

interface DossierInfo {
  id: string;
  name: string;
  updatedAt: Date;
  lastBackupAt: string | null;
  status: DossierStatus;
  error?: string;
}

interface VaultBackupAllModalProps {
  onClose: () => void;
}

export function VaultBackupAllModal({ onClose }: VaultBackupAllModalProps) {
  const api = getHostAPI();
  const t = (key: string, opts?: Record<string, unknown>) =>
    api.i18n.t(key, { ns: I18N_NS, ...opts });

  const { config, loading: configLoading } = useVaultConfig();

  const [dossiers, setDossiers] = useState<DossierInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [backingUp, setBackingUp] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [currentProgress, setCurrentProgress] = useState(0);
  const [currentMessage, setCurrentMessage] = useState('');
  const [completed, setCompleted] = useState(false);
  const [vaultPassword, setVaultPassword] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [vaultUnlocked, setVaultUnlocked] = useState(isVaultUnlocked());
  const [repairing, setRepairing] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const needsUnlock = config?.encryptionMode === 'standalone' && !vaultUnlocked;

  const X = api.icons.X;
  const Archive = api.icons.Archive;
  const CloudUpload = api.icons.CloudUpload;
  const Check = api.icons.Check;
  const CircleAlert = api.icons.CircleAlert;
  const Circle = api.icons.Circle;
  const Loader = api.icons.Loader;

  // Load all dossiers and their backup status
  useEffect(() => {
    // Nothing to load yet: leave the loading state so the "not configured"
    // message or the unlock prompt can show (they were stuck behind "...").
    if (configLoading) return;
    if (!config || (config.encryptionMode === 'standalone' && !vaultUnlocked)) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    (async () => {
      try {
        const allDossiers = await api.repositories.dossierRepository.getAll();

        // Check which dossiers actually exist on the remote
        const remoteHashes = new Set<string>();
        const dossierHashMap = new Map<string, string>();
        try {
          const adapter = await prepareAdapter(config);
          const crypto = await createCryptoProvider(config);
          const { loadRemoteIndex, hashDossierId } = await import('../services/indexService.ts');
          const index = await loadRemoteIndex(adapter, crypto);
          if (index) {
            for (const entry of index.entries) {
              remoteHashes.add(entry.dossierHash);
            }
          }
          for (const d of allDossiers) {
            const hash = await hashDossierId(d.id);
            dossierHashMap.set(d.id, hash);
          }
        } catch {
          // If we can't read the remote index, treat all as needing backup
        }

        const infos: DossierInfo[] = [];

        for (const d of allDossiers) {
          let lastBackupAt: string | null = null;
          try {
            const state = await api.pluginData.get(PLUGIN_ID, d.id, 'backup-state');
            if (state?.lastBackupAt) lastBackupAt = state.lastBackupAt;
          } catch { /* no state yet */ }

          const updatedAt = d.updatedAt instanceof Date ? d.updatedAt : new Date(d.updatedAt);
          // ZN v3: a DataLake change leaves updatedAt as it is
          const lastChange = latestChange(d.updatedAt, await getLakeChangedAt(d.id)) ?? updatedAt;

          // Check if backup actually exists on remote
          const hash = dossierHashMap.get(d.id);
          const existsRemotely = hash ? remoteHashes.has(hash) : false;
          const needsBackup = !existsRemotely || !lastBackupAt || lastChange.getTime() > new Date(lastBackupAt).getTime();

          infos.push({
            id: d.id,
            name: d.name || 'Sans nom',
            updatedAt,
            lastBackupAt,
            status: needsBackup ? 'needs_backup' : 'up_to_date',
          });
        }

        if (!cancelled) setDossiers(infos);
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Error');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [config, configLoading, vaultUnlocked]);

  const needsBackupCount = dossiers.filter(d => d.status === 'needs_backup').length;
  const errorCount = dossiers.filter(d => d.status === 'error').length;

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

  const handleBackupAll = useCallback(async () => {
    if (!config || backingUp) return;

    const toBackup = dossiers.filter(d => d.status === 'needs_backup');
    if (toBackup.length === 0) return;

    setBackingUp(true);
    setCompleted(false);
    const controller = new AbortController();
    abortRef.current = controller;

    let adapter, crypto;
    try {
      adapter = await prepareAdapter(config);
      crypto = await createCryptoProvider(config);
    } catch (err) {
      api.toast.error(err instanceof Error ? err.message : t('error_unknown'));
      setBackingUp(false);
      abortRef.current = null;
      return;
    }

    const vaultId = config.vaultId ?? PLUGIN_ID;

    for (let i = 0; i < toBackup.length; i++) {
      if (controller.signal.aborted) break;

      const dossier = toBackup[i];
      setCurrentIndex(i);
      setCurrentProgress(0);
      setCurrentMessage('');

      // Mark as backing_up
      setDossiers(prev => prev.map(d =>
        d.id === dossier.id ? { ...d, status: 'backing_up' as DossierStatus } : d
      ));

      try {
        await performFullBackup(
          dossier.id,
          dossier.name,
          adapter,
          crypto,
          vaultId,
          (pct, msg) => {
            setCurrentProgress(pct);
            setCurrentMessage(msg);
          },
          controller.signal,
        );

        setDossiers(prev => prev.map(d =>
          d.id === dossier.id ? { ...d, status: 'done' as DossierStatus } : d
        ));
      } catch (err) {
        if (controller.signal.aborted) break;
        const msg = err instanceof DOMException
          ? t('error_decrypt_failed')
          : (err instanceof Error ? err.message : t('error_unknown'));
        setDossiers(prev => prev.map(d =>
          d.id === dossier.id ? { ...d, status: 'error' as DossierStatus, error: msg } : d
        ));
      }
    }

    notifyBackupStateChanged();
    setBackingUp(false);
    setCompleted(true);
    setCurrentIndex(-1);
    abortRef.current = null;
  }, [config, backingUp, dossiers, t]);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleRepair = useCallback(async () => {
    if (!config || repairing || backingUp) return;
    setRepairing(true);
    try {
      const adapter = await prepareAdapter(config);
      const crypto = await createCryptoProvider(config);
      const res = await repairVault(adapter, crypto);
      if (res.removed > 0) api.toast.success(t('repair_done', { count: res.removed }));
      else api.toast.info(t('repair_none'));
    } catch (err) {
      api.toast.error(err instanceof Error ? err.message : t('error_unknown'));
    } finally {
      setRepairing(false);
    }
  }, [config, repairing, backingUp, t]);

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
            <span className="text-sm font-medium">{t('backup_all_title')}</span>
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
          {configLoading || loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-text-tertiary text-sm">
              <Loader size={14} className="animate-spin" />
              {t('loading_backups')}
            </div>
          ) : loadError ? (
            <div className="px-4 py-8 text-center text-sm text-error">{loadError}</div>
          ) : !config ? (
            <div className="px-4 py-8 text-center text-sm text-text-tertiary">
              {t('not_configured')}
            </div>
          ) : (
            <>
              {/* Unlock prompt */}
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

              {/* Summary */}
              {!needsUnlock && !backingUp && !completed && (
                <div className="px-4 py-3 border-b border-border-default">
                  <p className="text-sm text-text-secondary">
                    {needsBackupCount === 0
                      ? t('backup_all_up_to_date')
                      : t('backup_all_needs_backup', { count: needsBackupCount })}
                  </p>
                </div>
              )}

              {/* Progress during backup */}
              {backingUp && currentIndex >= 0 && (
                <div className="px-4 py-3 border-b border-border-default space-y-2">
                  <p className="text-xs text-text-secondary">
                    {t('backup_all_progress', {
                      current: currentIndex + 1,
                      total: dossiers.filter(d => d.status === 'needs_backup' || d.status === 'backing_up' || d.status === 'done' || d.status === 'error').length,
                    })}
                  </p>
                  <ProgressBar percent={currentProgress} message={currentMessage} />
                </div>
              )}

              {/* Completed summary */}
              {completed && (
                <div className="px-4 py-3 border-b border-border-default">
                  <div className="flex items-center gap-2">
                    <Check size={14} className="text-success" />
                    <p className="text-sm text-text-secondary">
                      {t('backup_all_complete')}
                      {errorCount > 0 && (
                        <span className="text-error ml-2">
                          ({t('backup_all_errors', { count: errorCount })})
                        </span>
                      )}
                    </p>
                  </div>
                </div>
              )}

              {/* Dossier list */}
              {!needsUnlock && (
                <div className="px-4 py-3 max-h-64 overflow-y-auto">
                  {dossiers.length === 0 ? (
                    <p className="text-xs text-text-tertiary">{t('no_backups_found')}</p>
                  ) : (
                    <div className="space-y-1">
                      {dossiers.map((d) => (
                        <DossierRow
                          key={d.id}
                          dossier={d}
                          icons={{ Check, CircleAlert, Circle, Loader, CloudUpload }}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Actions */}
              {!needsUnlock && (
                <div className="px-4 py-3 border-t border-border-default">
                  {backingUp ? (
                    <button
                      onClick={handleCancel}
                      className="flex items-center gap-1.5 text-xs text-text-secondary hover:text-error"
                    >
                      <X size={12} />
                      {t('cancel')}
                    </button>
                  ) : (
                    <div className="space-y-2">
                      <button
                        onClick={completed ? onClose : handleBackupAll}
                        disabled={!completed && needsBackupCount === 0}
                        className="flex items-center justify-center gap-2 w-full px-3 py-1.5 text-sm font-medium rounded bg-accent text-white hover:bg-accent/90 disabled:opacity-50"
                      >
                        {completed ? (
                          <>{t('close')}</>
                        ) : (
                          <>
                            <CloudUpload size={14} />
                            {t('backup_all')}
                          </>
                        )}
                      </button>
                      <button
                        onClick={handleRepair}
                        disabled={repairing}
                        title={t('repair_orphans_hint')}
                        className="flex items-center justify-center gap-1.5 w-full text-xs text-text-tertiary hover:text-text-secondary disabled:opacity-50"
                      >
                        {repairing && <Loader size={12} className="animate-spin" />}
                        {repairing ? t('repair_running') : t('repair_orphans')}
                      </button>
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

function DossierRow({
  dossier,
  icons,
}: {
  dossier: DossierInfo;
  icons: {
    Check: React.ComponentType<{ size?: number; className?: string }>;
    CircleAlert: React.ComponentType<{ size?: number; className?: string }>;
    Circle: React.ComponentType<{ size?: number; className?: string }>;
    Loader: React.ComponentType<{ size?: number; className?: string }>;
    CloudUpload: React.ComponentType<{ size?: number; className?: string }>;
  };
}) {
  let StatusIcon: React.ReactNode;

  switch (dossier.status) {
    case 'up_to_date':
    case 'done':
      StatusIcon = <icons.Check size={12} className="text-success shrink-0" />;
      break;
    case 'needs_backup':
      StatusIcon = <icons.Circle size={12} className="text-warning shrink-0" />;
      break;
    case 'backing_up':
      StatusIcon = <icons.Loader size={12} className="text-warning animate-spin shrink-0" />;
      break;
    case 'error':
      StatusIcon = <icons.CircleAlert size={12} className="text-error shrink-0" />;
      break;
  }

  return (
    <div className="flex items-center gap-2 py-1.5 px-2 rounded text-xs">
      {StatusIcon}
      <div className="flex-1 min-w-0">
        <p className="text-text-primary truncate">{dossier.name}</p>
        {dossier.status === 'error' && dossier.error && (
          <p className="text-error truncate">{dossier.error}</p>
        )}
      </div>
    </div>
  );
}
