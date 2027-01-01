/**
 * App updates for the desktop app. Works online and offline, without any app store.
 *
 *  - The developer puts `releases/manifest.json` and the update files on GitHub.
 *  - Every device reads the manifest: first from GitHub, then from a desktop on the same
 *    Wi-Fi, then from the last saved copy in the local database.
 *  - When the manifest has a newer version, the app shows the update box.
 *  - After the update has been live for `force_after_days` days (3 by default), the box
 *    cannot be closed until the device updates. The time comes from `published_at` in the
 *    saved manifest, so this works with no internet too.
 *  - The update file is downloaded once (from GitHub or from a desktop on the Wi-Fi),
 *    checked with SHA-256, and shared with other devices over the pharmacy Wi-Fi.
 */
import { app, shell } from 'electron';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DEFAULT_FORCE_AFTER_DAYS,
  DEFAULT_UPDATE_MANIFEST_URL,
  cleanVersion,
  forceDeadlineMs,
  isNewerVersion,
  isUpdateForced,
  parseUpdateManifest,
  updateFileName,
  type UpdateChannel,
  type UpdateFile,
  type UpdateManifest,
  type UpdateStatus,
} from '@vitarx/core';
import { getSyncState, setSyncState, type Db } from './db';

const MANIFEST_CACHE_KEY = 'app_update_manifest';
const CHECK_FIRST_DELAY_MS = 4000;
const CHECK_EVERY_MS = 30 * 60_000;
const FORCE_TICK_MS = 60_000;
const FETCH_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

interface UpdateManagerOptions {
  getDb: () => Db;
  dataDir: string;
  appVersion: string;
  /** http://address:port of every desktop found on the pharmacy Wi-Fi. */
  lanPeers: () => string[];
  emit: (name: string, payload: unknown) => void;
}

export class UpdateManager {
  private manifest: UpdateManifest | null = null;
  private source: UpdateStatus['source'] = null;
  private lastCheckedAt: string | null = null;
  private downloadState: UpdateStatus['downloadState'] = 'idle';
  private downloadProgress = 0;
  private downloadError: string | null = null;
  private downloading = false;
  private lastProgressEmit = 0;
  private message: string | null = null;
  private timers: NodeJS.Timeout[] = [];
  private lastForced: boolean | null = null;
  private lastLatest: string | null = null;

  constructor(private opts: UpdateManagerOptions) {
    this.manifest = this.loadCached();
  }

  private get platformKey(): string {
    return process.platform;
  }

  private get installedVersion(): string {
    return cleanVersion(this.opts.appVersion) || '0.0.0';
  }

  private get canAutoInstall(): boolean {
    return app.isPackaged || process.env.VRX_UPDATE_ALLOW_DEV === '1';
  }

  private get manifestUrl(): string {
    return (process.env.VRX_UPDATE_MANIFEST_URL || DEFAULT_UPDATE_MANIFEST_URL).trim();
  }

  private loadCached(): UpdateManifest | null {
    try {
      const raw = getSyncState(this.opts.getDb(), MANIFEST_CACHE_KEY);
      if (!raw) return null;
      const parsed = parseUpdateManifest(JSON.parse(raw));
      if (parsed) this.source = this.source ?? 'cache';
      return parsed;
    } catch {
      return null;
    }
  }

  private saveCached(manifest: UpdateManifest): void {
    try {
      setSyncState(this.opts.getDb(), MANIFEST_CACHE_KEY, JSON.stringify(manifest));
    } catch { /* cache is best effort */ }
  }

  private channel(): UpdateChannel | null {
    return this.manifest?.desktop ?? null;
  }

  private currentFile(): UpdateFile | null {
    const channel = this.channel();
    if (!channel) return null;
    return channel.files[this.platformKey as keyof typeof channel.files] ?? null;
  }

  /** Folder where downloaded update files are kept. */
  private filePath(channel: UpdateChannel, file: UpdateFile): string {
    return join(this.opts.dataDir, 'updates', this.platformKey, cleanVersion(channel.version), updateFileName(file));
  }

