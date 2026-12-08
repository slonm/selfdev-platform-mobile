import Anthropic from '@anthropic-ai/sdk';
import AnthropicFoundry from '@anthropic-ai/foundry-sdk';
import { File, Paths } from 'expo-file-system';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import * as Updates from 'expo-updates';
import { useState } from 'react';
import { AppState, Platform } from 'react-native';

import { createAnthropicProvider, type MessagesClient } from '../agent/anthropic';
import { createOpenAiProvider } from '../agent/openai';
import type { Notifier } from '../capabilities/reminders';
import { snapshotInto } from '../data/export';
import type { PlatformServices, UpdatesView } from './SelfDevApp';

const CHANNEL_ID = 'reminders';

/**
 * Device implementations of the shell's services on Expo: SQLite database file, local daily
 * notifications, the OS keystore for the API key, and the agent's model through the Anthropic or
 * Microsoft Foundry client, or OpenAI by fetch. Native modules: covered by running on a device, not by unit tests.
 */
export function createExpoServices(opts: { databaseName?: string; channelName?: string } = {}): PlatformServices {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });

  return {
    openDatabase: () => SQLite.openDatabaseAsync(opts.databaseName ?? 'selfdev.db'),
    notifier: expoNotifier(opts.channelName ?? 'Reminders'),
    secrets: {
      get: (key) => SecureStore.getItemAsync(key),
      set: (key, value) => SecureStore.setItemAsync(key, value),
    },
    useUpdates: useExpoUpdates,
    async snapshotDatabase(db) {
      const file = new File(Paths.cache, 'database-snapshot.db');
      if (file.exists) file.delete();
      // VACUUM INTO takes a path; React Native's URL has no pathname, so strip the scheme by hand.
      await snapshotInto(db, decodeURIComponent(file.uri.replace(/^file:\/\//, '')));
      return file.uri;
    },
    onNotificationOpen(listener) {
      const open = (response: Notifications.NotificationResponse | null) => {
        const screen = response?.notification.request.content.data?.screen;
        if (typeof screen === 'string') listener(screen);
      };
      // The tap that launched the app arrives as the last response, not as an event.
      open(Notifications.getLastNotificationResponse());
      Notifications.clearLastNotificationResponse();
      const sub = Notifications.addNotificationResponseReceivedListener(open);
      return () => sub.remove();
    },
    onForeground(listener) {
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') listener();
      });
      return () => sub.remove();
    },
    createProvider(settings, apiKey) {
      if (settings.provider === 'openai') {
        return createOpenAiProvider({ apiKey, model: settings.model, fetch: (url, init) => fetch(url, init) });
      }
      // The key is the user's own and stays on their device; the SDK's browser check does not apply
      // to React Native, where a missing `document` is the only thing it could test.
      const client: MessagesClient =
        settings.provider === 'foundry'
          ? new AnthropicFoundry({ apiKey, resource: settings.resource, dangerouslyAllowBrowser: true })
          : new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
      return createAnthropicProvider({ client, model: settings.model });
    },
  };
}

/**
 * Update state from expo-updates. The automatic check at startup downloads updates by itself; a
 * failed automatic check (offline) is not shown, only failed downloads and failed manual checks.
 */
export function useExpoUpdates(): UpdatesView {
  const u = Updates.useUpdates();
  const [manualError, setManualError] = useState<string | null>(null);
  if (!Updates.isEnabled) return { status: 'unavailable', check: async () => {}, restart: async () => {} };

  const error = manualError ?? u.downloadError?.message ?? null;
  const status: UpdatesView['status'] = u.isChecking
    ? 'checking'
    : u.isDownloading
      ? 'downloading'
      : u.isUpdatePending
        ? 'ready'
        : error
          ? 'error'
          : 'idle';
  return {
    status,
    progress: u.isDownloading ? u.downloadProgress : undefined,
    error: error ?? undefined,
    version: versionText(u.currentlyRunning),
    async check() {
      setManualError(null);
      try {
        const result = await Updates.checkForUpdateAsync();
        if (result.isAvailable) await Updates.fetchUpdateAsync();
      } catch (e) {
        setManualError(e instanceof Error ? e.message : String(e));
      }
    },
    restart: () => Updates.reloadAsync(),
  };
}

/** "DD.MM HH:mm · abcdef12" for a downloaded update, "built-in" for the JS shipped in the APK. */
function versionText(running: Updates.CurrentlyRunningInfo): string {
  if (running.isEmbeddedLaunch || !running.updateId) return 'built-in';
  const d = running.createdAt;
  const p = (n: number) => String(n).padStart(2, '0');
  const when = d ? `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())} · ` : '';
  return `${when}${running.updateId.slice(0, 8)}`;
}

function expoNotifier(channelName: string): Notifier {
  let ready: Promise<boolean> | null = null;
  // Android 13+ shows the permission prompt only once a channel exists.
  const ensureReady = () =>
    (ready ??= (async () => {
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
          name: channelName,
          importance: Notifications.AndroidImportance.HIGH,
        });
      }
      const current = await Notifications.getPermissionsAsync();
      return current.granted || (await Notifications.requestPermissionsAsync()).granted;
    })());

  return {
    async cancelAll() {
      await Notifications.cancelAllScheduledNotificationsAsync();
    },
    async scheduleDaily(r) {
      if (!(await ensureReady())) return;
      await Notifications.scheduleNotificationAsync({
        identifier: r.id,
        content: { title: r.title, body: r.body, data: { screen: r.screen } },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DAILY, hour: r.hour, minute: r.minute, channelId: CHANNEL_ID },
      });
    },
    async scheduleOnce(r) {
      if (!(await ensureReady())) return;
      await Notifications.scheduleNotificationAsync({
        identifier: r.id,
        content: { title: r.title, body: r.body, data: { screen: r.screen } },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: r.at, channelId: CHANNEL_ID },
      });
    },
  };
}
