import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { createLayerTools } from '../agent/layer-tools';
import { runAgent } from '../agent/loop';
import type { AgentMessage, ModelProvider } from '../agent/provider';
import { layerAgentSystemPrompt } from '../agent/system-prompt';
import type { ActionContext, AppActions } from '../capabilities/actions';
import { syncReminders, type Notifier } from '../capabilities/reminders';
import type { SqlDatabase } from '../data/sql';
import { openKeyValue, openSqlStore, type KeyValue, type SqlStore } from '../data/sql-store';
import { LayerView, type SliderComponent } from '../renderer/LayerView';
import { adoptDefaultLayer } from '../user-layer/adopt-default';
import type { Reminder, UserLayer } from '../user-layer/document';
import { accept, discard, launchStarted, launchSucceeded, rendered, undo, type History } from '../user-layer/history';
import { restoreHistory } from '../user-layer/restore';
import { createGroqClassifier, createOpenAiClassifier } from '../voice/classify';
import { createGroqFormFiller, createOpenAiFormFiller } from '../voice/openai-fill';
import { createGroqTranscriber, createOpenAiTranscriber } from '../voice/openai-transcribe';
import type { VoiceInput, VoiceRecording } from '../voice/voice';

/** Which model service the agent uses; the API key is kept separately in secret storage. */
export type AiSettings = { provider: 'anthropic' | 'foundry' | 'openai'; model: string; resource?: string };

/**
 * Over-the-air update state as the shell shows it. `check` looks for an update and downloads it;
 * `restart` reloads the app into a downloaded update. `progress` is 0..1 while downloading.
 */
export type UpdatesView = {
  status: 'unavailable' | 'idle' | 'checking' | 'downloading' | 'ready' | 'error';
  progress?: number;
  error?: string;
  /** Human-readable id of the running JS: when it was published and a short update id. */
  version?: string;
  check(): Promise<void>;
  restart(): Promise<void>;
};
export type SecretStore = { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void> };

/** Device services the shell needs; `src/shell/expo-services.ts` provides the Expo implementations. */
export type PlatformServices = {
  openDatabase(): Promise<SqlDatabase>;
  notifier: Notifier;
  secrets: SecretStore;
  createProvider(settings: AiSettings, apiKey: string): ModelProvider;
  /** React hook over the OTA update client; omitted when the build has none. Must be a stable function. */
  useUpdates?: () => UpdatesView;
  /** Calls `listener` each time the app returns to the foreground; returns the unsubscribe function. */
  onForeground?: (listener: () => void) => () => void;
  /**
   * Calls `listener` with the screen id of a reminder the person tapped, also for the tap that
   * launched the app; returns the unsubscribe function.
   */
  onNotificationOpen?: (listener: (screen: string) => void) => () => void;
  /** Writes a consistent copy of `db` to a fresh file and returns its URI (see `snapshotInto`). */
  snapshotDatabase?: (db: SqlDatabase) => Promise<string>;
  /**
   * Recording for dictation into form text inputs that name an `audioField`; omitted, they are typed
   * only. Must be stable. OpenAI transcribes, with the agent's key when the agent uses OpenAI.
   */
  voice?: VoiceRecording;
  /** Draws layer `slider` inputs (see `SliderProps`); omitted, they are minus and plus buttons. */
  slider?: SliderComponent;
};

const ON_OPEN_INTERVAL_MS = 10 * 60_000;

const NO_UPDATES: UpdatesView = { status: 'unavailable', check: async () => {}, restart: async () => {} };
const useNoUpdates = () => NO_UPDATES;

