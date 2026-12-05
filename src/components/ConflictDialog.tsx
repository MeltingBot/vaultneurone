// ─── ConflictDialog ──────────────────────────────────────────
//
// Displayed when restoring a dossier that already exists locally
// and both local and remote versions have diverged.

import { getHostAPI } from '../hostAPI.ts';
import { I18N_NS } from '../constants.ts';
import type { ConflictInfo } from '../types/events.ts';

interface ConflictDialogProps {
  conflict: ConflictInfo;
  dossierName: string;
  onResolve: (action: 'overwrite' | 'copy' | 'skip') => void;
  onClose: () => void;
}

export function ConflictDialog({ conflict, dossierName, onResolve, onClose }: ConflictDialogProps) {
  const api = getHostAPI();
  const t = (key: string, opts?: Record<string, string>) => api.i18n.t(key, { ns: I18N_NS, ...opts });
  const { AlertTriangle, ArrowDownToLine, Copy, X } = api.icons;

  const localDate = formatDate(conflict.localUpdatedAt);
  const remoteDate = formatDate(conflict.remoteBackupAt);

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50">
      <div className="bg-bg-primary border border-border-default rounded shadow-lg w-full max-w-md">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <div className="flex items-center gap-2 text-sm font-medium text-text-primary">
            <AlertTriangle size={16} className="text-warning" />
            {t('conflict_title')}
          </div>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary">
            <X size={14} />
          </button>
        </div>

        {/* Body */}
        <div className="px-4 py-3 space-y-3">
          <p className="text-sm text-text-secondary">
            {t('conflict_description', { name: dossierName })}
          </p>

          {/* Comparison table */}
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="p-2 rounded bg-bg-secondary">
              <div className="font-medium text-text-primary mb-1">{t('conflict_local')}</div>
              <div className="text-text-tertiary">{localDate}</div>
            </div>
            <div className="p-2 rounded bg-bg-secondary">
              <div className="font-medium text-text-primary mb-1">{t('conflict_remote')}</div>
              <div className="text-text-tertiary">{remoteDate}</div>
            </div>
          </div>

          {/* Recommendation */}
          {conflict.recommendation && (
            <p className="text-xs text-text-tertiary italic">
              {t(`conflict_recommend_${conflict.recommendation}`)}
            </p>
          )}
        </div>

        {/* Actions */}
        <div className="px-4 py-3 border-t border-border-default flex gap-2">
          <button
            onClick={() => onResolve('overwrite')}
            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-sm rounded bg-accent text-white hover:bg-accent/90"
          >
            <ArrowDownToLine size={14} />
            {t('conflict_overwrite')}
          </button>
          <button
            onClick={() => onResolve('copy')}
            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-sm rounded border border-border-default text-text-primary hover:bg-bg-secondary"
          >
            <Copy size={14} />
            {t('conflict_copy')}
          </button>
          <button
            onClick={() => onResolve('skip')}
            className="px-3 py-1.5 text-sm rounded text-text-tertiary hover:bg-bg-secondary"
          >
            {t('conflict_skip')}
          </button>
        </div>
      </div>
    </div>
  );
}

function formatDate(iso: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}
