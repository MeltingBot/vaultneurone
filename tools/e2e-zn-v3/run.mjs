// VaultNeurone (dist-plugin/vaultneurone.js) in ZeroNeurone v3, driven by Playwright.
// Starts its own zn-v3 dev server on PORT, serves the plugin and a fake WebDAV
// backend (in memory, same origin) through route interception. Writes nothing
// in zn-v3.
//
// Uses the Playwright and the browsers installed for ZN (npx playwright install).
//
//   npm run build:plugin
//   node tools/e2e-zn-v3/run.mjs            # ZN in ../zn-v3
//   ZN_DIR=/path/to/zeroneurone node tools/e2e-zn-v3/run.mjs
//
// Screenshots go to tools/e2e-zn-v3/out/ (ignored by git).

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ZN = resolve(process.env.ZN_DIR ?? resolve(HERE, '../../../zn-v3'));
const PLUGIN = resolve(HERE, '../../dist-plugin/vaultneurone.js');
const OUT = resolve(HERE, 'out');
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.PORT ?? 5199);
const BASE = `http://localhost:${PORT}`;
const require = createRequire(`${ZN}/package.json`);
const { chromium } = require('playwright');

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

// ─── Dev server ───────────────────────────────────────────────
const server = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], {
  cwd: ZN,
  env: { ...process.env, ZN_LOCAL_CONFIG: '0', BROWSER: 'none' },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
function stopServer() {
  try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ }
}
async function waitServer() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(BASE + '/');
      if (r.ok) return;
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('dev server did not start:\n' + serverLog);
}

// ─── Fake WebDAV ──────────────────────────────────────────────
const files = new Map(); // key → Buffer
const dirs = new Set(['']);
const davLog = [];
const keyOf = (url) => decodeURIComponent(new URL(url).pathname.replace(/^\/__dav\/?/, '')).replace(/\/+$/, '');
function addParents(key) {
  const parts = key.split('/');
  for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
}
function children(dir) {
  const prefix = dir ? dir + '/' : '';
  const out = new Map();
  for (const k of [...files.keys(), ...dirs]) {
    if (!k || !k.startsWith(prefix) || k === dir) continue;
    const rest = k.slice(prefix.length);
    const first = rest.split('/')[0];
    const isDir = rest.includes('/') || dirs.has(prefix + first);
    out.set(first, isDir || out.get(first) === true);
  }
  return out;
}
async function dav(route) {
  const req = route.request();
  const method = req.method();
  const key = keyOf(req.url());
  davLog.push(`${method} ${key}`);
  const cors = {};
  switch (method) {
    case 'MKCOL':
      if (dirs.has(key)) return route.fulfill({ status: 405, headers: cors, body: '' });
      dirs.add(key); addParents(key);
      return route.fulfill({ status: 201, headers: cors, body: '' });
    case 'PUT': {
      const body = req.postDataBuffer() ?? Buffer.alloc(0);
      files.set(key, body); addParents(key);
      return route.fulfill({ status: 201, headers: cors, body: '' });
    }
    case 'GET':
      if (!files.has(key)) return route.fulfill({ status: 404, headers: cors, body: '' });
      return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/octet-stream' }, body: files.get(key) });
    case 'HEAD':
      if (files.has(key)) return route.fulfill({ status: 200, headers: { ...cors, 'content-length': String(files.get(key).length) }, body: '' });
      if (dirs.has(key)) return route.fulfill({ status: 200, headers: cors, body: '' });
      return route.fulfill({ status: 404, headers: cors, body: '' });
    case 'DELETE':
      if (files.delete(key)) return route.fulfill({ status: 204, headers: cors, body: '' });
      if (dirs.has(key)) {
        for (const k of [...files.keys()]) if (k.startsWith(key + '/')) files.delete(k);
        dirs.delete(key);
        return route.fulfill({ status: 204, headers: cors, body: '' });
      }
      return route.fulfill({ status: 404, headers: cors, body: '' });
    case 'PROPFIND': {
      if (!dirs.has(key)) {
        if (files.has(key)) return route.fulfill({ status: 207, headers: cors, contentType: 'application/xml', body: '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"></d:multistatus>' });
        return route.fulfill({ status: 404, headers: cors, body: '' });
      }
      const href = (k, isDir) => `/__dav/${k}${isDir && k ? '/' : ''}`;
      let xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">';
      xml += `<d:response><d:href>${href(key, true)}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>`;
      for (const [name, isDir] of children(key)) {
        const k = key ? `${key}/${name}` : name;
        xml += isDir
          ? `<d:response><d:href>${href(k, true)}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>`
          : `<d:response><d:href>${href(k, false)}</d:href><d:propstat><d:prop><d:getcontentlength>${files.get(k).length}</d:getcontentlength><d:resourcetype/></d:prop></d:propstat></d:response>`;
      }
      xml += '</d:multistatus>';
      return route.fulfill({ status: 207, headers: cors, contentType: 'application/xml', body: xml });
    }
    default:
      return route.fulfill({ status: 405, headers: cors, body: '' });
  }
}

