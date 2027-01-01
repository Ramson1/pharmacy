import { Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme';

/** Developer credit link. Opens in the phone's web browser. */
export const BLACKBOX_URL = 'https://blackboxtech.online';

/**
 * One line: "Developed by BLACK-BOX TECH & INFINITE IDEAS", with both logos.
 * Tap the BLACK-BOX part to open https://blackboxtech.online in the browser.
 */
export default function BrandCredit({ compact, light }: { compact?: boolean; light?: boolean }) {
  const { theme: t } = useTheme();
  const ink = light ? '#ffffff' : t.ink3;
  const strong = light ? '#ffffff' : t.ink2;
  return (
    <View style={[styles.root, compact ? styles.rootCompact : styles.rootNormal]}>
      <Pressable
        onPress={() => void Linking.openURL(BLACKBOX_URL).catch(() => {})}
        style={({ pressed }) => [styles.item, compact ? styles.itemCompact : styles.itemNormal, pressed && { opacity: 0.65 }]}
        accessibilityRole="link"
        accessibilityLabel="Developed by BLACK-BOX TECH. Open blackboxtech.online."
      >
        <View style={styles.logoBox}>
          <Image source={require('../../assets/blackbox-logo.png')} style={styles.logo} resizeMode="contain" />
        </View>
        <Text style={[styles.text, { color: ink }]}>
          Developed by <Text style={[styles.strong, { color: strong }]}>BLACK-BOX TECH</Text>
        </Text>
      </Pressable>
      <Text style={[styles.amp, { color: t.accent }]}>&amp;</Text>
      <View style={[styles.item, compact ? styles.itemCompact : styles.itemNormal]}>
        <View style={styles.collabLogoBox}>
          <Image source={require('../../assets/infinite-ideas.jpg')} style={styles.logo} resizeMode="contain" />
        </View>
        <Text style={[styles.strong, { color: strong }]}>INFINITE IDEAS</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', alignSelf: 'center' },
  rootNormal: { marginTop: 14 },
  rootCompact: { marginBottom: 0 },
  item: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, borderRadius: 999 },
  itemNormal: { paddingVertical: 4, paddingHorizontal: 6 },
  itemCompact: { paddingVertical: 3, paddingHorizontal: 5 },
  amp: { fontSize: 12, fontWeight: '800' },
  logoBox: { width: 20, height: 20, borderRadius: 999, backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center', padding: 2, borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(0,0,0,0.12)' },
  collabLogoBox: { width: 22, height: 22, borderRadius: 999, backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center', padding: 2, borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(0,0,0,0.12)', overflow: 'hidden' },
  logo: { width: '100%', height: '100%' },
  text: { fontSize: 11, fontWeight: '600' },
  strong: { fontSize: 11, fontWeight: '800' },
});
