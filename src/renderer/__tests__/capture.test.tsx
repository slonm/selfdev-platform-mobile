import { render, screen, userEvent, waitFor } from '@testing-library/react-native';

import { createMemoryStore } from '../../data/memory-store';
import type { UserLayer } from '../../user-layer/document';
import type { ClassifyLabel, LabelVerdict } from '../../voice/classify';
import type { VoiceInput } from '../../voice/voice';
import { allLabels, hashtagsOf, tagsOf } from '../CaptureView';
import { LayerView } from '../LayerView';

const layer: UserLayer = {
  schemaVersion: 1,
  collections: {
    notes: {
      fields: {
        text: { type: 'text' },
        textAudio: { type: 'text' },
        why: { type: 'text' },
        state: { type: 'text' },
        channel: { type: 'text' },
        idea: { type: 'number' },
        forces: { type: 'number' },
      },
    },
  },
  screens: {
    say: {
      title: 'Say it',
      body: [
        {
          type: 'capture',
          collection: 'notes',
          submitLabel: 'Save note',
          textField: 'text',
          audioField: 'textAudio',
          whyField: 'why',
          stateField: 'state',
          labels: [
            { field: 'idea', label: 'Idea', about: 'A thought worth keeping.' },
            {
              field: 'forces',
              label: 'Forces',
              about: 'What gave them strength.',
              payload: [{ field: 'channel', about: 'Which source', options: ['body', 'social'] }],
            },
          ],
        },
      ],
    },
  },
  tabs: [{ screen: 'say', title: 'Say it' }],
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
  record: 'Record',
  classifying: 'Reading it…',
  save: 'Save note',
  write: 'Write it',
  classify: 'Read it',
  remove: 'Delete',
  silence: 'Nothing was heard',
};

const verdict = (tag: string, picked: boolean, confidence = 0.9, payload = {}): LabelVerdict => ({
  tag,
  picked,
  confidence,
  why: `because ${tag}`,
  payload,
});

/** A promise settled from the test, for a step that is still running. */
function later<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeVoice(options: {
  transcript?: string | Promise<string> | Error;
  verdicts?: LabelVerdict[] | Promise<LabelVerdict[]> | Error;
} = {}) {
  const calls: string[] = [];
  const asked: { text: string; labels: ClassifyLabel[] }[] = [];
  const recorder = {
    start: async () => void calls.push('start'),
    stop: async () => {
      calls.push('stop');
      return 'file:///audio/1.m4a';
    },
    cancel: async () => void calls.push('cancel'),
  };
  const voice: VoiceInput = {
    useRecorder: () => recorder,
    transcribe: async (uri) => {
      calls.push(`transcribe ${uri}`);
      const next = options.transcript ?? 'прогулка дала сил';
      if (next instanceof Error) throw next;
      return next;
    },
    classify: async (text, given) => {
      calls.push('classify');
      asked.push({ text, labels: given });
      const next = options.verdicts ?? [verdict('idea', false, 0.2), verdict('forces', true, 0.9, { channel: 'body' })];
      if (next instanceof Error) throw next;
      return next;
    },
    fill: async () => ({}),
    saveKey: async () => {},
    discard: async () => {},
  };
  return { voice, calls, asked };
}

async function setup(voice?: VoiceInput) {
  const store = createMemoryStore(() => 1000);
  const user = userEvent.setup();
  await render(<LayerView layer={layer} store={store} voice={voice && { input: voice, labels }} />);
  return { store, user };
}

// The same control the forms use, which names itself after the field it serves.
const record = () => screen.getByRole('button', { name: 'Dictate: Write it' });
const stopIt = () => screen.getByRole('button', { name: 'Stop: Write it' });
const box = (name: string) => screen.getByRole('checkbox', { name });

