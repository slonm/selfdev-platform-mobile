import { act, fireEvent, render, screen, userEvent, waitFor } from '@testing-library/react-native';

import { createMemoryStore } from '../../data/memory-store';
import type { UserLayer } from '../../user-layer/document';
import { InvalidVoiceKeyError, MissingVoiceKeyError } from '../../voice/openai-transcribe';
import type { FillAnswers, FillQuestion } from '../../voice/openai-fill';
import type { VoiceInput } from '../../voice/voice';
import { LayerView } from '../LayerView';

const layer: UserLayer = {
  schemaVersion: 1,
  collections: { diary: { fields: { mood: { type: 'number' }, note: { type: 'text' }, noteAudio: { type: 'text' } } } },
  screens: {
    today: {
      title: 'Today',
      body: [
        {
          type: 'form',
          collection: 'diary',
          submitLabel: 'Save',
          fields: [
            { type: 'scale', field: 'mood', label: 'Mood', min: 0, max: 4 },
            { type: 'textInput', field: 'note', label: 'Note', multiline: true, audioField: 'noteAudio' },
          ],
        },
      ],
    },
  },
  tabs: [{ screen: 'today', title: 'Today' }],
};

const labels = {
  dictate: 'Dictate',
  stop: 'Stop',
  transcribing: 'Transcribing…',
  retry: 'Transcribe again',
  keyPrompt: 'OpenAI key',
  keySave: 'Save key',
  sort: 'Sort into questions',
  sorting: 'Sorting…',
};

function fakeVoice(transcripts: (string | Error | Promise<string>)[] = ['walked in the park']) {
  const calls: string[] = [];
  let n = 0;
  const recorder = {
    start: async () => void calls.push('start'),
    stop: async () => {
      calls.push('stop');
      return `file:///audio/${++n}.m4a`;
    },
    cancel: async () => void calls.push('cancel'),
  };
  const voice: VoiceInput = {
    useRecorder: () => recorder,
    transcribe: async (uri) => {
      calls.push(`transcribe ${uri}`);
      const next = transcripts.shift() ?? '';
      if (next instanceof Error) throw next;
      return next;
    },
    saveKey: async (key) => void calls.push(`key ${key}`),
    discard: async (uri) => void calls.push(`discard ${uri}`),
    fill: async () => ({}),
    classify: async () => [],
  };
  return { voice, calls, recorder };
}

async function setup(voice?: VoiceInput) {
  const store = createMemoryStore(() => 1000);
  const user = userEvent.setup();
  const view = await render(<LayerView layer={layer} store={store} voice={voice && { input: voice, labels }} />);
  return { store, user, unmount: view.unmount };
}

/** A promise settled from the test, for a step that is still running. */
function later<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const dictate = () => screen.getByRole('button', { name: 'Dictate: Note' });
const stop = () => screen.getByRole('button', { name: 'Stop: Note' });

