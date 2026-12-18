# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working on the VaultNeurone plugin.

## Project Overview

**VaultNeurone** is an open-source plugin for ZeroNeurone, licensed under EUPL-1.2, that provides encrypted cloud backup and restore of investigations. It runs entirely client-side -- the storage backend receives only opaque encrypted blobs.

Key philosophy:
- **Zero trust on the server** -- AES-256-GCM encryption before any data leaves the browser. The server never sees plaintext.
- **BYOS (Bring Your Own Storage)** -- The analyst chooses the backend (S3-compatible, WebDAV, local filesystem). No YPSI-hosted infrastructure.
- **Explicit by default** -- First backup is always manual. Automatic backup is opt-in.
- **Plugin unidirectionality** -- VaultNeurone imports from ZN core. ZN core never imports from VaultNeurone.

## Tech Stack

| Layer | Technology |
|-------|------------|
| Host app | ZeroNeurone (React 18 + TypeScript) |
| Plugin format | ES module loaded via ZN plugin system |
| Storage adapters | @aws-sdk/client-s3 (browser build), native fetch (WebDAV), File System Access API |
| Encryption | Web Crypto API (AES-256-GCM, PBKDF2-SHA256) |
| Compression | CompressionStream API (gzip) |
| Bundler | Vite (library mode) |
| State | ZN Zustand stores via `api.stores` |
| Persistence | ZN `api.pluginData` for config, own Dexie DB for chunk cache |

## Project Structure

```
src/
├── index.ts                    # register(api) entry point
├── constants.ts                # PLUGIN_ID, chunk size, timeouts, defaults
├── types/
│   ├── config.ts               # VaultConfig, S3Config, WebDAVConfig, FSConfig
│   ├── manifest.ts             # RemoteManifest, SnapshotEntry, ChunkRef
│   └── events.ts               # Internal event types
├── crypto/
│   ├── vaultCrypto.ts          # Encrypt/decrypt chunks (standalone mode)
│   ├── dekBridge.ts            # Bridge to ZN encryption API (DEK mode)
│   └── keyDerivation.ts        # PBKDF2 derivation, VEK check
├── snapshot/
│   ├── snapshotEngine.ts       # Produce investigation snapshot via api.services.exportInvestigation
│   ├── diffEngine.ts           # Compare two snapshots (SHA-256 per file)
│   └── chunker.ts              # Split/reassemble blobs into 4MB chunks
├── storage/
│   ├── storageAdapter.ts       # StorageAdapter interface
│   ├── s3Adapter.ts            # S3-compatible backend
│   ├── webdavAdapter.ts        # WebDAV backend
│   └── fsAdapter.ts            # File System Access API backend
├── services/
│   ├── backupService.ts        # Full and incremental backup orchestration
│   ├── restoreService.ts       # Download, decrypt, reassemble, import
│   ├── scheduler.ts            # Auto-backup timer, dirty detection
│   ├── retentionService.ts     # Cleanup old snapshots, garbage collect chunks
│   └── indexService.ts         # Manage encrypted remote index (investigation list)
├── components/
│   ├── VaultConfigModal.tsx    # 3-step configuration wizard
│   ├── VaultPanel.tsx          # panel:right -- backup history, manual actions
│   ├── VaultStatusIcon.tsx     # header:right -- status badge
│   ├── RestoreModal.tsx        # Investigation picker + snapshot selector
│   ├── ConflictDialog.tsx      # Overwrite / keep / import as copy
│   └── common/
│       ├── ProgressBar.tsx     # Upload/download progress
│       └── BackendIcon.tsx     # S3 / WebDAV / FS icon
├── hooks/
│   ├── useVaultConfig.ts       # Read/write VaultConfig from pluginData
│   ├── useBackupStatus.ts      # Current backup state per investigation
│   └── useScheduler.ts        # Hook into scheduler from components
├── i18n/
│   ├── en.ts
│   └── fr.ts
└── utils/
    ├── hash.ts                 # SHA-256 helpers (Web Crypto)
    ├── retry.ts                # Exponential backoff wrapper
    └── cors.ts                 # CORS config templates per provider
```

## Build

```bash
# Development (watches + rebuilds, output to dist/)
npm run dev

# Production build
npm run build

# Type checking
npm run typecheck
```

### Vite config essentials

```javascript
build: {
  lib: {
    entry: 'src/index.ts',
    formats: ['es'],
    fileName: 'vaultneurone',
  },
  rollupOptions: {
    external: [
      'react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime',
      'dexie',
    ],
  },
}
```

React, ReactDOM and Dexie MUST be externalized. ZN rewrites bare imports to its own instances at load time. Bundling them causes duplicate instance errors.

