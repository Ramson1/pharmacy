import { app, BrowserWindow, dialog, ipcMain, Notification, screen, shell } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { hostname } from 'node:os';

/** Load simple KEY=VALUE lines from a .env file into process.env (existing env wins). */
function loadEnvFile(path: string): void {
  try {
    if (!existsSync(path)) return;
    for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!m) continue;
      let value = m[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      if (process.env[m[1]] === undefined) process.env[m[1]] = value;
    }
  } catch { /* ignore unreadable env file */ }
}

// .env lives in apps/desktop in development. The packaged app reads app.env from its
// resources folder (build.mjs copies .env there). A .env next to the app also works.
for (const p of [
  join(process.cwd(), '.env'),
  join(app.getAppPath(), '.env'),
  join(__dirname, '..', '..', '.env'),
  join(dirname(app.getPath('exe')), '.env'),
  join(dirname(app.getPath('exe')), 'app.env'),
  join(process.resourcesPath ?? '', 'app.env'),
  join(process.resourcesPath ?? '', '.env'),
  join(app.getAppPath(), 'resources', 'app.env'),
]) loadEnvFile(p);
import { getSettings, openDb, seedDb } from './db';
import { LicenseManager } from './license';
import { SyncWorker } from './sync';
import { RpcServer, type RpcContext } from './rpc';
import { LanChat } from './lan-chat';
import { UpdateManager } from './updates';

let mainWindow: BrowserWindow | null = null;
let rpc: RpcServer | null = null;
let license: LicenseManager | null = null;
let syncWorker: SyncWorker | null = null;
let lanChat: LanChat | null = null;
let updates: UpdateManager | null = null;

const isDev = Boolean(process.env.VRX_DEV_URL);

function createWindow(): void {
  // Fit small screens: never start bigger than the available desktop area.
  const area = screen.getPrimaryDisplay().workAreaSize;
  const iconPath = [
    join(app.getAppPath(), 'src', 'renderer', 'assets', 'icon.png'),
    join(__dirname, '..', '..', 'src', 'renderer', 'assets', 'icon.png'),
    join(process.resourcesPath ?? '', 'icon.png'),
  ].find((p) => existsSync(p));
  mainWindow = new BrowserWindow({
    width: Math.max(740, Math.min(1460, area.width - 40)),
    height: Math.max(540, Math.min(920, area.height - 40)),
    minWidth: 700,
    minHeight: 520,
    show: false,
    title: 'VitaRx Pharmacy',
    ...(iconPath ? { icon: iconPath } : {}),
    backgroundColor: '#e8f6f1',
    titleBarStyle: 'hidden',
    ...(process.platform !== 'darwin'
      ? { titleBarOverlay: { color: '#00000000', symbolColor: '#4a3a2f', height: 44 } }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) void mainWindow.loadURL(process.env.VRX_DEV_URL as string);
  else void mainWindow.loadFile(join(__dirname, '../renderer/index.html'));

  // Startup probe for automated checks (`VRX_SMOKE_UI=1 electron .`): prints the visible text
  // after the UI loads, then exits. Never runs in normal use.
  if (process.env.VRX_SMOKE_UI) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const text = (await mainWindow?.webContents.executeJavaScript('document.body.innerText.slice(0, 500)')) as string;
          console.log('[ui-probe]', JSON.stringify(text));
        } catch (e) {
          console.log('[ui-probe] error', e instanceof Error ? e.message : String(e));
        }
        app.quit();
      }, 3500);
    });
  }
}