export const defaultStrings = {
  ai: 'AI',
  back: 'Back',
  preview: 'Preview',
  accept: 'Accept',
  discard: 'Discard',
  undo: 'Undo last change',
  safeMode: 'Safe mode: the latest change kept crashing, so the last working version is shown.',
  message: 'Message',
  send: 'Send',
  thinking: 'Working…',
  cutOff: 'The answer was cut off before it was finished.',
  refused: 'The model declined to answer.',
  /** Under a layer button while its action runs. */
  running: 'Working…',
  apiKey: 'API key',
  model: 'Model',
  resource: 'Azure resource',
  claudeApi: 'Claude API',
  foundry: 'Microsoft Foundry',
  openai: 'OpenAI',
  save: 'Save',
  loading: 'Loading…',
  updateDownloading: 'Downloading update…',
  updateReady: 'Update downloaded — restart to apply it.',
  restart: 'Restart',
  updateError: 'Update failed:',
  checkUpdates: 'Check for updates',
  checkingUpdates: 'Checking for updates…',
  upToDate: 'The latest version is installed',
  updatesUnavailable: 'Updates are not available in this build',
  version: 'Version:',
  nativeUpdate: 'A new version of the app is available',
  downloadApp: 'Download app',
  editSave: 'Save',
  editDelete: 'Delete',
  editCancel: 'Cancel',
  editConfirmDelete: 'Delete this record?',
  editYes: 'Yes',
  editNo: 'No',
  editNotANumber: 'Not a number:',
  dictate: 'Dictate',
  dictateStop: 'Stop',
  transcribing: 'Transcribing…',
  transcribeAgain: 'Transcribe again',
  voiceKey: 'OpenAI API key for transcription',
  voiceKeySave: 'Save key',
  groqKey: 'Groq API key',
  groqKeySave: 'Save Groq key',
  groqKeySaved: 'Groq key saved',
  groqKeyMissing: 'No Groq API key: enter it on the AI screen.',
  sortIntoQuestions: 'Sort into questions',
  sorting: 'Sorting…',
  prefillFromRecords: 'Fill from what is written',
  captureRecord: 'Record',
  captureWrite: 'Write the note',
  captureClassify: 'Read it',
  captureKnownTags: 'Tags:',
  captureClassifying: 'Reading it…',
  captureSave: 'Save the note',
  captureRemove: 'Delete',
  captureSilence: 'Nothing was heard. Say it again, or write it.',
};
export type ShellStrings = typeof defaultStrings;

/** A native build newer than the running one; `url` downloads it. */
export type NativeUpdate = { url: string };

const HISTORY_KEY = 'layer-history';
/** The app's default layer as of the last launch, to notice when an update ships a new one. */
const DEFAULT_KEY = 'default-layer';
const SETTINGS_KEY = 'ai-settings';
const SECRET_KEY = 'ai-api-key';
/** OpenAI key for dictation while the agent uses another service. */
const VOICE_KEY = 'openai-api-key';
const GROQ_KEY = 'groq-api-key';
const DEFAULT_MODELS: Record<AiSettings['provider'], string> = {
  anthropic: 'claude-sonnet-5-5',
  foundry: 'claude-sonnet-5-5',
  openai: 'gpt-6.2-sol',
};
const DEFAULT_SETTINGS: AiSettings = { provider: 'anthropic', model: DEFAULT_MODELS.anthropic };
const NO_ACTIONS: AppActions = {};
const AUTO_RESTART_WINDOW_MS = 20_000;

type Booted = { store: SqlStore; kv: KeyValue; db: SqlDatabase };

/**
 * A complete self-extending app around a user layer: restores the layer history from SQLite,
 * tracks launches for safe mode, keeps reminders in sync, shows a preview banner (accept/discard),
 * and offers the on-device agent. Apps supply the default layer, their actions and a guide for the
 * agent. Pass stable (module-level) props: the shell boots once per `services`/`defaultLayer`.
 */