**Minification and `mangle.properties`**: `vite.config.plugin.ts` has Terser rename every property starting with `_` (`mangle: { properties: { regex: /^_/ } }`), including those of the libraries bundled into the plugin. A library that reads its `_…` properties by string name then breaks **only in the compiled build**. This happened in MarkNeurone 1.8.0: pdf.js stopped drawing PDF form fields, while the dev server showed them; the fix was to drop `mangle.properties`. Before bundling a new library, test the compiled plugin, not only `npm run dev`; if the build behaves differently from dev, suspect this option first.

### Deploy

1. `npm run build`
2. Copy `dist/vaultneurone.js` to ZN's `dist/plugins/`
3. Add entry in `dist/plugins/manifest.json`, with the SHA-256 (hex) of the file:
   ```json
   { "id": "vaultneurone", "file": "vaultneurone.js", "integrity": "<sha256sum dist-plugin/vaultneurone.js>" }
   ```
   ZN (2.39+) refuses to load an entry without `integrity`. In the ZN repo, `npm run rehash:plugins` regenerates the hashes of `plugins/`. A new extension starts disabled: the user turns it on from its card on the home page.

### Test in ZN v3

`node tools/e2e-zn-v3/run.mjs` (after `npm run build:plugin`) drives the compiled plugin in a `../zn-v3` dev server it starts on port 5199 (`ZN_DIR` to point elsewhere), with an in-memory WebDAV backend. It writes nothing in ZN. Checks: loading, Ctrl+Shift+S backup, DataLake change detection (`lakeWatcher`), restore warnings.

## ZN Plugin API surface used

VaultNeurone uses the following from `api` (passed to `register()`):

### Slots

| Slot | Component | Purpose |
|------|-----------|---------|
| `home:card` | metadata object | Plugin card with onConfigure |
| `home:actions` | RestoreButton | "Restore from vault" on landing |
| `panel:right` | VaultPanel | Backup history per investigation |
| `header:right` | VaultStatusIcon | Status badge (green/orange/red/grey) |
| `contextMenu:canvas` | menu entry | "Save to vault" |
| `keyboard:shortcuts` | Ctrl+Shift+S | Manual backup |
| `export:hooks` | hook | Include vault metadata in ZIP export |
| `import:hooks` | hook | Offer vault reconfiguration after import |
| `app:global` | SchedulerService | Background auto-backup |

### Stores

- `api.stores.useInvestigationStore` -- read investigation metadata, detect changes
- `api.stores.useViewStore` -- get current investigationId

### Services

- `api.services.exportInvestigation(id)` -- produce snapshot Blob (NEW API, see plugin-api-evolutions-spec.md)
- `api.services.importInvestigation(blob, options)` -- restore snapshot (NEW API)

### Repositories

- `api.repositories.investigationRepository.getAll()` -- list all investigations for scheduler

### Plugin data

- `api.pluginData.setGlobal('vaultneurone', 'config', value)` -- vault configuration (NEW API, fallback: use investigationId='__global__')
- `api.pluginData.set('vaultneurone', investigationId, 'backup-state', value)` -- per-investigation backup state

### Encryption

- `api.encryption.isEnabled()` -- choose DEK vs standalone mode
- `api.encryption.isUnlocked()` -- check before backup (NEW API)
- `api.encryption.onReady(cb)` -- resume scheduler after unlock
- `api.encryption.onLock(cb)` -- pause scheduler
- `api.encryption.encrypt(buffer)` -- encrypt chunk with DEK (NEW API, fallback: standalone mode only)
- `api.encryption.decrypt(buffer)` -- decrypt chunk with DEK (NEW API)
- `api.encryption.getRecoveryMeta()` -- return `{ salt, encryptedDEK, dekIV, version }` for offline vault recovery

### Toast

- `api.toast.success(msg)` -- backup complete (NEW API, fallback: access toastStore directly)
- `api.toast.error(msg)` -- backup failed
- `api.toast.progress(id, msg, percent)` -- upload/download progress

### Events

- `api.events.on('investigation:updated', cb)` -- dirty detection for scheduler (NEW API, fallback: poll updatedAt)
- `api.events.on('investigation:deleted', cb)` -- cleanup remote index entry

Items marked NEW API depend on ZN core evolutions documented in `plugin-api-evolutions-spec.md`. Each has a fallback noted in parentheses.

## Encryption architecture

### Two modes

**DEK mode** (recommended): ZN encryption is active. VaultNeurone uses `api.encryption.encrypt/decrypt` for chunks. No additional password required. Backup is only possible when session is unlocked.

