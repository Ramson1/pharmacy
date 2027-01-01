import { useMemo, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, type AppTheme } from '../theme';

interface TourStep {
  title: string;
  intro: string;
  points: string[];
  tip?: string;
}

const STEPS: TourStep[] = [
  {
    title: 'Welcome to VitaRx Staff',
    intro: 'This tour shows how every part of the app works. It takes about two minutes.',
    points: [
      'Your phone keeps working when the Wi-Fi or internet is off. Every action is saved on this phone first.',
      'Your work joins the pharmacy records when a connection comes back: over the pharmacy Wi-Fi or over the internet.',
      'You can play this tour again any time from Settings.',
    ],
    tip: 'Use Next to read each page. Use Skip if you want to start work now.',
  },
  {
    title: 'Sign in with your name and PIN',
    intro: 'Several staff can have the same role, so you sign in with your own name, not your role.',
    points: [
      'Type your name to filter the list, then pick your name.',
      'Enter your 4 to 6 digit PIN. Tap Show to see the digits and Hide to mask them.',
      'The admin computer checks your PIN. The app finds the admin computer on the Wi-Fi this phone is using now. You do not need to type an address.',
      'After your first sign in, your session stays on this phone so the app still opens when the Wi-Fi is off.',
    ],
    tip: 'If the admin computer is not found, connect this phone to the pharmacy Wi-Fi and keep the desktop app open.',
  },
  {
    title: 'Dispensing Tickets',
    intro: 'The Dispensing tab shows live orders from the cashier computer and from other staff.',
    points: [
      'Each card shows the prescription or patient, the dispensing area, the items and how long ago the order came in.',
      'Tap the button on a ticket to move it forward: start preparing, mark ready, then served.',
      'Ready tickets have a green edge so they stand out.',
      'Ticket changes share over Wi-Fi and over the internet. Ticket progress only moves forward, so an old copy on another device cannot move a ticket back.',
    ],
    tip: 'You can still update tickets while offline. Changes sync when the connection returns.',
  },
  {
    title: 'Prescriptions',
    intro: 'The Prescriptions tab shows the prescriptions and their current state.',
    points: [
      'Every card shows the prescription number, patient name and status: Pending, Dispensing or Dispensed.',
      'Prescription state comes from the cashier desktop over Wi-Fi or the cloud, and is saved on this phone.',
      'Pull down on the screen to refresh it at any time.',
    ],
  },
  {
    title: 'Inventory',
    intro: 'The Inventory tab is where you record stock items used in your area.',
    points: [
      'Search for an item by name, area or unit, then choose it from the list.',
      'Enter the quantity, choose the area and add a note if needed. Your name is saved with every record.',
      'Low stock alerts tell you which items in your area need a restock soon.',
      'Every use is saved as a stock movement. Sales on the desktop also subtract stock. The quantity is always summed from all movements, so usage on several devices is counted correctly.',
    ],
    tip: 'You cannot use more than the quantity in stock. Check the number shown beside the item.',
  },
  {
    title: 'My Shift and attendance',
    intro: 'The My Shift tab shows your work times and lets you clock in and out.',
    points: [
      'See today\'s shift, your next shift and upcoming work times from the admin. A countdown shows when a shift starts.',
      'Tap Clock in when you start work and Clock out when you finish. Your hours are saved.',
      'Clock in and out needs the admin dashboard signed in on the same Wi-Fi network. Non-managers also need a shift assigned for today.',
      'All your past clock records are listed in Settings under My attendance.',
    ],
    tip: 'Connect to the pharmacy Wi-Fi before you clock in. The clock button stays disabled until the admin dashboard is online.',
  },
  {
    title: 'Sync: Wi-Fi and internet',
    intro: 'The app saves everything offline first, then syncs in the background.',
    points: [
      'Wi-Fi sync with the admin computer runs every few seconds when both are on the pharmacy Wi-Fi.',
      'Online sync with the cloud database runs in the background when the internet is available.',
      'Changes made offline by several staff are merged when devices reconnect. Newer edits win, ticket progress moves forward, a clock out is never lost, and stock is always summed from movements.',
      'Open Settings to see the sync state, the last sync time and how many changes are waiting to upload.',
    ],
    tip: 'Use Sync now in Settings if you want to send and receive changes immediately.',
  },
  {
    title: 'Settings tab',
    intro: 'The Settings tab is your personal control page.',
    points: [
      'Profile: your name and role on this phone.',
      'My attendance: every clock in and clock out record saved for you.',
      'Available networks: pharmacy computers found on the Wi-Fi this phone is using now. Tap Connect to choose one.',
      'Sync status: online and Wi-Fi status, plus a Sync now button.',
      'Theme: Light, Dark or Auto. Sign out is at the bottom.',
      'Administrator, manager and developer accounts also get a Tools tab with desktop features, such as POS, drug catalog, reports, staff and license.',
    ],
  },
  {
    title: 'Move data without internet or Wi-Fi',
    intro: 'If two devices cannot sync over the internet or Wi-Fi, you can carry the data in a file.',
    points: [
      'On the device with the new data, open Settings, then Offline data transfer, and tap Export data file. Save or send the .json file.',
      'On the other device, open Settings, then Offline data transfer, and tap Import data file. Choose the file.',
      'Import merges the file with the data already on the device. It does not wipe the device. The imported changes are queued to sync onward when a connection returns.',
      'Keep the file private. It holds pharmacy records such as sales, staff, stock and attendance.',
    ],
    tip: 'The same export and import buttons are in the desktop app under Settings, Backup & Database.',
  },
  {
    title: 'You are ready',
    intro: 'You now know the main parts of VitaRx Staff.',
    points: [
      'Keep this phone on the pharmacy Wi-Fi to clock in and to get new tickets, shifts and stock quickly.',
      'Check Settings if you want to see whether the phone is in sync.',
      'Ask your admin or manager to change your name, role or PIN.',
      'You can open this tour again from Settings.',
    ],
    tip: 'Tap Finish to start using the app.',
  },
];