export function SelfDevApp({
  defaultLayer,
  services,
  appGuide,
  actions = NO_ACTIONS,
  strings: overrides,
  autoRestartWindowMs = AUTO_RESTART_WINDOW_MS,
  checkNativeUpdate,
  onOpenIntervalMs = ON_OPEN_INTERVAL_MS,
  ai,
}: {
  defaultLayer: UserLayer;
  services: PlatformServices;
  appGuide?: string;
  actions?: AppActions;
  strings?: Partial<ShellStrings>;
  /**
   * An update that finishes downloading within this time after launch is applied by restarting at
   * once; a later one waits for the user's Restart, so nothing being typed is lost. An update the
   * user asked for with "Check for updates" always restarts at once.
   */
  autoRestartWindowMs?: number;
  /**
   * Looks for a newer native build than the running one, which over-the-air updates cannot
   * deliver; resolves its download link, or null. Called at launch, on return to the foreground and
   * by "Check for updates".
   */
  checkNativeUpdate?: () => Promise<NativeUpdate | null>;
  /**
   * The layer's onOpen actions run at launch and again on return to the foreground once this much
   * time has passed since they last ran; a brief trip away (a system dialog) does not rerun them.
   */
  onOpenIntervalMs?: number;
  /**
   * The model service and model this app's agent uses; only the key is asked for. Settings saved for
   * another service are replaced, their key asked for again. Omitted, the person picks them.
   */
  ai?: AiSettings;
}) {
  const strings = { ...defaultStrings, ...overrides };
  const [booted, setBooted] = useState<Booted | null>(null);
  const [history, setHistory] = useState<History<UserLayer> | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [view, setView] = useState<'app' | 'agent'>('app');
  const [openScreen, setOpenScreen] = useState<{ id: string; seq: number } | undefined>();
  useEffect(
    () =>
      services.onNotificationOpen?.((id) => {
        setView('app');
        setOpenScreen((s) => ({ id, seq: (s?.seq ?? 0) + 1 }));
      }),
    [services]
  );
  const launchMarked = useRef(false);
  // `services` is stable for the app's lifetime, so the same hook runs on every render.
  const useUpdates = services.useUpdates ?? useNoUpdates;
  const updates = useUpdates();
  const launchedAt = useRef(0);
  const restartRequested = useRef(false);
  const restarting = useRef(false);
  const [nativeUpdate, setNativeUpdate] = useState<NativeUpdate | null>(null);
  const checkNative = useCallback(() => {
    checkNativeUpdate?.().then(setNativeUpdate, (e: unknown) => console.warn('native update check', e));
  }, [checkNativeUpdate]);
  useEffect(() => {
    checkNative();
    return services.onForeground?.(checkNative);
  }, [checkNative, services]);

  useEffect(() => {
    launchedAt.current = Date.now();
  }, []);

  useEffect(() => {
    if (updates.status !== 'ready' || restarting.current) return;
    if (restartRequested.current || Date.now() - launchedAt.current < autoRestartWindowMs) {
      restarting.current = true;
      void updates.restart();
    }
  }, [updates, autoRestartWindowMs]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const db = await services.openDatabase();
      const [store, kv] = await Promise.all([openSqlStore(db), openKeyValue(db)]);
      const opts = { actions: Object.keys(actions) };
      // Both are compared, never rendered, so they are not validated against this build's actions:
      // an update that drops an action must still recognise the layer it shipped before.
      const previousDefault = await kv.get(DEFAULT_KEY);
      const stored = await kv.get(HISTORY_KEY);
      const restored = launchStarted(
        adoptDefaultLayer(
          restoreHistory(stored, defaultLayer, opts),
          defaultLayer,
          typeof previousDefault === 'object' ? (previousDefault as UserLayer | null) : null,
          storedActive(stored)
        )
      );
      await kv.set(DEFAULT_KEY, defaultLayer);
      if (cancelled) return;
      setBooted({ store, kv, db });
      setHistory(restored);
    })().catch((e: unknown) => setFailure(String(e)));
    return () => {
      cancelled = true;
    };
  }, [services, defaultLayer, actions]);

  // Every history change is persisted; the history is small JSON.
  useEffect(() => {
    if (booted && history) booted.kv.set(HISTORY_KEY, history).catch((e: unknown) => console.error('saving layer history', e));
  }, [booted, history]);

  const layer = history ? rendered(history) : null;
  const voice = useMemo(
    () => (booted && services.voice ? withTranscription(services.voice, booted.kv, services.secrets, ai) : undefined),
    [booted, services, ai]
  );

  // What actions get besides the store and the layer.
  const actionContext = (b: Booted): Omit<ActionContext, 'store' | 'layer'> => {
    const snapshot = services.snapshotDatabase;
    return snapshot ? { snapshotDatabase: () => snapshot(b.db) } : {};
  };

  const onOpenKey = JSON.stringify(layer?.onOpen ?? []);
  useEffect(() => {
    if (!booted || !layer) return;
    const names: string[] = JSON.parse(onOpenKey);
    if (names.length === 0) return;
    let lastRun = 0;
    const runAll = () => {
      lastRun = Date.now();
      for (const name of names) {
        // Background work: a failure (offline, permission refused) is logged, never shown.
        actions[name]?.run({ ...actionContext(booted), store: booted.store, layer }).catch((e: unknown) => console.warn(`onOpen ${name}`, e));
      }
    };
    runAll();
    // A permission dialog also sends the app to the background and back; rerunning then loops.
    return services.onForeground?.(() => {
      if (Date.now() - lastRun >= onOpenIntervalMs) runAll();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onOpenKey, booted, actions, services, layer !== null, onOpenIntervalMs]);

  const remindersKey = JSON.stringify(layer?.reminders ?? []);
  const reminderSync = useRef(Promise.resolve());
  useEffect(() => {
    if (!layer || !booted) return;
    const reminders: Reminder[] = JSON.parse(remindersKey);
    const watched = reminders.flatMap((r) => (r.skipIfRecorded ? [r.skipIfRecorded.collection] : []));
    // Resync only when a collection a reminder watches changed, not on every record of any kind.
    const stamp = () =>
      watched
        .map((c) => {
          const records = booted.store.list(c);
          return `${records.length}:${records.at(-1)?.id ?? ''}`;
        })
        .join('|');
    let synced: string | null = null;
    const sync = () => {
      const now = stamp();
      if (now === synced) return;
      synced = now;
      // Chained, so a cancel-and-reschedule never interleaves with the previous one.
      reminderSync.current = reminderSync.current
        .then(() => syncReminders(reminders, services.notifier, { store: booted.store }))
        .catch((e: unknown) => console.error('reminders', e));
    };
    sync();
    return booted.store.subscribe(sync);
    // The layer object changes on every version; only a change of reminders needs a resync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remindersKey, services.notifier, booted, layer !== null]);

  if (failure) return <Text style={styles.failure}>{failure}</Text>;
  if (!booted || !history || !layer) return <Text style={styles.loading}>{strings.loading}</Text>;

  const markLaunched = () => {
    if (launchMarked.current) return;
    launchMarked.current = true;
    setHistory((h) => (h ? launchSucceeded(h) : h));
  };

  return (
    // Android 15+ draws apps edge to edge and no longer resizes them for the keyboard.
    <KeyboardAvoidingView behavior="padding" style={styles.root} testID="keyboard-avoiding">
    <View style={styles.root} testID="selfdev-root" onLayout={markLaunched}>
      {view === 'agent' ? (
        <AgentScreen
          history={history}
          setHistory={setHistory}
          booted={booted}
          services={services}
          appGuide={appGuide}
          actions={actions}
          strings={strings}
          ai={ai}
          updates={services.useUpdates ? updates : null}
          nativeUpdate={nativeUpdate}
          onUserCheck={() => {
            restartRequested.current = true;
            checkNative();
          }}
          onBack={() => setView('app')}
        />
      ) : (
        <>
          <View style={styles.bar}>
            <UpdateBanner updates={updates} strings={strings} />
            <NativeUpdateRow update={nativeUpdate} strings={strings} />
            {history.safeMode && <Text style={styles.notice}>{strings.safeMode}</Text>}
            {history.preview !== null && (
              <View style={styles.previewRow}>
                <Text style={styles.previewText}>{strings.preview}</Text>
                <SmallButton label={strings.accept} onPress={() => setHistory(accept(history))} />
                <SmallButton label={strings.discard} onPress={() => setHistory(discard(history))} />
              </View>
            )}
            <View style={styles.spacer} />
            <SmallButton
              label={strings.ai}
              onPress={() => {
                // The view remounts on return; a request kept here would open its screen again.
                setOpenScreen(undefined);
                setView('agent');
              }}
            />
          </View>
          <LayerView
            layer={layer}
            store={booted.store}
            actions={actions}
            runningLabel={strings.running}
            context={actionContext(booted)}
            openScreen={openScreen}
            slider={services.slider}
            editLabels={{
              save: strings.editSave,
              delete: strings.editDelete,
              cancel: strings.editCancel,
              confirmDelete: strings.editConfirmDelete,
              yes: strings.editYes,
              no: strings.editNo,
              notANumber: strings.editNotANumber,
            }}
            voice={
              voice && {
                input: voice,
                labels: {
                  dictate: strings.dictate,
                  stop: strings.dictateStop,
                  transcribing: strings.transcribing,
                  retry: strings.transcribeAgain,
                  keyPrompt: strings.voiceKey,
                  keyElsewhere: services.voice?.service === 'groq' ? strings.groqKeyMissing : undefined,
                  keySave: strings.voiceKeySave,
                  sort: strings.sortIntoQuestions,
                  sorting: strings.sorting,
                  prefill: strings.prefillFromRecords,
                  record: strings.captureRecord,
                  write: strings.captureWrite,
                  classify: strings.captureClassify,
                  knownTags: strings.captureKnownTags,
                  classifying: strings.captureClassifying,
                  save: strings.captureSave,
                  remove: strings.captureRemove,
                  silence: strings.captureSilence,
                },
              }
            }
          />
        </>
      )}
    </View>
    </KeyboardAvoidingView>
  );
}

/**
 * The agent's settings and key. An app's `fixed` settings win over saved ones; a key saved for
 * another service is not used.
 */
async function loadAi(kv: KeyValue, secrets: SecretStore, fixed: AiSettings | undefined) {
  const saved = (await kv.get(SETTINGS_KEY)) as AiSettings | null;
  if (fixed) return { settings: fixed, key: !saved || saved.provider === fixed.provider ? await secrets.get(SECRET_KEY) : null };
  return { settings: saved ?? DEFAULT_SETTINGS, key: await secrets.get(SECRET_KEY) };
}

/**
 * Dictation transcribed, and free answers sorted into forms, by the app's chosen service. Groq keeps
 * its own key. With OpenAI, while the agent uses OpenAI both share the agent's key and model, and a
 * key entered under a text input becomes the agent's key too; otherwise they keep their own key and
 * OpenAI's default model.
 */
function withTranscription(recording: VoiceRecording, kv: KeyValue, secrets: SecretStore, fixed: AiSettings | undefined): VoiceInput {
  const openAiAgent = async () => {
    const loaded = await loadAi(kv, secrets, fixed);
    return loaded.settings.provider === 'openai' ? loaded : null;
  };
  const getKey = async () => {
    const agent = await openAiAgent();
    return agent ? agent.key : secrets.get(VOICE_KEY);
  };
  if (recording.service === 'groq') {
    const getGroqKey = () => secrets.get(GROQ_KEY);
    return {
      ...recording,
      transcribe: createGroqTranscriber({
        getKey: getGroqKey,
        fetch: (url, init) => fetch(url, init as RequestInit),
        languages: recording.languages,
        fileOf: recording.fileOf,
        hint: recording.transcriptionHint,
      }),
      fill: createGroqFormFiller({ getKey: getGroqKey, fetch: (url, init) => fetch(url, init) }),
      classify: createGroqClassifier({ getKey: getGroqKey, fetch: (url, init) => fetch(url, init) }),
      saveKey: (key) => secrets.set(GROQ_KEY, key),
      hasKey: async () => !!(await getGroqKey()),
    };
  }
  return {
    ...recording,
    transcribe: createOpenAiTranscriber({
      getKey,
      fetch: (url, init) => fetch(url, init as RequestInit),
      languages: recording.languages,
      fileOf: recording.fileOf,
      hint: recording.transcriptionHint,
    }),
    fill: createOpenAiFormFiller({
      getKey,
      model: async () => (await openAiAgent())?.settings.model ?? DEFAULT_MODELS.openai,
      fetch: (url, init) => fetch(url, init),
    }),
    classify: createOpenAiClassifier({
      getKey,
      model: async () => (await openAiAgent())?.settings.model ?? DEFAULT_MODELS.openai,
      fetch: (url, init) => fetch(url, init),
    }),
    async saveKey(key) {
      const agent = await openAiAgent();
      if (!agent) return secrets.set(VOICE_KEY, key);
      await kv.set(SETTINGS_KEY, agent.settings);
      await secrets.set(SECRET_KEY, key);
    },
  };
}

function UpdateBanner({ updates, strings }: { updates: UpdatesView; strings: ShellStrings }) {
  if (updates.status === 'downloading') {
    const pct = updates.progress === undefined ? '' : ` ${Math.round(updates.progress * 100)}%`;
    return <Text style={styles.notice}>{`${strings.updateDownloading}${pct}`}</Text>;
  }
  if (updates.status === 'ready') {
    return (
      <View style={styles.updateRow}>
        <Text style={styles.updateText}>{strings.updateReady}</Text>
        <SmallButton label={strings.restart} onPress={() => void updates.restart()} />
      </View>
    );
  }
  if (updates.status === 'error') return <Text style={styles.notice}>{`${strings.updateError} ${updates.error ?? ''}`}</Text>;
  return null;
}

function AgentScreen(props: {
  updates: UpdatesView | null;
  onUserCheck: () => void;
  nativeUpdate: NativeUpdate | null;
  history: History<UserLayer>;
  setHistory: (h: History<UserLayer>) => void;
  booted: Booted;
  services: PlatformServices;
  appGuide?: string;
  actions: AppActions;
  strings: ShellStrings;
  ai?: AiSettings;
  onBack: () => void;
}) {
  const { booted, services, strings } = props;
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkedByUser, setCheckedByUser] = useState(false);
  // Tools run while the agent works; they must see the latest history, not the one of the last render.
  const historyRef = useRef(props.history);
  useEffect(() => {
    historyRef.current = props.history;
  }, [props.history]);

  useEffect(() => {
    (async () => {
      const loaded = await loadAi(booted.kv, services.secrets, props.ai);
      setSettings(loaded.settings);
      setApiKey(loaded.key);
    })().catch((e: unknown) => setError(String(e)));
  }, [booted, services, props.ai]);

  const send = async () => {
    if (!settings || !apiKey || !input.trim()) return;
    const conversation: AgentMessage[] = [...messages, { role: 'user', content: [{ type: 'text', text: input.trim() }] }];
    setMessages(conversation);
    setInput('');
    setBusy(true);
    setError(null);
    try {
      const tools = createLayerTools({
        getHistory: () => historyRef.current,
        setHistory: (h) => {
          historyRef.current = h;
          props.setHistory(h);
        },
        store: booted.store,
        actions: props.actions,
      });
      const result = await runAgent({
        provider: services.createProvider(settings, apiKey),
        system: layerAgentSystemPrompt(props.appGuide),
        tools,
        messages: conversation,
      });
      setMessages(result.messages);
      if (result.stop === 'max_tokens') setError(strings.cutOff);
      if (result.stop === 'refusal') setError(strings.refused);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <SmallButton label={strings.back} onPress={props.onBack} />
        <View style={styles.spacer} />
        {props.history.accepted.length > 1 && (
          <SmallButton label={strings.undo} onPress={() => props.setHistory(undo(props.history))} />
        )}
      </View>
      {props.updates && (
        <View style={styles.updateRow}>
          <SmallButton
            label={strings.checkUpdates}
            disabled={props.updates.status === 'checking' || props.updates.status === 'downloading'}
            onPress={() => {
              setCheckedByUser(true);
              props.onUserCheck();
              void props.updates?.check();
            }}
          />
          {/* "Up to date" would contradict the link to a newer APK shown below. */}
          <Text style={styles.hint}>{updateStatusText(props.updates, checkedByUser && !props.nativeUpdate, strings)}</Text>
          {props.updates.version && <Text style={styles.hint}>{`${strings.version} ${props.updates.version}`}</Text>}
        </View>
      )}
      <NativeUpdateRow update={props.nativeUpdate} strings={strings} />
      {services.voice?.service === 'groq' && <GroqKeyRow secrets={services.secrets} strings={strings} />}
      {settings && apiKey === null ? (
        <SettingsForm
          initial={settings}
          fixed={props.ai !== undefined}
          strings={strings}
          onSave={async (s, key) => {
            await booted.kv.set(SETTINGS_KEY, s);
            await services.secrets.set(SECRET_KEY, key);
            setSettings(s);
            setApiKey(key);
          }}
        />
      ) : (
        <>
          <ScrollView contentContainerStyle={styles.chat}>
            {messages.flatMap((m, i) =>
              m.content.flatMap((b, j) =>
                b.type === 'text' ? (
                  [
                    <Text key={`${i}-${j}`} style={m.role === 'user' ? styles.userMsg : styles.agentMsg}>
                      {b.text}
                    </Text>,
                  ]
                ) : []
              )
            )}
            {busy && <Text style={styles.hint}>{strings.thinking}</Text>}
            {error && <Text style={styles.failure}>{error}</Text>}
          </ScrollView>
          <View style={styles.composer}>
            <TextInput
              accessibilityLabel={strings.message}
              value={input}
              onChangeText={setInput}
              multiline
              style={styles.input}
            />
            <SmallButton label={strings.send} onPress={send} disabled={busy || !input.trim()} />
          </View>
        </>
      )}
    </View>
  );
}

/** The version a persisted history was showing, before restore stepped back over invalid ones. */
function storedActive(raw: unknown): unknown {
  const h = raw as { versions?: unknown; accepted?: unknown } | null;
  if (!Array.isArray(h?.versions) || !Array.isArray(h.accepted)) return undefined;
  const id = h.accepted.at(-1);
  return typeof id === 'number' ? h.versions[id] : undefined;
}

/** A newer APK than the installed one: say so and offer its download. */
function NativeUpdateRow({ update, strings }: { update: NativeUpdate | null; strings: ShellStrings }) {
  if (!update) return null;
  return (
    <View style={styles.updateRow}>
      <Text style={styles.updateText}>{strings.nativeUpdate}</Text>
      <SmallButton label={strings.downloadApp} onPress={() => void Linking.openURL(update.url)} />
    </View>
  );
}

function updateStatusText(u: UpdatesView, checkedByUser: boolean, strings: ShellStrings): string {
  switch (u.status) {
    case 'checking':
      return strings.checkingUpdates;
    case 'downloading':
      return u.progress === undefined ? strings.updateDownloading : `${strings.updateDownloading} ${Math.round(u.progress * 100)}%`;
    case 'ready':
      return strings.updateReady;
    case 'error':
      return `${strings.updateError} ${u.error ?? ''}`;
    case 'unavailable':
      return strings.updatesUnavailable;
    case 'idle':
      return checkedByUser ? strings.upToDate : '';
  }
}

function SettingsForm({
  initial,
  fixed,
  strings,
  onSave,
}: {
  initial: AiSettings;
  fixed: boolean;
  strings: ShellStrings;
  onSave: (s: AiSettings, key: string) => Promise<void>;
}) {
  const [s, setS] = useState(initial);
  const [key, setKey] = useState('');
  const ready = key.trim() !== '' && s.model.trim() !== '' && (s.provider !== 'foundry' || !!s.resource?.trim());
  const pick = (provider: AiSettings['provider']) => {
    if (provider !== s.provider) setS({ ...s, provider, model: DEFAULT_MODELS[provider] });
  };
  return (
    <View style={styles.form}>
      {!fixed && (
        <View style={styles.previewRow}>
          <SmallButton label={strings.claudeApi} selected={s.provider === 'anthropic'} onPress={() => pick('anthropic')} />
          <SmallButton label={strings.foundry} selected={s.provider === 'foundry'} onPress={() => pick('foundry')} />
          <SmallButton label={strings.openai} selected={s.provider === 'openai'} onPress={() => pick('openai')} />
        </View>
      )}
      {!fixed && (
        <>
          <Text style={styles.label}>{strings.model}</Text>
          <TextInput accessibilityLabel={strings.model} value={s.model} onChangeText={(model) => setS({ ...s, model })} style={styles.input} />
        </>
      )}
      {s.provider === 'foundry' && (
        <>
          <Text style={styles.label}>{strings.resource}</Text>
          <TextInput
            accessibilityLabel={strings.resource}
            value={s.resource ?? ''}
            onChangeText={(resource) => setS({ ...s, resource })}
            autoCapitalize="none"
            style={styles.input}
          />
        </>
      )}
      <Text style={styles.label}>{strings.apiKey}</Text>
      <TextInput accessibilityLabel={strings.apiKey} value={key} onChangeText={setKey} secureTextEntry autoCapitalize="none" style={styles.input} />
      <SmallButton label={strings.save} disabled={!ready} onPress={() => onSave(s, key.trim())} />
    </View>
  );
}

/** Dictation's own Groq key, kept apart from the agent's: whether one is saved, and a field to replace it. */
function GroqKeyRow({ secrets, strings }: { secrets: PlatformServices['secrets']; strings: ShellStrings }) {
  const [saved, setSaved] = useState(false);
  const [key, setKey] = useState('');
  useEffect(() => {
    void secrets.get(GROQ_KEY).then((k) => setSaved(!!k));
  }, [secrets]);
  return (
    <View style={styles.form}>
      <Text style={styles.label}>{strings.groqKey}</Text>
      <TextInput
        accessibilityLabel={strings.groqKey}
        value={key}
        onChangeText={setKey}
        secureTextEntry
        autoCapitalize="none"
        style={styles.input}
      />
      {saved && <Text style={styles.hint}>{strings.groqKeySaved}</Text>}
      <SmallButton
        label={strings.groqKeySave}
        disabled={!key.trim()}
        onPress={() => {
          void secrets.set(GROQ_KEY, key.trim()).then(
            () => setSaved(true),
            () => setSaved(false)
          );
          setKey('');
        }}
      />
    </View>
  );
}

function SmallButton({
  label,
  onPress,
  disabled,
  selected,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, selected: !!selected }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.small, selected && styles.smallOn, disabled && styles.disabled]}>
      <Text style={selected ? styles.smallTextOn : styles.smallText}>{label}</Text>
    </Pressable>
  );
}

