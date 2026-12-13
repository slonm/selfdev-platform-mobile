import { act, fireEvent, render, screen, userEvent, waitFor } from '@testing-library/react-native';
import { Linking, Text } from 'react-native';

import { nodeSqlite } from '../../__fixtures__/node-sqlite';
import { sampleLayer } from '../../__fixtures__/sample-layer';
import type { AssistantMessage, ModelProvider, StopReason } from '../../agent/provider';
import { PLAN_DAYS, type DailyReminder, type Notifier, type OnceReminder } from '../../capabilities/reminders';
import { openKeyValue } from '../../data/sql-store';
import type { SqlDatabase } from '../../data/sql';
import type { UserLayer } from '../../user-layer/document';
import { accept, createHistory, propose } from '../../user-layer/history';
import type { VoiceRecording } from '../../voice/voice';
import { SelfDevApp, type AiSettings, type PlatformServices, type UpdatesView } from '../SelfDevApp';

const layer: UserLayer = {
  ...sampleLayer,
  reminders: [{ id: 'evening', time: '21:00', title: 'Diary' }],
};
const proposed: UserLayer = { ...layer, tabs: [...layer.tabs, { screen: 'history', title: 'Trends' }] };

type Turn = { message: AssistantMessage; stop: StopReason };

function services(db: SqlDatabase, script: Turn[] = []) {
  const scheduled: (DailyReminder | OnceReminder)[][] = [];
  const secrets = new Map<string, string>();
  const providers: { settings: AiSettings; key: string }[] = [];
  let turn = 0;
  const notifier: Notifier = {
    async cancelAll() {
      scheduled.push([]);
    },
    async scheduleDaily(r) {
      scheduled.at(-1)!.push(r);
    },
    async scheduleOnce(r) {
      scheduled.at(-1)!.push(r);
    },
  };
  const s: PlatformServices = {
    openDatabase: async () => db,
    notifier,
    secrets: {
      get: async (k) => secrets.get(k) ?? null,
      set: async (k, v) => void secrets.set(k, v),
    },
    createProvider(settings, key): ModelProvider {
      providers.push({ settings, key });
      return { complete: async () => script[turn++] ?? { message: { role: 'assistant', content: [] }, stop: 'end' } };
    },
  };
  return { services: s, scheduled, secrets, providers };
}

const proposeTurn: Turn = {
  message: { role: 'assistant', content: [{ type: 'tool_call', id: 't1', name: 'propose_layer', input: { layer: proposed } }] },
  stop: 'tool_calls',
};
const doneTurn: Turn = { message: { role: 'assistant', content: [{ type: 'text', text: 'Added a Trends tab.' }] }, stop: 'end' };

const dictated: UserLayer = {
  ...layer,
  collections: { diary: { fields: { ...layer.collections.diary!.fields, noteAudio: { type: 'text' } } } },
  screens: {
    ...layer.screens,
    today: {
      title: 'Today',
      body: [
        { type: 'form', collection: 'diary', submitLabel: 'Save', fields: [{ type: 'textInput', field: 'note', label: 'Note', audioField: 'noteAudio' }] },
      ],
    },
  },
};

const storied: UserLayer = {
  ...dictated,
  collections: { diary: { fields: { ...dictated.collections.diary!.fields, story: { type: 'text' } } } },
  screens: {
    ...dictated.screens,
    today: {
      title: 'Today',
      body: [
        {
          type: 'form',
          collection: 'diary',
          submitLabel: 'Save',
          fields: [
            { type: 'textInput', field: 'story', label: 'Story', fillsForm: true },
            { type: 'textInput', field: 'note', label: 'Note' },
          ],
        },
      ],
    },
  },
};

function recording(): VoiceRecording {
  const recorder = { start: async () => {}, stop: async () => 'file:///audio/1.m4a', cancel: async () => {} };
  return { useRecorder: () => recorder, discard: async () => {} };
}

const transcribed = (text: string) => ({ ok: true, status: 200, json: async () => ({ text }) }) as unknown as Response;
const sentKey = (spy: jest.SpyInstance) => (spy.mock.calls.at(-1)?.[1] as { headers: Record<string, string> }).headers.Authorization;

async function savedHistory(db: SqlDatabase) {
  return (await openKeyValue(db)).get('layer-history') as Promise<{ unfinishedLaunches: number; accepted: number[] }>;
}

async function askAgent(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.press(screen.getByRole('button', { name: 'AI' }));
  await user.type(screen.getByLabelText('Message'), text);
  await user.press(screen.getByRole('button', { name: 'Send' }));
}

