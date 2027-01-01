import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Rocket, X } from 'lucide-react';
import type { UpdateStatus } from '@vitarx/core';
import { api } from '../lib/api';
import { Button, useToast } from './ui';

const SOURCE_LABEL: Record<string, string> = {
  github: 'Online (GitHub)',
  lan: 'Pharmacy Wi-Fi',
  cache: 'Saved copy',
};

/**
 * App update box. Shows on every screen: before sign in, on the lock screen and inside the app.
 * The user can close it until the update has been live for 3 days. After that it stays open
 * until the device updates.
 */
export default function UpdateModal() {
  const toast = useToast();
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [laterVersion, setLaterVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState<'download' | 'install' | null>(null);
  const latestRef = useRef<string | null>(null);
  latestRef.current = status?.latestVersion ?? null;

  const refresh = useCallback(async () => {
    try { setStatus(await api.rpc('update.status')); } catch { /* keep the old status */ }
  }, []);

  useEffect(() => {
    void refresh();
    void api.rpc('update.check').then(setStatus).catch(() => { /* offline and no saved copy */ });
    const off = api.onEvent((name, payload) => {
      if (name === 'update:changed') setStatus(payload as UpdateStatus);
    });
    const timer = setInterval(() => void refresh(), 60_000);
    return () => { off(); clearInterval(timer); };
  }, [refresh]);

  const forced = Boolean(status?.forced);
  const show = Boolean(status?.available) && (forced || laterVersion !== status?.latestVersion);

  const closeLater = useCallback(() => {
    if (forced) return;
    setLaterVersion(latestRef.current);
  }, [forced]);

  useEffect(() => {
    if (!show) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !forced) closeLater();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [show, forced, closeLater]);

  if (!show || !status) return null;

  const download = async () => {
    setBusy('download');
    try {
      setStatus(await api.rpc('update.download'));
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Download failed.', 'error');
      await refresh();
    } finally {
      setBusy(null);
    }
  };

  const install = async () => {
    setBusy('install');
    try {
      const res = await api.rpc('update.install');
      if (res.message) toast(res.message, res.ok ? 'ok' : 'error');
      await refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not start the update.', 'error');
      await refresh();
    } finally {
      setBusy(null);
    }
  };

  const downloading = status.downloadState === 'downloading' || busy === 'download';
  const percent = Math.round(Math.min(1, Math.max(0, status.downloadProgress)) * 100);
  const days = status.forceAfterDays;
  const lines = status.notes.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 200 }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) closeLater(); }}
    >
      <div className="sheet" role="dialog" aria-modal="true" aria-label="App update">
        <div className="sheet-head">
          <div>
            <div className="sheet-title">New version ready: {status.latestVersion}</div>
            <div className="sheet-sub">
              Installed: {status.installedVersion}
              {status.source ? ` · Source: ${SOURCE_LABEL[status.source] ?? status.source}` : ''}
            </div>
          </div>
          {!forced && (
            <button className="btn btn-ghost btn-icon btn-sm no-drag" onClick={closeLater} aria-label="Close update box" title="Close">
              <X size={17} />
            </button>
          )}
        </div>

        {forced && (
          <div className="banner warn" style={{ marginBottom: 12 }}>
            <Rocket size={16} />
            <div>
              This update must be installed now. It has been live for {days} day{days === 1 ? '' : 's'}.
              Close this box only after the device updates.
            </div>
          </div>
        )}
        {!forced && status.forcedAt && (
          <div className="muted small" style={{ marginBottom: 10 }}>
            You can close this box for now. After {new Date(status.forcedAt).toLocaleString()}, the update is required.
          </div>
        )}

        {lines.length > 0 && (
          <div
            className="card"
            style={{ maxHeight: 220, overflowY: 'auto', whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.5, marginBottom: 12 }}
          >
            {lines.join('\n')}
          </div>
        )}

        {!status.artifactUrl && (
          <div className="muted small" style={{ marginBottom: 12 }}>
            The update file for this device is not on GitHub yet. You can close this box and try again later.
          </div>
        )}

        {downloading && (
          <div style={{ marginBottom: 12 }}>
            <div className="muted small" style={{ marginBottom: 6 }}>
              Downloading the update file… {percent > 0 ? `${percent}%` : ''}
            </div>
            <div style={{ height: 8, borderRadius: 99, background: 'rgba(0,0,0,0.08)', overflow: 'hidden' }}>
              <div style={{ width: `${percent}%`, height: '100%', background: '#0F9D76', transition: 'width 200ms linear' }} />
            </div>
          </div>
        )}

        {status.downloaded && !downloading && (
          <div className="pill ok" style={{ marginBottom: 12 }}>
            <Download size={12} /> Update file saved on this computer
          </div>
        )}
        {status.downloadError && !downloading && (
          <div className="error small" style={{ color: 'var(--danger-ink, #065f46)', marginBottom: 12 }}>
            {status.downloadError} You can try again. A desktop on the pharmacy Wi-Fi may share the file.
          </div>
        )}

        <div className="sheet-foot">
          {!forced && <Button variant="ghost" onClick={closeLater}>Later</Button>}
          {!status.downloaded && status.artifactUrl && (
            <Button variant="edit" loading={downloading} disabled={busy !== null} onClick={() => void download()}>
              <Download size={15} /> Download
            </Button>
          )}
          {status.artifactUrl && (
            <Button variant="edit" loading={busy === 'install'} disabled={busy !== null || downloading} onClick={() => void install()}>
              <Rocket size={15} /> Update now
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
