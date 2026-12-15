import { render, screen, userEvent, waitFor } from '@testing-library/react-native';

import { createMemoryStore } from '../../data/memory-store';
import type { UserLayer } from '../../user-layer/document';
import type { FillAnswers, FillQuestion } from '../../voice/openai-fill';
import type { VoiceInput } from '../../voice/voice';
import { LayerView } from '../LayerView';

const layer: UserLayer = {
  schemaVersion: 1,
  collections: {
    evening: { fields: { body: { type: 'number' }, note: { type: 'text' } } },
    todaysNotes: { fields: { text: { type: 'text' }, said: { type: 'text' } } },
  },
  screens: {
    evening: {
      title: 'Evening',
      body: [
        {
          type: 'form',
          collection: 'evening',
          submitLabel: 'Save',
          prefillFrom: [{ collection: 'todaysNotes', fields: ['text', 'said'] }],
          fields: [
            { type: 'scale', field: 'body', label: 'Body', min: 0, max: 4 },
            { type: 'textInput', field: 'note', label: 'Note', multiline: true },
          ],
        },
      ],
    },
  },
  tabs: [{ screen: 'evening', title: 'Evening' }],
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
  prefill: 'Fill from the day',
};

function fakeVoice(answers: FillAnswers = { body: 3, note: 'walked' }) {
  const asked: { text: string; questions: FillQuestion[] }[] = [];
  const voice: VoiceInput = {
    useRecorder: () => ({ start: async () => {}, stop: async () => 'file:///a.m4a', cancel: async () => {} }),
    transcribe: async () => '',
    classify: async () => [],
    fill: async (text, questions) => {
      asked.push({ text, questions });
      return answers;
    },
    saveKey: async () => {},
    discard: async () => {},
  };
  return { voice, asked };
}

async function setup(notes: Record<string, string>[], voice: VoiceInput) {
  const store = createMemoryStore(() => 1000);
  for (const values of notes) store.add('todaysNotes', values);
  const user = userEvent.setup();
  await render(<LayerView layer={layer} store={store} voice={{ input: voice, labels }} />);
  return { store, user };
}

const prefill = () => screen.getByRole('button', { name: 'Fill from the day' });

describe('a form filling itself from what is already written', () => {
  it('offers the button when there is something to read', async () => {
    const { voice } = fakeVoice();
    await setup([{ text: 'прогулка дала сил' }], voice);

    expect(prefill()).toBeOnTheScreen();
  });

  it('sends the named fields of every record as one text', async () => {
    const { voice, asked } = fakeVoice();
    const { user } = await setup(
      [{ text: 'прогулка дала сил', said: 'утром' }, { text: 'поговорил с мамой' }],
      voice
    );

    await user.press(prefill());

    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.text).toContain('прогулка дала сил');
    expect(asked[0]!.text).toContain('утром');
    expect(asked[0]!.text).toContain('поговорил с мамой');
    expect(asked[0]!.questions.map((q) => q.field)).toEqual(['body', 'note']);
  });

  it('puts the answers into the form for checking, without saving anything', async () => {
    const { voice } = fakeVoice({ body: 3, note: 'walked' });
    const { store, user } = await setup([{ text: 'прогулка' }], voice);

    await user.press(prefill());

    await waitFor(() => expect(screen.getByDisplayValue('walked')).toBeOnTheScreen());
    expect(store.list('evening')).toHaveLength(0);
  });

  it('reads only the newest records when a limit is given, which is "what I just said"', async () => {
    const layered = JSON.parse(JSON.stringify(layer));
    layered.screens.evening.body[0].prefillFrom[0].limit = 1;
    const { voice, asked } = fakeVoice();
    const store = createMemoryStore(() => 1000);
    store.add('todaysNotes', { text: 'сказанное раньше' });
    store.add('todaysNotes', { text: 'сказанное только что' });
    const user = userEvent.setup();
    await render(<LayerView layer={layered} store={store} voice={{ input: voice, labels }} />);

    await user.press(prefill());

    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.text).toBe('сказанное только что');
  });

  it('does not offer the button when the day holds nothing yet', async () => {
    const { voice } = fakeVoice();
    await setup([], voice);

    expect(screen.queryByRole('button', { name: 'Fill from the day' })).toBeNull();
  });

  it('ignores a record whose fields are all empty', async () => {
    const { voice } = fakeVoice();
    await setup([{ text: '  ' }], voice);

    expect(screen.queryByRole('button', { name: 'Fill from the day' })).toBeNull();
  });
});

