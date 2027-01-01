/**
 * App updates for the staff phone app. No app store is used.
 *
 * The developer puts `releases/manifest.json` and the phone app file (APK) on GitHub.
 * The phone reads the manifest from GitHub. When there is no internet, it reads the
 * manifest from the desktop app on the pharmacy Wi-Fi, or the last saved copy.
 * After the update has been live for 3 days (force_after_days), the update box cannot
 * be closed until the phone updates. This works offline too, from `published_at`.
 */
import Constants from 'expo-constants';
import { Linking, Platform } from 'react-native';
import { getLanBaseUrl } from './lan';
import { getState, setState } from './local-db';

export const DEFAULT_UPDATE_MANIFEST_URL =
  'https://raw.githubusercontent.com/Ramson1/vitarx/main/releases/manifest.json';
export const DEFAULT_FORCE_AFTER_DAYS = 3;
const MANIFEST_CACHE_KEY = 'app_update_manifest';
const FETCH_TIMEOUT_MS = 12_000;

export interface UpdateFile {
  url: string;
  sha256: string;
  size: number;
  filename?: string;
}

export interface UpdateChannel {
  version: string;
  published_at: string;
  notes: string;
  force_after_days: number;
  files: Partial<Record<string, UpdateFile>>;
}

export interface UpdateManifest {
  schema: number;
  desktop?: UpdateChannel;
  mobile?: UpdateChannel;
}

export interface MobileUpdateStatus {
  platform: 'mobile';
  platformKey: string;
  installedVersion: string;
  latestVersion: string | null;
  notes: string;
  publishedAt: string | null;
  forceAfterDays: number;
  forced: boolean;
  forcedAt: string | null;
  available: boolean;
  artifactUrl: string | null;
  source: 'github' | 'lan' | 'cache' | null;
  lastCheckedAt: string | null;
}

function cleanVersion(value: unknown): string {
  return String(value ?? '').trim().replace(/^v/i, '');
}