describe('tags written into the note itself', () => {
  it('reads a hashtag as a class', () => {
    expect(hashtagsOf('поговорил с врачом #терапевт')).toEqual(['терапевт']);
  });

  it('reads several, without repeating one', () => {
    expect(hashtagsOf('#терапевт и ещё #книга, снова #терапевт')).toEqual(['терапевт', 'книга']);
  });

  it('leaves the punctuation after a tag out of it', () => {
    expect(hashtagsOf('сказал #терапевт.')).toEqual(['терапевт']);
  });

  it('reads one written straight after punctuation, with no space before the hash', () => {
    expect(hashtagsOf('скоро она закончится».#терапевту')).toEqual(['терапевту']);
    expect(hashtagsOf('конец.#книга (#сон)')).toEqual(['книга', 'сон']);
  });

  it('still ignores a hash glued to a letter or a digit', () => {
    expect(hashtagsOf('язык c#тест и 5#тест')).toEqual([]);
  });

  it('is nothing when the text has none', () => {
    expect(hashtagsOf('просто мысль')).toEqual([]);
  });

  it('ignores a lone hash and a number sign inside a word', () => {
    expect(hashtagsOf('дом # 5 и c#')).toEqual([]);
  });

  it('splits a stored list of tags, which may hold spaces', () => {
    expect(tagsOf('терапевт\nзаметки для врача')).toEqual(['терапевт', 'заметки для врача']);
  });
});

describe('the classes a person has added', () => {
  const node = { ...(layer.screens.say!.body[0] as any), tagsField: 'tags', labelsFrom: { collection: 'notes', field: 'tags' } };

  it('are the distinct tags used before, after the declared ones', () => {
    const used = [{ values: { tags: 'терапевт' } }, { values: { tags: 'терапевт\nкнига' } }];

    expect(allLabels(node, used).map((l) => l.field)).toEqual(['idea', 'forces', 'терапевт', 'книга']);
  });

  it('include one written in the note being read, before it has ever been saved', () => {
    expect(allLabels(node, [], ['терапевт']).map((l) => l.field)).toContain('терапевт');
  });

  it('never shadow a declared class', () => {
    const used = [{ values: { tags: 'idea' } }];

    expect(allLabels(node, used).map((l) => l.field)).toEqual(['idea', 'forces']);
  });

  it('are none at all when the layer does not say where to read them', () => {
    expect(allLabels(layer.screens.say!.body[0] as any, [{ values: { tags: 'терапевт' } }])).toHaveLength(2);
  });
});