app.whenReady().then(() => {
  const dataDir = app.getPath('userData');
  const dbPath = join(dataDir, 'vitarx.db');
  let db = openDb(dbPath);
  seedDb(db, { deviceName: `${hostname().split('.')[0]} — Admin`, deviceKind: 'admin' });

  const emit = (name: string, payload: unknown) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('event', name, payload);
  };

  // resources/license-public.pem lives at apps/desktop/resources in dev and at resourcesPath in a packaged app.
  const resourceDir = app.isPackaged ? process.resourcesPath : join(__dirname, '..', '..', 'resources');

  const licenseManager = new LicenseManager(db, dataDir, resourceDir, emit);
  license = licenseManager;
  licenseManager.ensureTrial();

  const sync = new SyncWorker(
    db,
    licenseManager,
    {
      emit,
      onLicenseRow: (row) => {
        try {
          if (row.deleted_at) {
            licenseManager.revoke({ id: null, name: 'sync' });
            return;
          }
          if (typeof row.token === 'string') {
            licenseManager.activate(row.token, { id: null, name: 'sync' }, 'sync');
          }
        } catch (e) {
          console.error('License row from sync rejected:', e);
        }
      },
    },
    60_000,
  );
  syncWorker = sync;

  const ctx: RpcContext = {
    db,
    dbPath,
    backupDir: join(dataDir, 'backups'),
    appVersion: app.getVersion(),
    platform: process.platform,
    getLicense: () => licenseManager,
    sync: () => sync,
    lanChat: () => lanChat!,
    emit,
    pickSavePath: async (defaultName) => {
      const res = await dialog.showSaveDialog(mainWindow!, {
        title: 'Export database backup',
        defaultPath: join(app.getPath('documents'), defaultName),
        filters: [{ name: 'SQLite database', extensions: ['db'] }],
      });
      return res.canceled || !res.filePath ? null : res.filePath;
    },
    pickOpenPath: async () => {
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: 'Choose a backup to restore',
        properties: ['openFile'],
        filters: [{ name: 'SQLite database', extensions: ['db'] }],
      });
      return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
    },
    pickSaveJsonPath: async (defaultName) => {
      const res = await dialog.showSaveDialog(mainWindow!, {
        title: 'Save VitaRx data file',
        defaultPath: join(app.getPath('documents'), defaultName),
        filters: [{ name: 'JSON data file', extensions: ['json'] }],
      });
      return res.canceled || !res.filePath ? null : res.filePath;
    },
    pickOpenJsonPath: async () => {
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: 'Choose a VitaRx data file',
        properties: ['openFile'],
        filters: [{ name: 'JSON data file', extensions: ['json'] }],
      });
      return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
    },
    replaceDb: (nextDb) => {
      ctx.db = nextDb;
      licenseManager.setDb(nextDb);
      sync.setDb(nextDb);
    },
  };

  const updateManager = new UpdateManager({
    getDb: () => ctx.db,
    dataDir,
    appVersion: app.getVersion(),
    lanPeers: () => lanChat?.peerUrls() ?? [],
    emit,
  });
  updates = updateManager;
  ctx.updates = () => updateManager;

  rpc = new RpcServer(ctx);
  sync.start();

  // Team chat: instant messages between devices on the same Wi-Fi network.
  lanChat = new LanChat({
    getDb: () => ctx.db,
    getDeviceId: () => getSettings(ctx.db).device_id,
    getDeviceName: () => getSettings(ctx.db).device_name || `${hostname().split('.')[0]}`,
    getSession: () => (rpc?.session ? { id: rpc.session.id, name: rpc.session.name, role: rpc.session.role } : null),
    rpcAs: async (user, method, params) => {
      // A phone user gets the same actions and role checks as on the desktop.
      const server = new RpcServer(ctx);
      server.session = { id: user.id, name: user.name, role: user.role, username: user.username ?? '' };
      return await server.call(method as never, params as never);
    },
    emit,
    getUpdateManifest: () => updateManager.cachedManifest(),
    getUpdateFile: (platformKey, version) => updateManager.serveFile(platformKey, version),
  });
  lanChat.start();
  updateManager.start();

  ipcMain.handle('rpc', async (_event, method: string, params: unknown) => {
    try {
      const data = await rpc!.call(method as never, params as never);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // Native system notification for a new dispensing order. The renderer plays the alert chime.
  ipcMain.handle('notify', async (_event, title: unknown, body: unknown) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: String(title ?? 'New dispensing order'), body: String(body ?? ''), silent: true });
    n.on('click', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    });
    n.show();
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  syncWorker?.stop();
  lanChat?.stop();
  updates?.stop();
  if (process.platform !== 'darwin') app.quit();
});
