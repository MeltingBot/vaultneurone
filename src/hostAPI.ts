// ─── Host API Bridge ──────────────────────────────────────────
//
// Provides access to ZN APIs at runtime. Populated by register(api)
// in plugin-external.ts. All VN source files import from here
// instead of ZN directly. Type-only imports from ZN are kept as-is
// (stripped at build).

import type { i18n as I18nInstance } from 'i18next';

/**
 * Runtime contract — what VaultNeurone needs from ZeroNeurone.
 *
 * Stores are Zustand hooks (callable as React hooks + .getState() / .subscribe()).
 * Repositories expose async query methods.
 */
export interface VaultHostAPI {
  // ─── Plugin registration ──────────────────────────────────
  registerPlugin: (slot: string, extension: any, pluginId?: string) => void;
  registerPlugins: (slot: string, extensions: any[], pluginId?: string) => void;
  unregisterPlugin: (slot: string, predicate: (ext: any) => boolean) => void;
  isPluginDisabled: (id: string) => boolean;

  // ─── i18n ─────────────────────────────────────────────────
  i18n: I18nInstance;

  // ─── React & Icons ────────────────────────────────────────
  React: any;
  icons: any;

  // ─── Zustand stores ───────────────────────────────────────
  stores: {
    useDossierStore: any;
    useViewStore: any;
    useUIStore: any;
  };

  // ─── Dexie repositories ───────────────────────────────────
  repositories: {
    dossierRepository: any;
  };

  // ─── Services ─────────────────────────────────────────────
  services: {
    exportDossier: (dossierId: string) => Promise<Blob>;
    importDossier: (blob: Blob, options?: ImportDossierOptions) => Promise<ImportDossierResult>;
    navigateTo: (path: string) => void;
  };

  // ─── Event bus ────────────────────────────────────────────
  events: {
    on: (type: string, cb: (event: PluginEvent) => void) => () => void;
    emit?: (type: string, payload?: any) => void;
  };

  // ─── Toast notifications ──────────────────────────────────
  toast: {
    success: (msg: string, options?: ToastOptions) => string;
    error: (msg: string, options?: ToastOptions) => string;
    warning: (msg: string, options?: ToastOptions) => string;
    info: (msg: string, options?: ToastOptions) => string;
    dismiss: (id: string) => void;
  };

  // ─── Encryption ───────────────────────────────────────────
  encryption: {
    isEnabled: () => boolean;
    isUnlocked: () => boolean;
    encrypt: (plaintext: ArrayBuffer) => Promise<ArrayBuffer>;
    decrypt: (ciphertext: ArrayBuffer) => Promise<ArrayBuffer>;
    onReady: (cb: () => void) => () => void;
    onLock: (cb: () => void) => () => void;
    /** Return DEK recovery metadata for offline vault recovery. */
    getRecoveryMeta: () => Promise<{
      salt: string;
      encryptedDEK: string;
      dekIV: string;
      version: number;
    } | null>;
  };

  // ─── DataLake (ZN v3+, absent before) ─────────────────────
  datalake?: {
    /** Calls `cb` after each change of the dossier's DataLake (in this tab). Returns the unsubscribe function. */
    onChange: (dossierId: string, cb: () => void) => () => void;
  };

  // ─── Plugin data persistence ──────────────────────────────
  pluginData: {
    get: (pluginId: string, dossierId: string, key: string) => Promise<any>;
    set: (pluginId: string, dossierId: string, key: string, value: any) => Promise<void>;
    remove: (pluginId: string, dossierId: string, key: string) => Promise<void>;
    getGlobal: (pluginId: string, key: string) => Promise<any>;
    setGlobal: (pluginId: string, key: string, value: any) => Promise<void>;
    removeGlobal: (pluginId: string, key: string) => Promise<void>;
  };

  // ─── Utilities ────────────────────────────────────────────
  generateUUID: () => string;
}

// ─── Supporting types ─────────────────────────────────────────

export interface ImportDossierOptions {
  targetDossierId?: string;
  positionOffset?: { x: number; y: number };
  suffix?: string;
  replace?: boolean;
}

export interface ImportDossierResult {
  success: boolean;
  elementsImported: number;
  linksImported: number;
  assetsImported: number;
  errors: string[];
  warnings: string[];
  dossierId: string;
}

export interface PluginEvent {
  type: string;
  dossierId: string;
  entityId?: string;
  timestamp: number;
}

export interface ToastOptions {
  duration?: number;
  id?: string;
}

// ─── Singleton ──────────────────────────────────────────────

let _api: VaultHostAPI | null = null;

/** Set the host API reference. Must be called once before any VN code runs. */
export function setHostAPI(api: VaultHostAPI): void {
  _api = api;
}

/** Get the host API. Throws if not yet initialized. */
export function getHostAPI(): VaultHostAPI {
  if (!_api) throw new Error('VaultNeurone: hostAPI not initialized. Call setHostAPI() first.');
  return _api;
}