describe('dictating into a text input', () => {
  it('offers no dictation when the app gives no voice input', async () => {
    await setup();

    expect(screen.queryByRole('button', { name: 'Dictate: Note' })).toBeNull();
  });

  it('records, then puts the transcript into the field and keeps the recording with the record', async () => {
    const { voice, calls } = fakeVoice();
    const { store, user } = await setup(voice);

    await user.press(dictate());
    await user.press(stop());
    await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('walked in the park'));
    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(calls).toEqual(['start', 'stop', 'transcribe file:///audio/1.m4a']);
    expect(store.list('diary').map((r) => r.values)).toEqual([{ note: 'walked in the park', noteAudio: 'file:///audio/1.m4a' }]);
  });

  it('adds a second dictation after what is already there, typed or dictated', async () => {
    const { voice } = fakeVoice(['then rested']);
    const { store, user } = await setup(voice);

    await user.type(screen.getByLabelText('Note'), 'Walked.');
    await user.press(dictate());
    await user.press(stop());
    await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('Walked. then rested'));
    await user.press(dictate());
    await user.press(stop());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dictate: Note' })).toBeOnTheScreen());
    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(store.list('diary')[0]!.values.noteAudio).toBe('file:///audio/1.m4a\nfile:///audio/2.m4a');
  });

  it('does not save while a recording is running', async () => {
    const { voice } = fakeVoice();
    const { user } = await setup(voice);

    await user.press(screen.getByRole('button', { name: 'Mood 2' }));
    await user.press(dictate());

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('asks for the OpenAI key when none is saved, then transcribes the same recording', async () => {
    const { voice, calls } = fakeVoice([new MissingVoiceKeyError(), 'after the key']);
    const { user } = await setup(voice);

    await user.press(dictate());
    await user.press(stop());
    await user.type(await screen.findByLabelText('OpenAI key'), 'sk-1');
    await user.press(screen.getByRole('button', { name: 'Save key' }));

    await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('after the key'));
    expect(calls).toEqual(['start', 'stop', 'transcribe file:///audio/1.m4a', 'key sk-1', 'transcribe file:///audio/1.m4a']);
  });

  it('asks for a new key when OpenAI refuses the saved one, saying why', async () => {
    const { voice, calls } = fakeVoice([new InvalidVoiceKeyError('OpenAI 401: Incorrect API key provided'), 'with the new key']);
    const { user } = await setup(voice);

    await user.press(dictate());
    await user.press(stop());
    expect(await screen.findByText('OpenAI 401: Incorrect API key provided')).toBeOnTheScreen();
    await user.type(screen.getByLabelText('OpenAI key'), 'sk-2');
    await user.press(screen.getByRole('button', { name: 'Save key' }));

    await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('with the new key'));
    expect(calls).toContain('key sk-2');
  });

  it('does not keep a saved key in the prompt for the next time it is asked', async () => {
    const { voice } = fakeVoice([new MissingVoiceKeyError(), new InvalidVoiceKeyError('OpenAI 401: bad')]);
    const { user } = await setup(voice);

    await user.press(dictate());
    await user.press(stop());
    await user.type(await screen.findByLabelText('OpenAI key'), 'sk-1');
    await user.press(screen.getByRole('button', { name: 'Save key' }));

    expect(await screen.findByLabelText('OpenAI key')).toHaveDisplayValue('');
  });

  it('keeps the recording when the transcription fails, shows why, and transcribes it again on request', async () => {
    const { voice } = fakeVoice([new Error('OpenAI 500: overloaded'), 'second try']);
    const { store, user } = await setup(voice);

    await user.press(dictate());
    await user.press(stop());
    expect(await screen.findByText('OpenAI 500: overloaded')).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Transcribe again: Note' }));
    await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('second try'));
    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(store.list('diary').map((r) => r.values)).toEqual([{ note: 'second try', noteAudio: 'file:///audio/1.m4a' }]);
  });

  it('saves a recording whose transcription failed, so the audio is not lost', async () => {
    const { voice } = fakeVoice([new Error('offline')]);
    const { store, user } = await setup(voice);

    await user.press(dictate());
    await user.press(stop());
    await screen.findByText('offline');
    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(store.list('diary').map((r) => r.values)).toEqual([{ noteAudio: 'file:///audio/1.m4a' }]);
  });

  it('shows why recording could not start', async () => {
    const { voice } = fakeVoice();
    voice.useRecorder = () => ({
      start: async () => Promise.reject(new Error('Microphone permission denied')),
      stop: async () => '',
      cancel: async () => {},
    });
    const { user } = await setup(voice);

    await user.press(dictate());

    expect(await screen.findByText('Microphone permission denied')).toBeOnTheScreen();
    expect(dictate()).toBeOnTheScreen();
  });

  describe('leaving the form', () => {
    it('cancels a running recording', async () => {
      const { voice, calls } = fakeVoice();
      const { user, unmount } = await setup(voice);

      await user.press(dictate());
      await unmount();

      expect(calls).toEqual(['start', 'cancel']);
    });

    it('discards the recordings of a form left unsaved, like its typed text', async () => {
      const { voice, calls } = fakeVoice();
      const { user, unmount } = await setup(voice);

      await user.press(dictate());
      await user.press(stop());
      await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('walked in the park'));
      await unmount();

      expect(calls.at(-1)).toBe('discard file:///audio/1.m4a');
    });

    it('discards a recording whose transcription was still running', async () => {
      const slow = later<string>();
      const { voice, calls } = fakeVoice([slow.promise]);
      const { user, unmount } = await setup(voice);

      await user.press(dictate());
      await user.press(stop());
      await unmount();

      expect(calls).toContain('discard file:///audio/1.m4a');
    });

    it('discards a recording that was still being stopped', async () => {
      const kept = later<string>();
      const { voice, calls, recorder } = fakeVoice();
      recorder.stop = async () => {
        calls.push('stop');
        return kept.promise;
      };
      const { user, unmount } = await setup(voice);

      await user.press(dictate());
      await user.press(stop());
      await unmount();
      await act(async () => kept.resolve('file:///audio/late.m4a'));

      expect(calls).toContain('discard file:///audio/late.m4a');
      expect(calls.filter((c) => c.startsWith('transcribe'))).toEqual([]);
    });

    it('keeps the recordings of a saved record', async () => {
      const { voice, calls } = fakeVoice();
      const { user, unmount } = await setup(voice);

      await user.press(dictate());
      await user.press(stop());
      await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('walked in the park'));
      await user.press(screen.getByRole('button', { name: 'Save' }));
      await unmount();

      expect(calls.filter((c) => c.startsWith('discard'))).toEqual([]);
    });
  });

  it('starts one recording on a quick double tap, and blocks saving from the first tap', async () => {
    const { voice, calls, recorder } = fakeVoice();
    const granted = later<void>();
    recorder.start = async () => {
      calls.push('start');
      await granted.promise;
    };
    const { user } = await setup(voice);
    await user.type(screen.getByLabelText('Note'), 'Walked.');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();

    const button = dictate();
    await fireEvent.press(button);
    await fireEvent.press(button);

    expect(calls).toEqual(['start']);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await act(async () => granted.resolve());
    expect(await screen.findByRole('button', { name: 'Stop: Note' })).toBeOnTheScreen();
  });

  it('saves the key and transcribes once on a double tap', async () => {
    const { voice, calls } = fakeVoice([new MissingVoiceKeyError(), 'after the key', 'twice']);
    const { user } = await setup(voice);

    await user.press(dictate());
    await user.press(stop());
    await user.type(await screen.findByLabelText('OpenAI key'), 'sk-1');
    const save = screen.getByRole('button', { name: 'Save key' });
    await fireEvent.press(save);
    await fireEvent.press(save);

    await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('after the key'));
    expect(calls.filter((c) => c.startsWith('key'))).toEqual(['key sk-1']);
  });

  it('offers no new dictation while the key is asked, so the waiting recording is not replaced', async () => {
    const { voice } = fakeVoice([new MissingVoiceKeyError()]);
    const { user } = await setup(voice);

    await user.press(dictate());
    await user.press(stop());
    await screen.findByLabelText('OpenAI key');

    expect(dictate()).toBeDisabled();
  });

  it('keeps the recording paths out of the record editor, and keeps them when the record is edited', async () => {
    const withList: UserLayer = {
      ...layer,
      screens: { today: { ...layer.screens.today!, body: [...layer.screens.today!.body, { type: 'list', collection: 'diary', fields: ['note'] }] } },
    };
    const store = createMemoryStore(() => 1000);
    store.add('diary', { note: 'walked', noteAudio: 'file:///audio/1.m4a' });
    const user = userEvent.setup();
    await render(<LayerView layer={withList} store={store} />);

    await user.longPress(screen.getByTestId('list-row'));
    expect(screen.getByLabelText('note')).toHaveDisplayValue('walked');
    expect(screen.queryByLabelText('noteAudio')).toBeNull();
    await user.clear(screen.getByLabelText('note'));
    await user.type(screen.getByLabelText('note'), 'rested');
    await user.press(screen.getAllByRole('button', { name: 'Save' }).at(-1)!);

    expect(store.list('diary')[0]!.values).toEqual({ note: 'rested', noteAudio: 'file:///audio/1.m4a' });
  });

  it('forgets a failed transcription once its record is saved', async () => {
    const { voice } = fakeVoice([new Error('offline')]);
    const { user } = await setup(voice);

    await user.press(dictate());
    await user.press(stop());
    await screen.findByText('offline');
    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(screen.queryByRole('button', { name: 'Transcribe again: Note' })).toBeNull();
    expect(screen.queryByText('offline')).toBeNull();
  });
});