export default function OnboardingTour({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { theme: t } = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState(0);

  const total = STEPS.length;
  const current = STEPS[Math.min(step, total - 1)];
  const last = step >= total - 1;

  const close = () => {
    setStep(0);
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={close}>
      <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
        <View style={styles.top}>
          <Image source={require('../../assets/logo.png')} style={styles.logo} resizeMode="contain" />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.brand}>VitaRx Staff</Text>
            <Text style={styles.stepCount}>Step {step + 1} of {total}</Text>
          </View>
          <Pressable onPress={close} style={styles.skipBtn} accessibilityLabel="Skip the tour">
            <Text style={styles.skipText}>Skip</Text>
          </Pressable>
        </View>

        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${Math.round(((step + 1) / total) * 100)}%` }]} />
        </View>

        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <View style={styles.card}>
            <View style={styles.badge}><Text style={styles.badgeText}>{String(step + 1).padStart(2, '0')}</Text></View>
            <Text style={styles.title}>{current.title}</Text>
            <Text style={styles.intro}>{current.intro}</Text>
            <View style={styles.points}>
              {current.points.map((p, i) => (
                <View key={i} style={styles.pointRow}>
                  <View style={styles.bullet} />
                  <Text style={styles.pointText}>{p}</Text>
                </View>
              ))}
            </View>
            {current.tip && (
              <View style={styles.tipBox}>
                <Text style={styles.tipLabel}>TIP</Text>
                <Text style={styles.tipText}>{current.tip}</Text>
              </View>
            )}
          </View>

          <View style={styles.dots}>
            {STEPS.map((_, i) => (
              <View key={i} style={[styles.dot, i === step && styles.dotOn]} />
            ))}
          </View>
        </ScrollView>

        <View style={styles.footer}>
          {step > 0 ? (
            <Pressable style={styles.backBtn} onPress={() => setStep((n) => Math.max(0, n - 1))}>
              <Text style={styles.backText}>Back</Text>
            </Pressable>
          ) : (
            <View style={{ flex: 1 }} />
          )}
          <Pressable style={styles.nextBtn} onPress={last ? close : () => setStep((n) => Math.min(total - 1, n + 1))}>
            <Text style={styles.nextText}>{last ? 'Finish' : 'Next'}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function makeStyles(theme: AppTheme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.bg, paddingHorizontal: 16, paddingTop: 8 },
    top: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
    logo: { width: 64, height: 40, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.92)', padding: 3 },
    brand: { fontSize: 15, fontWeight: '800', color: theme.ink },
    stepCount: { fontSize: 12, color: theme.ink3, marginTop: 1 },
    skipBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: theme.pill, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    skipText: { fontSize: 12.5, fontWeight: '700', color: theme.ink2 },
    progressTrack: { height: 6, borderRadius: 3, backgroundColor: theme.surface, overflow: 'hidden', marginTop: 4, marginBottom: 12 },
    progressFill: { height: 6, borderRadius: 3, backgroundColor: theme.accent },
    body: { paddingBottom: 12 },
    card: { backgroundColor: theme.glassStrong, borderRadius: theme.radius, padding: 20, borderWidth: 1, borderColor: theme.border, shadowColor: theme.shadow, shadowOpacity: 0.16, shadowRadius: 20, shadowOffset: { width: 0, height: 10 }, elevation: 5 },
    badge: { width: 44, height: 44, borderRadius: 16, backgroundColor: theme.surfaceOn, alignItems: 'center', justifyContent: 'center', marginBottom: 12, borderWidth: 1, borderColor: 'rgba(5,150,105,0.35)' },
    badgeText: { fontSize: 16, fontWeight: '800', color: theme.accent },
    title: { fontSize: 21, fontWeight: '800', color: theme.ink, letterSpacing: -0.3 },
    intro: { fontSize: 13.5, color: theme.ink2, marginTop: 6, lineHeight: 20 },
    points: { marginTop: 14, gap: 11 },
    pointRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
    bullet: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.accent, marginTop: 7 },
    pointText: { flex: 1, fontSize: 13, color: theme.ink, lineHeight: 19.5 },
    tipBox: { marginTop: 16, padding: 12, borderRadius: theme.radiusSm, backgroundColor: theme.surfaceOn, borderWidth: 1, borderColor: 'rgba(5,150,105,0.28)' },
    tipLabel: { fontSize: 10, fontWeight: '800', color: theme.accent, letterSpacing: 0.8, marginBottom: 3 },
    tipText: { fontSize: 12.5, color: theme.ink2, lineHeight: 18 },
    dots: { flexDirection: 'row', justifyContent: 'center', gap: 5, marginTop: 14 },
    dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.inputBorder },
    dotOn: { backgroundColor: theme.accent, width: 18 },
    footer: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 8, paddingBottom: 8 },
    backBtn: { flex: 1, alignItems: 'center', paddingVertical: 14, borderRadius: theme.pill, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border },
    backText: { fontSize: 14, fontWeight: '800', color: theme.ink2 },
    nextBtn: { flex: 1.4, alignItems: 'center', paddingVertical: 14, borderRadius: theme.pill, backgroundColor: theme.accent },
    nextText: { fontSize: 15, fontWeight: '800', color: theme.onAccent },
  });
}
