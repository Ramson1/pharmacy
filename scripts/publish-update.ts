/**
 * Publish an app update without any app store.
 *
 * What it does:
 *  1. Reads the update file (desktop installer or phone APK).
 *  2. Writes the file name, size, SHA-256 and link into releases/manifest.json.
 *  3. With --upload: creates or updates the GitHub Release and uploads the file.
 *  4. With --push: commits and pushes releases/manifest.json to GitHub.
 *
 * Every device reads releases/manifest.json from GitHub (or from the pharmacy Wi-Fi
 * desktop, or its saved copy) and shows the update box. After the update has been live
 * for force_after_days days (3 by default), the box cannot be closed until the device updates.
 *
 * Usage:
 *   npm run release:update -- --platform desktop --version 0.1.1 --file win32=dist/VitaRx-Pharmacy-Setup-0.1.1.exe --notes "Faster sales screen."
 *   npm run release:update -- --platform mobile --version 0.1.1 --file android=dist/vitarx-staff.apk --notes "New shifts view." --upload --push
 *
 * Options:
 *   --platform desktop|mobile   (required)
 *   --version X                 (required, for example 0.1.1)
 *   --file key=path             (repeatable; desktop keys: win32, darwin, linux; mobile keys: android, ios)
 *   --url key=url               (repeatable; use another direct link instead of the GitHub Release link)
 *   --notes "text"              What is new. Shown in the update box.
 *   --force-after-days N        Days before the update is forced (default 3).
 *   --tag vX                    GitHub Release tag (default v<version>).
 *   --repo owner/name           GitHub repo (default Ramson1/vitarx).
 *   --branch main               Branch for the manifest push (default main).
 *   --upload                    Create the GitHub Release and upload the files (needs the gh CLI).
 *   --push                      Commit and push releases/manifest.json.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  DEFAULT_FORCE_AFTER_DAYS,
  UPDATE_MANIFEST_SCHEMA,
  cleanVersion,
  parseUpdateManifest,
  type UpdateChannel,
  type UpdateFileKey,
  type UpdateManifest,
} from '../packages/core/src/updates.ts';

const ROOT = resolve(import.meta.dirname, '..');
const MANIFEST_PATH = join(ROOT, 'releases', 'manifest.json');
const DESKTOP_KEYS: UpdateFileKey[] = ['win32', 'darwin', 'linux'];
const MOBILE_KEYS: UpdateFileKey[] = ['android', 'ios'];

function fail(message: string): never {
  console.error(`Error: ${message}`);
  process.exit(1);
}

function parseArgs(argv: string[]): { flags: Record<string, string[]>; bools: Set<string> } {
  const flags: Record<string, string[]> = {};
  const bools = new Set<string>();
  const booleanNames = new Set(['upload', 'push', 'help']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) fail(`Unexpected argument: ${arg}`);
    const name = arg.slice(2);
    if (booleanNames.has(name)) { bools.add(name); continue; }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) fail(`Missing value for --${name}`);
    (flags[name] ??= []).push(value);
    i++;
  }
  return { flags, bools };
}

function one(flags: Record<string, string[]>, name: string): string | undefined {
  return flags[name]?.[0];
}

function sha256File(path: string): string {
  const hash = createHash('sha256');
  hash.update(readFileSync(path));
  return hash.digest('hex').toLowerCase();
}

function run(cmd: string, args: string[]): void {
  console.log(`> ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
}

function readExisting(): UpdateManifest {
  if (!existsSync(MANIFEST_PATH)) return { schema: UPDATE_MANIFEST_SCHEMA };
  try {
    const parsed = parseUpdateManifest(JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')));
    if (parsed) return parsed;
  } catch { /* start fresh */ }
  return { schema: UPDATE_MANIFEST_SCHEMA };
}

