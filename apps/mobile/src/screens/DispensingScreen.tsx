import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme, type AppTheme } from '../theme';
import { loadTickets, setTicketStatus, type DispensingTicket, type TicketStatus } from '../lib/data';

const NEXT: Record<TicketStatus, { label: string; next: TicketStatus } | null> = {
  pending: { label: 'Verify', next: 'preparing' },
  preparing: { label: 'Mark ready to collect', next: 'ready' },
  ready: { label: 'Collected', next: 'served' },
  served: null,
  cancelled: null,
};

function toneOf(status: TicketStatus, t: AppTheme): string {
  switch (status) {
    case 'pending': return '#0f766e';
    case 'preparing': return '#0d9488';
    case 'ready': return t.mint;
    case 'served': return t.ink3;
    default: return t.danger;
  }
}

export default function DispensingScreen() {
  const { theme: t } = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);
  const [tickets, setTickets] = useState<DispensingTicket[]>([]);
  const [source, setSource] = useState<'cloud' | 'demo'>('demo');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await loadTickets();
      setTickets(res.tickets);
      setSource(res.source);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 15000);
    return () => clearInterval(timer);
  }, [load]);

  const advance = async (ticket: DispensingTicket) => {
    const step = NEXT[ticket.status];
    if (!step) return;
    setTickets((list) => list.map((x) => (x.id === ticket.id ? { ...x, status: step.next } : x)));
    await setTicketStatus(ticket.id, step.next);
  };

  if (loading) {
    return <View style={styles.center}><ActivityIndicator color={t.accent} /><Text style={styles.muted}>Loading dispensing tickets…</Text></View>;
  }

  const active = tickets.filter((x) => x.status !== 'served');

  return (
    <ScrollView
      contentContainerStyle={styles.wrap}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={t.accent} />}
    >
      <Text style={styles.source}>{source === 'cloud' ? 'Synced · saved on this phone' : 'Offline sample tickets · stored on this device'} · {active.length} active</Text>
      {active.length === 0 && <View style={styles.empty}><Text style={styles.emptyTitle}>All clear</Text><Text style={styles.muted}>New dispensing tickets from paid prescription sales show up here automatically.</Text></View>}
      {active.map((ticket) => {
        const mins = Math.max(0, Math.floor((Date.now() - new Date(ticket.created_at).getTime()) / 60000));
        const tone = toneOf(ticket.status, t);
        return (
          <View key={ticket.id} style={[styles.card, ticket.status === 'ready' && styles.cardReady]}>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.table}>{ticket.table_name ?? 'Walk-in sale (no prescription)'}</Text>
                <Text style={styles.meta}>{ticket.section} · {mins} min ago</Text>
              </View>
              <View style={[styles.badge, { backgroundColor: `${tone}26` }]}>
                <Text style={[styles.badgeText, { color: tone }]}>{ticket.status === 'preparing' ? 'VERIFYING' : ticket.status === 'ready' ? 'READY' : ticket.status === 'served' ? 'COLLECTED' : ticket.status.toUpperCase()}</Text>
              </View>
            </View>
            {ticket.items.map((it, i) => (
              <Text key={i} style={styles.item}><Text style={styles.qty}>{it.qty}×</Text> {it.name}{it.size ? ` (${it.size})` : ''}</Text>
            ))}
            {NEXT[ticket.status] && (
              <Pressable style={[styles.action, ticket.status === 'ready' && { backgroundColor: t.mint }]} onPress={() => void advance(ticket)}>
                <Text style={[styles.actionText, ticket.status === 'ready' && { color: '#fff' }]}>{NEXT[ticket.status]!.label}</Text>
              </Pressable>
            )}
          </View>
        );
      })}
    </ScrollView>
  );
}

function makeStyles(theme: AppTheme) {
  return StyleSheet.create({
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
    muted: { color: theme.ink3, fontSize: 12.5, textAlign: 'center' },
    wrap: { paddingHorizontal: 14, paddingBottom: 24, gap: 10 },
    source: { fontSize: 11.5, color: theme.ink3, marginBottom: 2 },
    empty: { alignItems: 'center', paddingVertical: 40, gap: 4 },
    emptyTitle: { fontWeight: '800', color: theme.ink2, fontSize: 15 },
    card: { backgroundColor: theme.glassStrong, borderRadius: theme.radius, padding: 16, borderWidth: 1, borderColor: theme.border, shadowColor: theme.pepper, shadowOpacity: 0.12, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 4 },
    cardReady: { borderColor: 'rgba(43,191,164,0.45)' },
    row: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 6 },
    table: { fontSize: 16, fontWeight: '800', color: theme.ink },
    meta: { fontSize: 12, color: theme.ink3, marginTop: 2 },
    badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: theme.pill },
    badgeText: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.5 },
    item: { fontSize: 14, color: theme.ink2, marginTop: 3 },
    qty: { fontWeight: '800', color: theme.ink },
    action: { marginTop: 12, backgroundColor: theme.accent, borderRadius: theme.pill, paddingVertical: 11, alignItems: 'center' },
    actionText: { color: theme.onAccent, fontWeight: '800', fontSize: 13.5 },
  });
}