describe('a key kept on another screen', () => {
  const elsewhere = { ...labels, keyElsewhere: 'No key: enter it in settings.' };

  it('does not start recording without a key, so nothing dictated is lost on the way to settings', async () => {
    const { voice, calls } = fakeVoice();
    voice.hasKey = async () => false;
    const store = createMemoryStore(() => 1000);
    const user = userEvent.setup();
    await render(<LayerView layer={layer} store={store} voice={{ input: voice, labels: elsewhere }} />);

    await user.press(dictate());

    expect(await screen.findByText('No key: enter it in settings.')).toBeOnTheScreen();
    expect(calls).toEqual([]);
    expect(screen.queryByLabelText('OpenAI key')).toBeNull();
  });

  it('records as usual once a key is there', async () => {
    const { voice, calls } = fakeVoice();
    voice.hasKey = async () => true;
    const store = createMemoryStore(() => 1000);
    const user = userEvent.setup();
    await render(<LayerView layer={layer} store={store} voice={{ input: voice, labels: elsewhere }} />);

    await user.press(dictate());
    await user.press(await screen.findByRole('button', { name: 'Stop: Note' }));

    await waitFor(() => expect(calls).toEqual(['start', 'stop', 'transcribe file:///audio/1.m4a']));
  });
});

describe('answering a whole form in one text', () => {
  const storyLayer: UserLayer = {
    schemaVersion: 1,
    collections: {
      diary: {
        fields: {
          story: { type: 'text' },
          storyAudio: { type: 'text' },
          mood: { type: 'number' },
          walked: { type: 'number', valueLabels: { '0': 'no', '1': 'yes' } },
          note: { type: 'text' },
        },
      },
    },
    screens: {
      today: {
        title: 'Today',
        body: [
          {
            type: 'form',
            collection: 'diary',
            submitLabel: 'Save',
            fields: [
              { type: 'textInput', field: 'story', label: 'Story', multiline: true, audioField: 'storyAudio', fillsForm: true },
              { type: 'scale', field: 'mood', label: 'Mood', min: 0, max: 4, minLabel: 'low', maxLabel: 'high' },
              { type: 'scale', field: 'walked', label: 'Walked', min: 0, max: 1 },
              { type: 'textInput', field: 'note', label: 'Note' },
            ],
          },
        ],
      },
    },
    tabs: [{ screen: 'today', title: 'Today' }],
  };

  function storyVoice(answers: (FillAnswers | Error | Promise<FillAnswers>)[]) {
    const { voice, calls } = fakeVoice();
    const asked: { text: string; questions: FillQuestion[] }[] = [];
    voice.fill = async (text, questions) => {
      asked.push({ text, questions });
      const next = answers.shift() ?? {};
      if (next instanceof Error) throw next;
      return next;
    };
    return { voice, calls, asked };
  }

  async function start(voice: VoiceInput) {
    const store = createMemoryStore(() => 1000);
    const user = userEvent.setup();
    await render(<LayerView layer={storyLayer} store={store} voice={{ input: voice, labels }} />);
    return { store, user };
  }

  const sort = () => screen.getByRole('button', { name: 'Sort into questions: Story' });

  it("fills the form's other questions from the text, for the person to check before saving", async () => {
    const { voice, asked } = storyVoice([{ mood: 3, note: 'argued at work' }]);
    const { store, user } = await start(voice);

    await user.type(screen.getByLabelText('Story'), 'Good mood, but argued at work.');
    await user.press(sort());

    await waitFor(() => expect(screen.getByRole('button', { name: 'Mood 3' })).toBeSelected());
    expect(screen.getByLabelText('Note').props.value).toBe('argued at work');
    expect(store.list('diary')).toEqual([]);
    expect(asked).toEqual([
      {
        text: 'Good mood, but argued at work.',
        questions: [
          { type: 'scale', field: 'mood', label: 'Mood', min: 0, max: 4, minLabel: 'low', maxLabel: 'high' },
          { type: 'scale', field: 'walked', label: 'Walked', min: 0, max: 1, stepLabels: ['no', 'yes'] },
          { type: 'text', field: 'note', label: 'Note' },
        ],
      },
    ]);

    await user.press(screen.getByRole('button', { name: 'Save' }));
    expect(store.list('diary').map((r) => r.values)).toEqual([{ story: 'Good mood, but argued at work.', mood: 3, note: 'argued at work' }]);
  });

  it('keeps the sorted answers when one of them is then changed by hand', async () => {
    const { voice } = storyVoice([{ mood: 3, note: 'argued at work' }]);
    const { store, user } = await start(voice);

    await user.type(screen.getByLabelText('Story'), 'Good mood, but argued at work.');
    await user.press(sort());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mood 3' })).toBeSelected());
    await user.press(screen.getByRole('button', { name: 'Walked yes' }));
    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(store.list('diary').map((r) => r.values)).toEqual([
      { story: 'Good mood, but argued at work.', mood: 3, walked: 1, note: 'argued at work' },
    ]);
  });

  it('adds a sorted text answer after text already typed there', async () => {
    const { voice } = storyVoice([{ note: 'argued at work' }]);
    const { user } = await start(voice);

    await user.type(screen.getByLabelText('Note'), 'Slept badly.');
    await user.type(screen.getByLabelText('Story'), 'Argued at work.');
    await user.press(sort());

    await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('Slept badly. argued at work'));
  });

  it('offers sorting only once there is text to sort', async () => {
    const { voice } = storyVoice([]);
    const { user } = await start(voice);

    expect(sort()).toBeDisabled();
    await user.type(screen.getByLabelText('Story'), '   ');
    expect(sort()).toBeDisabled();
  });

  it('does not repeat a text answer when the text is sorted again', async () => {
    const { voice } = storyVoice([{ note: 'argued at work' }, { note: 'argued at work', mood: 1 }]);
    const { user } = await start(voice);

    await user.type(screen.getByLabelText('Story'), 'Argued at work.');
    await user.press(sort());
    await waitFor(() => expect(screen.getByLabelText('Note').props.value).toBe('argued at work'));
    await user.type(screen.getByLabelText('Story'), ' Low mood.');
    await user.press(sort());

    await waitFor(() => expect(screen.getByRole('button', { name: 'Mood 1' })).toBeSelected());
    expect(screen.getByLabelText('Note').props.value).toBe('argued at work');
  });

  it('does not save while the text is being sorted', async () => {
    const answer = later<FillAnswers>();
    const { voice } = storyVoice([answer.promise]);
    const { user } = await start(voice);

    await user.type(screen.getByLabelText('Story'), 'Fine.');
    await user.press(sort());

    expect(await screen.findByText('Sorting…')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await act(async () => answer.resolve({ mood: 2 }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  });

  it('shows why sorting failed', async () => {
    const { voice } = storyVoice([new Error('OpenAI 429: Rate limit')]);
    const { user } = await start(voice);

    await user.type(screen.getByLabelText('Story'), 'Fine.');
    await user.press(sort());

    expect(await screen.findByText('OpenAI 429: Rate limit')).toBeOnTheScreen();
  });

  it('asks for the OpenAI key when none is saved, then sorts on the next tap', async () => {
    const { voice, calls } = storyVoice([new MissingVoiceKeyError(), { mood: 1 }]);
    const { user } = await start(voice);

    await user.type(screen.getByLabelText('Story'), 'Low.');
    await user.press(sort());
    await user.type(await screen.findByLabelText('OpenAI key'), 'sk-new');
    await user.press(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(calls).toContain('key sk-new'));
    await user.press(sort());

    await waitFor(() => expect(screen.getByRole('button', { name: 'Mood 1' })).toBeSelected());
  });
});