function main(): void {
  const { flags, bools } = parseArgs(process.argv.slice(2));
  if (bools.has('help')) {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].replace(/^\/\*\*?/, ''));
    return;
  }

  const platform = one(flags, 'platform');
  if (platform !== 'desktop' && platform !== 'mobile') fail('Use --platform desktop or --platform mobile.');
  const version = cleanVersion(one(flags, 'version'));
  if (!/^\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$/.test(version)) fail('Use --version with a number like 0.1.1.');
  const tag = (one(flags, 'tag') ?? `v${version}`).trim();
  const repo = (one(flags, 'repo') ?? 'Ramson1/vitarx').trim();
  const branch = (one(flags, 'branch') ?? 'main').trim();
  const rawDays = one(flags, 'force-after-days');
  const forceAfterDays = rawDays === undefined ? DEFAULT_FORCE_AFTER_DAYS : Number(rawDays);
  if (!Number.isFinite(forceAfterDays) || forceAfterDays < 0) fail('--force-after-days must be 0 or more.');
  const notes = (one(flags, 'notes') ?? '').trim();
  const allowedKeys = platform === 'desktop' ? DESKTOP_KEYS : MOBILE_KEYS;

  const urlOverrides: Partial<Record<UpdateFileKey, string>> = {};
  for (const pair of flags.url ?? []) {
    const eq = pair.indexOf('=');
    if (eq < 1) fail(`Bad --url value: ${pair}. Use key=url.`);
    const key = pair.slice(0, eq) as UpdateFileKey;
    const url = pair.slice(eq + 1).trim();
    if (!allowedKeys.includes(key)) fail(`Key "${key}" is not for ${platform}. Use: ${allowedKeys.join(', ')}.`);
    if (!/^https?:\/\//i.test(url)) fail(`URL for ${key} must start with http:// or https://.`);
    urlOverrides[key] = url;
  }

  const localFiles: Array<{ key: UpdateFileKey; path: string }> = [];
  const newFiles: Partial<Record<UpdateFileKey, { url: string; sha256: string; size: number; filename: string }>> = {};
  for (const pair of flags.file ?? []) {
    const eq = pair.indexOf('=');
    if (eq < 1) fail(`Bad --file value: ${pair}. Use key=path.`);
    const key = pair.slice(0, eq) as UpdateFileKey;
    const path = resolve(ROOT, pair.slice(eq + 1));
    if (!allowedKeys.includes(key)) fail(`Key "${key}" is not for ${platform}. Use: ${allowedKeys.join(', ')}.`);
    if (!existsSync(path)) fail(`File not found: ${path}`);
    const st = statSync(path);
    if (!st.isFile() || st.size === 0) fail(`File is empty or not a file: ${path}`);
    const filename = basename(path);
    const url = urlOverrides[key] ?? `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`;
    newFiles[key] = { url, sha256: sha256File(path), size: st.size, filename };
    localFiles.push({ key, path });
    console.log(`File for ${key}: ${filename} (${st.size} bytes, sha256 ${newFiles[key]!.sha256.slice(0, 12)}…)`);
  }

  const manifest = readExisting();
  manifest.schema = UPDATE_MANIFEST_SCHEMA;
  const existing = manifest[platform];
  const sameVersion = !!existing && cleanVersion(existing.version) === version;
  const publishedAt = sameVersion && existing?.published_at ? existing.published_at : new Date().toISOString();
  const files: UpdateChannel['files'] = sameVersion ? { ...(existing?.files ?? {}) } : {};
  for (const [key, file] of Object.entries(newFiles) as Array<[UpdateFileKey, NonNullable<(typeof newFiles)[UpdateFileKey]>]>) {
    files[key] = file;
  }
  const channel: UpdateChannel = {
    version,
    published_at: publishedAt,
    notes: notes || (sameVersion ? existing?.notes ?? '' : ''),
    force_after_days: forceAfterDays,
    files,
  };
  manifest[platform] = channel;

  mkdirSync(dirname(MANIFEST_PATH), { recursive: true });
  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`\nManifest updated: releases/manifest.json`);
  console.log(`  ${platform} version ${version}, live since ${publishedAt}`);
  console.log(`  Forced after ${forceAfterDays} day${forceAfterDays === 1 ? '' : 's'} (${new Date(Date.parse(publishedAt) + forceAfterDays * 86_400_000).toISOString()})`);
  const forceDeadline = Date.parse(publishedAt) + forceAfterDays * 86_400_000;
  if (Number.isFinite(forceDeadline)) {
    console.log(`  Forced from: ${new Date(forceDeadline).toISOString()}`);
  }
  for (const [key, file] of Object.entries(files) as Array<[string, { filename?: string; url: string }]>) {
    console.log(`  ${key}: ${file.filename ?? basename(file.url)} -> ${file.url}`);
  }

  if (bools.has('upload')) {
    if (localFiles.length === 0) fail('--upload needs at least one --file.');
    let releaseExists = true;
    try {
      execFileSync('gh', ['release', 'view', tag, '--repo', repo], { cwd: ROOT, stdio: 'ignore' });
    } catch {
      releaseExists = false;
    }
    if (!releaseExists) {
      run('gh', [
        'release', 'create', tag,
        '--repo', repo,
        '--title', `VitaRx ${version}`,
        '--notes', notes || `VitaRx ${version}`,
      ]);
    }
    run('gh', ['release', 'upload', tag, ...localFiles.map((f) => f.path), '--clobber', '--repo', repo]);
    console.log(`Uploaded to GitHub Release ${tag}.`);
  }

  if (bools.has('push')) {
    run('git', ['add', 'releases/manifest.json']);
    try {
      execFileSync('git', ['diff', '--cached', '--quiet'], { cwd: ROOT, stdio: 'ignore' });
      console.log('Manifest has no change to commit.');
    } catch {
      run('git', ['commit', '-m', `Publish ${platform} update ${version}`]);
    }
    run('git', ['push', 'origin', branch]);
    console.log(`Pushed releases/manifest.json to ${branch}.`);
  }

  if (!bools.has('upload') || !bools.has('push')) {
    console.log('\nNext steps:');
    if (!bools.has('upload')) console.log(`  npm run release:update -- --platform ${platform} --version ${version} --upload ...   (or upload the file yourself to GitHub Release ${tag})`);
    if (!bools.has('push')) console.log('  git add releases/manifest.json && git commit -m "Publish update" && git push origin main');
  }
}

main();