describe('app updates', () => {
  function withUpdates(view: Partial<UpdatesView>) {
    const calls: string[] = [];
    const s = services(nodeSqlite());
    const updates: UpdatesView = {
      status: 'idle',
      check: async () => void calls.push('check'),
      restart: async () => void calls.push('restart'),
      ...view,
    };
    s.services.useUpdates = () => updates;
    return { s, calls };
  }

  it('shows download progress of a found update', async () => {
    const { s } = withUpdates({ status: 'downloading', progress: 0.42 });

    await render(<SelfDevApp defaultLayer={layer} services={s.services} />);

    expect(await screen.findByText(/42%/)).toBeOnTheScreen();
  });

  it('asks to restart once a late update is downloaded, and restarts on request', async () => {
    const { s, calls } = withUpdates({ status: 'ready' });
    const user = userEvent.setup();
    await render(<SelfDevApp defaultLayer={layer} services={s.services} autoRestartWindowMs={0} />);

    await user.press(await screen.findByRole('button', { name: 'Restart' }));

    expect(calls).toEqual(['restart']);
  });

  it('checks for updates on request from the AI screen and reports an up-to-date app', async () => {
    const { s, calls } = withUpdates({ status: 'idle' });
    const user = userEvent.setup();
    await render(<SelfDevApp defaultLayer={layer} services={s.services} />);
    await user.press(await screen.findByRole('button', { name: 'AI' }));

    await user.press(screen.getByRole('button', { name: 'Check for updates' }));

    expect(calls).toEqual(['check']);
    expect(await screen.findByText('The latest version is installed')).toBeOnTheScreen();
  });

  describe('a newer native build (APK), which over-the-air updates cannot deliver', () => {
    const APK = 'https://example.invalid/new.apk';

    it('is announced on the main screen with a download link', async () => {
      const opened = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
      const user = userEvent.setup();
      await render(
        <SelfDevApp defaultLayer={layer} services={services(nodeSqlite()).services} checkNativeUpdate={async () => ({ url: APK })} />
      );

      await user.press(await screen.findByRole('button', { name: 'Download app' }));

      expect(screen.getByText('A new version of the app is available')).toBeOnTheScreen();
      expect(opened).toHaveBeenCalledWith(APK);
      opened.mockRestore();
    });

    it('is looked for again by "Check for updates" and offered there', async () => {
      const { s } = withUpdates({ status: 'idle' });
      let available: { url: string } | null = null;
      const user = userEvent.setup();
      await render(<SelfDevApp defaultLayer={layer} services={s.services} checkNativeUpdate={async () => available} />);
      await user.press(await screen.findByRole('button', { name: 'AI' }));
      expect(screen.queryByRole('button', { name: 'Download app' })).toBeNull();

      available = { url: APK };
      await user.press(screen.getByRole('button', { name: 'Check for updates' }));

      expect(await screen.findByRole('button', { name: 'Download app' })).toBeOnTheScreen();
    });

    it('does not call the app up to date next to the link to a newer one', async () => {
      const { s } = withUpdates({ status: 'idle' });
      const user = userEvent.setup();
      await render(<SelfDevApp defaultLayer={layer} services={s.services} checkNativeUpdate={async () => ({ url: APK })} />);
      await user.press(await screen.findByRole('button', { name: 'AI' }));

      await user.press(screen.getByRole('button', { name: 'Check for updates' }));

      expect(await screen.findByRole('button', { name: 'Download app' })).toBeOnTheScreen();
      expect(screen.queryByText('The latest version is installed')).toBeNull();
    });

    it('shows nothing when the installed build is the newest', async () => {
      await render(
        <SelfDevApp defaultLayer={layer} services={services(nodeSqlite()).services} checkNativeUpdate={async () => null} />
      );
      await screen.findByRole('header', { name: 'Today' });

      expect(screen.queryByText('A new version of the app is available')).toBeNull();
    });
  });

  it('shows why a check failed', async () => {
    const { s } = withUpdates({ status: 'error', error: 'network down' });

    await render(<SelfDevApp defaultLayer={layer} services={s.services} />);

    expect(await screen.findByText(/network down/)).toBeOnTheScreen();
  });

  describe('automatic restart', () => {
    /** An update service whose status the test moves, like expo-updates does on its own. */
    function liveUpdates() {
      const calls: string[] = [];
      let status: UpdatesView['status'] = 'idle';
      const s = services(nodeSqlite());
      s.services.useUpdates = () => ({
        status,
        check: async () => void calls.push('check'),
        restart: async () => void calls.push('restart'),
      });
      return { s, calls, set: (v: UpdatesView['status']) => (status = v) };
    }

    it('restarts by itself when an update finishes downloading right after launch', async () => {
      const u = liveUpdates();
      await render(<SelfDevApp defaultLayer={layer} services={u.s.services} autoRestartWindowMs={60_000} />);
      await screen.findByRole('header', { name: 'Today' });

      u.set('ready');
      await screen.rerender(<SelfDevApp defaultLayer={layer} services={u.s.services} autoRestartWindowMs={60_000} />);

      await waitFor(() => expect(u.calls).toEqual(['restart']));
    });

    it('waits for the user when an update arrives later, so nothing typed is lost', async () => {
      const u = liveUpdates();
      await render(<SelfDevApp defaultLayer={layer} services={u.s.services} autoRestartWindowMs={0} />);
      await screen.findByRole('header', { name: 'Today' });

      u.set('ready');
      await screen.rerender(<SelfDevApp defaultLayer={layer} services={u.s.services} autoRestartWindowMs={0} />);

      expect(await screen.findByRole('button', { name: 'Restart' })).toBeOnTheScreen();
      expect(u.calls).toEqual([]);
    });

    it('restarts by itself after an update the user asked for', async () => {
      const u = liveUpdates();
      const user = userEvent.setup();
      await render(<SelfDevApp defaultLayer={layer} services={u.s.services} autoRestartWindowMs={0} />);
      await user.press(await screen.findByRole('button', { name: 'AI' }));
      await user.press(screen.getByRole('button', { name: 'Check for updates' }));

      u.set('ready');
      await screen.rerender(<SelfDevApp defaultLayer={layer} services={u.s.services} autoRestartWindowMs={0} />);

      await waitFor(() => expect(u.calls).toEqual(['check', 'restart']));
    });
  });

  it('shows which version of the app is running on the AI screen', async () => {
    const { s } = withUpdates({ status: 'idle', version: '20.10 10:30 · 010a08f4' });
    const user = userEvent.setup();
    await render(<SelfDevApp defaultLayer={layer} services={s.services} />);

    await user.press(await screen.findByRole('button', { name: 'AI' }));

    expect(screen.getByText('Version: 20.10 10:30 · 010a08f4')).toBeOnTheScreen();
  });

  it('offers no update check when the build has no update service', async () => {
    const user = userEvent.setup();
    await render(<SelfDevApp defaultLayer={layer} services={services(nodeSqlite()).services} />);
    await user.press(await screen.findByRole('button', { name: 'AI' }));

    expect(screen.queryByRole('button', { name: 'Check for updates' })).toBeNull();
  });
});

