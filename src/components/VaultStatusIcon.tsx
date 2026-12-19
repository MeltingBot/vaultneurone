// ─── VaultStatusIcon ─────────────────────────────────────────
//
// Small icon for header:right slot. Shows vault status with
// color-coded badge (check/warning/error/grey).

import { getHostAPI } from '../hostAPI.ts';
import { I18N_NS } from '../constants.ts';
import { useVaultConfig } from '../hooks/useVaultConfig.ts';
import { useBackupStatus } from '../hooks/useBackupStatus.ts';
import { useVaultUnlocked } from '../hooks/useVaultUnlocked.ts';
import { latestChange } from '../services/lastChange.ts';

interface VaultStatusIconProps {
  dossierId: string | null;
  onClick?: () => void;
}

export function VaultStatusIcon({ dossierId, onClick }: VaultStatusIconProps) {
  const api = getHostAPI();
  const t = (key: string) => api.i18n.t(key, { ns: I18N_NS });

  const { config, loading: configLoading } = useVaultConfig();
  const backupStatus = useBackupStatus(dossierId);
  const vaultUnlocked = useVaultUnlocked();

  // Detect unsaved changes: compare the dossier's last change (its own, or
  // its DataLake's in ZN v3) vs lastBackupAt
  const dossierStore = api.stores.useDossierStore;
  const dossierUpdatedAt = dossierStore((s: any) => s.currentDossier?.updatedAt) ?? null;
  // ZN v3 notes it on the dossier (local to the device), in the store too
  const lakeChangedAt = dossierStore((s: any) => s.currentDossier?.lakeChangedAt) ?? null;

  const isDirty = (() => {
    const lastChange = latestChange(dossierUpdatedAt, lakeChangedAt);
    if (!backupStatus.lastBackupAt || !lastChange) return false;
    return lastChange.getTime() > new Date(backupStatus.lastBackupAt).getTime();
  })();

  const CloudUpload = api.icons.CloudUpload;
  const Lock = api.icons.Lock;

  if (configLoading) return null;

  // Auto-backup enabled but the standalone vault is locked → the scheduler
  // cannot run until the user unlocks. Surface this explicitly.
  const awaitingUnlock = !!config
    && config.autoBackup
    && config.encryptionMode === 'standalone'
    && !vaultUnlocked;

  if (awaitingUnlock) {
    const Badge = Lock ?? CloudUpload;
    return (
      <button
        onClick={onClick}
        className="relative cursor-pointer hover:opacity-80 transition-opacity bg-transparent border-none p-0"
        title={t('status_auto_pending_unlock')}
      >
        <CloudUpload size={16} className="text-warning" />
        <span className="absolute -top-1 -right-1 flex items-center justify-center rounded-full bg-bg-primary ring-1 ring-bg-primary">
          <Badge size={10} className="text-warning" />
        </span>
      </button>
    );
  }

  // Not configured → grey
  if (!config) {
    return (
      <button
        onClick={onClick}
        className="relative cursor-pointer hover:opacity-80 transition-opacity bg-transparent border-none p-0"
        title={t('status_not_configured')}
      >
        <CloudUpload size={16} className="text-text-tertiary" />
      </button>
    );
  }

  // Determine color and tooltip
  let colorClass: string;
  let tooltip: string;
  let pulseClass = '';

  switch (backupStatus.status) {
    case 'backing-up':
    case 'restoring':
      colorClass = 'text-warning';
      tooltip = t('status_backing_up');
      pulseClass = 'animate-pulse';
      break;
    case 'error':
      colorClass = 'text-error';
      tooltip = t('status_error');
      break;
    case 'idle':
      if (backupStatus.lastBackupAt) {
        if (isDirty) {
          colorClass = 'text-warning';
          tooltip = t('status_unsaved');
        } else {
          colorClass = 'text-success';
          tooltip = t('status_synced');
        }
      } else {
        colorClass = 'text-warning';
        tooltip = t('never_backed_up');
      }
      break;
    default:
      colorClass = 'text-text-tertiary';
      tooltip = t('status_not_configured');
  }

  return (
    <button
      onClick={onClick}
      className={`relative cursor-pointer hover:opacity-80 transition-opacity bg-transparent border-none p-0 ${pulseClass}`}
      title={tooltip}
    >
      <CloudUpload size={16} className={colorClass} />
      <StatusDot status={backupStatus.status} lastBackupAt={backupStatus.lastBackupAt} isDirty={isDirty} />
    </button>
  );
}

// ─── Status Dot ──────────────────────────────────────────────

function StatusDot({
  status,
  lastBackupAt,
  isDirty,
}: {
  status: string;
  lastBackupAt: string | null;
  isDirty: boolean;
}) {
  let bgColor: string;

  switch (status) {
    case 'backing-up':
    case 'restoring':
      bgColor = 'bg-warning';
      break;
    case 'error':
      bgColor = 'bg-error';
      break;
    case 'idle':
      if (lastBackupAt) {
        bgColor = isDirty ? 'bg-warning' : 'bg-success';
      } else {
        bgColor = 'bg-warning';
      }
      break;
    default:
      return null; // No dot for not-configured
  }

  return (
    <span
      className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full ${bgColor} ring-1 ring-bg-primary`}
    />
  );
}