  status(): UpdateStatus {
    const channel = this.channel();
    const latest = channel ? cleanVersion(channel.version) : null;
    const available = !!channel && isNewerVersion(this.installedVersion, channel.version);
    const forced = available && !!channel && isUpdateForced(this.installedVersion, channel, Date.now());
    const file = this.currentFile();
    const downloadPath = available && channel && file ? this.filePath(channel, file) : null;
    const downloaded = !!downloadPath && existsSync(downloadPath);
    const deadline = channel ? forceDeadlineMs(channel) : Infinity;
    let state = this.downloadState;
    let progress = this.downloadProgress;
    if (downloaded && !this.downloading) { state = 'ready'; progress = 1; }
    else if (!available || !this.downloading) {
      if (state === 'ready') state = 'idle';
      if (!available) { state = 'idle'; progress = 0; }
    }
    return {
      platform: 'desktop',
      platformKey: this.platformKey,
      installedVersion: this.installedVersion,
      latestVersion: latest,
      notes: channel?.notes ?? '',
      publishedAt: channel?.published_at || null,
      forceAfterDays: channel?.force_after_days ?? DEFAULT_FORCE_AFTER_DAYS,
      forced,
      forcedAt: Number.isFinite(deadline) ? new Date(deadline).toISOString() : null,
      available,
      artifactUrl: file?.url ?? null,
      source: this.source,
      lastCheckedAt: this.lastCheckedAt,
      downloadedPath: downloaded ? downloadPath : null,
      downloaded,
      downloadState: state,
      downloadProgress: progress,
      downloadError: this.downloadError,
      canAutoInstall: this.canAutoInstall,
      message: this.message,
    };
  }

