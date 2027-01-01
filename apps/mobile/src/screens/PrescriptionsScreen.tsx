import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme, type AppTheme } from '../theme';
import { loadPrescriptions, type PrescriptionInfo } from '../lib/data';

const LABEL: Record<PrescriptionInfo['status'], string> = {
  pending: 'Pending', dispensing: 'Dispensing', dispensed: 'Dispensed', cancelled: 'Cancelled',
};

function colorOf(status: PrescriptionInfo['status'], t: AppTheme): string {
  if (status === 'pending') return '#0f766e';
  if (status === 'dispensing') return t.accent;
  if (status === 'dispensed') return t.mint;
  return t.danger;
}

function when(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString([], { day: '2-digit', month: 'short' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function PrescriptionsScreen() {
  const { theme: t } = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);
  const [prescriptions, setPrescriptions] = useState<PrescriptionInfo[]>([]);
  const [source, setSource] = useState<'cloud' | 'demo'>('demo');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await loadPrescriptions();
      setPrescriptions(res.prescriptions);
      setSource(res.source);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 20000);
    return () => clearInterval(timer);
  }, [load]);

  if (loading) {
    return <View style={styles.center}><ActivityIndicator color={t.accent} /><Text style={styles.muted}>Loading prescriptions…</Text></View>;
  }

  const pending = prescriptions.filter((x) => x.status === 'pending').length;
  const dispensing = prescriptions.filter((x) => x.status === 'dispensing').length;

  return (
    <ScrollView
      contentContainerStyle={styles.wrap}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={t.accent} />}
    >
      <Text style={styles.source}>
        {source === 'cloud' ? 'Synced · saved on this phone' : 'Offline sample prescriptions · stored on this device'} · {pending} pending · {dispensing} dispensing
      </Text>
      {prescriptions.map((rx) => {
        const color = colorOf(rx.status, t);
        return (
          <View key={rx.id} style={[styles.card, { borderColor: `${color}66` }]}>
            <View style={styles.row}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.name}>{rx.patient_name}</Text>
                <Text style={styles.rx}>{rx.rx_no}{rx.priority === 'urgent' ? ' · URGENT' : ''}</Text>
              </View>
              <View style={[styles.pill, { backgroundColor: `${color}26` }]}>
                <Text style={[styles.pillText, { color }]}>{LABEL[rx.status]}</Text>
              </View>
            </View>
            <Text style={styles.detail}><Text style={styles.key}>Prescriber: </Text>{rx.doctor_name || 'Not recorded'}</Text>
            {rx.diagnosis ? <Text style={styles.detail}><Text style={styles.key}>Diagnosis: </Text>{rx.diagnosis}</Text> : null}
            <Text style={styles.detail}><Text style={styles.key}>Medicines and directions: </Text>{rx.note || '—'}</Text>
            {rx.refills > 0 ? <Text style={styles.detail}><Text style={styles.key}>Refills allowed: </Text>{rx.refills}</Text> : null}
            {rx.status === 'dispensed' && rx.dispensed_at ? (
              <Text style={styles.detail}><Text style={styles.key}>Dispensed: </Text>{when(rx.dispensed_at)}{rx.dispensed_by ? ` · ${rx.dispensed_by}` : ''}</Text>
            ) : null}
          </View>
        );
      })}
      {prescriptions.length === 0 && (
        <View style={styles.empty}><Text style={styles.emptyTitle}>No prescriptions yet</Text><Text style={styles.muted}>Prescriptions added on the desktop appear here after sync.</Text></View>
      )}
      <Text style={styles.hint}>Prescriptions update here from the desktop over the pharmacy Wi-Fi or cloud sync. A paid prescription sale moves to Dispensing until the pharmacist marks the ticket collected on the Dispensing tab.</Text>
    </ScrollView>
  );
}

function makeStyles(theme: AppTheme) {
  return StyleSheet.create({
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
    muted: { color: theme.ink3, fontSize: 12.5, textAlign: 'center' },
    wrap: { paddingHorizontal: 14, paddingBottom: 24, gap: 10 },
    source: { fontSize: 11.5, color: theme.ink3, marginBottom: 2 },
    card: { backgroundColor: theme.glassStrong, borderRadius: theme.radius, padding: 15, borderWidth: 1.5, shadowColor: theme.shadow, shadowOpacity: 0.12, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 3 },
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 6 },
    name: { fontSize: 16, fontWeight: '800', color: theme.ink },
    rx: { fontSize: 12.5, fontWeight: '700', color: theme.ink3, marginTop: 2 },
    detail: { fontSize: 13, color: theme.ink2, marginTop: 4, lineHeight: 18 },
    key: { fontWeight: '800', color: theme.ink },
    pill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: theme.pill },
    pillText: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.4 },
    empty: { alignItems: 'center', paddingVertical: 40, gap: 4 },
    emptyTitle: { fontWeight: '800', color: theme.ink2, fontSize: 15 },
    hint: { fontSize: 11.5, color: theme.ink3, textAlign: 'center', lineHeight: 16, marginTop: 6 },
  });
}