describe('capturing one note', () => {
  it('writes the note as soon as recording stops, before anything is read', async () => {
    const transcript = later<string>();
    const { voice } = fakeVoice({ transcript: transcript.promise });
    const { store, user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());

    await waitFor(() => expect(store.list('notes')).toHaveLength(1));
    expect(store.list('notes')[0]!.values).toMatchObject({
      textAudio: 'file:///audio/1.m4a',
      state: 'raw',
    });
    transcript.resolve('прогулка дала сил');
  });

  it('puts the transcript into the note and moves it on', async () => {
    const { voice } = fakeVoice();
    const { store, user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());

    await waitFor(() =>
      expect(store.list('notes')[0]!.values).toMatchObject({ text: 'прогулка дала сил', state: 'classified' })
    );
  });

  it('asks the classifier about the classes the layer declares', async () => {
    const { voice, asked } = fakeVoice();
    const { user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());

    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.text).toBe('прогулка дала сил');
    expect(asked[0]!.labels.map((l) => l.tag)).toEqual(['idea', 'forces']);
    expect(asked[0]!.labels[1]!.about).toBe('What gave them strength.');
    expect(asked[0]!.labels[1]!.payload).toEqual({ channel: { about: 'Which source', options: ['body', 'social'] } });
  });

  it('shows a box per class, ticked only where the model was sure', async () => {
    const { voice } = fakeVoice();
    const { user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());

    await waitFor(() => expect(box('Forces')).toBeOnTheScreen());
    expect(screen.queryByRole('checkbox', { name: 'Forces', checked: true })).not.toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Idea', checked: false })).not.toBeNull();
  });

  it('shows the reason the model gave, so a wrong class can be seen', async () => {
    const { voice } = fakeVoice();
    const { user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());

    await waitFor(() => expect(screen.getByText(/because forces/)).toBeOnTheScreen());
  });

  it('saves the confirmed classes, their payload and the reason', async () => {
    const { voice } = fakeVoice();
    const { store, user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());
    await waitFor(() => expect(box('Forces')).toBeOnTheScreen());
    await user.press(screen.getByRole('button', { name: 'Save note' }));

    await waitFor(() => expect(store.list('notes')[0]!.values.state).toBe('confirmed'));
    expect(store.list('notes')[0]!.values).toMatchObject({
      text: 'прогулка дала сил',
      idea: 0,
      forces: 1,
      channel: 'body',
      state: 'confirmed',
    });
    expect(String(store.list('notes')[0]!.values.why)).toContain('because forces');
  });

  it('takes the person over the model: unticking a class stores it as not chosen', async () => {
    const { voice } = fakeVoice();
    const { store, user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());
    await waitFor(() => expect(box('Forces')).toBeOnTheScreen());
    await user.press(box('Forces'));
    await user.press(box('Idea'));
    await user.press(screen.getByRole('button', { name: 'Save note' }));

    await waitFor(() => expect(store.list('notes')[0]!.values.state).toBe('confirmed'));
    expect(store.list('notes')[0]!.values).toMatchObject({ idea: 1, forces: 0 });
  });

  it('drops the payload of a class the person unticked', async () => {
    const { voice } = fakeVoice();
    const { store, user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());
    await waitFor(() => expect(box('Forces')).toBeOnTheScreen());
    await user.press(box('Forces'));
    await user.press(screen.getByRole('button', { name: 'Save note' }));

    await waitFor(() => expect(store.list('notes')[0]!.values.state).toBe('confirmed'));
    expect(store.list('notes')[0]!.values.channel).toBeUndefined();
  });

  it('keeps the note and says so when the words could not be read', async () => {
    const { voice } = fakeVoice({ transcript: new Error('Groq 500: busy') });
    const { store, user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());

    await waitFor(() => expect(screen.getByText(/busy/)).toBeOnTheScreen());
    expect(store.list('notes')[0]!.values).toMatchObject({ textAudio: 'file:///audio/1.m4a', state: 'raw' });
  });

  it('still lets the note be saved when the classifier refused', async () => {
    const { voice } = fakeVoice({ verdicts: new Error('OpenAI 429: slow down') });
    const { store, user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());
    await waitFor(() => expect(screen.getByText(/slow down/)).toBeOnTheScreen());
    await user.press(screen.getByRole('button', { name: 'Save note' }));

    await waitFor(() => expect(store.list('notes')[0]!.values.state).toBe('confirmed'));
    expect(store.list('notes')[0]!.values).toMatchObject({ text: 'прогулка дала сил', idea: 0, forces: 0 });
  });

  it('opens the form a confirmed class names, without asking first', async () => {
    const layered = JSON.parse(JSON.stringify(layer));
    layered.screens.now = { title: 'Состояние сейчас', body: [{ type: 'text', value: 'Как ты сейчас?' }] };
    layered.screens.say.body[0].labels[1].then = { screen: 'now' };
    const { voice } = fakeVoice();
    const store = createMemoryStore(() => 1000);
    const user = userEvent.setup();
    await render(<LayerView layer={layered} store={store} voice={{ input: voice, labels }} />);

    await user.press(record());
    await user.press(stopIt());
    await waitFor(() => expect(box('Forces')).toBeOnTheScreen());
    await user.press(screen.getByRole('button', { name: 'Save note' }));

    await waitFor(() => expect(screen.getByText('Как ты сейчас?')).toBeOnTheScreen());
  });

  it('stays put when the person unticked that class, which is how they say no', async () => {
    const layered = JSON.parse(JSON.stringify(layer));
    layered.screens.now = { title: 'Состояние сейчас', body: [{ type: 'text', value: 'Как ты сейчас?' }] };
    layered.screens.say.body[0].labels[1].then = { screen: 'now' };
    const { voice } = fakeVoice();
    const store = createMemoryStore(() => 1000);
    const user = userEvent.setup();
    await render(<LayerView layer={layered} store={store} voice={{ input: voice, labels }} />);

    await user.press(record());
    await user.press(stopIt());
    await waitFor(() => expect(box('Forces')).toBeOnTheScreen());
    await user.press(box('Forces'));
    await user.press(screen.getByRole('button', { name: 'Save note' }));

    await waitFor(() => expect(store.list('notes')[0]!.values.state).toBe('confirmed'));
    expect(screen.queryByText('Как ты сейчас?')).toBeNull();
  });

  it('stays put when no class names a form', async () => {
    const { voice } = fakeVoice();
    const { store, user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());
    await waitFor(() => expect(box('Forces')).toBeOnTheScreen());
    await user.press(screen.getByRole('button', { name: 'Save note' }));

    await waitFor(() => expect(store.list('notes')[0]!.values.state).toBe('confirmed'));
    expect(screen.getByRole('button', { name: 'Dictate: Write it' })).toBeOnTheScreen();
  });

  it('takes a note typed instead of said, and reads it the same way', async () => {
    const { voice, asked } = fakeVoice();
    const { store, user } = await setup(voice);

    await user.type(screen.getByLabelText('Write it'), 'мысль, напечатанная руками');
    await user.press(screen.getByRole('button', { name: 'Read it' }));

    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.text).toBe('мысль, напечатанная руками');
    expect(store.list('notes')[0]!.values).toMatchObject({ text: 'мысль, напечатанная руками' });
  });

  it('offers to read nothing while the field is empty', async () => {
    const { voice } = fakeVoice();
    await setup(voice);

    expect(screen.queryByRole('button', { name: 'Read it' })).toBeNull();
  });

  it('does not classify what Whisper wrote over silence', async () => {
    const { voice, asked } = fakeVoice({ transcript: '' });
    const { store, user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());

    await waitFor(() => expect(screen.getByText('Nothing was heard')).toBeOnTheScreen());
    expect(asked).toHaveLength(0);
    // The recording stays: a wrong verdict about silence must not lose a real note.
    expect(store.list('notes')[0]!.values).toMatchObject({ textAudio: 'file:///audio/1.m4a', state: 'raw' });
  });

  it('throws away a note that was only silence, when asked', async () => {
    const { voice } = fakeVoice({ transcript: '' });
    const { store, user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());
    await waitFor(() => expect(screen.getByText('Nothing was heard')).toBeOnTheScreen());
    await user.press(screen.getByRole('button', { name: 'Delete' }));

    expect(store.list('notes')).toHaveLength(0);
  });

  it('throws away a note from the proposal too', async () => {
    const { voice } = fakeVoice();
    const { store, user } = await setup(voice);

    await user.press(record());
    await user.press(stopIt());
    await waitFor(() => expect(box('Forces')).toBeOnTheScreen());
    await user.press(screen.getByRole('button', { name: 'Delete' }));

    expect(store.list('notes')).toHaveLength(0);
  });

  it('offers nothing to record when the app gives no voice input', async () => {
    await setup();

    expect(screen.queryByRole('button', { name: 'Dictate: Write it' })).toBeNull();
  });
});