**Standalone mode**: ZN encryption is inactive. VaultNeurone derives its own VEK (Vault Encryption Key) from a user-provided password via PBKDF2-SHA256 (600k iterations, 16B salt). The VEK is held in memory only while the vault is "open".

### Chunk format

```
[0x56 0x4E]  magic "VN" (2 bytes)
[0x01]       version (1 byte)
[0x00]       reserved (1 byte)
[12 bytes]   IV (nonce)
[variable]   AES-256-GCM ciphertext
[16 bytes]   GCM auth tag
```

All crypto operations use Web Crypto API (`crypto.subtle`). No external crypto library.

### What is encrypted

- Every chunk of investigation data
- Every remote manifest (`manifest.enc`)
- The remote index (`index.enc`)
- Credentials stored in pluginData (via ZN's Dexie encryption middleware if active)

### What is NOT encrypted

- Local `VaultConfig` structure (except credentials fields) -- this is in pluginData which is encrypted if ZN encryption is active
- Chunk filenames on the backend (they are SHA-256 hashes, opaque but not encrypted)
- Chunk sizes (visible to the storage backend)

## Storage adapter contract

```typescript
interface StorageAdapter {
  testConnection(): Promise<{ ok: boolean; error?: string }>;
  put(path: string, data: ArrayBuffer): Promise<void>;
  get(path: string): Promise<ArrayBuffer>;
  delete(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  list(prefix: string): Promise<string[]>;
  getSize(path: string): Promise<number>;
}
```

All adapters must:
- Throw typed errors (`VaultStorageError` with `code` field: `'auth'`, `'not_found'`, `'quota'`, `'network'`, `'timeout'`)
- Support cancellation via `AbortSignal` (passed as optional last argument)
- Handle their own retry logic (exponential backoff, max 3 retries per operation)

### S3 adapter specifics

- Uses `@aws-sdk/client-s3` browser build (tree-shakeable, ~50KB gzipped)
- Multipart upload for objects > 5MB
- Credentials never leave the browser
- Requires CORS on the bucket -- `cors.ts` provides templates for OVH, Scaleway, AWS, MinIO

### WebDAV adapter specifics

- Pure `fetch()` calls, no external library
- Methods: PUT, GET, DELETE, PROPFIND, MKCOL
- Basic auth in Authorization header
- Recursive MKCOL for nested paths
- Nextcloud requires `OCS-APIREQUEST: true` header

### FS adapter specifics

- `showDirectoryPicker()` for directory handle (re-requested each session)
- `requestPermission({ mode: 'readwrite' })` on first access
- Disabled in Firefox (no File System Access API)
- Handle is NOT persistable -- user must re-select directory after browser restart

## Key implementation rules

### Do

- Use `crypto.subtle` for all crypto operations (AES-256-GCM, SHA-256, PBKDF2)
- Use `api.pluginData` for all persistent config (benefits from ZN encryption automatically)
- Wrap all storage operations in try/catch with typed errors
- Show progress via `api.toast.progress()` for any operation > 2 seconds
- Use `AbortController` for all async operations to support cancellation
- Reuse ZN's `ExportService` via `api.services.exportInvestigation()` -- never reimplement serialization
- Register all slot extensions with `pluginId: 'vaultneurone'` for proper disable/enable
- Clean up all listeners in the function returned by `register()`

### Do NOT

- **Modify code outside of the VaultNeurone project directory** -- never edit files in `zeroneurone/`, `oneneurone/`, `oneneurone-web/`, or any sibling project. If a change is needed in another project, write a spec document in `doc/` instead.
- Import from ZN source files directly -- only use the `api` object
- Store credentials in localStorage or in a custom Dexie DB
- Use any crypto library other than Web Crypto API
- Upload anything without encrypting first
- Retry indefinitely -- max 3 retries then surface the error
- Block the UI during backup -- everything runs async in the `app:global` service
- Make the scheduler run when the tab is backgrounded (`document.hidden` check)
- Cache the DEK or VEK in any persistent storage -- memory only
- Reintroduce license keys, feature gating or DRM -- VaultNeurone is EUPL-1.2 and every feature is available to every user.

## Design guidelines

Follow ZN design guidelines strictly (see CLAUDE.md in ZN core):

- No emojis
- No `rounded-xl/2xl` (use `rounded`)
- No `shadow-lg/xl` (except modals)
- No gradients or decorative animations
- Lucide React icons, 16px default, 14px in toolbars
- Dense information display
- One blue primary button per screen max
- System font stack only
- `text-sm` as base font size

### Color semantics for vault status

| State | Color variable | Badge |
|-------|---------------|-------|
| All backed up | `--success` | Check icon |
| Backup in progress | `--warning` | Animated loader |
| Unsaved changes | `--warning` | Dot |
| Backup failed | `--error` | X icon |
| Not configured | `--text-tertiary` | Slash icon |

## Testing strategy

### Unit tests (Vitest)

- `crypto/` -- encrypt/decrypt roundtrip, key derivation, chunk format parsing
- `snapshot/diffEngine.ts` -- diff detection between two file sets
- `snapshot/chunker.ts` -- split/reassemble roundtrip, edge cases (empty file, exactly chunk-sized)
- `services/retentionService.ts` -- retention policy logic, garbage collection
- `storage/` -- each adapter with mocked HTTP/FS responses

### Integration tests (Vitest + fake IndexedDB)

- Full backup/restore cycle with in-memory storage adapter
- Incremental backup after element modification
- Conflict detection and resolution
- Scheduler start/pause/resume lifecycle
- DEK mode: backup blocked when session locked, resumes after unlock

### E2E tests (Playwright)

- Configure vault with S3 (use MinIO in Docker)
- Manual backup + restore to new browser profile
- Auto-backup trigger after modification
- Restore with conflict (both local and remote modified)

## Implementation phases

### Phase 1 -- MVP

Scope: S3 adapter, full backup only, standalone encryption, manual backup/restore, panel + config modal.

Files to create (in order):
1. `src/constants.ts` + `src/types/*.ts` -- types and constants
2. `src/crypto/keyDerivation.ts` + `src/crypto/vaultCrypto.ts` -- standalone encryption
3. `src/snapshot/chunker.ts` -- chunk split/reassemble
4. `src/storage/storageAdapter.ts` + `src/storage/s3Adapter.ts` -- S3 backend
5. `src/services/indexService.ts` -- remote index management
6. `src/services/backupService.ts` -- full backup orchestration
7. `src/services/restoreService.ts` -- restore orchestration
8. `src/hooks/useVaultConfig.ts` -- config read/write
9. `src/components/VaultConfigModal.tsx` -- 3-step wizard
10. `src/components/VaultPanel.tsx` -- backup history
11. `src/components/RestoreModal.tsx` -- restore picker
12. `src/components/VaultStatusIcon.tsx` -- header badge
13. `src/i18n/fr.ts` + `src/i18n/en.ts` -- translations
14. `src/index.ts` -- register all slots

Test after each file. The plugin must load in ZN without errors at every step, even if features are incomplete (graceful no-ops).

### Phase 2 -- Robustness

- `src/snapshot/diffEngine.ts` + `src/snapshot/snapshotEngine.ts` -- incremental backup
- `src/services/scheduler.ts` -- auto-backup
- `src/crypto/dekBridge.ts` -- DEK mode integration
- `src/services/retentionService.ts` -- retention + GC
- `src/components/ConflictDialog.tsx`

### Phase 3 -- Additional backends

- `src/storage/webdavAdapter.ts`
- `src/storage/fsAdapter.ts`
- Backend selection in VaultConfigModal step 1
- Per-backend test suites

### Phase 4 -- Polish

- `src/utils/cors.ts` -- CORS config templates in doc
- Error recovery UX (retry buttons, detailed error messages)
- i18n completion (all 11 ZN languages)
- E2E test suite
- User documentation

## Fallback strategy for missing ZN API

Some features depend on ZN core evolutions that may not be available yet. Here are the fallbacks:

| Missing API | Fallback | Impact |
|-------------|----------|--------|
| `api.services.exportInvestigation()` | Reimplement serialization using `api.repositories` + `api.fileService` | +200 lines, must track ZN export format changes |
| `api.services.importInvestigation()` | Write a ZIP blob to a virtual File, call the import modal programmatically | Fragile, depends on internal DOM structure |
| `api.pluginData.setGlobal()` | Use `api.pluginData.set('vaultneurone', '__global__', key, value)` | Works fine, just a convention |
| `api.toast.progress()` | Use `api.stores.useToastStore` directly, add progress rendering | Couples to internal store shape |
| `api.encryption.encrypt()` | Only offer standalone mode, no DEK mode | User must create a vault password |
| `api.encryption.getRecoveryMeta()` | ~~Available~~ | Implemented in ZN |
| `api.events.on()` | Poll `investigationRepository.getAll()` every 30s, compare `updatedAt` | Higher CPU, 30s latency on dirty detection |

Implement with fallbacks first. Switch to proper API as ZN evolves. Keep fallback code behind a feature flag (`const HAS_EXPORT_API = typeof api.services?.exportInvestigation === 'function'`) so switching is a one-line change.
