// Build main + preload with esbuild, then renderer with vite.
import { build } from 'esbuild';
import { build as viteBuild } from 'vite';
import { copyFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// The packaged app reads app.env from its resources folder. Copy the local .env there.
// app.env is gitignored and must not be committed.
const envSource = resolve(root, '.env');
if (existsSync(envSource)) {
  copyFileSync(envSource, resolve(root, 'resources', 'app.env'));
  console.log('Copied .env -> resources/app.env for packaging');
}

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  logLevel: 'info',
  external: ['electron', '@supabase/supabase-js'],
};

await build({ ...shared, entryPoints: [resolve(root, 'src/main/index.ts')], outfile: resolve(root, 'out/main/index.cjs') });
await build({ ...shared, entryPoints: [resolve(root, 'src/preload/index.ts')], outfile: resolve(root, 'out/preload/index.cjs') });

process.chdir(root);
await viteBuild({ configFile: resolve(root, 'vite.config.ts') });
console.log('Desktop build complete -> out/');
