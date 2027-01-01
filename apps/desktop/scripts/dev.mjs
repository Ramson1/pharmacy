// Dev: vite dev server for renderer + esbuild watch for main/preload + electron.
// Electron restarts by itself when the main or preload bundle is rebuilt.
import { context } from 'esbuild';
import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import electronPath from 'electron';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shared = {
  bundle: true, platform: 'node', target: 'node22', format: 'cjs', sourcemap: true, logLevel: 'info',
  external: ['electron', '@supabase/supabase-js'],
};

let serverUrl = '';
let child = null;
let restartTimer = null;
let restarting = false;

function startElectron() {
  child = spawn(electronPath, ['.'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, VRX_DEV_URL: serverUrl },
  });
  child.on('close', async (code) => {
    // Closing the app window stops this dev command.
    if (restarting) return;
    await server.close();
    await mainCtx.dispose();
    await preloadCtx.dispose();
    process.exit(code ?? 0);
  });
}

function restartElectron() {
  if (!serverUrl || !child) return;
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    if (restarting || !child) return;
    restarting = true;
    const old = child;
    old.once('close', () => {
      restarting = false;
      startElectron();
    });
    old.kill();
  }, 300);
}

const reloadPlugin = {
  name: 'restart-electron',
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length === 0) restartElectron();
    });
  },
};

const mainCtx = await context({
  ...shared, plugins: [reloadPlugin], entryPoints: [resolve(root, 'src/main/index.ts')], outfile: resolve(root, 'out/main/index.cjs'),
});
const preloadCtx = await context({
  ...shared, plugins: [reloadPlugin], entryPoints: [resolve(root, 'src/preload/index.ts')], outfile: resolve(root, 'out/preload/index.cjs'),
});
await mainCtx.watch();
await preloadCtx.watch();

const server = await createServer({ configFile: resolve(root, 'vite.config.ts') });
await server.listen();
serverUrl = server.resolvedUrls?.local?.[0] ?? 'http://localhost:5199/';
console.log('Renderer dev server:', serverUrl);

startElectron();
