import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useTheme, type AppTheme } from '../theme';
import {
  loadInventory, recordStockUsage, staffAreas, stockBadge, type StockItem, type StockMovement,
} from '../lib/data';

export interface StaffInfo { id: string; name: string; role: string; }

const TYPE_LABEL: Record<string, string> = {
  out: 'Used', in: 'Stock in', adjust: 'Adjust', waste: 'Waste', sale: 'Sale', refund: 'Refund',
};

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString([], { day: '2-digit', month: 'short' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function InventoryScreen({ staff }: { staff: StaffInfo }) {
  const { theme: t } = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);

  const [items, setItems] = useState<StockItem[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [lowStock, setLowStock] = useState<StockItem[]>([]);
  const [source, setSource] = useState<'cloud' | 'demo'>('demo');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [showSuggest, setShowSuggest] = useState(false);
  const [qty, setQty] = useState('');
  const [area, setArea] = useState(staffAreas(staff.role)[0]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null);
  const [listQuery, setListQuery] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await loadInventory();
      setItems(res.items);
      setMovements(res.movements);
      setLowStock(res.lowStock);
      setSource(res.source);
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : 'Could not load inventory.' });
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

  const selected = items.find((i) => i.id === selectedId) ?? null;

  const myAreas = useMemo(() => staffAreas(staff.role), [staff.role]);

  const alertItems = useMemo(
    () => lowStock.filter((i) => myAreas.includes(i.area) || staff.role === 'admin' || staff.role === 'manager'),
    [lowStock, myAreas, staff.role],
  );

  const suggestions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || (selected && q === selected.name.toLowerCase())) return [];
    return items
      .filter((i) => i.name.toLowerCase().includes(q) || i.area.toLowerCase().includes(q) || i.unit.toLowerCase().includes(q))
      .slice(0, 6);
  }, [items, search, selected]);

  const visibleItems = useMemo(() => {
    const q = listQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter((i) => i.name.toLowerCase().includes(q) || i.area.toLowerCase().includes(q));
  }, [items, listQuery]);

  const pickItem = (it: StockItem) => {
    const base = staffAreas(staff.role);
    setSelectedId(it.id);
    setSearch(it.name);
    setShowSuggest(false);
    setArea(base.includes(it.area) ? it.area : base[0]);
    setMessage(null);
  };

  const useNow = (it: StockItem) => {
    pickItem(it);
  };

  const submit = async () => {
    setMessage(null);
    if (!selected) return setMessage({ tone: 'error', text: 'Choose the item that was used from the list.' });
    const n = Number(qty);
    if (!Number.isFinite(n) || n <= 0) return setMessage({ tone: 'error', text: 'Enter a quantity greater than zero.' });
    setBusy(true);
    try {
      const res = await recordStockUsage({
        itemId: selected.id, qty: Math.round(n * 100) / 100, area, reason: note, staffId: staff.id, staffName: staff.name,
      });
      if (res.low) setMessage({ tone: 'warn', text: `${res.item.name} saved. Low stock: ${res.item.qty} ${res.item.unit} left in ${res.item.area}.` });
      else setMessage({ tone: 'ok', text: `${res.item.name} usage saved. ${res.item.qty} ${res.item.unit} left.` });
      setQty('');
      setNote('');
      setSelectedId('');
      setSearch('');
      setShowSuggest(false);
      await load();
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : 'Could not save usage.' });
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <View style={styles.center}><ActivityIndicator color={t.accent} /><Text style={styles.muted}>Loading inventory…</Text></View>;
  }

  return (
    <ScrollView
      contentContainerStyle={styles.wrap}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={t.accent} />}
    >
      <Text style={styles.source}>
        {source === 'cloud' ? 'Synced · saved on this phone' : 'Offline sample stock · stored on this device'} · {items.length} items · {lowStock.length} low
      </Text>

      {alertItems.length > 0 && (
        <View style={styles.alertCard}>
          <Text style={styles.alertTitle}>Low stock alert · {alertItems.length}</Text>
          {alertItems.map((it) => (
            <Text key={it.id} style={styles.alertLine}>
              {it.name}: {it.qty} {it.unit} left ({it.area})
            </Text>
          ))}
          <Text style={styles.alertHint}>Tell the manager before service so the item can be restocked.</Text>
        </View>
      )}

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Record item used</Text>
        <Text style={styles.cardSub}>Your name ({staff.name}) is saved with every record.</Text>

        <Text style={styles.label}>Item used</Text>
        <TextInput
          style={styles.input}
          placeholder="Search item name, area or unit…"
          placeholderTextColor={t.ink3}
          value={search}
          autoCorrect={false}
          onChangeText={(v) => {
            setSearch(v);
            setShowSuggest(true);
            if (selectedId) setSelectedId('');
          }}
          onFocus={() => setShowSuggest(true)}
        />
        {showSuggest && suggestions.length > 0 && (
          <View style={styles.suggestBox}>
            {suggestions.map((it) => {
              const st = stockBadge(it);
              return (
                <Pressable key={it.id} style={styles.suggestRow} onPress={() => pickItem(it)}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.suggestName}>{it.name}</Text>
                    <Text style={styles.suggestMeta}>{it.area} · {it.unit}</Text>
                  </View>
                  <Text style={[styles.suggestQty, { color: st === 'ok' ? t.mint : st === 'out' ? t.danger : t.accent }]}>
                    {it.qty} {it.unit}{st === 'low' ? ' · low' : st === 'out' ? ' · out' : ''}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
        {selected && (
          <View style={styles.selectedChip}>
            <Text style={styles.selectedText}>{selected.name} · {selected.qty} {selected.unit} in stock · {selected.area}</Text>
          </View>
        )}
        {showSuggest && search.trim().length > 0 && suggestions.length === 0 && !selected && (
          <Text style={styles.noMatch}>No item matches “{search.trim()}”. Check the spelling or ask a manager to add it.</Text>
        )}

        <Text style={styles.label}>Quantity {selected ? `(${selected.unit})` : ''}</Text>
        <TextInput
          style={styles.input}
          placeholder={selected ? `Max ${selected.qty}` : 'e.g. 2'}
          placeholderTextColor={t.ink3}
          keyboardType="decimal-pad"
          value={qty}
          onChangeText={(v) => setQty(v.replace(/[^0-9.]/g, ''))}
        />

        <Text style={styles.label}>Area used</Text>
        <View style={styles.chips}>
          {myAreas.map((a) => (
            <Pressable key={a} onPress={() => setArea(a)} style={[styles.chip, area === a && styles.chipOn]}>
              <Text style={[styles.chipText, area === a && styles.chipTextOn]}>{a}</Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.label}>Note / reason (optional)</Text>
        <TextInput
          style={styles.input}
          placeholder={`e.g. Used in ${area}`}
          placeholderTextColor={t.ink3}
          value={note}
          onChangeText={setNote}
        />

        {message && (
          <View style={[styles.msg, message.tone === 'ok' && { backgroundColor: `${t.mint}1f`, borderColor: `${t.mint}55` }, message.tone === 'warn' && { backgroundColor: `${t.accent}22`, borderColor: `${t.accent}66` }, message.tone === 'error' && { backgroundColor: `${t.danger}1f`, borderColor: `${t.danger}55` }]}>
            <Text style={[styles.msgText, message.tone === 'ok' && { color: t.mint }, message.tone === 'warn' && { color: t.accent }, message.tone === 'error' && { color: t.danger }]}>{message.text}</Text>
          </View>
        )}

        <Pressable style={[styles.primaryBtn, busy && { opacity: 0.6 }]} disabled={busy} onPress={() => void submit()}>
          {busy ? <ActivityIndicator color={t.onAccent} /> : <Text style={styles.primaryBtnText}>Record usage</Text>}
        </Pressable>
        <Text style={styles.hint}>Recorded by: {staff.name} · {staff.role}</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Stock items</Text>
        <TextInput
          style={[styles.input, { marginBottom: 10 }]}
          placeholder="Filter stock by name or area…"
          placeholderTextColor={t.ink3}
          value={listQuery}
          onChangeText={setListQuery}
        />
        {visibleItems.length === 0 && <Text style={styles.muted}>No stock items match your search.</Text>}
        {visibleItems.map((it) => {
          const st = stockBadge(it);
          const tone = st === 'ok' ? t.mint : st === 'out' ? t.danger : t.accent;
          return (
            <View key={it.id} style={styles.itemRow}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.itemName}>{it.name}</Text>
                <Text style={styles.itemMeta}>{it.area} · low level {it.low_stock} {it.unit}</Text>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 5 }}>
                <Text style={[styles.itemQty, { color: tone }]}>{it.qty} {it.unit}</Text>
                <Text style={[styles.badge, { color: tone, backgroundColor: `${tone}1f` }]}>
                  {st === 'ok' ? 'OK' : st === 'low' ? 'LOW' : 'OUT'}
                </Text>
              </View>
              <Pressable style={styles.useBtn} onPress={() => useNow(it)}>
                <Text style={styles.useBtnText}>Use</Text>
              </Pressable>
            </View>
          );
        })}
        <Text style={styles.hint}>Stock levels update from the desktop over the pharmacy Wi-Fi or cloud sync. Sales on the desktop subtract stock here too. Use the refresh gesture to check for new items.</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Recent usage &amp; stock history</Text>
        {movements.length === 0 && <Text style={styles.muted}>No stock movements yet. Your recorded usage will show here.</Text>}
        {movements.slice(0, 40).map((m) => (
          <View key={m.id} style={styles.moveRow}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.itemName}>{m.item_name}</Text>
              <Text style={styles.itemMeta}>
                {TYPE_LABEL[m.type] ?? m.type} · {m.area || '—'} · {m.used_by || '—'} · {when(m.created_at)}
              </Text>
              {!!m.reason && <Text style={styles.moveReason}>{m.reason}</Text>}
            </View>
            <Text style={[styles.moveQty, { color: m.qty < 0 ? t.danger : t.mint }]}>{m.qty > 0 ? '+' : ''}{m.qty}</Text>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function makeStyles(theme: AppTheme) {
  return StyleSheet.create({
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
    muted: { color: theme.ink3, fontSize: 12.5 },
    wrap: { paddingHorizontal: 14, paddingBottom: 28, gap: 10 },
    source: { fontSize: 11.5, color: theme.ink3, marginBottom: 2 },
    alertCard: { backgroundColor: `${theme.danger}18`, borderRadius: theme.radius, padding: 14, borderWidth: 1, borderColor: `${theme.danger}55`, gap: 3 },
    alertTitle: { fontWeight: '800', color: theme.danger, fontSize: 14 },
    alertLine: { color: theme.ink, fontSize: 13, fontWeight: '600' },
    alertHint: { color: theme.ink3, fontSize: 11.5, marginTop: 3 },
    card: { backgroundColor: theme.glassStrong, borderRadius: theme.radius, padding: 16, borderWidth: 1, borderColor: theme.border, shadowColor: theme.shadow, shadowOpacity: 0.14, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 4 },
    cardTitle: { fontSize: 16, fontWeight: '800', color: theme.ink },
    cardSub: { fontSize: 12, color: theme.ink3, marginTop: 2, marginBottom: 6 },
    label: { fontSize: 12, fontWeight: '700', color: theme.ink2, marginTop: 10, marginBottom: 5 },
    input: { backgroundColor: theme.inputBg, borderRadius: theme.radiusSm, paddingHorizontal: 13, paddingVertical: 11, fontSize: 15, color: theme.ink, borderWidth: 1, borderColor: theme.inputBorder },
    suggestBox: { marginTop: 5, borderRadius: theme.radiusSm, backgroundColor: theme.surfaceOn, borderWidth: 1, borderColor: theme.border, overflow: 'hidden' },
    suggestRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.inputBorder },
    suggestName: { fontSize: 14, fontWeight: '700', color: theme.ink },
    suggestMeta: { fontSize: 11.5, color: theme.ink3, marginTop: 1 },
    suggestQty: { fontSize: 12, fontWeight: '800' },
    selectedChip: { marginTop: 6, paddingHorizontal: 12, paddingVertical: 7, borderRadius: theme.pill, backgroundColor: theme.surfaceOn, alignSelf: 'flex-start' },
    selectedText: { fontSize: 12, fontWeight: '700', color: theme.ink2 },
    noMatch: { marginTop: 5, fontSize: 12, color: theme.ink3 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: theme.pill, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    chipOn: { backgroundColor: 'rgba(5,150,105,0.16)', borderColor: 'rgba(5,150,105,0.5)' },
    chipText: { fontSize: 12, fontWeight: '700', color: theme.ink3 },
    chipTextOn: { color: theme.ink },
    msg: { marginTop: 10, padding: 10, borderRadius: theme.radiusSm, borderWidth: 1 },
    msgText: { fontSize: 12.5, fontWeight: '700' },
    primaryBtn: { marginTop: 12, backgroundColor: theme.accent, borderRadius: theme.pill, paddingVertical: 13, alignItems: 'center' },
    primaryBtnText: { color: theme.onAccent, fontWeight: '800', fontSize: 14.5 },
    hint: { fontSize: 11.5, color: theme.ink3, marginTop: 8 },
    itemRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.inputBorder },
    itemName: { fontSize: 14.5, fontWeight: '700', color: theme.ink },
    itemMeta: { fontSize: 11.5, color: theme.ink3, marginTop: 2 },
    itemQty: { fontSize: 13.5, fontWeight: '800' },
    badge: { fontSize: 9.5, fontWeight: '800', letterSpacing: 0.5, paddingHorizontal: 7, paddingVertical: 2, borderRadius: theme.pill, overflow: 'hidden' },
    useBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: theme.pill, backgroundColor: theme.accent },
    useBtnText: { fontSize: 12, fontWeight: '800', color: theme.onAccent },
    moveRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.inputBorder },
    moveReason: { fontSize: 11.5, color: theme.ink2, marginTop: 2 },
    moveQty: { fontSize: 13.5, fontWeight: '800' },
  });
}
