/**
 * App update rules shared by the desktop app, the mobile app and the publish script.
 *
 * The developer publishes a small manifest file (releases/manifest.json) and the app
 * files on GitHub. Every device reads the manifest, compares its own version with the
 * new version, and shows an update box. After the update has been live for
 * `force_after_days` days (3 days by default), the box cannot be closed until the
 * device updates. The rule is based on the `published_at` time in the manifest, so it
 * also works offline with the last saved manifest.
 */

export const DEFAULT_UPDATE_MANIFEST_URL =
  'https://raw.githubusercontent.com/Ramson1/vitarx/main/releases/manifest.json';
export const DEFAULT_FORCE_AFTER_DAYS = 3;
export const UPDATE_MANIFEST_SCHEMA = 1;

export type UpdateChannelKey = 'desktop' | 'mobile';
export type UpdateFileKey = 'win32' | 'darwin' | 'linux' | 'android';

export interface UpdateFile {
  /** Direct download link. GitHub release asset link, or any direct file link. */
  url: string;
  /** SHA-256 of the file, lower-case hex. */
  sha256: string;
  /** File size in bytes. 0 when unknown. */
  size: number;
  /** File name. Shown on the device and offered over the pharmacy Wi-Fi. */
  filename?: string;
}

export interface UpdateChannel {
  version: string;
  /** ISO time when this version went live. Empty when no release is out. */
  published_at: string;
  notes: string;
  /** Days the update stays optional. After this many days the update box is forced. */
  force_after_days: number;
  files: Partial<Record<UpdateFileKey, UpdateFile>>;
}

export interface UpdateManifest {
  schema: number;
  desktop?: UpdateChannel;
  mobile?: UpdateChannel;
}

/** What the desktop app shows in the update box. Also used by the mobile app. */
export interface UpdateStatus {
  platform: UpdateChannelKey;
  /** Key used for the file of this device: win32, darwin, linux or android. */
  platformKey: string;
  installedVersion: string;
  latestVersion: string | null;
  notes: string;
  publishedAt: string | null;
  forceAfterDays: number;
  /** True when the update box cannot be closed. */
  forced: boolean;
  /** ISO time when the update becomes forced. Null when there is no date yet. */
  forcedAt: string | null;
  available: boolean;
  artifactUrl: string | null;
  source: 'github' | 'lan' | 'cache' | null;
  lastCheckedAt: string | null;
  downloadedPath: string | null;
  downloaded: boolean;
  downloadState: 'idle' | 'downloading' | 'ready' | 'error';
  downloadProgress: number;
  downloadError: string | null;
  /** True when this device can start the update file by itself. */
  canAutoInstall: boolean;
  message: string | null;
}

/** Remove a leading "v" and spaces. "v1.2.3" => "1.2.3". */
export function cleanVersion(value: unknown): string {
  return String(value ?? '').trim().replace(/^v/i, '');
}

/** Compare two versions. Returns -1, 0 or 1. "1.2.10" is newer than "1.2.9". */
export function compareVersions(a: string, b: string): number {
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

/** True when `latest` is newer than `installed`. */
export function isNewerVersion(installed: string, latest: string): boolean {
  const a = cleanVersion(installed);
  const b = cleanVersion(latest);
  if (!a || !b) return false;
  if (a === b) return false;
  return compareVersions(b, a) > 0;
}

const FILE_KEYS: UpdateFileKey[] = ['win32', 'darwin', 'linux', 'android'];

function parseFile(value: unknown): UpdateFile | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const url = typeof o.url === 'string' ? o.url.trim().slice(0, 2000) : '';
  const sha256 = typeof o.sha256 === 'string' ? o.sha256.trim().toLowerCase().slice(0, 64) : '';
  if (!/^https?:\/\//i.test(url) || !/^[a-f0-9]{64}$/.test(sha256)) return null;
  const size = typeof o.size === 'number' && Number.isFinite(o.size) && o.size >= 0 ? Math.floor(o.size) : 0;
  const filename = typeof o.filename === 'string' && o.filename.trim() ? o.filename.trim().replace(/[\\/]/g, '_').slice(0, 200) : undefined;
  return { url, sha256, size, ...(filename ? { filename } : {}) };
}

function parseChannel(value: unknown): UpdateChannel | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const version = cleanVersion(o.version).slice(0, 40);
  if (!version) return null;
  const rawDays = typeof o.force_after_days === 'number' ? o.force_after_days : Number(o.force_after_days);
  const forceAfterDays = Number.isFinite(rawDays) && rawDays >= 0 ? rawDays : DEFAULT_FORCE_AFTER_DAYS;
  const files: Partial<Record<UpdateFileKey, UpdateFile>> = {};
  if (o.files && typeof o.files === 'object') {
    const f = o.files as Record<string, unknown>;
    for (const key of FILE_KEYS) {
      const parsed = parseFile(f[key]);
      if (parsed) files[key] = parsed;
    }
  }
  return {
    version,
    published_at: typeof o.published_at === 'string' ? o.published_at.trim().slice(0, 40) : '',
    notes: typeof o.notes === 'string' ? o.notes.slice(0, 8000) : '',
    force_after_days: forceAfterDays,
    files,
  };
}

/** Check and clean a manifest object. Returns null when the manifest is not usable. */
export function parseUpdateManifest(value: unknown): UpdateManifest | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  if (o.schema !== undefined && o.schema !== UPDATE_MANIFEST_SCHEMA) return null;
  const desktop = parseChannel(o.desktop);
  const mobile = parseChannel(o.mobile);
  if (!desktop && !mobile) return null;
  return {
    schema: UPDATE_MANIFEST_SCHEMA,
    ...(desktop ? { desktop } : {}),
    ...(mobile ? { mobile } : {}),
  };
}

/** Read a manifest from JSON text. Returns null when the text is not a manifest. */
export function parseUpdateManifestJson(text: string): UpdateManifest | null {
  try {
    return parseUpdateManifest(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Time (ms) when the update becomes forced. Infinity when there is no valid date. */
export function forceDeadlineMs(channel: Pick<UpdateChannel, 'published_at' | 'force_after_days'>): number {
  const start = Date.parse(channel.published_at);
  if (!Number.isFinite(start)) return Infinity;
  const days = Number.isFinite(channel.force_after_days) && channel.force_after_days >= 0
    ? channel.force_after_days
    : DEFAULT_FORCE_AFTER_DAYS;
  return start + days * 86_400_000;
}

/** True when the device has an older version and the update has been live long enough to be forced. */
export function isUpdateForced(
  installedVersion: string,
  channel: Pick<UpdateChannel, 'version' | 'published_at' | 'force_after_days'>,
  nowMs: number = Date.now(),
): boolean {
  if (!isNewerVersion(installedVersion, channel.version)) return false;
  return nowMs >= forceDeadlineMs(channel);
}

/** File name for an update file: explicit filename, or the last part of the URL. */
export function updateFileName(file: UpdateFile): string {
  if (file.filename) return file.filename;
  try {
    const last = new URL(file.url).pathname.split('/').filter(Boolean).pop() ?? '';
    const name = decodeURIComponent(last).replace(/[\\/]/g, '_');
    return name || 'update.bin';
  } catch {
    return 'update.bin';
  }
}
