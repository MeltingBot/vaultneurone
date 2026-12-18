// ─── VaultNeurone Slot Registration ──────────────────────────
//
// Registers all UI slots, keyboard shortcuts, hooks, and global
// services. Called once from plugin-external.ts after hostAPI init.

import { getHostAPI } from './hostAPI.ts';
import { PLUGIN_ID, I18N_NS, VN_PLUGIN_VERSION } from './constants.ts';
import { VaultConfigModal } from './components/VaultConfigModal.tsx';
import { VaultStatusIcon } from './components/VaultStatusIcon.tsx';
import { RestoreModal } from './components/RestoreModal.tsx';
import { VaultBackupModal } from './components/VaultBackupModal.tsx';
import { VaultBackupAllModal } from './components/VaultBackupAllModal.tsx';
import { useScheduler, restartScheduler } from './hooks/useScheduler.ts';
import { startLakeWatcher } from './services/lakeWatcher.ts';

// Shared state for modal visibility — set by VaultGlobalOverlay
let setShowConfigModal: ((show: boolean) => void) | null = null;
let setShowRestoreModal: ((show: boolean) => void) | null = null;
let setShowBackupModal: ((show: boolean) => void) | null = null;
let setShowBackupAllModal: ((show: boolean) => void) | null = null;
// Opens the backup modal and starts a backup (Ctrl+Shift+S, context menu)
let requestBackupNow: (() => void) | null = null;

/**
 * Register all VaultNeurone extensions into ZN's plugin system.
 */