const ACCENT = '#2f6fdf';
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f6f7f9' },
  loading: { padding: 24, fontSize: 16, color: '#666' },
  failure: { padding: 16, fontSize: 14, color: '#b3261e' },
  bar: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, paddingHorizontal: 12, paddingTop: 8 },
  spacer: { flex: 1 },
  notice: { width: '100%', fontSize: 13, color: '#8a5a00', backgroundColor: '#fff4d6', padding: 8, borderRadius: 8 },
  previewRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  updateRow: { width: '100%', flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, paddingHorizontal: 12, paddingTop: 8 },
  updateText: { flexShrink: 1, fontSize: 13, color: '#1d4fa8' },
  previewText: { fontSize: 14, fontWeight: '600', color: ACCENT },
  small: { minHeight: 40, paddingHorizontal: 14, borderRadius: 20, borderWidth: 1, borderColor: ACCENT, alignItems: 'center', justifyContent: 'center' },
  smallOn: { backgroundColor: ACCENT },
  smallText: { fontSize: 14, color: ACCENT, fontWeight: '600' },
  smallTextOn: { fontSize: 14, color: '#fff', fontWeight: '600' },
  disabled: { opacity: 0.4 },
  chat: { padding: 16, gap: 10 },
  userMsg: { alignSelf: 'flex-end', backgroundColor: ACCENT, color: '#fff', padding: 10, borderRadius: 12, maxWidth: '85%', fontSize: 15 },
  agentMsg: { alignSelf: 'flex-start', backgroundColor: '#fff', color: '#222', padding: 10, borderRadius: 12, maxWidth: '85%', fontSize: 15 },
  hint: { fontSize: 13, color: '#777' },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 12 },
  input: { flex: 1, minHeight: 44, borderRadius: 8, borderWidth: 1, borderColor: '#ccd', paddingHorizontal: 12, fontSize: 16, backgroundColor: '#fff' },
  form: { padding: 16, gap: 8 },
  label: { fontSize: 14, fontWeight: '600', color: '#333' },
});
