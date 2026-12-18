// ─── RestoreModal ────────────────────────────────────────────
//
// Restore wizard:
// 1. Pick a backed-up dossier from the remote index (or restore all)
// 2. Pick a snapshot (or use latest) → restore with progress
//
// Handles conflict detection (dossier already exists locally).

import { useState, useEffect, useCallback, useRef } from 'react';
import { getHostAPI } from '../hostAPI.ts';
import { I18N_NS } from '../constants.ts';
import { useVaultConfig } from '../hooks/useVaultConfig.ts';
import { ProgressBar } from './common/ProgressBar.tsx';
import {
  listRemoteDossiers,
  loadDossierManifest,
  detectConflict,
  performRestore,
} from '../services/restoreService.ts';
import { prepareAdapter, isBackendReady, reconnectFsFolder } from '../storage/adapterFactory.ts';
import { createCryptoProvider, isVaultUnlocked, unlockVault, invalidateVEK } from '../crypto/cryptoFactory.ts';
import type { RemoteIndexEntry, SnapshotEntry } from '../types/manifest.ts';
import type { ConflictInfo } from '../types/events.ts';

interface RestoreModalProps {
  onClose: () => void;
}

type Step = 'dossier' | 'snapshot' | 'conflict' | 'restoring' | 'restoring_all' | 'done';

type RestoreAllDossierStatus = 'pending' | 'restoring' | 'done' | 'skipped' | 'error';
interface RestoreAllEntry {
  entry: RemoteIndexEntry;
  status: RestoreAllDossierStatus;
  error?: string;
  /** Import warnings from ZN (already translated), e.g. a DataLake left out */
  warnings?: string[];
}