describe('a form filled from the whole day', () => {
  const twoSources: UserLayer = JSON.parse(JSON.stringify(layer));
  (twoSources.collections as any).checkins = { fields: { story: { type: 'text' } } };
  (twoSources.screens.evening!.body[0] as any).prefillFrom = [
    { collection: 'checkins', fields: ['story'], today: true },
    { collection: 'todaysNotes', fields: ['text'], today: true },
  ];

  it('joins what every source holds', async () => {
    const { voice, asked } = fakeVoice();
    const store = createMemoryStore(() => Date.now());
    store.add('checkins', { story: 'днём было бодро' });
    store.add('todaysNotes', { text: 'сказал заметку' });
    const user = userEvent.setup();
    await render(<LayerView layer={twoSources} store={store} voice={{ input: voice, labels }} />);

    await user.press(prefill());

    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.text).toContain('днём было бодро');
    expect(asked[0]!.text).toContain('сказал заметку');
  });

  it('offers the button when only one source holds anything', async () => {
    const { voice } = fakeVoice();
    const store = createMemoryStore(() => Date.now());
    store.add('checkins', { story: 'днём было бодро' });
    await render(<LayerView layer={twoSources} store={store} voice={{ input: voice, labels }} />);

    expect(prefill()).toBeOnTheScreen();
  });

  it('leaves out what was written on another day', async () => {
    const { voice, asked } = fakeVoice();
    const yesterday = Date.now() - 36 * 60 * 60 * 1000;
    const store = createMemoryStore(() => Date.now());
    store.add('checkins', { story: 'вчерашнее' }, yesterday);
    store.add('checkins', { story: 'сегодняшнее' });
    const user = userEvent.setup();
    await render(<LayerView layer={twoSources} store={store} voice={{ input: voice, labels }} />);

    await user.press(prefill());

    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.text).toBe('сегодняшнее');
  });

  it('does not offer the button when today holds nothing, however much yesterday did', async () => {
    const { voice } = fakeVoice();
    const store = createMemoryStore(() => Date.now());
    store.add('checkins', { story: 'вчерашнее' }, Date.now() - 36 * 60 * 60 * 1000);
    await render(<LayerView layer={twoSources} store={store} voice={{ input: voice, labels }} />);

    expect(screen.queryByRole('button', { name: 'Fill from the day' })).toBeNull();
  });
});

describe('the same words held by two sources', () => {
  const bothHold: UserLayer = JSON.parse(JSON.stringify(layer));
  (bothHold.collections as any).pulledNotes = { fields: { text: { type: 'text' } } };
  (bothHold.screens.evening!.body[0] as any).prefillFrom = [
    { collection: 'todaysNotes', fields: ['text'], today: true },
    { collection: 'pulledNotes', fields: ['text'], today: true },
  ];

  it('sends one line, not two: a note written here comes back from the shared table as well', async () => {
    const { voice, asked } = fakeVoice();
    const store = createMemoryStore(() => Date.now());
    store.add('todaysNotes', { text: 'шёл пешком два часа' });
    store.add('pulledNotes', { text: 'шёл пешком два часа' });
    store.add('pulledNotes', { text: 'записал с ноутбука' });
    const user = userEvent.setup();
    await render(<LayerView layer={bothHold} store={store} voice={{ input: voice, labels }} />);

    await user.press(prefill());

    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.text).toBe('шёл пешком два часа\nзаписал с ноутбука');
  });
});