function compareVersions(a: string, b: string): number {
  const pa = cleanVersion(a).split('.').map((p) => Number.parseInt(p, 10) || 0);
  const pb = cleanVersion(b).split('.').map((p) => Number.parseInt(p, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function isNewerVersion(installed: string, latest: string): boolean {
  const a = cleanVersion(installed);
  const b = cleanVersion(latest);
  if (!a || !b || a === b) return false;
  return compareVersions(b, a) > 0;
}

function parseFile(value: unknown): UpdateFile | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const url = typeof o.url === 'string' ? o.url.trim() : '';
  const sha256 = typeof o.sha256 === 'string' ? o.sha256.trim().toLowerCase() : '';
  if (!/^https?:\/\//i.test(url) || !/^[a-f0-9]{64}$/.test(sha256)) return null;
  const size = typeof o.size === 'number' && Number.isFinite(o.size) && o.size >= 0 ? Math.floor(o.size) : 0;
  const filename = typeof o.filename === 'string' && o.filename.trim() ? o.filename.trim() : undefined;
  return { url, sha256, size, ...(filename ? { filename } : {}) };
}

function parseChannel(value: unknown): UpdateChannel | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const version = cleanVersion(o.version);
  if (!version) return null;
  const rawDays = typeof o.force_after_days === 'number' ? o.force_after_days : Number(o.force_after_days);
  const forceAfterDays = Number.isFinite(rawDays) && rawDays >= 0 ? rawDays : DEFAULT_FORCE_AFTER_DAYS;
  const files: Partial<Record<string, UpdateFile>> = {};
  if (o.files && typeof o.files === 'object') {
    const f = o.files as Record<string, unknown>;
    for (const key of Object.keys(f)) {
      const parsed = parseFile(f[key]);
      if (parsed) files[key] = parsed;
    }
  }
  return {
    version,
    published_at: typeof o.published_at === 'string' ? o.published_at.trim() : '',
    notes: typeof o.notes === 'string' ? o.notes : '',
    force_after_days: forceAfterDays,
    files,
  };
}

export function parseUpdateManifest(value: unknown): UpdateManifest | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  if (o.schema !== undefined && o.schema !== 1) return null;
  const mobile = parseChannel(o.mobile);
  const desktop = parseChannel(o.desktop);
  if (!mobile && !desktop) return null;
  return { schema: 1, ...(desktop ? { desktop } : {}), ...(mobile ? { mobile } : {}) };
}

function installedVersion(): string {
  return cleanVersion(Constants.expoConfig?.version ?? '0.1.0') || '0.0.0';
}

function platformKey(): string {
  return Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : Platform.OS;
}

export function buildStatus(manifest: UpdateManifest | null, source: MobileUpdateStatus['source'], lastCheckedAt: string | null): MobileUpdateStatus {
  const channel = manifest?.mobile ?? null;
  const installed = installedVersion();
  const key = platformKey();
  const latest = channel ? cleanVersion(channel.version) : null;
  const available = !!channel && isNewerVersion(installed, channel.version);
  const file = channel ? (channel.files[key] ?? (key === 'ios' ? channel.files.android ?? null : null)) : null;
  const start = channel ? Date.parse(channel.published_at) : NaN;
  const days = channel ? channel.force_after_days : DEFAULT_FORCE_AFTER_DAYS;
  const deadline = Number.isFinite(start) ? start + days * 86_400_000 : Infinity;
  const forced = available && Number.isFinite(deadline) && Date.now() >= deadline;
  return {
    platform: 'mobile',
    platformKey: key,
    installedVersion: installed,
    latestVersion: latest,
    notes: channel?.notes ?? '',
    publishedAt: channel?.published_at || null,
    forceAfterDays: days,
    forced,
    forcedAt: Number.isFinite(deadline) ? new Date(deadline).toISOString() : null,
    available,
    artifactUrl: file?.url ?? null,
    source,
    lastCheckedAt,
  };
}

function manifestUrl(): string {
  return (process.env.EXPO_PUBLIC_UPDATE_MANIFEST_URL || DEFAULT_UPDATE_MANIFEST_URL).trim();
}

async function fetchWithTimeout(url: string, timeoutMs: number, init: RequestInit = {}): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readCached(): Promise<UpdateManifest | null> {
  try {
    const raw = await getState(MANIFEST_CACHE_KEY);
    if (!raw) return null;
    return parseUpdateManifest(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function saveCached(manifest: UpdateManifest): Promise<void> {
  try {
    await setState(MANIFEST_CACHE_KEY, JSON.stringify(manifest));
  } catch { /* cache is best effort */ }
}

/** Status from the last saved manifest. Works with no internet. */
export async function readSavedStatus(): Promise<MobileUpdateStatus> {
  const cached = await readCached();
  return buildStatus(cached, cached ? 'cache' : null, null);
}

/**
 * Read the manifest from GitHub. If there is no internet, read it from the desktop app
 * on the pharmacy Wi-Fi. If that fails too, use the last saved manifest.
 */
export async function checkForUpdate(): Promise<MobileUpdateStatus> {
  let manifest: UpdateManifest | null = null;
  let source: MobileUpdateStatus['source'] = null;

  try {
    const res = await fetchWithTimeout(manifestUrl(), FETCH_TIMEOUT_MS, {
      headers: { 'cache-control': 'no-cache' },
    });
    if (res.ok) {
      const parsed = parseUpdateManifest(await res.json().catch(() => null));
      if (parsed) { manifest = parsed; source = 'github'; }
    }
  } catch { /* offline: try the Wi-Fi and the saved copy */ }

  if (!manifest) {
    try {
      const base = await getLanBaseUrl();
      if (base) {
        const res = await fetchWithTimeout(`${base}/update/manifest`, 4000, {
          headers: { 'cache-control': 'no-cache' },
        });
        if (res.ok) {
          const parsed = parseUpdateManifest(await res.json().catch(() => null));
          if (parsed) { manifest = parsed; source = 'lan'; }
        }
      }
    } catch { /* no desktop on Wi-Fi */ }
  }

  const checkedAt = new Date().toISOString();
  if (manifest) {
    await saveCached(manifest);
    return buildStatus(manifest, source, checkedAt);
  }
  const cached = await readCached();
  return buildStatus(cached, cached ? 'cache' : null, checkedAt);
}

/**
 * Start the phone update. On Android this opens the update file link in the browser
 * (the desktop on the pharmacy Wi-Fi is used when it has the file). Then the user
 * opens the downloaded file to install the new version.
 */
export async function installUpdate(status: MobileUpdateStatus): Promise<string> {
  if (!status.available || !status.artifactUrl || !status.latestVersion) {
    throw new Error('There is no update file for this phone yet.');
  }
  if (Platform.OS === 'ios') {
    await Linking.openURL(status.artifactUrl);
    return 'The download page is open. Open the file to install the new version.';
  }
  let url = status.artifactUrl;
  try {
    const base = await getLanBaseUrl();
    if (base) {
      const lanUrl = `${base}/update/file/android/${encodeURIComponent(status.latestVersion)}`;
      const head = await fetchWithTimeout(lanUrl, 3000, { method: 'HEAD' });
      if (head.ok) url = lanUrl;
    }
  } catch { /* use the GitHub link */ }
  await Linking.openURL(url);
  return 'The download starts in your browser. Open the file to install the new version.';
}
