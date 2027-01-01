import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { checkForUpdate, installUpdate, readSavedStatus, type MobileUpdateStatus } from '../lib/updates';

const GREEN = '#059669';
const CHECK_EVERY_MS = 15 * 60_000;
const TICK_MS = 30_000;

const SOURCE_LABEL: Record<string, string> = {
  github: 'Online (GitHub)',
  lan: 'Pharmacy Wi-Fi',
  cache: 'Saved copy',
};

/**
 * Update box for the phone app. It shows above every screen: sign in, locked license and the app.
 * The user can close it until the update has been live for 3 days. After that it stays open
 * until the phone updates.
 */
export default function UpdateModal() {
  const dark = useColorScheme() === 'dark';
  const t = dark
    ? { bg: 'rgba(8,27,21,0.97)', ink: '#eefaf5', ink2: '#a9c9bd', card: 'rgba(255,255,255,0.06)', border: 'rgba(255,255,255,0.14)', ghost: 'rgba(255,255,255,0.08)' }
    : { bg: 'rgba(255,255,255,0.98)', ink: '#0b2b22', ink2: '#5c7a6f', card: 'rgba(5,150,105,0.06)', border: 'rgba(5,150,105,0.16)', ghost: 'rgba(5,150,105,0.08)' };
  const [status, setStatus] = useState<MobileUpdateStatus | null>(null);
  const [laterVersion, setLaterVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const check = useCallback(async () => {
    try { setStatus(await checkForUpdate()); } catch { /* keep the old status */ }
  }, []);

  useEffect(() => {
    void readSavedStatus().then(setStatus).catch(() => {});
    void check();
    const checkTimer = setInterval(() => void check(), CHECK_EVERY_MS);
    // Recompute the 3-day rule from the saved manifest, even with no internet.
    const tickTimer = setInterval(() => {
      void readSavedStatus().then((saved) => {
        setStatus((cur) => (cur && cur.latestVersion && cur.latestVersion === saved.latestVersion
          ? { ...cur, forced: saved.forced, forcedAt: saved.forcedAt }
          : cur && !cur.latestVersion ? saved : cur));
      }).catch(() => {});
    }, TICK_MS);
    return () => { clearInterval(checkTimer); clearInterval(tickTimer); };
  }, [check]);

  const forced = Boolean(status?.forced);
  const visible = Boolean(status?.available) && (forced || laterVersion !== status?.latestVersion);

  const closeLater = () => {
    if (forced || !status) return;
    setLaterVersion(status.latestVersion);
  };

  const startUpdate = async () => {
    if (!status) return;
    setBusy(true);
    setMessage(null);
    try {
      const msg = await installUpdate(status);
      setMessage(msg);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Could not start the update.');
    } finally {
      setBusy(false);
    }
  };

  if (!status || !visible) return null;

  const days = status.forceAfterDays;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!forced) closeLater(); }}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: t.bg, borderColor: t.border }]}>
          <View style={styles.head}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: t.ink }]}>New version ready: {status.latestVersion}</Text>
              <Text style={[styles.sub, { color: t.ink2 }]}>
                Installed: {status.installedVersion}
                {status.source ? ` · Source: ${SOURCE_LABEL[status.source] ?? status.source}` : ''}
              </Text>
            </View>
            {!forced && (
              <Pressable onPress={closeLater} style={[styles.close, { backgroundColor: t.ghost }]} accessibilityLabel="Close update box">
                <Ionicons name="close" size={18} color={t.ink2} />
              </Pressable>
            )}
          </View>

          {forced ? (
            <View style={styles.warn}>
              <Ionicons name="rocket-outline" size={18} color={t.ink} />
              <Text style={[styles.warnText, { color: t.ink }]}>
                This update must be installed now. It has been live for {days} day{days === 1 ? '' : 's'}.
                Close this box only after the phone updates.
              </Text>
            </View>
          ) : status.forcedAt ? (
            <Text style={[styles.note, { color: t.ink2 }]}>
              You can close this box for now. After {new Date(status.forcedAt).toLocaleString()}, the update is required.
            </Text>
          ) : null}

          {status.notes.trim().length > 0 && (
            <ScrollView style={[styles.notes, { backgroundColor: t.card, borderColor: t.border }]}>
              <Text style={[styles.notesText, { color: t.ink }]}>{status.notes}</Text>
            </ScrollView>
          )}

          {!status.artifactUrl && (
            <Text style={[styles.note, { color: t.ink2 }]}>
              The update file is not on GitHub yet. Close this box and try again later.
            </Text>
          )}
          {message && <Text style={[styles.note, { color: GREEN }]}>{message}</Text>}

          <View style={styles.foot}>
            {!forced && (
              <Pressable onPress={closeLater} style={[styles.btn, { backgroundColor: t.ghost, borderColor: t.border }]}>
                <Text style={[styles.btnText, { color: t.ink2 }]}>Later</Text>
              </Pressable>
            )}
            {status.artifactUrl && (
              <Pressable onPress={() => void startUpdate()} disabled={busy} style={[styles.btn, styles.btnPrimary, busy && { opacity: 0.6 }]}>
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnPrimaryText}>Update now</Text>}
              </Pressable>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(30,18,10,0.55)', justifyContent: 'center', padding: 22 },
  sheet: { borderRadius: 28, padding: 20, borderWidth: 1, shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 30, shadowOffset: { width: 0, height: 14 }, elevation: 14 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: 12 },
  title: { fontSize: 19, fontWeight: '800', letterSpacing: -0.3 },
  sub: { fontSize: 12, marginTop: 3 },
  close: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  warn: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', backgroundColor: 'rgba(5,150,105,0.12)', borderRadius: 14, padding: 12, marginBottom: 12, borderWidth: 1, borderColor: 'rgba(5,150,105,0.4)' },
  warnText: { flex: 1, fontSize: 13, lineHeight: 19, fontWeight: '600' },
  note: { fontSize: 12.5, lineHeight: 18, marginBottom: 10 },
  notes: { maxHeight: 220, borderRadius: 16, borderWidth: 1, padding: 12, marginBottom: 12 },
  notesText: { fontSize: 13, lineHeight: 19 },
  foot: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4 },
  btn: { paddingHorizontal: 20, paddingVertical: 13, borderRadius: 999, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  btnText: { fontSize: 14, fontWeight: '800' },
  btnPrimary: { backgroundColor: GREEN, borderColor: GREEN, minWidth: 124 },
  btnPrimaryText: { fontSize: 14, fontWeight: '800', color: '#fff' },
});
