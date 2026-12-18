// ─── Mock Host API (test) ────────────────────────────────────
//
// Minimal VaultHostAPI implementation for service-level tests.
// Only the surface used by backup/restore/index is implemented;
// the rest is filled by casting (tests never touch it).

import { setHostAPI } from '../../hostAPI.ts';
import type { VaultHostAPI, ImportDossierOptions } from '../../hostAPI.ts';

export interface MockDossier {
  id: string;
  name: string;
  /** ZN gives a Date; older data may hold an ISO string. */
  updatedAt?: string | Date;
  createdAt?: string | Date;
}

export interface MockHostControls {
  /** Dossiers returned by dossierRepository.getAll(). */
  dossiers: MockDossier[];
  /** Per-dossier export payload (dossierId → bytes). */
  exports: Map<string, Uint8Array>;
  /** Last blob passed to importDossier, as bytes. */
  lastImport: { bytes: Uint8Array; options?: ImportDossierOptions } | null;
  /** pluginData store (key = `${pluginId}|${dossierId}|${key}`). */
  pluginData: Map<string, unknown>;
  /** Set the export payload for a dossier. */
  setExport(dossierId: string, bytes: Uint8Array): void;
  /** Dossiers with an api.datalake.onChange subscription (withDatalake only). */
  lakeWatched(): string[];
  /** Simulate a change of a dossier's DataLake, as ZN v3 reports it. */
  changeLake(dossierId: string): void;
  /** Simulate a ZN plugin event. */
  emitEvent(type: string, dossierId: string): void;
}

export function installMockHost(
  init?: Partial<Pick<MockHostControls, 'dossiers'>> & {
    /** Expose api.datalake (ZN v3). Off: a ZN before v3. */
    withDatalake?: boolean;
  },
): MockHostControls {
  const lakeListeners = new Map<string, Set<() => void>>();
  const eventListeners = new Map<string, Set<(e: { type: string; dossierId: string; timestamp: number }) => void>>();
  let uuidSeq = 0;
  let importSeq = 0;

  const ctrl: MockHostControls = {
    dossiers: init?.dossiers ?? [],
    exports: new Map(),
    lastImport: null,
    pluginData: new Map(),
    setExport(dossierId, bytes) { this.exports.set(dossierId, bytes); },
    lakeWatched: () => [...lakeListeners].filter(([, s]) => s.size > 0).map(([id]) => id),
    changeLake(dossierId) { for (const cb of lakeListeners.get(dossierId) ?? []) cb(); },
    emitEvent(type, dossierId) {
      for (const cb of eventListeners.get(type) ?? []) cb({ type, dossierId, timestamp: Date.now() });
    },
  };

  const pdKey = (pluginId: string, dossierId: string, key: string) => `${pluginId}|${dossierId}|${key}`;

  const api: Partial<VaultHostAPI> = {
    generateUUID: () => `uuid-${String(++uuidSeq).padStart(4, '0')}`,

    repositories: {
      dossierRepository: {
        getAll: async () => ctrl.dossiers,
      },
    },

    services: {
      exportDossier: async (dossierId: string) => {
        const bytes = ctrl.exports.get(dossierId) ?? new Uint8Array([1, 2, 3, 4]);
        return new Blob([bytes as unknown as BlobPart]);
      },
      importDossier: async (blob: Blob, options?: ImportDossierOptions) => {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        ctrl.lastImport = { bytes, options };
        return {
          success: true,
          elementsImported: 1,
          linksImported: 0,
          assetsImported: 0,
          errors: [],
          warnings: [],
          dossierId: options?.targetDossierId ?? `imported-${++importSeq}`,
        };
      },
      navigateTo: () => {},
    },

    stores: {
      useDossierStore: {
        getState: () => ({
          currentDossier: null,
          elements: [],
          links: [],
          assets: [],
          updateDossier: async () => {},
          loadDossiers: async () => {},
        }),
      },
      useViewStore: { getState: () => ({}) },
      useUIStore: { getState: () => ({}) },
    },

    events: {
      on: (type, cb) => {
        if (!eventListeners.has(type)) eventListeners.set(type, new Set());
        eventListeners.get(type)!.add(cb);
        return () => { eventListeners.get(type)?.delete(cb); };
      },
      emit: () => {},
    },

    datalake: init?.withDatalake
      ? {
          onChange: (dossierId: string, cb: () => void) => {
            if (!lakeListeners.has(dossierId)) lakeListeners.set(dossierId, new Set());
            lakeListeners.get(dossierId)!.add(cb);
            return () => { lakeListeners.get(dossierId)?.delete(cb); };
          },
        }
      : undefined,

    encryption: {
      isEnabled: () => false,
      isUnlocked: () => true,
      encrypt: async (p: ArrayBuffer) => p,
      decrypt: async (c: ArrayBuffer) => c,
      onReady: () => () => {},
      onLock: () => () => {},
      getRecoveryMeta: async () => null,
    },

    pluginData: {
      get: async (pluginId, dossierId, key) => ctrl.pluginData.get(pdKey(pluginId, dossierId, key)),
      set: async (pluginId, dossierId, key, value) => { ctrl.pluginData.set(pdKey(pluginId, dossierId, key), value); },
      remove: async (pluginId, dossierId, key) => { ctrl.pluginData.delete(pdKey(pluginId, dossierId, key)); },
      getGlobal: async (pluginId, key) => ctrl.pluginData.get(pdKey(pluginId, '_global', key)),
      setGlobal: async (pluginId, key, value) => { ctrl.pluginData.set(pdKey(pluginId, '_global', key), value); },
      removeGlobal: async (pluginId, key) => { ctrl.pluginData.delete(pdKey(pluginId, '_global', key)); },
    },
  };

  setHostAPI(api as unknown as VaultHostAPI);
  return ctrl;
}