describe('a class added by writing it', () => {
  const tagged: UserLayer = JSON.parse(JSON.stringify(layer));
  tagged.collections.notes!.fields.tags = { type: 'text' };
  Object.assign(tagged.screens.say!.body[0]!, { tagsField: 'tags', labelsFrom: { collection: 'notes', field: 'tags' } });

  async function setupTagged(voice: VoiceInput) {
    const store = createMemoryStore(() => 1000);
    const user = userEvent.setup();
    await render(<LayerView layer={tagged} store={store} voice={{ input: voice, labels }} />);
    return { store, user };
  }

  it('is offered as a box on the next note', async () => {
    const { voice } = fakeVoice({ verdicts: [] });
    const { store, user } = await setupTagged(voice);

    await user.type(screen.getByLabelText('Write it'), 'говорил с врачом #терапевт');
    await user.press(screen.getByRole('button', { name: 'Read it' }));
    await waitFor(() => expect(box('терапевт')).toBeOnTheScreen());
    await user.press(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(store.list('notes')[0]!.values.state).toBe('confirmed'));

    await user.type(screen.getByLabelText('Write it'), 'ещё одна мысль');
    await user.press(screen.getByRole('button', { name: 'Read it' }));

    await waitFor(() => expect(box('терапевт')).toBeOnTheScreen());
    expect(store.list('notes')[0]!.values.tags).toBe('терапевт');
  });

  async function saveTagged(user: ReturnType<typeof userEvent.setup>, store: ReturnType<typeof createMemoryStore>) {
    await user.type(screen.getByLabelText('Write it'), 'говорил с врачом #терапевт');
    await user.press(screen.getByRole('button', { name: 'Read it' }));
    await waitFor(() => expect(box('терапевт')).toBeOnTheScreen());
    await user.press(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(store.list('notes')[0]!.values.state).toBe('confirmed'));
  }

  it('is shown among the known tags while the next note is still being written', async () => {
    const { voice } = fakeVoice({ verdicts: [] });
    const { store, user } = await setupTagged(voice);

    await saveTagged(user, store);

    expect(screen.getByRole('button', { name: '#терапевт' })).toBeOnTheScreen();
  });

  it('is written into the note by pressing it', async () => {
    const { voice } = fakeVoice({ verdicts: [] });
    const { store, user } = await setupTagged(voice);
    await saveTagged(user, store);

    await user.type(screen.getByLabelText('Write it'), 'снова к врачу');
    await user.press(screen.getByRole('button', { name: '#терапевт' }));

    expect(screen.getByLabelText('Write it').props.value).toBe('снова к врачу #терапевт');
  });

  it('can be written into a dictated note before it is saved, and is ticked at once', async () => {
    const { voice } = fakeVoice({ verdicts: [] });
    const { store, user } = await setupTagged(voice);

    await user.press(record());
    await user.press(stopIt());
    await waitFor(() => expect(box('Forces')).toBeOnTheScreen());
    await user.type(screen.getByLabelText('Write it'), ' #терапевт');

    expect(screen.queryByRole('checkbox', { name: 'терапевт', checked: true })).not.toBeNull();
    await user.press(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(store.list('notes')[0]!.values.state).toBe('confirmed'));
    expect(store.list('notes')[0]!.values).toMatchObject({ text: 'прогулка дала сил #терапевт', tags: 'терапевт' });
  });

  it('is unticked again when its hashtag is erased from the words', async () => {
    const { voice } = fakeVoice({ verdicts: [] });
    const { store, user } = await setupTagged(voice);
    await saveTagged(user, store);

    await user.type(screen.getByLabelText('Write it'), 'мысль #терапевт');
    await user.press(screen.getByRole('button', { name: 'Read it' }));
    await waitFor(() => expect(box('терапевт')).toBeOnTheScreen());
    await user.clear(screen.getByLabelText('Write it'));
    await user.type(screen.getByLabelText('Write it'), 'мысль');

    expect(screen.queryByRole('checkbox', { name: 'терапевт', checked: false })).not.toBeNull();
  });

  it('stays unticked once the person unticked it, whatever else they correct', async () => {
    const { voice } = fakeVoice({ verdicts: [] });
    const { user } = await setupTagged(voice);

    await user.type(screen.getByLabelText('Write it'), 'мысль #терапевт');
    await user.press(screen.getByRole('button', { name: 'Read it' }));
    await waitFor(() => expect(box('терапевт')).toBeOnTheScreen());
    await user.press(box('терапевт'));
    await user.type(screen.getByLabelText('Write it'), '!');

    expect(screen.queryByRole('checkbox', { name: 'терапевт', checked: false })).not.toBeNull();
  });

  it('does not take away a class the model ticked when a hashtag typed over it grows longer', async () => {
    const { voice } = fakeVoice({ verdicts: [verdict('idea', true)] });
    const { user } = await setupTagged(voice);

    await user.type(screen.getByLabelText('Write it'), 'мысль');
    await user.press(screen.getByRole('button', { name: 'Read it' }));
    await waitFor(() => expect(box('Idea')).toBeOnTheScreen());
    await user.type(screen.getByLabelText('Write it'), ' #ideas');

    expect(screen.queryByRole('checkbox', { name: 'Idea', checked: true })).not.toBeNull();
  });

  it('cannot be saved with the words erased', async () => {
    const { voice } = fakeVoice({ verdicts: [] });
    const { user } = await setupTagged(voice);

    await user.type(screen.getByLabelText('Write it'), 'мысль');
    await user.press(screen.getByRole('button', { name: 'Read it' }));
    await waitFor(() => expect(box('Forces')).toBeOnTheScreen());
    await user.clear(screen.getByLabelText('Write it'));

    expect(screen.queryByRole('button', { name: 'Save note' })).toBeNull();
  });

  it('finishes a hash the person already began', async () => {
    const { voice } = fakeVoice({ verdicts: [] });
    const { store, user } = await setupTagged(voice);
    await saveTagged(user, store);

    await user.type(screen.getByLabelText('Write it'), 'снова #');
    await user.press(screen.getByRole('button', { name: '#терапевт' }));

    expect(screen.getByLabelText('Write it').props.value).toBe('снова #терапевт');
  });
});
