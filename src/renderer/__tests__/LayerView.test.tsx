import { act, fireEvent, render, screen, userEvent, waitFor } from '@testing-library/react-native';
import { Pressable, StyleSheet, Text } from 'react-native';

import { sampleLayer } from '../../__fixtures__/sample-layer';
import { createMemoryStore } from '../../data/memory-store';
import type { UserLayer } from '../../user-layer/document';
import { LayerView, type SliderProps } from '../LayerView';

async function setup() {
  const store = createMemoryStore(() => Date.UTC(2026, 9, 14, 21, 0));
  const user = userEvent.setup();
  await render(<LayerView layer={sampleLayer} store={store} />);
  return { store, user };
}

describe('LayerView', () => {
  it('lets buttons be pressed while the keyboard is open', async () => {
    await setup();

    expect(screen.getByTestId('layer-scroll').props.keyboardShouldPersistTaps).toBe('handled');
  });

  it('opens on the first tab', async () => {
    await setup();

    expect(screen.getByRole('header', { name: 'Today' })).toBeOnTheScreen();
    expect(screen.getByText('How was the day?')).toBeOnTheScreen();
  });

  it('saves a form as one record of its collection', async () => {
    const { store, user } = await setup();

    await user.press(screen.getByRole('button', { name: 'Mood 3' }));
    await user.type(screen.getByLabelText('Note'), 'calm');
    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(store.list('diary').map((r) => r.values)).toEqual([{ mood: 3, note: 'calm' }]);
  });

  it('clears the form after saving', async () => {
    const { user } = await setup();

    await user.press(screen.getByRole('button', { name: 'Mood 3' }));
    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(screen.getByRole('button', { name: 'Mood 3' })).not.toBeSelected();
  });

  it('marks the chosen scale value as selected', async () => {
    const { user } = await setup();

    await user.press(screen.getByRole('button', { name: 'Mood 2' }));

    expect(screen.getByRole('button', { name: 'Mood 2' })).toBeSelected();
    expect(screen.getByRole('button', { name: 'Mood 1' })).not.toBeSelected();
  });

  it('does not save an empty form', async () => {
    const { store, user } = await setup();

    await user.press(screen.getByRole('button', { name: 'Save' }));

    expect(store.list('diary')).toHaveLength(0);
  });

  it('shows the word of every step under its button when the scale has step words', async () => {
    const worded: UserLayer = {
      ...sampleLayer,
      screens: {
        ...sampleLayer.screens,
        about: {
          title: 'About',
          body: [
            {
              type: 'form',
              collection: 'diary',
              submitLabel: 'Save',
              fields: [{ type: 'scale', field: 'mood', label: 'Mood', min: 0, max: 2, stepLabels: ['low', 'usual', 'high'] }],
            },
          ],
        },
      },
    };
    const user = userEvent.setup();
    await render(<LayerView layer={worded} store={createMemoryStore(() => 1)} />);
    await user.press(screen.getByRole('tab', { name: 'About' }));

    expect(screen.getByRole('button', { name: 'Mood 0 low' })).toHaveTextContent('0low');
    expect(screen.getByRole('button', { name: 'Mood 1 usual' })).toHaveTextContent('1usual');
    expect(screen.getByRole('button', { name: 'Mood 2 high' })).toHaveTextContent('2high');
  });

  describe('step colours', () => {
    function coloured(): UserLayer {
      const layer = structuredClone(sampleLayer);
      const form = layer.screens.today!.body[1]!;
      if (form.type !== 'form') throw new Error('the sample layer changed');
      form.fields[0] = { type: 'scale', field: 'mood', label: 'Mood', min: 1, max: 3, stepColors: ['#1d4f91', '#5f6b73', '#a3271f'] };
      return layer;
    }

    it('tints every step with its own colour until picked, then fills it', async () => {
      const user = userEvent.setup();
      await render(<LayerView layer={coloured()} store={createMemoryStore(() => 1)} />);

      expect(screen.getByRole('button', { name: 'Mood 1' })).toHaveStyle({ borderColor: '#1d4f91', backgroundColor: '#1d4f914d' });
      expect(screen.getByRole('button', { name: 'Mood 3' })).toHaveStyle({ borderColor: '#a3271f', backgroundColor: '#a3271f4d' });

      await user.press(screen.getByRole('button', { name: 'Mood 3' }));

      expect(screen.getByRole('button', { name: 'Mood 3' })).toHaveStyle({ backgroundColor: '#a3271f' });
      expect(screen.getByRole('button', { name: 'Mood 1' })).toHaveStyle({ backgroundColor: '#1d4f914d' });
    });

    it('shows the same colours in the editor of a saved record', async () => {
      const store = createMemoryStore(() => 1);
      store.add('diary', { mood: 2 });
      const user = userEvent.setup();
      await render(<LayerView layer={coloured()} store={store} />);
      await user.press(screen.getByRole('button', { name: 'History' }));
      await user.longPress(screen.getByTestId('list-row'));

      expect(screen.getByRole('button', { name: 'Mood 2' })).toHaveStyle({ backgroundColor: '#5f6b73' });
      expect(screen.getByRole('button', { name: 'Mood 3' })).toHaveStyle({ backgroundColor: '#a3271f4d' });
    });
  });

  describe('opening a screen on request (a tapped reminder)', () => {
    const store = () => createMemoryStore(() => Date.UTC(2026, 9, 14, 21, 0));

    it('shows that screen at once, with a way back to the tabs', async () => {
      const user = userEvent.setup();
      await render(<LayerView layer={sampleLayer} store={store()} openScreen={{ id: 'history', seq: 1 }} />);

      expect(screen.getByRole('header', { name: 'History' })).toBeOnTheScreen();
      await user.press(screen.getByRole('button', { name: 'Back' }));
      expect(screen.getByRole('header', { name: 'Today' })).toBeOnTheScreen();
    });

    it('opens it again for a new request after the person has left it', async () => {
      const user = userEvent.setup();
      const view = (seq: number) => <LayerView layer={sampleLayer} store={store()} openScreen={{ id: 'history', seq }} />;
      const { rerender } = await render(view(1));
      await user.press(screen.getByRole('button', { name: 'Back' }));

      await rerender(view(2));

      expect(screen.getByRole('header', { name: 'History' })).toBeOnTheScreen();
    });

    it('ignores a screen the layer does not have', async () => {
      await render(<LayerView layer={sampleLayer} store={store()} openScreen={{ id: 'missing', seq: 1 }} />);

      expect(screen.getByRole('header', { name: 'Today' })).toBeOnTheScreen();
    });
  });

  it('navigates with a button and comes back', async () => {
    const { user } = await setup();

    await user.press(screen.getByRole('button', { name: 'History' }));
    expect(screen.getByRole('header', { name: 'History' })).toBeOnTheScreen();

    await user.press(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('header', { name: 'Today' })).toBeOnTheScreen();
  });

  it('goes back from a tap anywhere on the header, not only on the small arrow', async () => {
    const { user } = await setup();
    await user.press(screen.getByRole('button', { name: 'History' }));

    expect(screen.getByRole('button', { name: 'Back' })).toHaveStyle({ minHeight: 48 });
    await user.press(screen.getByRole('header', { name: 'History' }));

    expect(screen.getByRole('header', { name: 'Today' })).toBeOnTheScreen();
  });

  it('opens another screen at its top, not scrolled as far as the screen it came from', async () => {
    const { user } = await setup();
    const before = screen.getByTestId('layer-scroll');

    await user.press(screen.getByRole('button', { name: 'History' }));

    // A new scroll view per screen: its offset starts at zero.
    expect(screen.getByTestId('layer-scroll')).not.toBe(before);
  });

  it('switches screens from the tab bar', async () => {
    const { user } = await setup();

    await user.press(screen.getByRole('tab', { name: 'About' }));

    expect(screen.getByText('A diary.')).toBeOnTheScreen();
  });

  it('lists records newest first with their field values', async () => {
    const { store, user } = await setup();
    store.add('diary', { mood: 1, note: 'first' });
    store.add('diary', { mood: 4, note: 'second' });

    await user.press(screen.getByRole('button', { name: 'History' }));

    const rows = screen.getAllByTestId('list-row').map((r) => r.props.accessibilityLabel);
    expect(rows).toEqual([expect.stringContaining('second'), expect.stringContaining('first')]);
  });

  it('shows only the newest records of a limited list, and nothing for an empty one', async () => {
    const latest: UserLayer = {
      ...sampleLayer,
      screens: { ...sampleLayer.screens, about: { title: 'About', body: [{ type: 'list', collection: 'diary', fields: ['note'], limit: 1 }] } },
    };
    const store = createMemoryStore(() => 1);
    const user = userEvent.setup();
    await render(<LayerView layer={latest} store={store} />);
    await user.press(screen.getByRole('tab', { name: 'About' }));
    expect(screen.queryAllByTestId('list-row')).toEqual([]);
    expect(screen.queryByTestId('list')).toBeNull();

    await act(async () => {
      store.add('diary', { note: 'first' });
      store.add('diary', { note: 'second' });
    });

    const rows = screen.getAllByTestId('list-row').map((r) => r.props.accessibilityLabel);
    expect(rows).toEqual([expect.stringContaining('second')]);
    expect(screen.getByTestId('list')).toBeOnTheScreen();
  });

  describe('editing a record from a list', () => {
    async function history() {
      const store = createMemoryStore(() => Date.UTC(2026, 9, 30, 20, 0));
      store.add('diary', { mood: 3, note: 'calm', legacy: 'kept' });
      const user = userEvent.setup();
      await render(<LayerView layer={sampleLayer} store={store} />);
      await user.press(screen.getByRole('button', { name: 'History' }));
      await user.longPress(screen.getByTestId('list-row'));
      return { store, user };
    }

    it('opens an editor on a long press with every field of the record', async () => {
      await history();

      expect(screen.getByRole('button', { name: 'Mood 3' })).toBeSelected();
      expect(screen.getByLabelText('note')).toHaveDisplayValue('calm');
    });

    it('edits a field a form asks as a scale with the same buttons, not as typed text', async () => {
      const { store, user } = await history();

      expect(screen.queryByLabelText('mood')).toBeNull();
      await user.press(screen.getByRole('button', { name: 'Mood 1' }));
      await user.press(screen.getByRole('button', { name: 'Save' }));

      expect(store.list('diary')[0]?.values.mood).toBe(1);
    });

    it('keeps a scale answer when its chosen step is pressed again', async () => {
      const { store, user } = await history();

      await user.press(screen.getByRole('button', { name: 'Mood 3' }));
      await user.press(screen.getByRole('button', { name: 'Save' }));

      expect(store.list('diary')[0]?.values.mood).toBe(3);
    });

    it('keeps a stored value that no step stands for editable as text', async () => {
      const store = createMemoryStore(() => 1);
      store.add('diary', { mood: 2.5 });
      const user = userEvent.setup();
      await render(<LayerView layer={sampleLayer} store={store} />);
      await user.press(screen.getByRole('button', { name: 'History' }));
      await user.longPress(screen.getByTestId('list-row'));

      expect(screen.getByLabelText('mood')).toHaveDisplayValue('2.5');
    });

    it('offers a coded field that no form asks as buttons of its value words', async () => {
      const coded: UserLayer = {
        ...sampleLayer,
        collections: {
          diary: { fields: { ...sampleLayer.collections.diary!.fields, calm: { type: 'number', label: 'Calm', valueLabels: { '0': 'no', '1': 'yes' } } } },
        },
      };
      const store = createMemoryStore(() => 1);
      store.add('diary', { calm: 0 });
      const user = userEvent.setup();
      await render(<LayerView layer={coded} store={store} />);
      await user.press(screen.getByRole('button', { name: 'History' }));
      await user.longPress(screen.getByTestId('list-row'));

      await user.press(screen.getByRole('button', { name: 'Calm yes' }));
      await user.press(screen.getByRole('button', { name: 'Save' }));

      expect(store.list('diary')[0]?.values.calm).toBe(1);
    });

    it('saves the changes, keeping fields the layer no longer declares', async () => {
      const { store, user } = await history();

      await user.clear(screen.getByLabelText('note'));
      await user.type(screen.getByLabelText('note'), 'calm, then a headache');
      await user.press(screen.getByRole('button', { name: 'Save' }));

      expect(store.list('diary').map((r) => r.values)).toEqual([{ mood: 3, note: 'calm, then a headache', legacy: 'kept' }]);
      expect(screen.queryByLabelText('note')).toBeNull();
    });

    it('deletes the record only after a confirmation', async () => {
      const { store, user } = await history();

      await user.press(screen.getByRole('button', { name: 'Delete' }));
      expect(store.list('diary')).toHaveLength(1);
      await user.press(screen.getByRole('button', { name: 'Yes' }));

      expect(store.list('diary')).toHaveLength(0);
    });

    it('changes nothing on cancel', async () => {
      const { store, user } = await history();

      await user.press(screen.getByRole('button', { name: 'Mood 1' }));
      await user.press(screen.getByRole('button', { name: 'Cancel' }));

      expect(store.list('diary')[0]?.values.mood).toBe(3);
      expect(screen.queryByLabelText('note')).toBeNull();
    });

    it('refuses a number field that is not a number', async () => {
      const weighed: UserLayer = {
        ...sampleLayer,
        collections: { diary: { fields: { ...sampleLayer.collections.diary!.fields, weight: { type: 'number' } } } },
      };
      const store = createMemoryStore(() => 1);
      store.add('diary', { weight: 70 });
      const user = userEvent.setup();
      await render(<LayerView layer={weighed} store={store} />);
      await user.press(screen.getByRole('button', { name: 'History' }));
      await user.longPress(screen.getByTestId('list-row'));

      await user.clear(screen.getByLabelText('weight'));
      await user.type(screen.getByLabelText('weight'), 'seventy');
      await user.press(screen.getByRole('button', { name: 'Save' }));

      expect(screen.getByText(/Not a number: weight/)).toBeOnTheScreen();
      expect(store.list('diary')[0]?.values.weight).toBe(70);
    });

    it('does not offer editing records a script computes', async () => {
      const layer: UserLayer = {
        ...sampleLayer,
        collections: { ...sampleLayer.collections, doubled: { fields: { x: { type: 'number' } }, compute: 'double' } },
        scripts: {
          double: {
            source:
              'function main(i) { return i.collections.diary.map(function (r) { return { createdAt: r.createdAt, values: { x: r.values.mood * 2 } }; }); }',
            tests: [{ name: 't', input: { collections: { diary: [] } }, expect: [] }],
          },
        },
        screens: { ...sampleLayer.screens, about: { title: 'About', body: [{ type: 'list', collection: 'doubled', fields: ['x'] }] } },
      };
      const store = createMemoryStore(() => 1);
      store.add('diary', { mood: 2 });
      const user = userEvent.setup();
      await render(<LayerView layer={layer} store={store} />);
      await user.press(screen.getByRole('tab', { name: 'About' }));

      await user.longPress(screen.getByTestId('list-row'));

      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    });
  });

  describe('a stopwatch', () => {
    function timed(): UserLayer {
      return {
        ...sampleLayer,
        collections: { ...sampleLayer.collections, holds: { fields: { seconds: { type: 'number', label: 'Hold', unit: 's' } } } },
        screens: {
          ...sampleLayer.screens,
          about: { title: 'About', body: [{ type: 'stopwatch', collection: 'holds', field: 'seconds', label: 'Breath hold' }] },
        },
      };
    }

    afterEach(() => jest.useRealTimers());

    it('saves the elapsed whole seconds as one record each time it is stopped', async () => {
      jest.useFakeTimers({ now: new Date(2026, 9, 30, 8, 0) });
      const store = createMemoryStore();
      await render(<LayerView layer={timed()} store={store} />);
      await fireEvent.press(screen.getByRole('tab', { name: 'About' }));

      await fireEvent.press(screen.getByRole('button', { name: 'Breath hold: start' }));
      await act(async () => void jest.advanceTimersByTime(95_400));
      expect(screen.getByText('1:35')).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: 'Breath hold: stop' }));

      expect(store.list('holds').map((r) => r.values)).toEqual([{ seconds: 95 }]);
      expect(screen.getByRole('button', { name: 'Breath hold: start' })).toBeOnTheScreen();
    });
  });

  describe('a node with showIf', () => {
    function prompting(withinHours?: number): UserLayer {
      return {
        ...sampleLayer,
        collections: { ...sampleLayer.collections, answers: { fields: { note: { type: 'text' } } } },
        screens: {
          ...sampleLayer.screens,
          about: {
            title: 'About',
            body: [{ type: 'text', value: 'What happened?', showIf: { newer: 'diary', than: 'answers', withinHours } }],
          },
        },
      };
    }

    async function show(layer: UserLayer, store: ReturnType<typeof createMemoryStore>) {
      const user = userEvent.setup();
      await render(<LayerView layer={layer} store={store} />);
      await user.press(screen.getByRole('tab', { name: 'About' }));
    }

    it('appears while the newest record of one collection is newer than any of the other, and hides once answered', async () => {
      let now = 1000;
      const store = createMemoryStore(() => now);
      await show(prompting(), store);
      expect(screen.queryByText('What happened?')).toBeNull();

      await act(async () => void store.add('diary', { mood: 1 }));
      expect(screen.getByText('What happened?')).toBeOnTheScreen();

      now = 2000;
      await act(async () => void store.add('answers', { note: 'late dinner' }));
      expect(screen.queryByText('What happened?')).toBeNull();
    });

    it('stays hidden once the prompting record is older than withinHours', async () => {
      const store = createMemoryStore(() => Date.now() - 20 * 3_600_000);
      store.add('diary', { mood: 1 });

      await show(prompting(18), store);

      expect(screen.queryByText('What happened?')).toBeNull();
    });

    function marked(when: object, value: string): UserLayer {
      return {
        ...sampleLayer,
        screens: { ...sampleLayer.screens, about: { title: 'About', body: [{ type: 'text', value, showIf: when }] } },
      } as UserLayer;
    }

    it('shows what is marked freshFor while the newest record is younger than that', async () => {
      const store = createMemoryStore(() => Date.now() - 2 * 3_600_000);
      store.add('diary', { mood: 1 });

      await show(marked({ collection: 'diary', freshFor: 24 }, 'Done'), store);

      expect(screen.getByText('Done')).toBeOnTheScreen();
    });

    it('hides what is marked freshFor once the newest record is older, and when there is none at all', async () => {
      const old = createMemoryStore(() => Date.now() - 30 * 3_600_000);
      old.add('diary', { mood: 1 });
      await show(marked({ collection: 'diary', freshFor: 24 }, 'Done'), old);
      expect(screen.queryByText('Done')).toBeNull();

      await show(marked({ collection: 'diary', freshFor: 24 }, 'Done'), createMemoryStore(() => Date.now()));
      expect(screen.queryByText('Done')).toBeNull();
    });

    it('shows what is marked dueAfter once the newest record is older than that, and while there is none at all', async () => {
      const old = createMemoryStore(() => Date.now() - 30 * 3_600_000);
      old.add('diary', { mood: 1 });
      await show(marked({ collection: 'diary', dueAfter: 24 }, 'Overdue'), old);
      expect(screen.getByText('Overdue')).toBeOnTheScreen();

      await show(marked({ collection: 'diary', dueAfter: 24 }, 'Overdue'), createMemoryStore(() => Date.now()));
      expect(screen.getByText('Overdue')).toBeOnTheScreen();
    });

    it('hides what is marked dueAfter while the newest record is younger than that', async () => {
      const store = createMemoryStore(() => Date.now() - 2 * 3_600_000);
      store.add('diary', { mood: 1 });

      await show(marked({ collection: 'diary', dueAfter: 24 }, 'Overdue'), store);

      expect(screen.queryByText('Overdue')).toBeNull();
    });
  });

  it('plots one point per record for each chart series', async () => {
    const { store, user } = await setup();
    store.add('diary', { mood: 1 });
    store.add('diary', { mood: 4 });

    await user.press(screen.getByRole('button', { name: 'History' }));

    expect(screen.getAllByLabelText(/^mood \d/).map((p) => p.props.accessibilityLabel)).toEqual([
      'mood 1',
      'mood 4',
    ]);
  });

  it('charts a collection computed by a script', async () => {
    const layer: UserLayer = {
      ...sampleLayer,
      collections: { ...sampleLayer.collections, doubled: { fields: { x: { type: 'number' } }, compute: 'double' } },
      scripts: {
        double: {
          source:
            'function main(i) { return i.collections.diary.map(function (r) { return { createdAt: r.createdAt, values: { x: r.values.mood * 2 } }; }); }',
          tests: [{ name: 't', input: { collections: { diary: [] } }, expect: [] }],
        },
      },
      screens: { ...sampleLayer.screens, about: { title: 'About', body: [{ type: 'chart', collection: 'doubled', series: ['x'] }] } },
    };
    const store = createMemoryStore(() => 1);
    store.add('diary', { mood: 2 });
    const user = userEvent.setup();
    await render(<LayerView layer={layer} store={store} />);

    await user.press(screen.getByRole('tab', { name: 'About' }));

    expect(screen.getByLabelText('x 4')).toBeOnTheScreen();
  });

  describe('when the layer changes (preview, accept, undo)', () => {
    it('falls back to the first tab when the open tab no longer exists', async () => {
      const { store, user } = await setup();
      await user.press(screen.getByRole('tab', { name: 'About' }));

      await screen.rerender(<LayerView layer={{ ...sampleLayer, tabs: [sampleLayer.tabs[0]!] }} store={store} />);

      expect(screen.getByRole('header', { name: 'Today' })).toBeOnTheScreen();
    });

    it('leaves a screen that no longer exists', async () => {
      const { store, user } = await setup();
      await user.press(screen.getByRole('button', { name: 'History' }));
      const { history: _gone, ...screens } = sampleLayer.screens;
      const today = { ...screens.today!, body: screens.today!.body.filter((n) => n.type !== 'button') };

      await screen.rerender(<LayerView layer={{ ...sampleLayer, screens: { ...screens, today } }} store={store} />);

      expect(screen.getByRole('header', { name: 'Today' })).toBeOnTheScreen();
    });

    it('drops form input made against the previous layer', async () => {
      const { store, user } = await setup();
      await user.press(screen.getByRole('button', { name: 'Mood 3' }));

      await screen.rerender(<LayerView layer={structuredClone(sampleLayer)} store={store} />);
      await user.press(screen.getByRole('button', { name: 'Save' }));

      expect(store.list('diary')).toHaveLength(0);
    });
  });

  it('keeps negative values distinguishable from zero on a chart', async () => {
    const layer: UserLayer = {
      ...sampleLayer,
      screens: { ...sampleLayer.screens, about: { title: 'About', body: [{ type: 'chart', collection: 'diary', series: ['mood'] }] } },
    };
    const store = createMemoryStore(() => 1);
    for (const mood of [-2, 0, 2]) store.add('diary', { mood });
    const user = userEvent.setup();
    await render(<LayerView layer={layer} store={store} />);
    await user.press(screen.getByRole('tab', { name: 'About' }));

    const height = (label: string) => StyleSheet.flatten(screen.getByLabelText(label).props.style).height as number;

    expect(height('mood -2')).toBeLessThan(height('mood 0'));
    expect(height('mood 0')).toBeLessThan(height('mood 2'));
  });

  describe('chart dates and gaps', () => {
    async function chartOf(days: number[], opts: { perDay?: number; window?: number } = {}) {
      const chart = { type: 'chart' as const, collection: 'diary', series: ['mood'], ...(opts.window ? { days: opts.window } : {}) };
      const layer: UserLayer = { ...sampleLayer, screens: { ...sampleLayer.screens, about: { title: 'About', body: [chart] } } };
      let now = 0;
      const store = createMemoryStore(() => now);
      for (const d of days) {
        for (let h = 0; h < (opts.perDay ?? 1); h++) {
          now = new Date(2026, 9, 20 + d, opts.perDay ? h : 12).getTime();
          store.add('diary', { mood: 2 });
        }
      }
      const user = userEvent.setup();
      await render(<LayerView layer={layer} store={store} />);
      await user.press(screen.getByRole('tab', { name: 'About' }));
    }
    const lay = async (width: number) =>
      await fireEvent(screen.getByTestId('bars-mood'), 'layout', { nativeEvent: { layout: { width, height: 80 } } });

    it('lines the series of one chart up on the same days, empty where one has no value', async () => {
      const layer: UserLayer = {
        ...sampleLayer,
        collections: { ...sampleLayer.collections, pair: { fields: { a: { type: 'number' }, b: { type: 'number' } } } },
        screens: { ...sampleLayer.screens, about: { title: 'About', body: [{ type: 'chart', collection: 'pair', series: ['a', 'b'] }] } },
      };
      let now = new Date(2026, 9, 20, 12).getTime();
      const store = createMemoryStore(() => now);
      store.add('pair', { a: 1 });
      now = new Date(2026, 9, 23, 12).getTime();
      store.add('pair', { a: 1, b: 2 });
      const user = userEvent.setup();
      await render(<LayerView layer={layer} store={store} />);
      await user.press(screen.getByRole('tab', { name: 'About' }));

      expect(screen.getAllByLabelText('a no data')).toHaveLength(2);
      expect(screen.getAllByLabelText('b no data')).toHaveLength(3);
      expect(screen.getAllByLabelText('b 2')).toHaveLength(1);
    });

    it('leaves an empty cell for each day without a record', async () => {
      await chartOf([0, 3]);

      expect(screen.getAllByLabelText(/^mood \d/)).toHaveLength(2);
      expect(screen.getAllByLabelText('mood no data')).toHaveLength(2);
    });

    it('writes the date under the first and last bars once the chart has a width', async () => {
      await chartOf([0, 3]);
      await lay(300);

      expect(screen.getByText('20.10')).toBeOnTheScreen();
      expect(screen.getByText('23.10')).toBeOnTheScreen();
    });

    it('skips dates when the days are too close to read, keeping the first', async () => {
      await chartOf(Array.from({ length: 30 }, (_, i) => i));
      await lay(300);

      expect(screen.getByText('20.10')).toBeOnTheScreen();
      expect(screen.queryByText('21.10')).toBeNull();
    });

    it('shows only the newest days a chart asks for', async () => {
      await chartOf([0, 1, 2, 3, 4], { window: 2 });

      expect(screen.getAllByLabelText(/^mood /)).toHaveLength(2);
    });

    it('drops the space between bars when they are too many to fit, so they stay visible', async () => {
      await chartOf([0, 1, 2], { perDay: 24 });
      await lay(300);

      expect(StyleSheet.flatten(screen.getByTestId('bars-mood').props.style).gap).toBe(0);
    });

    it('keeps the space between bars while they have room for it', async () => {
      await chartOf([0, 1, 2]);
      await lay(300);

      expect(StyleSheet.flatten(screen.getByTestId('bars-mood').props.style).gap).toBe(3);
    });

    it('spaces dates by where they fall, so empty days between full ones do not crowd them', async () => {
      await chartOf([0, 6], { perDay: 24 });
      await lay(286);

      expect(screen.getByText('21.10')).toBeOnTheScreen();
      expect(screen.queryByText('22.10')).toBeNull();
      expect(screen.queryByText('24.10')).toBeNull();
    });

    it('scales the bars to the days shown, not to older values outside them', async () => {
      const layer: UserLayer = {
        ...sampleLayer,
        screens: { ...sampleLayer.screens, about: { title: 'About', body: [{ type: 'chart', collection: 'diary', series: ['mood'], days: 2 }] } },
      };
      let now = new Date(2026, 9, 20, 12).getTime();
      const store = createMemoryStore(() => now);
      store.add('diary', { mood: 100 });
      now = new Date(2026, 9, 30, 12).getTime();
      store.add('diary', { mood: 2 });
      const user = userEvent.setup();
      await render(<LayerView layer={layer} store={store} />);
      await user.press(screen.getByRole('tab', { name: 'About' }));

      expect(StyleSheet.flatten(screen.getByLabelText('mood 2').props.style).height).toBe(80);
    });

    it('dates every day that has room for its date, however many bars it holds', async () => {
      await chartOf([0, 1, 2], { perDay: 24 });
      await lay(300);

      expect(screen.getByText('21.10')).toBeOnTheScreen();
      expect(screen.getByText('22.10')).toBeOnTheScreen();
    });
  });

  describe('a form that runs an action', () => {
    function actingForm(): UserLayer {
      const today = sampleLayer.screens.today!;
      const form = today.body[1]!;
      if (form.type !== 'form') throw new Error('fixture changed');
      return {
        ...sampleLayer,
        screens: {
          ...sampleLayer.screens,
          today: { ...today, body: [{ ...form, submitLabel: 'End night', action: 'endNight', requireAll: true }] },
        },
      };
    }

    async function open(run: () => Promise<string | void>) {
      const store = createMemoryStore(() => 1);
      const ran: number[] = [];
      const actions = {
        endNight: {
          description: 'x',
          run: async (ctx: { store: typeof store }) => {
            ran.push(ctx.store.list('diary').length);
            return run();
          },
        },
      };
      const user = userEvent.setup();
      await render(<LayerView layer={actingForm()} store={store} actions={actions} />);
      return { store, ran, user };
    }

    it('keeps the button unavailable until every scale is answered, text being optional', async () => {
      const { user } = await open(async () => 'ok');

      await user.type(screen.getByLabelText('Note'), 'slept well');
      expect(screen.getByRole('button', { name: 'End night' })).toBeDisabled();
      await user.press(screen.getByRole('button', { name: 'Mood 3' }));
      expect(screen.getByRole('button', { name: 'End night' })).toBeEnabled();
    });

    it('saves the answers, then runs the action and shows its message', async () => {
      const { store, ran, user } = await open(async () => 'Night saved');

      await user.press(screen.getByRole('button', { name: 'Mood 3' }));
      await user.press(screen.getByRole('button', { name: 'End night' }));

      expect(store.list('diary').map((r) => r.values)).toEqual([{ mood: 3 }]);
      expect(ran).toEqual([1]); // the action already sees the saved record
      expect(await screen.findByText('Night saved')).toBeOnTheScreen();
    });

    it('keeps the saved answers and shows the error when the action fails', async () => {
      const { store, user } = await open(async () => {
        throw new Error('sensor not found');
      });

      await user.press(screen.getByRole('button', { name: 'Mood 3' }));
      await user.press(screen.getByRole('button', { name: 'End night' }));

      expect(await screen.findByText(/sensor not found/)).toBeOnTheScreen();
      expect(store.list('diary')).toHaveLength(1);
    });

    it('says the action is running until it finishes', async () => {
      let finish!: (text: string) => void;
      const { user } = await open(() => new Promise<string>((resolve) => (finish = resolve)));

      await user.press(screen.getByRole('button', { name: 'Mood 3' }));
      await user.press(screen.getByRole('button', { name: 'End night' }));

      expect(screen.getByText('Working…')).toBeOnTheScreen();
      await act(async () => finish('Night saved'));
      expect(screen.queryByText('Working…')).toBeNull();
      expect(screen.getByText('Night saved')).toBeOnTheScreen();
    });

    it('keeps the outcome of an action that finished while another tab was open', async () => {
      let finish!: (text: string) => void;
      const { user } = await open(() => new Promise<string>((resolve) => (finish = resolve)));

      await user.press(screen.getByRole('button', { name: 'Mood 3' }));
      await user.press(screen.getByRole('button', { name: 'End night' }));
      await user.press(screen.getByRole('tab', { name: 'About' }));
      await act(async () => finish('Night saved'));
      await user.press(screen.getByRole('tab', { name: 'Today' }));

      expect(screen.getByText('Night saved')).toBeOnTheScreen();
    });
  });

  describe('sliders and forms that save on change', () => {
    const volumeForm: Extract<UserLayer['screens'][string]['body'][number], { type: 'form' }> = {
      type: 'form',
      collection: 'volume',
      saveOnChange: true,
      action: 'applyVolume',
      fields: [{ type: 'slider', field: 'level', label: 'Volume', min: 0, max: 10, step: 0.5 }],
    };
    const volumeLayer: UserLayer = {
      ...sampleLayer,
      collections: { ...sampleLayer.collections, volume: { fields: { level: { type: 'number' } } } },
      screens: { ...sampleLayer.screens, today: { title: 'Today', body: [volumeForm] } },
    };

    /** Stands in for the app's native slider: buttons that move the thumb, and one that lets it go. */
    function FakeSlider({ label, value, onChange, onRelease }: SliderProps) {
      return (
        <>
          <Text>{`thumb ${label} ${value}`}</Text>
          {[3, 4].map((v) => (
            <Pressable key={v} accessibilityRole="button" accessibilityLabel={`drag ${label} to ${v}`} onPress={() => onChange(v)} />
          ))}
          <Pressable accessibilityRole="button" accessibilityLabel={`let go of ${label}`} onPress={() => onRelease()} />
        </>
      );
    }

    async function open(layer: UserLayer, opts: { slider?: typeof FakeSlider; levels?: number[] } = {}) {
      const store = createMemoryStore(() => 1);
      for (const level of opts.levels ?? []) store.add('volume', { level });
      const ran: unknown[] = [];
      const actions = {
        applyVolume: { description: 'x', run: async (ctx: { store: typeof store }) => void ran.push(ctx.store.list('volume').at(-1)?.values) },
      };
      const user = userEvent.setup();
      await render(<LayerView layer={layer} store={store} actions={actions} slider={opts.slider} />);
      return { store, ran, user };
    }

    it('starts from the newest record and has no submit button', async () => {
      await open(volumeLayer, { slider: FakeSlider, levels: [2, 7] });

      expect(screen.getByText('thumb Volume 7')).toBeOnTheScreen();
      expect(screen.getByText('Volume: 7')).toBeOnTheScreen();
      expect(screen.getAllByRole('button').map((b) => b.props.accessibilityLabel)).toEqual([
        'drag Volume to 3',
        'drag Volume to 4',
        'let go of Volume',
      ]);
    });

    it('saves one record and runs the action once when the slider is let go, not while it moves', async () => {
      const { store, ran, user } = await open(volumeLayer, { slider: FakeSlider, levels: [7] });

      await user.press(screen.getByRole('button', { name: 'drag Volume to 3' }));
      await user.press(screen.getByRole('button', { name: 'drag Volume to 4' }));
      expect(store.list('volume')).toHaveLength(1);
      expect(screen.getByText('Volume: 4')).toBeOnTheScreen();

      await user.press(screen.getByRole('button', { name: 'let go of Volume' }));

      expect(store.list('volume').map((r) => r.values)).toEqual([{ level: 7 }, { level: 4 }]);
      await waitFor(() => expect(ran).toEqual([{ level: 4 }]));
    });

    it('without an app slider, steps with minus and plus buttons, each step saving', async () => {
      const { store, ran, user } = await open(volumeLayer, { levels: [7] });

      await user.press(screen.getByRole('button', { name: 'Volume +' }));
      await user.press(screen.getByRole('button', { name: 'Volume −' }));
      await user.press(screen.getByRole('button', { name: 'Volume −' }));

      expect(store.list('volume').map((r) => r.values.level)).toEqual([7, 7.5, 7, 6.5]);
      await waitFor(() => expect(ran).toHaveLength(3));
    });

    it('does not step past the ends of the range', async () => {
      const { store, user } = await open(volumeLayer, { levels: [10] });

      await user.press(screen.getByRole('button', { name: 'Volume +' }));

      expect(store.list('volume')).toHaveLength(1);
    });

    it('saves a scale of such a form as soon as it is picked', async () => {
      const layer: UserLayer = {
        ...volumeLayer,
        screens: {
          ...volumeLayer.screens,
          today: { title: 'Today', body: [{ ...volumeForm, fields: [{ type: 'scale', field: 'level', label: 'Level', min: 0, max: 3 }] }] },
        },
      };
      const { store, user } = await open(layer);

      await user.press(screen.getByRole('button', { name: 'Level 2' }));

      expect(store.list('volume').map((r) => r.values)).toEqual([{ level: 2 }]);
      expect(screen.getByRole('button', { name: 'Level 2' })).toBeSelected();
    });

    it('saves nothing when the slider is let go without a move', async () => {
      const { store, ran, user } = await open(volumeLayer, { slider: FakeSlider, levels: [7] });

      await user.press(screen.getByRole('button', { name: 'let go of Volume' }));

      expect(store.list('volume')).toHaveLength(1);
      expect(ran).toEqual([]);
    });

    it('saves nothing when a slider is moved back to where it was', async () => {
      const { store, user } = await open(volumeLayer, { slider: FakeSlider, levels: [4] });

      await user.press(screen.getByRole('button', { name: 'drag Volume to 3' }));
      await user.press(screen.getByRole('button', { name: 'drag Volume to 4' }));
      await user.press(screen.getByRole('button', { name: 'let go of Volume' }));

      expect(store.list('volume')).toHaveLength(1);
    });

    it('takes the final value a slider gives only on release', async () => {
      function Late({ onRelease }: SliderProps) {
        return <Pressable accessibilityRole="button" accessibilityLabel="release at 6" onPress={() => onRelease(6.1)} />;
      }
      const { store, user } = await open(volumeLayer, { slider: Late, levels: [7] });

      await user.press(screen.getByRole('button', { name: 'release at 6' }));

      expect(store.list('volume').map((r) => r.values.level)).toEqual([7, 6]);
    });

    it('does not let plus lower a stored value above the range', async () => {
      const { store, user } = await open(volumeLayer, { levels: [15] });

      await user.press(screen.getByRole('button', { name: 'Volume +' }));

      expect(store.list('volume')).toHaveLength(1);
    });

    it('saves no empty record when nothing was ever chosen', async () => {
      const { store, user } = await open(volumeLayer, { slider: FakeSlider });

      await user.press(screen.getByRole('button', { name: 'let go of Volume' }));

      expect(store.list('volume')).toHaveLength(0);
    });

    it('snaps a value from the app slider to the step and keeps it in the range', async () => {
      function Noisy({ onChange, onRelease }: SliderProps) {
        return (
          <>
            <Pressable accessibilityRole="button" accessibilityLabel="noisy" onPress={() => onChange(3.2600000001)} />
            <Pressable accessibilityRole="button" accessibilityLabel="past the end" onPress={() => onChange(11)} />
            <Pressable accessibilityRole="button" accessibilityLabel="release" onPress={() => onRelease()} />
          </>
        );
      }
      const { store, user } = await open(volumeLayer, { slider: Noisy });

      await user.press(screen.getByRole('button', { name: 'noisy' }));
      await user.press(screen.getByRole('button', { name: 'release' }));
      await user.press(screen.getByRole('button', { name: 'past the end' }));
      await user.press(screen.getByRole('button', { name: 'release' }));

      expect(store.list('volume').map((r) => r.values.level)).toEqual([3.5, 10]);
    });

    it('builds on the newest record at the moment of saving, not on what the form saw when it opened', async () => {
      const twoLayer: UserLayer = {
        ...volumeLayer,
        collections: { ...volumeLayer.collections, volume: { fields: { level: { type: 'number' }, bass: { type: 'number' } } } },
        screens: {
          ...volumeLayer.screens,
          today: {
            title: 'Today',
            body: [{ ...volumeForm, fields: [...volumeForm.fields, { type: 'slider', field: 'bass', label: 'Bass', min: 0, max: 10 }] }],
          },
        },
      };
      const { store, user } = await open(twoLayer, { slider: FakeSlider });
      await act(async () => void store.add('volume', { level: 7, bass: 2 }));

      expect(screen.getByText('Volume: 7')).toBeOnTheScreen();
      await user.press(screen.getByRole('button', { name: 'drag Bass to 4' }));
      await user.press(screen.getByRole('button', { name: 'let go of Bass' }));

      expect(store.list('volume').map((r) => r.values)).toEqual([{ level: 7, bass: 2 }, { level: 7, bass: 4 }]);
    });

    it('shows the value with the unit of its field', async () => {
      const withUnit: UserLayer = {
        ...volumeLayer,
        collections: { ...volumeLayer.collections, volume: { fields: { level: { type: 'number', unit: 'dB' } } } },
      };
      await open(withUnit, { levels: [7] });

      expect(screen.getByText('Volume: 7 dB')).toBeOnTheScreen();
    });

    it('in a form with a button that needs every answer, waits for the slider too', async () => {
      const layer: UserLayer = {
        ...sampleLayer,
        screens: {
          ...sampleLayer.screens,
          today: {
            title: 'Today',
            body: [
              {
                type: 'form',
                collection: 'diary',
                submitLabel: 'Save',
                requireAll: true,
                fields: [{ type: 'slider', field: 'mood', label: 'Mood', min: 0, max: 4 }],
              },
            ],
          },
        },
      };
      const { user } = await open(layer, { slider: FakeSlider });

      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      await user.press(screen.getByRole('button', { name: 'drag Mood to 3' }));
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    it('in a form with a button, puts the slider value into the record that button saves', async () => {
      const layer: UserLayer = {
        ...sampleLayer,
        screens: {
          ...sampleLayer.screens,
          today: {
            title: 'Today',
            body: [
              {
                type: 'form',
                collection: 'diary',
                submitLabel: 'Save',
                fields: [{ type: 'slider', field: 'mood', label: 'Mood', min: 0, max: 4 }],
              },
            ],
          },
        },
      };
      const { store, user } = await open(layer, { slider: FakeSlider });

      await user.press(screen.getByRole('button', { name: 'drag Mood to 3' }));
      await user.press(screen.getByRole('button', { name: 'let go of Mood' }));
      expect(store.list('diary')).toHaveLength(0);
      await user.press(screen.getByRole('button', { name: 'Save' }));

      expect(store.list('diary').map((r) => r.values)).toEqual([{ mood: 3 }]);
    });
  });

  describe('action buttons', () => {
    function actionLayer(): UserLayer {
      return {
        ...sampleLayer,
        screens: { ...sampleLayer.screens, about: { title: 'About', body: [{ type: 'action', label: 'Import', action: 'importNight' }] } },
      };
    }

    it('gives the action the shown layer and the context the shell provides', async () => {
      const shown = actionLayer();
      const seen: unknown[] = [];
      const snapshotDatabase = async () => 'file:///snap.db';
      const actions = {
        importNight: {
          description: 'x',
          run: async (ctx: { layer?: UserLayer; snapshotDatabase?: () => Promise<string> }) => {
            seen.push(ctx.layer, await ctx.snapshotDatabase?.());
          },
        },
      };
      const user = userEvent.setup();
      await render(<LayerView layer={shown} store={createMemoryStore()} actions={actions} context={{ snapshotDatabase }} />);
      await user.press(screen.getByRole('tab', { name: 'About' }));

      await user.press(screen.getByRole('button', { name: 'Import' }));

      await waitFor(() => expect(seen).toEqual([shown, 'file:///snap.db']));
    });

    it('runs the app action with the data store and shows its message', async () => {
      const store = createMemoryStore(() => 1);
      const actions = {
        importNight: {
          description: 'imports a night',
          run: async (ctx: { store: typeof store }) => {
            ctx.store.add('diary', { mood: 1 });
            return 'Imported 1 night';
          },
        },
      };
      const user = userEvent.setup();
      await render(<LayerView layer={actionLayer()} store={store} actions={actions} />);
      await user.press(screen.getByRole('tab', { name: 'About' }));

      await user.press(screen.getByRole('button', { name: 'Import' }));

      expect(await screen.findByText('Imported 1 night')).toBeOnTheScreen();
      expect(store.list('diary')).toHaveLength(1);
    });

    it('shows the error of a failing action instead of crashing', async () => {
      const actions = {
        importNight: {
          description: 'x',
          run: async () => {
            throw new Error('no file chosen');
          },
        },
      };
      const user = userEvent.setup();
      await render(<LayerView layer={actionLayer()} store={createMemoryStore()} actions={actions} />);
      await user.press(screen.getByRole('tab', { name: 'About' }));

      await user.press(screen.getByRole('button', { name: 'Import' }));

      expect(await screen.findByText(/no file chosen/)).toBeOnTheScreen();
    });

    it('says the action is running, in the words the app gives', async () => {
      const actions = { importNight: { description: 'x', run: () => new Promise<string>(() => {}) } };
      const user = userEvent.setup();
      await render(
        <LayerView layer={actionLayer()} store={createMemoryStore()} actions={actions} runningLabel="Выполняется…" />
      );
      await user.press(screen.getByRole('tab', { name: 'About' }));

      await user.press(screen.getByRole('button', { name: 'Import' }));

      expect(screen.getByText('Выполняется…')).toBeOnTheScreen();
    });
  });

  describe('field presentation', () => {
    const labelled: UserLayer = {
      ...sampleLayer,
      collections: {
        diary: {
          fields: {
            mood: { type: 'number', label: 'Настроение', unit: 'балл' },
            note: { type: 'text', label: 'Заметка' },
            self: { type: 'number', label: 'Проснулся сам', valueLabels: { '0': 'нет', '1': 'да' } },
          },
        },
      },
      screens: {
        ...sampleLayer.screens,
        about: {
          title: 'About',
          body: [
            {
              type: 'form',
              collection: 'diary',
              submitLabel: 'Save',
              fields: [{ type: 'scale', field: 'self', label: 'Проснулся сам', min: 0, max: 1 }],
            },
            { type: 'chart', collection: 'diary', series: ['mood'] },
            { type: 'list', collection: 'diary', fields: ['mood', 'note', 'self'] },
          ],
        },
      },
    };

    async function open(store = createMemoryStore(() => 1)) {
      const user = userEvent.setup();
      await render(<LayerView layer={labelled} store={store} />);
      await user.press(screen.getByRole('tab', { name: 'About' }));
      return { user, store };
    }

    it('titles a chart series with the field label and unit', async () => {
      await open();

      expect(screen.getByText('Настроение, балл')).toBeOnTheScreen();
    });

    it('shows list values with labels, units and value labels', async () => {
      const store = createMemoryStore(() => 1);
      store.add('diary', { mood: 3, note: 'ok', self: 1 });
      await open(store);

      expect(screen.getByText('Настроение: 3 балл · Заметка: ok · Проснулся сам: да')).toBeOnTheScreen();
    });

    it('puts value labels on scale buttons and saves the number', async () => {
      const { user, store } = await open();

      await user.press(screen.getByRole('button', { name: 'Проснулся сам да' }));
      await user.press(screen.getByRole('button', { name: 'Save' }));

      expect(store.list('diary').map((r) => r.values)).toEqual([{ self: 1 }]);
    });
  });

  it('shows records added elsewhere without a reload', async () => {
    const { store, user } = await setup();
    await user.press(screen.getByRole('button', { name: 'History' }));

    await act(async () => {
      store.add('diary', { mood: 2, note: 'from agent' });
    });

    expect(screen.getAllByTestId('list-row')).toHaveLength(1);
  });
});