describe('SelfDevApp', () => {
  it('moves its content out from under the on-screen keyboard (Android 15+ no longer resizes edge-to-edge apps)', async () => {
    await render(<SelfDevApp defaultLayer={layer} services={services(nodeSqlite()).services} />);
    await screen.findByRole('header', { name: 'Today' });

    // jest has no keyboard or layout, so the padding itself is verified on the device.
    expect(screen.getByTestId('keyboard-avoiding')).toContainElement(screen.getByTestId('selfdev-root'));
  });

  it("edits list records in the app's words", async () => {
    const user = userEvent.setup();
    await render(
      <SelfDevApp
        defaultLayer={layer}
        services={services(nodeSqlite()).services}
        strings={{ editSave: 'Сохранить', editDelete: 'Удалить', editCancel: 'Отмена' }}
      />
    );
    await user.press(await screen.findByRole('button', { name: 'Mood 3' }));
    await user.press(screen.getByRole('button', { name: 'Save' }));
    await user.press(screen.getByRole('button', { name: 'History' }));

    await user.longPress(screen.getByTestId('list-row'));

    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Удалить' })).toBeOnTheScreen();
  });

  it('boots into the default layer', async () => {
    await render(<SelfDevApp defaultLayer={layer} services={services(nodeSqlite()).services} />);

    expect(await screen.findByRole('header', { name: 'Today' })).toBeOnTheScreen();
  });

  it('says a layer action is running in the app\'s words', async () => {
    const acting: UserLayer = {
      ...layer,
      screens: { ...layer.screens, today: { title: 'Today', body: [{ type: 'action', label: 'Sync', action: 'sync' }] } },
    };
    const actions = { sync: { description: 'x', run: () => new Promise<string>(() => {}) } };
    await render(
      <SelfDevApp
        defaultLayer={acting}
        services={services(nodeSqlite()).services}
        actions={actions}
        strings={{ running: 'Выполняется…' }}
      />
    );

    fireEvent.press(await screen.findByRole('button', { name: 'Sync' }));

    expect(await screen.findByText('Выполняется…')).toBeOnTheScreen();
  });

  it("offers dictation in the app's words when the platform services include voice input", async () => {
    const s = services(nodeSqlite()).services;
    s.voice = recording();
    await render(<SelfDevApp defaultLayer={dictated} services={s} strings={{ dictate: 'Надиктовать' }} />);

    expect(await screen.findByRole('button', { name: 'Надиктовать: Note' })).toBeOnTheScreen();
  });

  it("draws slider inputs with the app's slider when the platform services include one", async () => {
    const slid: UserLayer = {
      ...layer,
      screens: {
        ...layer.screens,
        today: {
          title: 'Today',
          body: [{ type: 'form', collection: 'diary', saveOnChange: true, fields: [{ type: 'slider', field: 'mood', label: 'Mood', min: 0, max: 4 }] }],
        },
      },
    };
    const s = services(nodeSqlite()).services;
    s.slider = ({ label }) => <Text>{`app slider ${label}`}</Text>;
    await render(<SelfDevApp defaultLayer={slid} services={s} />);

    expect(await screen.findByText('app slider Mood')).toBeOnTheScreen();
  });

  it('restores the layer saved by an earlier run', async () => {
    const db = nodeSqlite();
    await (await openKeyValue(db)).set('layer-history', accept(propose(createHistory(layer), proposed)));

    await render(<SelfDevApp defaultLayer={layer} services={services(db).services} />);

    expect(await screen.findByRole('tab', { name: 'Trends' })).toBeOnTheScreen();
  });

  it('brings a new default layer from an app update to an install that never changed its layer', async () => {
    const db = nodeSqlite();
    await (await openKeyValue(db)).set('layer-history', createHistory(layer));

    await render(<SelfDevApp defaultLayer={proposed} services={services(db).services} />);

    expect(await screen.findByRole('tab', { name: 'Trends' })).toBeOnTheScreen();
    await waitFor(async () => expect(await (await openKeyValue(db)).get('default-layer')).toEqual(proposed));
  });

  it('switches silently to a new default even when the update removed an action the old one used', async () => {
    // The installed layer and the recorded default both have a button for an action the new build dropped.
    const old: UserLayer = {
      ...layer,
      screens: { ...layer.screens, about: { title: 'About', body: [{ type: 'action', label: 'Drive', action: 'connectDrive' }] } },
    };
    // An earlier default came first, then an update brought `old` in; restore steps back over it.
    const db = nodeSqlite();
    const kv = await openKeyValue(db);
    await kv.set('layer-history', accept(propose(createHistory(layer), old)));
    await kv.set('default-layer', old);

    await render(<SelfDevApp defaultLayer={proposed} services={services(db).services} />);

    expect(await screen.findByRole('tab', { name: 'Trends' })).toBeOnTheScreen();
    expect(screen.queryByText('Preview')).toBeNull();
  });

  it('counts a launch as complete once the screen has been laid out', async () => {
    const db = nodeSqlite();
    await render(<SelfDevApp defaultLayer={layer} services={services(db).services} />);
    await screen.findByRole('header', { name: 'Today' });
    await waitFor(async () => expect((await savedHistory(db)).unfinishedLaunches).toBe(1));

    fireEvent(screen.getByTestId('selfdev-root'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } } });

    await waitFor(async () => expect((await savedHistory(db)).unfinishedLaunches).toBe(0));
  });

  it('shows the last working version with a notice after repeated crashes', async () => {
    const db = nodeSqlite();
    const crashing = { ...accept(propose(createHistory(layer), proposed)), lastGood: 0, unfinishedLaunches: 2 };
    await (await openKeyValue(db)).set('layer-history', crashing);

    await render(<SelfDevApp defaultLayer={layer} services={services(db).services} />);

    expect(await screen.findByText(/Safe mode/)).toBeOnTheScreen();
    expect(screen.queryByRole('tab', { name: 'Trends' })).toBeNull();
  });

  it('schedules the reminders of the rendered layer', async () => {
    const s = services(nodeSqlite());
    await render(<SelfDevApp defaultLayer={layer} services={s.services} />);

    await waitFor(() => expect(s.scheduled.at(-1)).toEqual([{ id: 'evening', hour: 21, minute: 0, title: 'Diary', body: undefined }]));
  });

  describe('actions the layer runs when the app opens', () => {
    function opening() {
      const foreground = new Set<() => void>();
      const s = services(nodeSqlite());
      s.services.onForeground = (listener) => {
        foreground.add(listener);
        return () => foreground.delete(listener);
      };
      const runs: number[] = [];
      const actions = {
        logWeather: {
          description: 'x',
          run: async (ctx: { store: { list(c: string): readonly unknown[] } }) => {
            runs.push(ctx.store.list('diary').length);
            return 'logged';
          },
        },
      };
      return { s, runs, actions, comeBack: () => foreground.forEach((l) => l()) };
    }

    it('runs them once the app has started, with the data store', async () => {
      const { s, runs, actions } = opening();
      await render(<SelfDevApp defaultLayer={{ ...layer, onOpen: ['logWeather'] }} services={s.services} actions={actions} />);

      await waitFor(() => expect(runs).toEqual([0]));
    });

    it('gives them the layer and a database snapshot from the platform services', async () => {
      const db = nodeSqlite();
      const s = services(db);
      const snapshotted: unknown[] = [];
      s.services.snapshotDatabase = async (d) => {
        snapshotted.push(d);
        return 'file:///cache/snapshot.db';
      };
      const seen: unknown[] = [];
      const actions = {
        backup: {
          description: 'x',
          run: async (ctx: { layer?: UserLayer; snapshotDatabase?: () => Promise<string> }) => {
            seen.push(ctx.layer?.onOpen, await ctx.snapshotDatabase?.());
          },
        },
      };
      await render(<SelfDevApp defaultLayer={{ ...layer, onOpen: ['backup'] }} services={s.services} actions={actions} />);

      await waitFor(() => expect(seen).toEqual([['backup'], 'file:///cache/snapshot.db']));
      expect(snapshotted).toEqual([db]);
    });

    it('runs them again when the app comes back to the foreground after a while', async () => {
      const { s, runs, actions, comeBack } = opening();
      await render(
        <SelfDevApp defaultLayer={{ ...layer, onOpen: ['logWeather'] }} services={s.services} actions={actions} onOpenIntervalMs={0} />
      );
      await waitFor(() => expect(runs).toHaveLength(1));

      comeBack();

      await waitFor(() => expect(runs).toHaveLength(2));
    });

    it('does not rerun them for a moment away, e.g. a permission dialog, which would loop', async () => {
      const { s, runs, actions, comeBack } = opening();
      await render(
        <SelfDevApp defaultLayer={{ ...layer, onOpen: ['logWeather'] }} services={s.services} actions={actions} onOpenIntervalMs={600_000} />
      );
      await waitFor(() => expect(runs).toHaveLength(1));

      comeBack();
      comeBack();
      await new Promise((r) => setTimeout(r, 50));

      expect(runs).toHaveLength(1);
    });
  });

  it('drops the coming reminder once the form it asks for is saved', async () => {
    // A 24-hour window always holds a record saved now, whatever the time of day the test runs.
    const skipping: UserLayer = {
      ...layer,
      reminders: [{ id: 'evening', time: '21:00', title: 'Diary', skipIfRecorded: { collection: 'diary', withinHours: 24 } }],
    };
    const s = services(nodeSqlite());
    await render(<SelfDevApp defaultLayer={skipping} services={s.services} />);
    await waitFor(() => expect(s.scheduled.at(-1)).toHaveLength(PLAN_DAYS));
    const coming = s.scheduled.at(-1)![0];

    await fireEvent.press(await screen.findByRole('button', { name: 'Mood 3' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(s.scheduled.at(-1)).toHaveLength(PLAN_DAYS - 1));
    expect(s.scheduled.at(-1)).not.toContainEqual(coming);
  });

  describe('a tapped reminder', () => {
    function tapping() {
      const listeners = new Set<(screen: string) => void>();
      const s = services(nodeSqlite());
      s.services.onNotificationOpen = (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      };
      return { s, tap: (id: string) => act(() => listeners.forEach((l) => l(id))) };
    }

    it('opens the screen the reminder names', async () => {
      const { s, tap } = tapping();
      await render(<SelfDevApp defaultLayer={layer} services={s.services} />);
      await screen.findByRole('header', { name: 'Today' });

      await tap('history');

      expect(await screen.findByRole('header', { name: 'History' })).toBeOnTheScreen();
    });

    it('does not open it again when the person comes back from the AI screen later', async () => {
      const { s, tap } = tapping();
      await render(<SelfDevApp defaultLayer={layer} services={s.services} />);
      await screen.findByRole('header', { name: 'Today' });
      await tap('history');
      await screen.findByRole('header', { name: 'History' });

      await fireEvent.press(screen.getByRole('button', { name: 'AI' }));
      await fireEvent.press(await screen.findByRole('button', { name: 'Back' }));

      expect(await screen.findByRole('header', { name: 'Today' })).toBeOnTheScreen();
    });

    it('leaves the AI screen for it', async () => {
      const { s, tap } = tapping();
      await render(<SelfDevApp defaultLayer={layer} services={s.services} />);
      await fireEvent.press(await screen.findByRole('button', { name: 'AI' }));

      await tap('history');

      expect(await screen.findByRole('header', { name: 'History' })).toBeOnTheScreen();
    });
  });

  it('asks for an API key before the agent can work, and keeps it in secret storage', async () => {
    const s = services(nodeSqlite());
    const user = userEvent.setup();
    await render(<SelfDevApp defaultLayer={layer} services={s.services} />);
    await user.press(await screen.findByRole('button', { name: 'AI' }));

    await user.type(screen.getByLabelText('API key'), 'sk-test');
    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(s.secrets.get('ai-api-key')).toBe('sk-test');
    expect(screen.getByLabelText('Message')).toBeOnTheScreen();
  });

  it('offers OpenAI as a model service, with its own default model', async () => {
    const s = services(nodeSqlite());
    const user = userEvent.setup();
    await render(<SelfDevApp defaultLayer={layer} services={s.services} />);
    await user.press(await screen.findByRole('button', { name: 'AI' }));

    await user.press(screen.getByRole('button', { name: 'OpenAI' }));

    expect(screen.getByLabelText('Model')).toHaveDisplayValue('gpt-6.2-sol');
  });

  it('keeps a typed model when the chosen service is tapped again', async () => {
    const user = userEvent.setup();
    await render(<SelfDevApp defaultLayer={layer} services={services(nodeSqlite()).services} />);
    await user.press(await screen.findByRole('button', { name: 'AI' }));

    await user.clear(screen.getByLabelText('Model'));
    await user.type(screen.getByLabelText('Model'), 'claude-opus-5-5');
    await user.press(screen.getByRole('button', { name: 'Claude API' }));

    expect(screen.getByLabelText('Model')).toHaveDisplayValue('claude-opus-5-5');
  });

  describe('an app that names its model service', () => {
    const openai: AiSettings = { provider: 'openai', model: 'gpt-6.2-sol' };
    let fetchSpy: jest.SpyInstance;
    beforeEach(() => {
      fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(transcribed('walked'));
    });
    afterEach(() => fetchSpy.mockRestore());

    async function start(s: ReturnType<typeof services>, opts: { settings?: AiSettings; key?: string } = {}) {
      const db = nodeSqlite();
      if (opts.settings) await (await openKeyValue(db)).set('ai-settings', opts.settings);
      if (opts.key) s.secrets.set('ai-api-key', opts.key);
      s.services.openDatabase = async () => db;
      s.services.voice = recording();
      const user = userEvent.setup();
      await render(<SelfDevApp defaultLayer={dictated} services={s.services} ai={openai} />);
      await screen.findByRole('header', { name: 'Today' });
      return user;
    }

    it('asks only for the key and talks to that service', async () => {
      const s = services(nodeSqlite(), [doneTurn]);
      const user = await start(s);

      await user.press(screen.getByRole('button', { name: 'AI' }));
      expect(screen.queryByRole('button', { name: 'Claude API' })).toBeNull();
      expect(screen.queryByLabelText('Model')).toBeNull();
      await user.type(screen.getByLabelText('API key'), 'sk-open');
      await user.press(screen.getByRole('button', { name: 'Save' }));
      await user.type(screen.getByLabelText('Message'), 'hi');
      await user.press(screen.getByRole('button', { name: 'Send' }));

      await screen.findByText('Added a Trends tab.');
      expect(s.providers).toEqual([{ settings: openai, key: 'sk-open' }]);
    });

    it("uses the app's model over one saved before", async () => {
      const s = services(nodeSqlite(), [doneTurn]);
      const user = await start(s, { settings: { provider: 'openai', model: 'gpt-6-luna' }, key: 'sk-open' });

      await askAgent(user, 'hi');

      await screen.findByText('Added a Trends tab.');
      expect(s.providers).toEqual([{ settings: openai, key: 'sk-open' }]);
    });

    it('asks for a new key when the saved one belongs to another service', async () => {
      const user = await start(services(nodeSqlite()), {
        settings: { provider: 'foundry', model: 'claude-sonnet-5-5', resource: 'my-resource' },
        key: 'sk-azure',
      });

      await user.press(screen.getByRole('button', { name: 'AI' }));

      expect(screen.getByLabelText('API key')).toBeOnTheScreen();
    });

    it("transcribes dictation with the chat's OpenAI key", async () => {
      const user = await start(services(nodeSqlite()), { settings: openai, key: 'sk-open' });

      await user.press(screen.getByRole('button', { name: 'Dictate: Note' }));
      await user.press(screen.getByRole('button', { name: 'Stop: Note' }));

      await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('walked'));
      expect(sentKey(fetchSpy)).toBe('Bearer sk-open');
    });

    it("sorts one free answer into the form with the chat's OpenAI key and model", async () => {
      const answer = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"note":"walked"}' }] }] };
      fetchSpy.mockResolvedValue({ ok: true, status: 200, json: async () => answer } as unknown as Response);
      const db = nodeSqlite();
      await (await openKeyValue(db)).set('ai-settings', { provider: 'openai', model: 'gpt-6-luna' });
      const s = services(db);
      s.secrets.set('ai-api-key', 'sk-open');
      s.services.voice = recording();
      const user = userEvent.setup();
      await render(<SelfDevApp defaultLayer={storied} services={s.services} />);

      await user.type(await screen.findByLabelText('Story'), 'Went for a walk.');
      await user.press(screen.getByRole('button', { name: 'Sort into questions: Story' }));

      await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('walked'));
      expect(sentKey(fetchSpy)).toBe('Bearer sk-open');
      expect(JSON.parse(fetchSpy.mock.calls.at(-1)![1].body as string).model).toBe('gpt-6-luna');
    });

    it('makes a key entered for dictation the chat key too', async () => {
      const s = services(nodeSqlite());
      const user = await start(s, { settings: { provider: 'anthropic', model: 'claude-sonnet-5-5' }, key: 'sk-ant' });

      await user.press(screen.getByRole('button', { name: 'Dictate: Note' }));
      await user.press(screen.getByRole('button', { name: 'Stop: Note' }));
      await user.type(await screen.findByLabelText('OpenAI API key for transcription'), 'sk-new');
      await user.press(screen.getByRole('button', { name: 'Save key' }));
      await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('walked'));
      await user.press(screen.getByRole('button', { name: 'AI' }));

      expect(sentKey(fetchSpy)).toBe('Bearer sk-new');
      await user.type(await screen.findByLabelText('Message'), 'hi');
      await user.press(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(s.providers).toEqual([{ settings: openai, key: 'sk-new' }]));
    });
  });

  it('keeps a separate OpenAI key for dictation when the chat uses another service', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(transcribed('walked'));
    const s = services(nodeSqlite());
    s.secrets.set('ai-api-key', 'sk-ant');
    s.services.voice = recording();
    const user = userEvent.setup();
    await render(<SelfDevApp defaultLayer={dictated} services={s.services} />);

    await user.press(await screen.findByRole('button', { name: 'Dictate: Note' }));
    await user.press(screen.getByRole('button', { name: 'Stop: Note' }));
    await user.type(await screen.findByLabelText('OpenAI API key for transcription'), 'sk-voice');
    await user.press(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('walked'));

    expect(s.secrets.get('ai-api-key')).toBe('sk-ant');
    expect(sentKey(fetchSpy)).toBe('Bearer sk-voice');
    fetchSpy.mockRestore();
  });

  it("transcribes through Groq with Groq's own key when the app chooses it, even while the chat uses OpenAI", async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(transcribed('walked'));
    const db = nodeSqlite();
    await (await openKeyValue(db)).set('ai-settings', { provider: 'openai', model: 'gpt-6.2-sol' });
    const s = services(db);
    s.secrets.set('ai-api-key', 'sk-open');
    const fileOf = jest.fn(() => ({ bytes: async () => new Uint8Array([1]) }));
    s.services.voice = { ...recording(), service: 'groq', fileOf };
    const user = userEvent.setup();
    await render(<SelfDevApp defaultLayer={dictated} services={s.services} />);

    await user.press(await screen.findByRole('button', { name: 'Dictate: Note' }));
    expect(await screen.findByText('No Groq API key: enter it on the AI screen.')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Groq API key')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Transcribe again: Note' })).toBeNull();
    await user.press(screen.getByRole('button', { name: 'AI' }));
    await user.type(screen.getByLabelText('Groq API key'), 'gsk-new');
    await user.press(screen.getByRole('button', { name: 'Save Groq key' }));
    expect(await screen.findByText('Groq key saved')).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Back' }));
    await user.press(await screen.findByRole('button', { name: 'Dictate: Note' }));
    await user.press(screen.getByRole('button', { name: 'Stop: Note' }));
    await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('walked'));

    expect(fetchSpy.mock.calls.at(-1)![0]).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(sentKey(fetchSpy)).toBe('Bearer gsk-new');
    expect(fileOf).toHaveBeenCalledWith('file:///audio/1.m4a');
    expect(s.secrets.get('groq-api-key')).toBe('gsk-new');
    expect(s.secrets.get('ai-api-key')).toBe('sk-open');
    fetchSpy.mockRestore();
  });

  it("sorts a free answer through Groq with Groq's key when the app chooses it", async () => {
    const answer = { choices: [{ message: { content: '{"note":"walked"}' } }] };
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => answer } as unknown as Response);
    const s = services(nodeSqlite());
    s.secrets.set('groq-api-key', 'gsk-1');
    s.services.voice = { ...recording(), service: 'groq' };
    const user = userEvent.setup();
    await render(<SelfDevApp defaultLayer={storied} services={s.services} />);

    await user.type(await screen.findByLabelText('Story'), 'Went for a walk.');
    await user.press(screen.getByRole('button', { name: 'Sort into questions: Story' }));

    await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('walked'));
    expect(fetchSpy.mock.calls.at(-1)![0]).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(sentKey(fetchSpy)).toBe('Bearer gsk-1');
    fetchSpy.mockRestore();
  });

  it('says so when the answer was cut off or refused, instead of showing nothing', async () => {
    const cut: Turn = { message: { role: 'assistant', content: [] }, stop: 'max_tokens' };
    const refused: Turn = { message: { role: 'assistant', content: [] }, stop: 'refusal' };
    const s = services(nodeSqlite(), [cut, refused]);
    s.secrets.set('ai-api-key', 'sk-test');
    const user = userEvent.setup();
    await render(<SelfDevApp defaultLayer={layer} services={s.services} />);
    await screen.findByRole('header', { name: 'Today' });

    await askAgent(user, 'rebuild everything');
    expect(await screen.findByText('The answer was cut off before it was finished.')).toBeOnTheScreen();
    await user.type(screen.getByLabelText('Message'), 'again');
    await user.press(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('The model declined to answer.')).toBeOnTheScreen();
  });

  describe('with a configured agent', () => {
    async function setup() {
      const db = nodeSqlite();
      const s = services(db, [proposeTurn, doneTurn]);
      s.secrets.set('ai-api-key', 'sk-test');
      const user = userEvent.setup();
      await render(<SelfDevApp defaultLayer={layer} services={s.services} appGuide="A mood diary." />);
      await screen.findByRole('header', { name: 'Today' });
      return { db, s, user };
    }

    it('shows the agent reply and previews its proposal', async () => {
      const { user } = await setup();

      await askAgent(user, 'add a trends tab');

      expect(await screen.findByText('Added a Trends tab.')).toBeOnTheScreen();
      await user.press(screen.getByRole('button', { name: 'Back' }));
      expect(screen.getByText('Preview')).toBeOnTheScreen();
      expect(screen.getByRole('tab', { name: 'Trends' })).toBeOnTheScreen();
    });

    it('creates the provider from the saved settings and key', async () => {
      const { s, user } = await setup();

      await askAgent(user, 'hi');

      await waitFor(() => expect(s.providers[0]).toEqual({ settings: expect.objectContaining({ provider: 'anthropic' }), key: 'sk-test' }));
    });

    it('keeps an accepted proposal across restarts', async () => {
      const { db, user } = await setup();
      await askAgent(user, 'add a trends tab');
      await screen.findByText('Added a Trends tab.');
      await user.press(screen.getByRole('button', { name: 'Back' }));

      await user.press(screen.getByRole('button', { name: 'Accept' }));

      expect(screen.queryByText('Preview')).toBeNull();
      await waitFor(async () => expect((await savedHistory(db)).accepted).toHaveLength(2));
    });

    it('returns to the previous layer when the proposal is discarded', async () => {
      const { user } = await setup();
      await askAgent(user, 'add a trends tab');
      await screen.findByText('Added a Trends tab.');
      await user.press(screen.getByRole('button', { name: 'Back' }));

      await user.press(screen.getByRole('button', { name: 'Discard' }));

      expect(screen.queryByRole('tab', { name: 'Trends' })).toBeNull();
    });

    it('undoes an accepted change', async () => {
      const { user } = await setup();
      await askAgent(user, 'add a trends tab');
      await screen.findByText('Added a Trends tab.');
      await user.press(screen.getByRole('button', { name: 'Back' }));
      await user.press(screen.getByRole('button', { name: 'Accept' }));

      await user.press(screen.getByRole('button', { name: 'AI' }));
      await user.press(screen.getByRole('button', { name: 'Undo last change' }));
      await user.press(screen.getByRole('button', { name: 'Back' }));

      expect(screen.queryByRole('tab', { name: 'Trends' })).toBeNull();
    });
  });
});