export async function registerSlots(): Promise<void> {
  const api = getHostAPI();
  const React = api.React;
  const { useState: useReactState, useCallback: useReactCallback } = React;

  // ─── i18n ───────────────────────────────────────────────
  const locales = ['fr', 'en', 'de', 'es', 'it', 'pt', 'nl', 'pl', 'ua', 'ca', 'eu'] as const;
  const bundles = await Promise.all(
    locales.map(lang => import(`./locales/${lang}/vault.json`).then(m => [lang, m.default] as const)),
  );
  for (const [lang, bundle] of bundles) {
    api.i18n.addResourceBundle(lang, I18N_NS, bundle, true, true);
  }

  const t = (key: string) => api.i18n.t(key, { ns: I18N_NS });

  // ─── home:card ──────────────────────────────────────────
  api.registerPlugin('home:card', {
    id: PLUGIN_ID,
    name: 'VaultNeurone',
    description: t('card_description'),
    icon: 'Archive',
    version: VN_PLUGIN_VERSION,
    license: 'EUPL-1.2',
    docUrl: 'https://vault.zeroneurone.com/',
    features: ['S3', 'AES-256-GCM', 'PBKDF2'],
    onConfigure: () => {
      setShowConfigModal?.(true);
    },
    actions: [],
  }, PLUGIN_ID);

  // ─── home:actions ─────────────────────────────────────────
  function RestoreButton() {
    const CloudDownload = api.icons.CloudDownload;
    return React.createElement(
      'button',
      {
        onClick: () => setShowRestoreModal?.(true),
        className: 'p-1.5 rounded text-text-secondary hover:bg-bg-secondary',
        title: t('restore_from_vault'),
      },
      React.createElement(CloudDownload, { size: 16 }),
    );
  }
  api.registerPlugin('home:actions', RestoreButton, PLUGIN_ID);

  function BackupAllButton({ context }: { context?: string }) {
    if (context !== 'dossiers') return null;
    const CloudUpload = api.icons.CloudUpload;
    return React.createElement(
      'button',
      {
        onClick: () => setShowBackupAllModal?.(true),
        className: 'p-1.5 rounded text-text-secondary hover:bg-bg-secondary',
        title: t('backup_all'),
      },
      React.createElement(CloudUpload, { size: 16 }),
    );
  }
  api.registerPlugin('home:actions', BackupAllButton, PLUGIN_ID);

  // ─── header:right ─────────────────────────────────────────
  function HeaderStatusIcon() {
    const dossierStore = api.stores.useDossierStore;
    const dossierId = dossierStore((s: any) => s.currentDossier?.id) ?? null;
    return React.createElement(VaultStatusIcon, {
      dossierId,
      onClick: () => setShowBackupModal?.(true),
    });
  }
  api.registerPlugin('header:right', HeaderStatusIcon, PLUGIN_ID);

  // ─── contextMenu:canvas ───────────────────────────────────
  api.registerPlugin('contextMenu:canvas', {
    id: 'vault-backup',
    get label() { return api.i18n.t('backup_now', { ns: I18N_NS }); },
    icon: 'CloudUpload',
    pluginId: PLUGIN_ID,
    action: (_ctx: any) => {
      const dossierState = api.stores.useDossierStore.getState();
      if (dossierState.currentDossier?.id) requestBackupNow?.();
    },
    visible: () => {
      const dossierState = api.stores.useDossierStore.getState();
      return !!dossierState.currentDossier?.id;
    },
  });

  // ─── keyboard:shortcuts ───────────────────────────────────
  api.registerPlugin('keyboard:shortcuts', {
    keys: 'ctrl+shift+s',
    action: () => {
      const dossierState = api.stores.useDossierStore.getState();
      if (dossierState.currentDossier?.id) requestBackupNow?.();
    },
    description: 'Save to vault',
    scope: 'global',
    pluginId: PLUGIN_ID,
  });

  // ─── app:global ───────────────────────────────────────────
  // Global overlay for config, restore, backup modals + scheduler
  function VaultGlobalOverlay() {
    // Start auto-backup scheduler (no-op if autoBackup is off)
    useScheduler();
    // ZN v3: note DataLake changes, which leave dossier.updatedAt as it is
    // (no-op before v3). Runs even without auto-backup: the badge uses it.
    React.useEffect(() => startLakeWatcher(), []);
    const [configVisible, setConfigVisible] = useReactState(false);
    const [restoreVisible, setRestoreVisible] = useReactState(false);
    const [backupVisible, setBackupVisible] = useReactState(false);
    const [backupAutoStart, setBackupAutoStart] = useReactState(false);
    const [backupAllVisible, setBackupAllVisible] = useReactState(false);
    const [existingConfig, setExistingConfig] = useReactState(null as any);

    // Expose setters for external triggers
    React.useEffect(() => {
      setShowConfigModal = (show: boolean) => {
        if (show) {
          api.pluginData.getGlobal(PLUGIN_ID, 'config').then((cfg: any) => {
            setExistingConfig(cfg ?? null);
            setConfigVisible(true);
          });
        } else {
          setConfigVisible(false);
        }
      };
      setShowRestoreModal = setRestoreVisible;
      setShowBackupModal = setBackupVisible;
      setShowBackupAllModal = setBackupAllVisible;
      requestBackupNow = () => {
        setBackupAutoStart(true);
        setBackupVisible(true);
      };
      return () => {
        setShowConfigModal = null;
        setShowRestoreModal = null;
        setShowBackupModal = null;
        setShowBackupAllModal = null;
        requestBackupNow = null;
      };
    }, []);

    const handleConfigSave = useReactCallback(async (config: any) => {
      await api.pluginData.setGlobal(PLUGIN_ID, 'config', config);
      setExistingConfig(config);
      setConfigVisible(false);
      // Re-evaluate the scheduler: the user may have toggled autoBackup
      // or changed the interval. Picks up the freshly-saved config.
      restartScheduler();
      api.toast.success(t('connection_ok'));
    }, []);

    return React.createElement(
      React.Fragment,
      null,
      configVisible && React.createElement(VaultConfigModal, {
        existingConfig,
        onSave: handleConfigSave,
        onClose: () => setConfigVisible(false),
      }),
      restoreVisible && React.createElement(RestoreModal, {
        onClose: () => setRestoreVisible(false),
      }),
      backupVisible && React.createElement(VaultBackupModal, {
        autoStart: backupAutoStart,
        onClose: () => {
          setBackupVisible(false);
          setBackupAutoStart(false);
        },
        onRestore: () => {
          setBackupVisible(false);
          setBackupAutoStart(false);
          setRestoreVisible(true);
        },
      }),
      backupAllVisible && React.createElement(VaultBackupAllModal, {
        onClose: () => setBackupAllVisible(false),
      }),
    );
  }
  api.registerPlugin('app:global', VaultGlobalOverlay, PLUGIN_ID);
}
