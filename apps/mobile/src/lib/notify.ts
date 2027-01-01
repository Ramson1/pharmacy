/** Local order alerts: system notification, in-app chime and vibration. */
import * as Notifications from 'expo-notifications';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { Platform, Vibration } from 'react-native';

let started = false;
let player: AudioPlayer | null = null;

export async function initOrderNotifications(): Promise<void> {
  if (started) return;
  started = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      // The in-app chime plays the sound while the app is open.
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('orders', {
        name: 'New orders',
        importance: Notifications.AndroidImportance.MAX,
        sound: 'default',
        vibrationPattern: [0, 250, 150, 250],
        lightColor: '#059669',
      });
    }
    await Notifications.requestPermissionsAsync();
  } catch { /* permission can be denied; the chime still works */ }
  try {
    player = createAudioPlayer(require('../../assets/notify.wav'));
  } catch { /* sound is best effort */ }
}

export async function notifyNewOrder(title: string, body: string): Promise<void> {
  try {
    if (player) {
      void player.seekTo(0).catch(() => {});
      player.play();
    }
  } catch { /* sound is best effort */ }
  try { Vibration.vibrate([0, 250, 150, 250]); } catch { /* ignore */ }
  try {
    await Notifications.scheduleNotificationAsync({
      content: { title, body, sound: 'default' },
      trigger: null,
    });
  } catch { /* notification is best effort */ }
}