export function RestoreModal({ onClose }: RestoreModalProps) {
  const api = getHostAPI();
  const t = (key: string, opts?: Record<string, unknown>) =>
    api.i18n.t(key, { ns: I18N_NS, ...opts });

  const { config } = useVaultConfig();

  const [step, setStep] = useState<Step>('dossier');
  const [dossiers, setDossiers] = useState<RemoteIndexEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // FS backend: directory handle lost (page reload / browser restart)
  const [fsNeedsReconnect, setFsNeedsReconnect] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [selectedDossier, setSelectedDossier] = useState<RemoteIndexEntry | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotEntry[]>([]);
  const [selectedSnapshot, setSelectedSnapshot] = useState<SnapshotEntry | null>(null);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);

  const [conflict, setConflict] = useState<ConflictInfo | null>(null);
  const [progress, setProgress] = useState(0);
  const [progressMessage, setProgressMessage] = useState('');
  const [restoreResult, setRestoreResult] = useState<{ success: boolean; error?: string; warnings?: string[] } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Restore-all state
  const [restoreAllEntries, setRestoreAllEntries] = useState<RestoreAllEntry[]>([]);
  const [restoreAllIndex, setRestoreAllIndex] = useState(-1);
  const [restoreAllCompleted, setRestoreAllCompleted] = useState(false);
  const [conflictStrategy, setConflictStrategy] = useState<'overwrite' | 'copy'>('overwrite');

  // Vault unlock state (standalone mode)
  const [vaultPassword, setVaultPassword] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [vaultUnlocked, setVaultUnlocked] = useState(isVaultUnlocked());
  const needsUnlock = config?.encryptionMode === 'standalone' && !vaultUnlocked;

  // Icons
  const X = api.icons.X;
  const Archive = api.icons.Archive;
  const Clock = api.icons.Clock;
  const AlertTriangle = api.icons.TriangleAlert;
  const Check = api.icons.Check;
  const Download = api.icons.CloudDownload;
  const CircleAlert = api.icons.CircleAlert;
  const Circle = api.icons.Circle;
  const Loader = api.icons.Loader;

  // ─── Unlock vault (standalone mode) ────────────────────────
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

  // ─── Load dossier list ──────────────────────────────────────
  useEffect(() => {
    if (!config) return;
    // Don't attempt if vault is locked (crypto will throw)
    if (config.encryptionMode === 'standalone' && !vaultUnlocked) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const adapter = await prepareAdapter(config);
        // FS backend: handle may be gone after a reload and the silent
        // restore (no user gesture) can fail — offer an explicit reconnect.
        if (!isBackendReady(config)) {
          if (!cancelled) { setFsNeedsReconnect(true); setLoading(false); }
          return;
        }
        if (!cancelled) setFsNeedsReconnect(false);
        const crypto = await createCryptoProvider(config);
        const entries = await listRemoteDossiers(adapter, crypto);
        if (!cancelled) {
          setDossiers(entries);
        }
      } catch (err) {
        if (!cancelled) {
          if (err instanceof DOMException || (err instanceof Error && err.message.includes('magic bytes'))) {
            invalidateVEK();
            setVaultUnlocked(false);
            setError(t('error_bad_password'));
          } else {
            setError(err instanceof Error ? err.message : t('error_unknown'));
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [config, vaultUnlocked, reloadKey]);

  // ─── Reconnect FS folder (handle lost after reload) ─────────
  const handleReconnectFs = useCallback(async () => {
    if (!config) return;
    const ok = await reconnectFsFolder(config);
    if (ok) {
      setFsNeedsReconnect(false);
      setReloadKey((k) => k + 1);
    }
  }, [config]);

  // ─── Select dossier → load snapshots ──────────────────────
  const handleSelectDossier = useCallback(async (entry: RemoteIndexEntry) => {
    if (!config) return;

    setSelectedDossier(entry);
    setSnapshotsLoading(true);
    setStep('snapshot');

    try {
      const adapter = await prepareAdapter(config);
      const crypto = await createCryptoProvider(config);
      const manifest = await loadDossierManifest(adapter, crypto, entry.dossierHash);

      if (manifest) {
        const reversed = [...manifest.snapshots].reverse();
        setSnapshots(reversed);
        if (reversed.length > 0) {
          setSelectedSnapshot(reversed[0]);
        }
      }
    } catch (err) {
      if (err instanceof DOMException) {
        setError(t('error_decrypt_failed'));
        setStep('dossier');
      } else {
        setSnapshots([]);
      }
    } finally {
      setSnapshotsLoading(false);
    }
  }, [config, t]);

  // ─── Start restore (with conflict check) ──────────────────
  const handleRestore = useCallback(async () => {
    if (!config || !selectedDossier) return;

    // Check for conflict
    const conflictInfo = await detectConflict(selectedDossier);
    if (conflictInfo) {
      setConflict(conflictInfo);
      setStep('conflict');
      return;
    }

    doRestore();
  }, [config, selectedDossier, selectedSnapshot]);

  // ─── Perform restore ──────────────────────────────────────
  const doRestore = useCallback(async (options?: { suffix?: string; targetDossierId?: string }) => {
    if (!config || !selectedDossier) return;

    setStep('restoring');
    setProgress(0);
    setProgressMessage('');
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const adapter = await prepareAdapter(config);
      const crypto = await createCryptoProvider(config);

      const result = await performRestore(
        selectedDossier,
        selectedSnapshot?.snapshotId ?? null,
        adapter,
        crypto,
        options ?? {},
        (pct, msg) => {
          setProgress(pct);
          setProgressMessage(msg);
        },
        controller.signal,
      );

      setRestoreResult({ success: result.success, error: result.errors[0], warnings: result.warnings });
      setStep('done');

      if (result.success && result.warnings.length > 0) {
        // ZN imported the dossier but left something out (e.g. its DataLake)
        api.toast.warning(t('restore_success_warnings'));
      } else if (result.success) {
        api.toast.success(t('restore_success'));
      } else {
        api.toast.error(result.errors[0] ?? t('restore_error'));
      }
    } catch (err) {
      const msg = err instanceof DOMException
        ? t('error_decrypt_failed')
        : (err instanceof Error ? err.message : t('error_unknown'));
      setRestoreResult({ success: false, error: msg });
      setStep('done');
      api.toast.error(msg);
    } finally {
      abortRef.current = null;
    }
  }, [config, selectedDossier, selectedSnapshot, api, t]);

  // ─── Restore all ───────────────────────────────────────────
  const handleRestoreAll = useCallback(async () => {
    if (!config || dossiers.length === 0) return;

    setStep('restoring_all');
    setRestoreAllCompleted(false);
    const entries: RestoreAllEntry[] = dossiers.map(d => ({ entry: d, status: 'pending' as RestoreAllDossierStatus }));
    setRestoreAllEntries(entries);

    const controller = new AbortController();
    abortRef.current = controller;

    let adapter, crypto;
    try {
      adapter = await prepareAdapter(config);
      crypto = await createCryptoProvider(config);
    } catch (err) {
      api.toast.error(err instanceof Error ? err.message : t('error_unknown'));
      setStep('dossier');
      abortRef.current = null;
      return;
    }

    for (let i = 0; i < entries.length; i++) {
      if (controller.signal.aborted) break;

      const dossier = entries[i].entry;
      setRestoreAllIndex(i);
      setProgress(0);
      setProgressMessage('');

      // Mark as restoring
      setRestoreAllEntries(prev => prev.map((e, idx) =>
        idx === i ? { ...e, status: 'restoring' } : e
      ));

      try {
        // Check if dossier already exists locally
        const conflictInfo = await detectConflict(dossier);
        let restoreOptions: { suffix?: string; targetDossierId?: string } = {};
        if (conflictInfo) {
          if (conflictStrategy === 'overwrite') {
            restoreOptions = { targetDossierId: conflictInfo.localDossierId };
          } else {
            restoreOptions = { suffix: ' (restaure)' };
          }
        }

        const result = await performRestore(
          dossier,
          null, // latest snapshot
          adapter,
          crypto,
          restoreOptions,
          (pct, msg) => {
            setProgress(pct);
            setProgressMessage(msg);
          },
          controller.signal,
        );

        // performRestore reports failures in its result, it does not throw
        setRestoreAllEntries(prev => prev.map((e, idx) =>
          idx !== i ? e
            : result.success
              ? { ...e, status: 'done', warnings: result.warnings }
              : { ...e, status: 'error', error: result.errors[0] ?? t('restore_error') }
        ));
      } catch (err) {
        if (controller.signal.aborted) break;
        const msg = err instanceof DOMException
          ? t('error_decrypt_failed')
          : (err instanceof Error ? err.message : t('error_unknown'));
        setRestoreAllEntries(prev => prev.map((e, idx) =>
          idx === i ? { ...e, status: 'error', error: msg } : e
        ));
      }
    }

    setRestoreAllCompleted(true);
    setRestoreAllIndex(-1);
    abortRef.current = null;
  }, [config, dossiers, conflictStrategy, api, t]);

  // ─── Conflict resolution ──────────────────────────────────
  const handleOverwrite = useCallback(() => {
    if (!conflict) return;
    doRestore({ targetDossierId: conflict.localDossierId });
  }, [conflict, doRestore]);

  const handleCopy = useCallback(() => {
    doRestore({ suffix: ' (restaure)' });
  }, [doRestore]);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
    onClose();
  }, [onClose]);

  // ─── Not configured ─────────────────────────────────────────
  if (!config) {
    return (
      <ModalShell onClose={onClose} title={t('restore_from_vault')} icons={{ X }}>
        <p className="text-sm text-text-secondary text-center py-8">
          {t('not_configured')}
        </p>
      </ModalShell>
    );
  }

  // ─── Step: Unlock vault ─────────────────────────────────────
  if (needsUnlock) {
    return (
      <ModalShell onClose={onClose} title={t('restore_from_vault')} icons={{ X }}>
        <div className="py-4">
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
      </ModalShell>
    );
  }

  // ─── Step: Reconnect FS folder ──────────────────────────────
  if (fsNeedsReconnect) {
    return (
      <ModalShell onClose={onClose} title={t('restore_from_vault')} icons={{ X }}>
        <div className="py-4 space-y-3">
          <div className="flex items-start gap-2">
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
      </ModalShell>
    );
  }

  // ─── Step: Dossier selection ────────────────────────────────
  if (step === 'dossier') {
    return (
      <ModalShell onClose={onClose} title={t('select_dossier')} icons={{ X }}>
        {loading ? (
          <div className="py-8 flex items-center justify-center gap-2 text-sm text-text-tertiary">
            <Loader size={14} className="animate-spin" />
            {t('loading_backups')}
          </div>
        ) : error ? (
          <div className="py-8 text-center text-sm text-error">{error}</div>
        ) : dossiers.length === 0 ? (
          <div className="py-8 text-center text-sm text-text-tertiary">
            {t('no_backups_found')}
          </div>
        ) : (
          <>
            <div className="space-y-1 max-h-64 overflow-y-auto">
              {dossiers.map((entry) => (
                <button
                  key={entry.dossierHash}
                  onClick={() => handleSelectDossier(entry)}
                  className="w-full flex items-start gap-3 px-3 py-2.5 rounded hover:bg-bg-secondary text-left"
                >
                  <Archive size={16} className="text-text-tertiary mt-0.5 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-text-primary truncate">{entry.dossierName}</p>
                    <p className="text-xs text-text-tertiary">
                      {t('snapshot_count', { count: entry.snapshotCount })}
                      {' · '}
                      {new Date(entry.lastBackupAt).toLocaleDateString()}
                    </p>
                  </div>
                </button>
              ))}
            </div>
            {dossiers.length > 1 && (
              <div className="mt-3 pt-3 border-t border-border-default space-y-2">
                <div className="flex items-center gap-3 text-xs text-text-secondary">
                  <span className="shrink-0">{t('restore_all_if_exists')}</span>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="conflict-strategy"
                      checked={conflictStrategy === 'overwrite'}
                      onChange={() => setConflictStrategy('overwrite')}
                      className="accent-accent"
                    />
                    {t('conflict_overwrite')}
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="conflict-strategy"
                      checked={conflictStrategy === 'copy'}
                      onChange={() => setConflictStrategy('copy')}
                      className="accent-accent"
                    />
                    {t('conflict_copy')}
                  </label>
                </div>
                <button
                  onClick={handleRestoreAll}
                  className="flex items-center justify-center gap-2 w-full px-3 py-1.5 text-sm font-medium rounded bg-accent text-white hover:bg-accent/90"
                >
                  <Download size={14} />
                  {t('restore_all', { count: dossiers.length })}
                </button>
              </div>
            )}
          </>
        )}
      </ModalShell>
    );
  }

  // ─── Step: Snapshot selection ───────────────────────────────
  if (step === 'snapshot') {
    return (
      <ModalShell onClose={onClose} title={t('select_snapshot')} icons={{ X }}>
        <p className="text-sm text-text-secondary mb-3">
          {selectedDossier?.dossierName}
        </p>

        {snapshotsLoading ? (
          <div className="py-4 text-center text-sm text-text-tertiary">...</div>
        ) : (
          <div className="space-y-1 max-h-60 overflow-y-auto mb-4">
            {snapshots.map((snap) => {
              const isSelected = selectedSnapshot?.snapshotId === snap.snapshotId;
              const date = new Date(snap.timestamp);
              return (
                <button
                  key={snap.snapshotId}
                  onClick={() => setSelectedSnapshot(snap)}
                  className={`w-full flex items-center gap-3 px-3 py-2 rounded text-left ${
                    isSelected
                      ? 'bg-accent-light ring-1 ring-accent'
                      : 'hover:bg-bg-secondary'
                  }`}
                >
                  <Clock size={14} className="text-text-tertiary shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-text-primary">
                      {date.toLocaleDateString()} {date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </p>
                    <p className="text-xs text-text-tertiary">
                      {snap.type === 'full' ? t('snapshot_full') : t('snapshot_incremental')}
                      {' · '}
                      {formatBytes(snap.totalSize)}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex justify-between">
          <button
            onClick={() => setStep('dossier')}
            className="px-3 py-1.5 text-sm rounded hover:bg-bg-secondary"
          >
            {t('previous')}
          </button>
          <button
            onClick={handleRestore}
            disabled={!selectedSnapshot}
            className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium rounded bg-accent text-white hover:opacity-90 disabled:opacity-50"
          >
            <Download size={14} />
            {t('restore')}
          </button>
        </div>
      </ModalShell>
    );
  }

  // ─── Step: Conflict resolution ─────────────────────────────
  if (step === 'conflict' && conflict) {
    return (
      <ModalShell onClose={onClose} title={t('conflict_title')} icons={{ X }}>
        <div className="flex items-start gap-3 mb-4">
          <AlertTriangle size={20} className="text-warning shrink-0 mt-0.5" />
          <p className="text-sm text-text-secondary">
            {t('conflict_description', { name: conflict.localName })}
          </p>
        </div>

        <div className="space-y-2">
          <button
            onClick={handleOverwrite}
            className="w-full px-3 py-2 text-sm rounded border border-border-default hover:bg-bg-secondary text-left"
          >
            {t('conflict_overwrite')}
          </button>
          <button
            onClick={handleCopy}
            className="w-full px-3 py-2 text-sm rounded border border-border-default hover:bg-bg-secondary text-left"
          >
            {t('conflict_copy')}
          </button>
          <button
            onClick={onClose}
            className="w-full px-3 py-2 text-sm rounded text-text-secondary hover:bg-bg-secondary text-left"
          >
            {t('cancel')}
          </button>
        </div>
      </ModalShell>
    );
  }

  // ─── Step: Restoring single in progress ─────────────────────
  if (step === 'restoring') {
    return (
      <ModalShell onClose={handleCancel} title={t('restore_in_progress')} icons={{ X }}>
        <div className="py-4 space-y-3">
          <ProgressBar percent={progress} message={progressMessage} />
          <button
            onClick={handleCancel}
            className="flex items-center gap-1.5 text-xs text-text-secondary hover:text-error"
          >
            <X size={12} />
            {t('cancel')}
          </button>
        </div>
      </ModalShell>
    );
  }

  // ─── Step: Restoring all in progress ────────────────────────
  if (step === 'restoring_all') {
    const doneCount = restoreAllEntries.filter(e => e.status === 'done').length;
    const errorCount = restoreAllEntries.filter(e => e.status === 'error').length;
    const warningCount = restoreAllEntries.filter(e => e.status === 'done' && (e.warnings?.length ?? 0) > 0).length;

    return (
      <ModalShell
        onClose={restoreAllCompleted ? onClose : undefined}
        title={t('restore_all_title')}
        icons={{ X }}
      >
        {/* Progress during restore */}
        {!restoreAllCompleted && restoreAllIndex >= 0 && (
          <div className="mb-3 space-y-2">
            <p className="text-xs text-text-secondary">
              {t('restore_all_progress', {
                current: restoreAllIndex + 1,
                total: restoreAllEntries.length,
              })}
            </p>
            <ProgressBar percent={progress} message={progressMessage} />
          </div>
        )}

        {/* Completed summary */}
        {restoreAllCompleted && (
          <div className="flex items-center gap-2 mb-3">
            <Check size={14} className="text-success" />
            <p className="text-sm text-text-secondary">
              {t('restore_all_complete', { count: doneCount })}
              {errorCount > 0 && (
                <span className="text-error ml-2">
                  ({t('restore_all_errors', { count: errorCount })})
                </span>
              )}
              {warningCount > 0 && (
                <span className="text-warning ml-2">
                  ({t('restore_all_warnings', { count: warningCount })})
                </span>
              )}
            </p>
          </div>
        )}

        {/* Dossier list with status */}
        <div className="space-y-1 max-h-64 overflow-y-auto">
          {restoreAllEntries.map((re) => {
            let StatusIcon: React.ReactNode;
            switch (re.status) {
              case 'done':
                StatusIcon = (re.warnings?.length ?? 0) > 0
                  ? <AlertTriangle size={12} className="text-warning shrink-0" />
                  : <Check size={12} className="text-success shrink-0" />;
                break;
              case 'restoring':
                StatusIcon = <Loader size={12} className="text-warning animate-spin shrink-0" />;
                break;
              case 'error':
                StatusIcon = <CircleAlert size={12} className="text-error shrink-0" />;
                break;
              default:
                StatusIcon = <Circle size={12} className="text-text-tertiary shrink-0" />;
            }

            return (
              <div key={re.entry.dossierHash} className="flex items-center gap-2 py-1.5 px-2 rounded text-xs">
                {StatusIcon}
                <div className="flex-1 min-w-0">
                  <p className="text-text-primary truncate">{re.entry.dossierName}</p>
                  {re.status === 'error' && re.error && (
                    <p className="text-error truncate">{re.error}</p>
                  )}
                  {re.status === 'done' && re.warnings?.map((w, k) => (
                    <p key={k} className="text-warning truncate" title={w}>{w}</p>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        {/* Actions */}
        <div className="mt-3 pt-3 border-t border-border-default">
          {restoreAllCompleted ? (
            <button
              onClick={onClose}
              className="flex items-center justify-center gap-2 w-full px-3 py-1.5 text-sm font-medium rounded bg-accent text-white hover:bg-accent/90"
            >
              {t('close')}
            </button>
          ) : (
            <button
              onClick={() => { abortRef.current?.abort(); }}
              className="flex items-center gap-1.5 text-xs text-text-secondary hover:text-error"
            >
              <X size={12} />
              {t('cancel')}
            </button>
          )}
        </div>
      </ModalShell>
    );
  }

  // ─── Step: Done ────────────────────────────────────────────
  return (
    <ModalShell
      onClose={onClose}
      title={restoreResult?.success
        ? t((restoreResult.warnings?.length ?? 0) > 0 ? 'restore_success_warnings' : 'restore_success')
        : t('restore_error')}
      icons={{ X }}
    >
      <div className="py-4 text-center">
        {restoreResult?.success && (restoreResult.warnings?.length ?? 0) > 0 ? (
          <div className="flex flex-col items-center gap-2">
            <AlertTriangle size={24} className="text-warning" />
            <p className="text-sm text-text-secondary">{t('restore_success_warnings')}</p>
            <ul className="w-full mt-1 space-y-1 text-left">
              {restoreResult.warnings!.map((w, k) => (
                <li key={k} className="text-xs text-warning">{w}</li>
              ))}
            </ul>
          </div>
        ) : restoreResult?.success ? (
          <div className="flex flex-col items-center gap-2">
            <Check size={24} className="text-success" />
            <p className="text-sm text-text-secondary">{t('restore_success')}</p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <AlertTriangle size={24} className="text-error" />
            <p className="text-sm text-error">{restoreResult?.error ?? t('restore_error')}</p>
          </div>
        )}
      </div>
      <div className="flex justify-end">
        <button
          onClick={onClose}
          className="px-3 py-1.5 text-sm rounded hover:bg-bg-secondary"
        >
          {t('close')}
        </button>
      </div>
    </ModalShell>
  );
}

// ─── Modal Shell ─────────────────────────────────────────────

function ModalShell({
  onClose,
  title,
  children,
  icons,
}: {
  onClose?: () => void;
  title: string;
  children: React.ReactNode;
  icons: { X: React.ComponentType<{ size?: number; className?: string }> };
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-bg-primary rounded shadow-lg w-full max-w-md mx-4">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <h2 className="text-sm font-medium">{title}</h2>
          {onClose && (
            <button
              onClick={onClose}
              className="p-1 rounded hover:bg-bg-secondary"
            >
              <icons.X size={16} />
            </button>
          )}
        </div>
        <div className="px-4 py-3">
          {children}
        </div>
      </div>
    </div>
  );
}

// ─── Helpers ─────────────────────────────────────────────────

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