// ─── Helpers in the page ──────────────────────────────────────
/** The dossier as a plugin reads it (dossierRepository.getAll), dates as ISO strings. */
const dossierRow = (page, dossierId) => page.evaluate(async (id) => {
  const { dossierRepository } = await import('/src/db/repositories/dossierRepository.ts');
  const d = (await dossierRepository.getAll()).find((x) => x.id === id);
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  return d ? { updatedAt: iso(d.updatedAt), lakeChangedAt: iso(d.lakeChangedAt) } : null;
}, dossierId);
const pd = (page, dossierId, key) => page.evaluate(async ([id, k]) => {
  const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
  return pluginAPI.pluginData.get('vaultneurone', id, k);
}, [dossierId, key]);

async function poll(fn, { timeout = 20000, interval = 250 } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, interval));
  }
  return last;
}

const PASSWORD = 'motdepasse-e2e';

async function main() {
  await waitServer();
  const browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
    if (/vaultneurone|VaultNeurone|\[ZN\].*[Pp]lugin/.test(m.text())) console.log('   [console]', m.type(), m.text().slice(0, 200));
  });

  // ZN refuses an entry without integrity (SHA-256 hex of the source)
  const integrity = createHash('sha256').update(readFileSync(PLUGIN)).digest('hex');
  await page.route('**/plugins/manifest.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ plugins: [{ id: 'vaultneurone', file: 'vaultneurone.js', integrity }] }) }));
  await page.route('**/plugins/vaultneurone.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: readFileSync(PLUGIN) }));
  await page.route('**/__dav/**', dav);

  // Clean state: a new browser context has no IndexedDB yet
  await page.goto(BASE + '/');
  await page.waitForSelector('[data-testid="landing-section"], [data-testid="dossier-list"]', { timeout: 60000 });

  // Vault config: WebDAV (fake), standalone encryption, no auto-backup
  const salt = Buffer.from('0123456789abcdef').toString('base64');
  await page.evaluate(async ([url, salt]) => {
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    await pluginAPI.pluginData.setGlobal('vaultneurone', 'config', {
      vaultId: 'vault-e2e',
      backendType: 'webdav',
      backendConfig: { url, path: 'vault', username: 'u', password: 'p' },
      encryptionMode: 'standalone',
      vekSalt: salt,
      autoBackup: false,
      autoBackupIntervalMinutes: 60,
    });
  }, [BASE + '/__dav', salt]);
  await page.reload();
  await page.waitForSelector('[data-testid="landing-section"], [data-testid="dossier-list"]', { timeout: 60000 });
  const cfg = await page.evaluate(async () => (await (await import('/src/plugins/pluginAPI.ts')).pluginAPI.pluginData.getGlobal('vaultneurone', 'config')));
  check('configuration du coffre relue après rechargement', cfg?.backendType === 'webdav', cfg ? cfg.backendType : 'absente');

  // 1. Plugin loaded: a new extension starts disabled, the analyst turns it on
  const enable = page.locator('button[title="Activer l\'extension"]').first();
  const wasOff = await enable.isVisible({ timeout: 15000 }).catch(() => false);
  check('carte VaultNeurone présente (extension désactivée au départ)', wasOff);
  if (wasOff) await enable.click();
  const restoreBtn = page.locator('button[title="Restaurer depuis le vault"]');
  check('plugin chargé (bouton « Restaurer depuis le vault » sur l\'accueil)', await restoreBtn.first().isVisible({ timeout: 15000 }).catch(() => false));
  if (process.env.DEBUG) {
    await page.screenshot({ path: OUT + '/home.png' });
    console.log('   titres :', JSON.stringify(await page.locator('button[title]').evaluateAll((els) => els.map((e) => e.title))));
    console.log('   erreurs :', JSON.stringify(errors.slice(0, 10)));
    console.log('   lang :', await page.evaluate(() => document.documentElement.lang));
  }

  // 2. Dossier
  await page.locator('[data-testid="new-dossier"]').first().click();
  const disclaimer = page.locator('[data-testid="disclaimer-accept"]');
  if (await disclaimer.isVisible({ timeout: 1500 }).catch(() => false)) {
    await disclaimer.click();
    await page.waitForSelector('[data-testid="dossier-name"]');
  }
  await page.fill('[data-testid="dossier-name"]', 'Enquête VN');
  await page.click('[data-testid="create-button"]');
  await page.waitForSelector('[data-testid="canvas"]', { timeout: 20000 });
  const dossierId = page.url().match(/dossier\/([^/?#]+)/)?.[1];
  check('dossier créé', !!dossierId, dossierId);

  // 3. Ctrl+Shift+S: backup modal, unlock, backup starts by itself
  const anyBadge = page.locator('button[title="Vault non configuré"], button[title="Sauvegarde à jour"], button[title="Modifications non sauvegardées"], button[title="Sauvegarde en cours"], button[title="Erreur de sauvegarde"]').first();
  const badgeShown = await anyBadge.isVisible({ timeout: 15000 }).catch(() => false);
  check('badge VaultNeurone affiché dans le dossier', badgeShown, badgeShown ? await anyBadge.getAttribute('title') : 'absent');
  if (!badgeShown) {
    await page.screenshot({ path: OUT + '/dossier-nobadge.png' });
    console.log('   titres :', JSON.stringify(await page.locator('button[title]').evaluateAll((els) => els.map((e) => e.title))));
  }
  const readMs = await page.evaluate(async () => {
    const t0 = performance.now();
    const r = await Promise.race([
      (await import('/src/plugins/pluginAPI.ts')).pluginAPI.pluginData.getGlobal('vaultneurone', 'config').then(() => 'ok'),
      new Promise((res) => setTimeout(() => res('timeout'), 20000)),
    ]);
    return `${r} en ${Math.round(performance.now() - t0)} ms`;
  });
  console.log('   lecture pluginData dans le dossier :', readMs);
  await page.locator('[data-testid="canvas"]').click({ position: { x: 300, y: 300 } });
  const t0 = Date.now();
  await page.keyboard.press('Control+Shift+S');
  const pwd = page.locator('input[type="password"]').first();
  const modalOpened = await pwd.waitFor({ state: 'visible', timeout: 30000 }).then(() => true, () => false);
  console.log(`   champ mot de passe après ${Date.now() - t0} ms`);
  check('Ctrl+Shift+S ouvre la fenêtre de sauvegarde (demande du mot de passe)', modalOpened);
  if (!modalOpened) {
    await page.screenshot({ path: OUT + '/after-shortcut.png' });
    console.log('   focus :', await page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.className}`.slice(0, 120)));
  }
  if (modalOpened) {
    await pwd.fill(PASSWORD);
    await pwd.press('Enter');
  }
  const state1 = await poll(async () => {
    const s = await pd(page, dossierId, 'backup-state');
    return s?.lastBackupAt && s.status !== 'backing-up' ? s : null;
  }, { timeout: 30000 });
  check('la sauvegarde part seule après déverrouillage', !!state1?.lastBackupAt, state1 ? `status=${state1.status} lastBackupAt=${state1.lastBackupAt}` : `dav: ${davLog.slice(-5).join(', ')}`);
  const objects1 = [...files.keys()].filter((k) => k.includes('/objects/')).length;
  console.log(`   objets sur le WebDAV : ${objects1}, fichiers : ${files.size}`);
  await page.keyboard.press('Escape');

  // Badge: up to date
  const badge = page.locator('button[title="Sauvegarde à jour"], button[title="Modifications non sauvegardées"]').first();
  await page.waitForTimeout(500);
  check('badge « Sauvegarde à jour » après la sauvegarde', (await badge.getAttribute('title').catch(() => null)) === 'Sauvegarde à jour', await badge.getAttribute('title').catch(() => 'absent'));

  // 4. DataLake write → dossier.lakeChangedAt (ZN v3), badge dirty
  await page.waitForTimeout(1100); // the change must follow lastBackupAt
  const wrote = await page.evaluate(async (id) => {
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const r = await pluginAPI.datalake.write(id, { elements: [[{ id: 'a1', label: 'Antenne 1', kind: 'Antenne' }, { id: 'a2', label: 'Antenne 2', kind: 'Antenne' }]], links: [[]] });
    return r;
  }, dossierId).catch((e) => ({ error: String(e) }));
  check('écriture de 2 lignes dans le DataLake (api.datalake.write)', !wrote?.error, JSON.stringify(wrote).slice(0, 160));
  const lakeAt = (await poll(async () => (await dossierRow(page, dossierId))?.lakeChangedAt ?? null, { timeout: 5000 })) ?? null;
  check('dossierRepository.getAll() renvoie lakeChangedAt', !!lakeAt, lakeAt ?? 'absent');
  check('lakeChangedAt postérieur à la dernière sauvegarde', !!lakeAt && new Date(lakeAt) > new Date(state1?.lastBackupAt), `${lakeAt} > ${state1?.lastBackupAt}`);
  const dirtyTitle = await poll(async () => {
    const t = await badge.getAttribute('title').catch(() => null);
    return t === 'Modifications non sauvegardées' ? t : null;
  }, { timeout: 5000 });
  check('badge « Modifications non sauvegardées » après le changement du DataLake', !!dirtyTitle, (await badge.getAttribute('title').catch(() => 'absent')) ?? '');
  // Reloaded: the store comes back from Dexie, as in another tab
  await page.reload();
  await page.waitForSelector('[data-testid="canvas"]', { timeout: 30000 });
  const dirtyAfterReload = await poll(async () => {
    const t = await badge.getAttribute('title').catch(() => null);
    return t === 'Modifications non sauvegardées' ? t : null;
  }, { timeout: 15000 });
  check('badge toujours « Modifications non sauvegardées » après rechargement', !!dirtyAfterReload, (await badge.getAttribute('title').catch(() => 'absent')) ?? '');

  // 5. Export of ZN carries the DataLake
  const names = await page.evaluate(async (id) => {
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    const blob = await pluginAPI.services.exportDossier(id);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }, dossierId)
    .then(async (b64) => Object.keys((await require('jszip').loadAsync(Buffer.from(b64, 'base64'))).files))
    .catch((e) => [`error: ${e}`]);
  check('exportDossier contient imported/', names.some((n) => n.startsWith('imported/')), names.filter((n) => n.startsWith('imported/')).slice(0, 4).join(', '));

  // 6. Backup again (page reloaded: the vault key is gone, password again)
  await page.locator('[data-testid="canvas"]').click({ position: { x: 300, y: 300 } });
  await page.keyboard.press('Control+Shift+S');
  const pwdAgain = page.locator('input[type="password"]').first();
  if (await pwdAgain.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) {
    await pwdAgain.fill(PASSWORD);
    await pwdAgain.press('Enter');
  }
  const state2 = await poll(async () => {
    const s = await pd(page, dossierId, 'backup-state');
    return s?.lastBackupAt && s.lastBackupAt !== state1?.lastBackupAt && s.status !== 'backing-up' ? s : null;
  }, { timeout: 30000 });
  check('2e sauvegarde par Ctrl+Shift+S', !!state2, state2?.lastBackupAt ?? 'pas de nouvelle sauvegarde');
  const objects2 = [...files.keys()].filter((k) => k.includes('/objects/')).length;
  check('la 2e sauvegarde envoie de nouveaux objets (DataLake)', objects2 > objects1, `${objects1} → ${objects2}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  check('badge revient à « Sauvegarde à jour »', (await badge.getAttribute('title').catch(() => null)) === 'Sauvegarde à jour', await badge.getAttribute('title').catch(() => 'absent'));

  // 7. Local DataLake changed, restore overwriting: the backup's DataLake replaces the local one (ZN v3,
  // features.importReplacesDataLake), without warning
  await page.evaluate(async (id) => {
    const { pluginAPI } = await import('/src/plugins/pluginAPI.ts');
    await pluginAPI.datalake.write(id, { elements: [[{ id: 'a3', label: 'Antenne 3', kind: 'Antenne' }]], links: [[]] });
  }, dossierId);
  const countBefore = await page.evaluate(async (id) => (await (await import('/src/plugins/pluginAPI.ts')).pluginAPI.datalake.count(id)), dossierId);
  await page.goto(BASE + '/');
  await page.waitForSelector('[data-testid="landing-section"], [data-testid="dossier-list"]', { timeout: 60000 });
  await page.locator('button[title="Restaurer depuis le vault"]').first().click();
  const pwd2 = page.locator('input[type="password"]').first();
  // The page was reloaded: the vault key is no longer in memory
  if (await pwd2.waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false)) {
    // page reloaded: the VEK is gone from memory
    await pwd2.fill(PASSWORD);
    await pwd2.press('Enter');
  }
  const modal = page.locator('div.fixed.inset-0.z-50').last();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: OUT + '/restore-modal.png' });
  console.log('   fenêtre de restauration :', JSON.stringify((await modal.innerText().catch(() => '')).slice(0, 300)));
  await modal.getByRole('button', { name: /Enquête VN/ }).click({ timeout: 15000 });
  await modal.getByRole('button', { name: 'Restaurer', exact: true }).click({ timeout: 15000 });
  await modal.getByText('Écraser le local').click({ timeout: 15000 });
  const warnTitle = page.getByText('Restauration terminée, avec des avertissements').first();
  const tRestore = Date.now();
  const errCountBefore = errors.length;
  const doneOrWarn = page.getByText(/Restauration terminée|Erreur de restauration/).first();
  await doneOrWarn.waitFor({ state: 'visible', timeout: 150000 }).catch(() => {});
  console.log(`   fin de la restauration après ${Date.now() - tRestore} ms ; nouvelles erreurs : ${JSON.stringify(errors.slice(errCountBefore)).slice(0, 600)}`);
  console.log('   fenêtre :', JSON.stringify((await modal.innerText().catch(() => '')).slice(0, 400)));
  const sawWarnings = await warnTitle.isVisible({ timeout: 1000 }).catch(() => false);
  const warningItems = await page.locator('li.text-warning').allTextContents().catch(() => []);
  const okTitle = await page.getByText('Restauration terminée', { exact: true }).first().isVisible().catch(() => false);
  check('restauration en écrasement : terminée sans avertissement', okTitle && !sawWarnings, sawWarnings ? warningItems.join(' | ').slice(0, 240) : `succès: ${okTitle}`);
  const countAfter = await page.evaluate(async (id) => (await (await import('/src/plugins/pluginAPI.ts')).pluginAPI.datalake.count(id)), dossierId).catch((e) => ({ error: String(e) }));
  console.log(`   DataLake avant restauration : ${JSON.stringify(countBefore)} ; après : ${JSON.stringify(countAfter)} (sauvegarde : 2 éléments)`);
  check('R1 : le DataLake de la sauvegarde (2 éléments) remplace le local (3)', countAfter?.elements === 2, JSON.stringify(countAfter));

  await page.screenshot({ path: OUT + '/restore-done.png' });

  // 8. The dossier, restored from its latest snapshot, is up to date: the
  // rename and the DataLake load date it after the snapshot
  const row = await poll(async () => {
    const r = await dossierRow(page, dossierId);
    return r?.lakeChangedAt && new Date(r.lakeChangedAt) > new Date(state2?.lastBackupAt) ? r : null;
  }, { timeout: 5000 });
  const state3 = await pd(page, dossierId, 'backup-state');
  const lastChange = Math.max(...[row?.updatedAt, row?.lakeChangedAt].filter(Boolean).map((v) => new Date(v).getTime()));
  check('la restauration date le DataLake après l\'instantané', !!row, JSON.stringify(row));
  check('après restauration : lastBackupAt couvre updatedAt et lakeChangedAt', !!state3?.lastBackupAt && new Date(state3.lastBackupAt).getTime() >= lastChange, `${state3?.lastBackupAt} >= ${row ? new Date(lastChange).toISOString() : '?'}`);

  // Errors
  const relevant = errors.filter((e) => !/favicon|ERR_|Failed to load resource/.test(e));
  check('aucune erreur JS liée au plugin', !relevant.some((e) => /vault/i.test(e)), relevant.filter((e) => /vault/i.test(e)).join(' / ').slice(0, 300));
  if (relevant.length) console.log('   erreurs console (toutes) :\n   - ' + relevant.slice(0, 15).join('\n   - '));

  await browser.close();
}

try {
  await main();
} catch (err) {
  console.error('ABORT', err);
  results.push({ name: 'script', ok: false });
} finally {
  console.log('   vite :', JSON.stringify((serverLog.match(/.*(reload|optimi|new dependencies).*/gi) || []).slice(0, 8)));
  stopServer();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} vérifications passées`);
  process.exit(failed ? 1 : 0);
}