  start(): void {
    this.stop();
    const first = setTimeout(() => void this.check(), CHECK_FIRST_DELAY_MS);
    const checkTimer = setInterval(() => void this.check(), CHECK_EVERY_MS);
    // The update becomes forced at a set time. Tell the screen when that happens.
    const tickTimer = setInterval(() => this.checkForcedFlip(), FORCE_TICK_MS);
    this.timers = [first, checkTimer, tickTimer];
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  private emitChanged(): void {
    this.opts.emit('update:changed', this.status());
  }

  private checkForcedFlip(): void {
    const st = this.status();
    if (st.forced !== this.lastForced || st.latestVersion !== this.lastLatest) {
      this.lastForced = st.forced;
      this.lastLatest = st.latestVersion;
      this.emitChanged();
    }
  }

  /** Read the manifest from GitHub, then from a desktop on the Wi-Fi, then from the saved copy. */
  async check(): Promise<UpdateStatus> {
    let manifest: UpdateManifest | null = null;
    let source: UpdateStatus['source'] = null;

    try {
      const res = await this.fetchWithTimeout(this.manifestUrl, FETCH_TIMEOUT_MS, { cache: 'no-store' });
      if (res.ok) {
        const parsed = parseUpdateManifest(await res.json().catch(() => null));
        if (parsed) { manifest = parsed; source = 'github'; }
      }
    } catch { /* no internet: try the Wi-Fi and the saved copy */ }

    if (!manifest) {
      for (const base of this.opts.lanPeers()) {
        try {
          const res = await this.fetchWithTimeout(`${base}/update/manifest`, 4000, { cache: 'no-store' });
          if (!res.ok) continue;
          const parsed = parseUpdateManifest(await res.json().catch(() => null));
          if (parsed) { manifest = parsed; source = 'lan'; break; }
        } catch { /* try the next desktop */ }
      }
    }

    if (manifest) {
      this.manifest = manifest;
      this.source = source;
      this.saveCached(manifest);
    } else {
      const cached = this.loadCached();
      if (cached) this.manifest = cached;
      if (this.source !== 'github' && this.source !== 'lan') this.source = cached ? 'cache' : null;
    }

    this.lastCheckedAt = new Date().toISOString();
    const st = this.status();
    this.lastForced = st.forced;
    this.lastLatest = st.latestVersion;
    this.emitChanged();
    return st;
  }

  /** Download the update file for this computer. Tries GitHub first, then the Wi-Fi desktops. */
  async download(): Promise<UpdateStatus> {
    const channel = this.channel();
    const file = this.currentFile();
    const st = this.status();
    if (!channel || !st.available) throw new Error('This app is already up to date.');
    if (!file) throw new Error('This update has no file for this device yet.');
    if (this.downloading) return st;

    const dest = this.filePath(channel, file);
    if (existsSync(dest)) {
      this.downloadState = 'ready';
      this.downloadProgress = 1;
      this.downloadError = null;
      this.emitChanged();
      return this.status();
    }

    this.downloading = true;
    this.downloadState = 'downloading';
    this.downloadProgress = 0;
    this.downloadError = null;
    this.message = null;
    this.emitChanged();

    const version = cleanVersion(channel.version);
    const urls = [
      file.url,
      ...this.opts.lanPeers().map((base) => `${base}/update/file/${this.platformKey}/${encodeURIComponent(version)}`),
    ];
    let lastError: unknown = null;
    try {
      for (const url of urls) {
        try {
          await this.fetchToFile(url, file, dest);
          lastError = null;
          break;
        } catch (e) {
          lastError = e;
          this.downloadProgress = 0;
        }
      }
      if (lastError) {
        this.downloadState = 'error';
        this.downloadError = lastError instanceof Error ? lastError.message : 'Download failed.';
      } else {
        this.downloadState = 'ready';
        this.downloadProgress = 1;
        this.downloadError = null;
      }
    } finally {
      this.downloading = false;
      this.emitChanged();
    }
    if (this.downloadState === 'error') throw new Error(this.downloadError || 'Download failed.');
    return this.status();
  }

  /** Download the update file when needed, then start the installer. */
  async install(): Promise<{ ok: boolean; message: string }> {
    const st = this.status();
    if (!st.available) return { ok: false, message: 'This app is already up to date.' };
    let path = st.downloadedPath;
    if (!path) {
      const next = await this.download();
      path = next.downloadedPath;
    }
    if (!path) throw new Error('The update file is not ready yet. Try again in a moment.');

    if (!this.canAutoInstall) {
      shell.showItemInFolder(path);
      this.message = 'The update file is saved. Install it by hand to finish the update.';
      this.emitChanged();
      return { ok: true, message: this.message };
    }

    if (process.platform === 'win32') {
      spawn(path, ['--updated'], { detached: true, stdio: 'ignore' }).unref();
      setTimeout(() => app.quit(), 600);
      return { ok: true, message: 'The update is starting. The app closes now and opens again after the update.' };
    }
    if (process.platform === 'linux') {
      spawn(path, [], { detached: true, stdio: 'ignore' }).unref();
      setTimeout(() => app.quit(), 600);
      return { ok: true, message: 'The update is starting. The app closes now and opens again after the update.' };
    }
    // macOS: open the disk image. The user drags the app to Applications.
    const error = await shell.openPath(path);
    if (error) return { ok: false, message: `Could not open the update file: ${error}` };
    return { ok: true, message: 'The update disk image is open. Drag VitaRx to Applications, then open the app again.' };
  }

  // -------------------------------------------------------------------------
  // Files shared with other devices on the pharmacy Wi-Fi
  // -------------------------------------------------------------------------

  /** The saved manifest, served to phones and other desktops on the Wi-Fi. */
  cachedManifest(): UpdateManifest | null {
    return this.manifest;
  }

  /** An update file kept on this computer, for another device with no internet. */
  serveFile(platformKey: string, version: string): { path: string; filename: string; size: number } | null {
    if (!/^[a-z0-9]+$/i.test(platformKey)) return null;
    const wanted = cleanVersion(version);
    const channels: UpdateChannel[] = [this.manifest?.desktop, this.manifest?.mobile].filter((c): c is UpdateChannel => !!c);
    for (const channel of channels) {
      if (cleanVersion(channel.version) !== wanted) continue;
      const file = channel.files[platformKey as keyof typeof channel.files];
      if (!file) continue;
      const path = join(this.opts.dataDir, 'updates', platformKey, wanted, updateFileName(file));
      if (!existsSync(path)) continue;
      try {
        return { path, filename: updateFileName(file), size: statSync(path).size };
      } catch {
        return null;
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private async fetchWithTimeout(url: string, timeoutMs: number, init: RequestInit = {}): Promise<Response> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: ctrl.signal, redirect: 'follow' });
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchToFile(url: string, file: UpdateFile, dest: string): Promise<void> {
    const res = await this.fetchWithTimeout(url, DOWNLOAD_TIMEOUT_MS);
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`);
    const total = Number(res.headers.get('content-length') ?? 0) || file.size;
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    const hash = createHash('sha256');
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const buf = Buffer.from(value);
      chunks.push(buf);
      hash.update(buf);
      received += buf.length;
      this.downloadProgress = total > 0 ? Math.min(0.99, received / total) : 0;
      const now = Date.now();
      if (now - this.lastProgressEmit > 300) {
        this.lastProgressEmit = now;
        this.emitChanged();
      }
    }
    if (received === 0) throw new Error('The update file is empty.');
    if (file.size > 0 && received !== file.size) throw new Error('The update file is not complete. Try again.');
    const sha = hash.digest('hex').toLowerCase();
    if (sha !== file.sha256.toLowerCase()) throw new Error('The update file is damaged. Try again.');
    mkdirSync(dirname(dest), { recursive: true });
    const tmp = `${dest}.part`;
    try {
      writeFileSync(tmp, Buffer.concat(chunks));
      renameSync(tmp, dest);
    } catch (e) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw e;
    }
  }
}

/** True when the manifest file on disk is a usable manifest. Used by the publish script. */
export function readManifestFile(path: string): UpdateManifest | null {
  try {
    return parseUpdateManifest(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return null;
  }
}
