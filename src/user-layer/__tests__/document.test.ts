import { validateLayer } from '../document';

/** A small but complete layer: a diary collection, a form screen, a history screen. */
function sampleLayer(): any {
  return {
    schemaVersion: 1,
    collections: {
      diary: {
        fields: {
          mood: { type: 'number' },
          note: { type: 'text' },
        },
      },
    },
    screens: {
      today: {
        title: 'Today',
        body: [
          { type: 'text', value: 'How was the day?' },
          {
            type: 'form',
            collection: 'diary',
            submitLabel: 'Save',
            fields: [
              { type: 'scale', field: 'mood', label: 'Mood', min: 0, max: 4 },
              { type: 'textInput', field: 'note', label: 'Note', multiline: true },
            ],
          },
          { type: 'button', label: 'History', navigate: 'history' },
        ],
      },
      history: {
        title: 'History',
        body: [
          { type: 'chart', collection: 'diary', series: ['mood'] },
          { type: 'list', collection: 'diary', fields: ['mood', 'note'] },
        ],
      },
    },
    tabs: [
      { screen: 'today', title: 'Today' },
      { screen: 'history', title: 'History' },
    ],
  };
}

function errorPaths(input: unknown): (string | number)[][] {
  const r = validateLayer(input);
  return r.ok ? [] : r.errors.map((e) => e.path);
}

describe('validateLayer', () => {
  it('accepts a complete layer and returns it typed', () => {
    const r = validateLayer(sampleLayer());

    expect(r.ok).toBe(true);
    expect(r.ok && r.layer.tabs.map((t) => t.screen)).toEqual(['today', 'history']);
  });

  it('rejects an unsupported schema version', () => {
    const layer = { ...sampleLayer(), schemaVersion: 2 };

    expect(errorPaths(layer)).toContainEqual(['schemaVersion']);
  });

  it('rejects a node type the component kit does not have, pointing at the node', () => {
    const layer = sampleLayer();
    layer.screens.today.body[0] = { type: 'video', src: 'x' };

    expect(errorPaths(layer)).toContainEqual(['screens', 'today', 'body', 0, 'type']);
  });

  it('rejects a scale whose minimum is not below its maximum', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].fields[0].min = 4;

    expect(errorPaths(layer)).toContainEqual(['screens', 'today', 'body', 1, 'fields', 0, 'max']);
  });

  it('rejects a tab pointing at a missing screen', () => {
    const layer = sampleLayer();
    layer.tabs[1].screen = 'nowhere';

    expect(errorPaths(layer)).toEqual([['tabs', 1, 'screen']]);
  });

  it('rejects a layer with no tabs', () => {
    const layer = { ...sampleLayer(), tabs: [] };

    expect(errorPaths(layer)).toContainEqual(['tabs']);
  });

  it('rejects a button navigating to a missing screen', () => {
    const layer = sampleLayer();
    layer.screens.today.body[2].navigate = 'nowhere';

    expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 2, 'navigate']]);
  });

  it('rejects a form, list or chart bound to a missing collection', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].collection = 'nope';
    layer.screens.history.body[0].collection = 'nope';
    layer.screens.history.body[1].collection = 'nope';

    expect(errorPaths(layer)).toEqual([
      ['screens', 'today', 'body', 1, 'collection'],
      ['screens', 'history', 'body', 0, 'collection'],
      ['screens', 'history', 'body', 1, 'collection'],
    ]);
  });

  it('rejects an input bound to a field its collection does not define', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].fields[1].field = 'energy';

    expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'fields', 1, 'field']]);
  });

  it('rejects a scale bound to a text field', () => {
    const layer = sampleLayer();
    layer.collections.diary.fields.title = { type: 'text' };
    layer.screens.today.body[1].fields[0].field = 'title';

    expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'fields', 0, 'field']]);
  });

  it('rejects a text input bound to a number field', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].fields[1].field = 'mood';

    expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'fields', 1, 'field']]);
  });

  describe('a text input with a voice recording field', () => {
    const withAudio = (audioField: string, def: unknown = { type: 'text' }) => {
      const layer = sampleLayer();
      if (def) layer.collections.diary.fields[audioField] = def;
      layer.screens.today.body[1].fields[1].audioField = audioField;
      return layer;
    };
    const at = ['screens', 'today', 'body', 1, 'fields', 1, 'audioField'];

    it('accepts a text field of the same collection for the recordings', () => {
      expect(errorPaths(withAudio('noteAudio'))).toEqual([]);
    });

    it('rejects a recording field the collection does not define', () => {
      expect(errorPaths(withAudio('noteAudio', null))).toEqual([at]);
    });

    it('rejects a recording field that is not text', () => {
      expect(errorPaths(withAudio('noteAudio', { type: 'number' }))).toEqual([at]);
    });

    it('rejects keeping the recordings in a field the form also asks', () => {
      expect(errorPaths(withAudio('note'))).toEqual([at]);
    });
  });

  describe('a text input that answers the whole form', () => {
    it('accepts one beside the questions it fills', () => {
      const layer = sampleLayer();
      layer.screens.today.body[1].fields[1].fillsForm = true;

      expect(errorPaths(layer)).toEqual([]);
    });

    it('rejects a second one in the same form', () => {
      const layer = sampleLayer();
      layer.collections.diary.fields.story = { type: 'text' };
      layer.screens.today.body[1].fields.push({ type: 'textInput', field: 'story', label: 'Story', fillsForm: true });
      layer.screens.today.body[1].fields[1].fillsForm = true;

      expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'fields', 2, 'fillsForm']]);
    });

    it('rejects one with no other question to fill', () => {
      const layer = sampleLayer();
      layer.screens.today.body[1].fields = [{ type: 'textInput', field: 'note', label: 'Note', fillsForm: true }];

      expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'fields', 0, 'fillsForm']]);
    });
  });

  it('rejects a chart series that is not a number field', () => {
    const layer = sampleLayer();
    layer.screens.history.body[0].series = ['mood', 'note', 'missing'];

    expect(errorPaths(layer)).toEqual([
      ['screens', 'history', 'body', 0, 'series', 1],
      ['screens', 'history', 'body', 0, 'series', 2],
    ]);
  });

  it('accepts a list limited to its newest records', () => {
    const layer = sampleLayer();
    layer.screens.history.body[1].limit = 1;

    expect(errorPaths(layer)).toEqual([]);
  });

  it('rejects a list limit that is not a positive whole number', () => {
    const layer = sampleLayer();
    layer.screens.history.body[1].limit = 0;

    expect(errorPaths(layer)).toEqual([['screens', 'history', 'body', 1, 'limit']]);
  });

  it('accepts a chart limited to its newest days and rejects a count that is not a positive whole number', () => {
    const layer = sampleLayer();
    layer.screens.history.body[0].days = 7;
    expect(errorPaths(layer)).toEqual([]);

    layer.screens.history.body[0].days = 0;
    expect(errorPaths(layer)).toEqual([['screens', 'history', 'body', 0, 'days']]);
  });

  it('accepts a node shown only while a record of one collection is newer than any of another', () => {
    const layer = sampleLayer();
    layer.screens.history.body[1].showIf = { newer: 'diary', than: 'diary', withinHours: 18 };

    expect(errorPaths(layer)).toEqual([]);
  });

  it('rejects a showIf naming a missing collection', () => {
    const layer = sampleLayer();
    layer.screens.history.body[1].showIf = { newer: 'missing', than: 'diary' };

    expect(errorPaths(layer)).toEqual([['screens', 'history', 'body', 1, 'showIf', 'newer']]);
  });

  it('accepts a stopwatch saving into a number field', () => {
    const layer = sampleLayer();
    layer.screens.history.body.push({ type: 'stopwatch', collection: 'diary', field: 'mood', label: 'Hold' });

    expect(errorPaths(layer)).toEqual([]);
  });

  it('rejects a stopwatch saving into a text field', () => {
    const layer = sampleLayer();
    layer.screens.history.body.push({ type: 'stopwatch', collection: 'diary', field: 'note', label: 'Hold' });

    expect(errorPaths(layer)).toEqual([['screens', 'history', 'body', 2, 'field']]);
  });

  it('rejects a list column its collection does not define', () => {
    const layer = sampleLayer();
    layer.screens.history.body[1].fields = ['mood', 'missing'];

    expect(errorPaths(layer)).toEqual([['screens', 'history', 'body', 1, 'fields', 1]]);
  });

  it('accepts daily reminders', () => {
    const layer = { ...sampleLayer(), reminders: [{ id: 'evening', time: '21:00', title: 'Diary', body: 'Fill in today' }] };

    expect(validateLayer(layer).ok).toBe(true);
  });

  it('accepts a reminder skipped once its collection got a record shortly before it', () => {
    const skipIfRecorded = { collection: 'diary', withinHours: 12 };
    const layer = { ...sampleLayer(), reminders: [{ id: 'evening', time: '21:00', title: 'Diary', skipIfRecorded }] };

    expect(errorPaths(layer)).toEqual([]);
  });

  it('rejects a reminder skip bound to a missing collection', () => {
    const skipIfRecorded = { collection: 'missing', withinHours: 12 };
    const layer = { ...sampleLayer(), reminders: [{ id: 'evening', time: '21:00', title: 'Diary', skipIfRecorded }] };

    expect(errorPaths(layer)).toEqual([['reminders', 0, 'skipIfRecorded', 'collection']]);
  });

  it('accepts a reminder that opens an existing screen', () => {
    const layer = { ...sampleLayer(), reminders: [{ id: 'evening', time: '21:00', title: 'Diary', screen: 'history' }] };

    expect(errorPaths(layer)).toEqual([]);
  });

  it('rejects a reminder that opens a missing screen', () => {
    const layer = { ...sampleLayer(), reminders: [{ id: 'evening', time: '21:00', title: 'Diary', screen: 'missing' }] };

    expect(errorPaths(layer)).toEqual([['reminders', 0, 'screen']]);
  });

  it('accepts a weekly reminder on a weekday (1 Monday … 7 Sunday) skipped for up to a week', () => {
    const skipIfRecorded = { collection: 'diary', withinHours: 168 };
    const layer = { ...sampleLayer(), reminders: [{ id: 'week', time: '20:00', weekday: 7, title: 'Week', skipIfRecorded }] };

    expect(errorPaths(layer)).toEqual([]);
  });

  it.each([0, 8, 1.5])('rejects weekday %s', (weekday) => {
    const layer = { ...sampleLayer(), reminders: [{ id: 'week', time: '20:00', weekday, title: 'Week' }] };

    expect(errorPaths(layer)).toEqual([['reminders', 0, 'weekday']]);
  });

  it.each([0, 169])('rejects a reminder skip window of %s hours', (withinHours) => {
    const skipIfRecorded = { collection: 'diary', withinHours };
    const layer = { ...sampleLayer(), reminders: [{ id: 'evening', time: '21:00', title: 'Diary', skipIfRecorded }] };

    expect(errorPaths(layer)).toEqual([['reminders', 0, 'skipIfRecorded', 'withinHours']]);
  });

  it.each(['25:00', '21:60', '9:30', '21-00'])('rejects reminder time %s', (time) => {
    const layer = { ...sampleLayer(), reminders: [{ id: 'r', time, title: 'x' }] };

    expect(errorPaths(layer)).toEqual([['reminders', 0, 'time']]);
  });

  it('rejects two reminders with the same id', () => {
    const layer = {
      ...sampleLayer(),
      reminders: [
        { id: 'r', time: '08:00', title: 'a' },
        { id: 'r', time: '21:00', title: 'b' },
      ],
    };

    expect(errorPaths(layer)).toEqual([['reminders', 1, 'id']]);
  });

  it('rejects a property the format does not define, pointing at the property', () => {
    const layer = { ...sampleLayer(), remniders: [] };
    layer.screens.today.body[0].colour = 'red';

    expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 0, 'colour'], ['remniders']]);
  });

  it('rejects an unknown property on a scale too', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].fields[0].minlabel = 'low';

    expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'fields', 0, 'minlabel']]);
  });

  it('rejects a scale with more than 11 steps', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].fields[0].max = 11;

    expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'fields', 0, 'max']]);
  });

  it('accepts a scale of exactly 11 steps', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].fields[0].max = 10;

    expect(validateLayer(layer).ok).toBe(true);
  });

  it('accepts a scale with a word for every step', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].fields[0].stepLabels = ['none', 'little', 'usual', 'more', 'much'];

    expect(validateLayer(layer).ok).toBe(true);
  });

  it('rejects step words that do not match the steps one to one', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].fields[0].stepLabels = ['none', 'usual', 'much'];

    expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'fields', 0, 'stepLabels']]);
  });

  it('accepts a scale with a colour for every step', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].fields[0].stepColors = ['#1d4f91', '#3a78b8', '#4f7d4f', '#b0610f', '#a3271f'];

    expect(validateLayer(layer).ok).toBe(true);
  });

  it('rejects step colours that do not match the steps one to one', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].fields[0].stepColors = ['#1d4f91', '#4f7d4f', '#a3271f'];

    expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'fields', 0, 'stepColors']]);
  });

  it('rejects a step colour that is not a #rrggbb colour', () => {
    const layer = sampleLayer();
    layer.screens.today.body[1].fields[0].stepColors = ['blue', '#3a78b8', '#4f7d4f', '#b0610f', '#a3271f'];

    expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'fields', 0, 'stepColors', 0]]);
  });

  it('rejects a form with two inputs for the same field', () => {
    const layer = sampleLayer();
    layer.collections.diary.fields.energy = { type: 'number' };
    layer.screens.today.body[1].fields.push({ type: 'scale', field: 'mood', label: 'Again', min: 0, max: 4 });

    expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'fields', 2, 'field']]);
  });

  it('rejects a field repeated in chart series or list columns', () => {
    const layer = sampleLayer();
    layer.screens.history.body[0].series = ['mood', 'mood'];
    layer.screens.history.body[1].fields = ['note', 'note'];

    expect(errorPaths(layer)).toEqual([
      ['screens', 'history', 'body', 0, 'series', 1],
      ['screens', 'history', 'body', 1, 'fields', 1],
    ]);
  });

  describe('field labels', () => {
    it('accepts a label and unit on any field, and value labels on a number field', () => {
      const layer = sampleLayer();
      layer.collections.diary.fields.mood = { type: 'number', label: 'Настроение', unit: 'балл', valueLabels: { '0': 'плохо', '4': 'отлично' } };
      layer.collections.diary.fields.note = { type: 'text', label: 'Заметка' };

      expect(validateLayer(layer).ok).toBe(true);
    });

    it('rejects value labels on a text field', () => {
      const layer = sampleLayer();
      layer.collections.diary.fields.note = { type: 'text', valueLabels: { '0': 'x' } };

      expect(errorPaths(layer)).toEqual([['collections', 'diary', 'fields', 'note', 'valueLabels']]);
    });

    it('rejects a value label whose key is not a number', () => {
      const layer = sampleLayer();
      layer.collections.diary.fields.mood = { type: 'number', valueLabels: { yes: 'да' } };

      expect(errorPaths(layer)).toEqual([['collections', 'diary', 'fields', 'mood', 'valueLabels', 'yes']]);
    });
  });

  describe('forms that run an action', () => {
    it('accepts a form that runs an app action after saving and needs every scale answered', () => {
      const layer = sampleLayer();
      Object.assign(layer.screens.today.body[1], { action: 'importNight', requireAll: true });

      expect(validateLayer(layer, { actions: ['importNight'] }).ok).toBe(true);
    });

    it('rejects a form running an action the app does not provide', () => {
      const layer = sampleLayer();
      layer.screens.today.body[1].action = 'deleteAll';

      const r = validateLayer(layer, { actions: ['importNight'] });

      expect(r.ok ? [] : r.errors.map((e) => e.path)).toEqual([['screens', 'today', 'body', 1, 'action']]);
    });
  });

  describe('sliders and forms that save on change', () => {
    /** The sample layer with a volume form: one slider, saved on every change, running an action. */
    function volumeLayer(form: Record<string, unknown> = {}, slider: Record<string, unknown> = {}): any {
      const layer = sampleLayer();
      layer.collections.volume = { fields: { level: { type: 'number' }, note: { type: 'text' } } };
      layer.screens.today.body.push({
        type: 'form',
        collection: 'volume',
        saveOnChange: true,
        action: 'applyVolume',
        fields: [{ type: 'slider', field: 'level', label: 'Volume', min: 0, max: 10, step: 0.5, ...slider }],
        ...form,
      });
      return layer;
    }
    const volumePaths = (layer: unknown) => {
      const r = validateLayer(layer, { actions: ['applyVolume'] });
      return r.ok ? [] : r.errors.map((e) => e.path);
    };

    it('accepts a slider over a number field in a form that saves on change, with no submit label', () => {
      expect(volumePaths(volumeLayer())).toEqual([]);
    });

    it('accepts a slider with end words in an ordinary form', () => {
      const layer = sampleLayer();
      layer.screens.today.body[1].fields.push({
        type: 'slider', field: 'mood', label: 'Mood', min: -1, max: 1, minLabel: 'low', maxLabel: 'high',
      });
      layer.screens.today.body[1].fields.splice(0, 1);

      expect(errorPaths(layer)).toEqual([]);
    });

    it('rejects a slider over a text field', () => {
      expect(volumePaths(volumeLayer({}, { field: 'note' }))).toEqual([['screens', 'today', 'body', 3, 'fields', 0, 'field']]);
    });

    it('rejects a slider whose minimum is not below its maximum', () => {
      expect(volumePaths(volumeLayer({}, { min: 10 }))).toEqual([['screens', 'today', 'body', 3, 'fields', 0, 'max']]);
    });

    it('rejects a step that is not positive or is wider than the range', () => {
      expect(volumePaths(volumeLayer({}, { step: 0 }))).toEqual([['screens', 'today', 'body', 3, 'fields', 0, 'step']]);
      expect(volumePaths(volumeLayer({}, { step: 20 }))).toEqual([['screens', 'today', 'body', 3, 'fields', 0, 'step']]);
    });

    it('rejects a step that does not divide the range: the last stop would be off the grid', () => {
      expect(volumePaths(volumeLayer({}, { step: 3 }))).toEqual([['screens', 'today', 'body', 3, 'fields', 0, 'step']]);
      expect(volumePaths(volumeLayer({}, { min: 0, max: 1, step: 0.1 }))).toEqual([]);
    });

    it('rejects a button label or requireAll on a form that saves on change: it has no button', () => {
      expect(volumePaths(volumeLayer({ submitLabel: 'Apply', requireAll: true }))).toEqual([
        ['screens', 'today', 'body', 3, 'submitLabel'],
        ['screens', 'today', 'body', 3, 'requireAll'],
      ]);
    });

    it('rejects a form that saves on submit but has no submit label', () => {
      const layer = sampleLayer();
      delete layer.screens.today.body[1].submitLabel;

      expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'submitLabel']]);
    });

    it('rejects a text input in a form that saves on change: every keystroke would be a record', () => {
      const layer = volumeLayer();
      layer.screens.today.body[3].fields.push({ type: 'textInput', field: 'note', label: 'Note' });

      expect(volumePaths(layer)).toEqual([['screens', 'today', 'body', 3, 'fields', 1]]);
    });
  });

  describe('actions run when the app opens', () => {
    it('accepts actions the app provides', () => {
      const layer = { ...sampleLayer(), onOpen: ['logWeather'] };

      expect(validateLayer(layer, { actions: ['logWeather'] }).ok).toBe(true);
    });

    it('rejects an action the app does not provide, pointing at it', () => {
      const layer = { ...sampleLayer(), onOpen: ['logWeather', 'deleteAll'] };

      const r = validateLayer(layer, { actions: ['logWeather'] });

      expect(r.ok ? [] : r.errors.map((e) => e.path)).toEqual([['onOpen', 1]]);
    });
  });

  describe('action buttons', () => {
    function withAction(action: string): any {
      const layer = sampleLayer();
      layer.screens.history.body.push({ type: 'action', label: 'Import', action });
      return layer;
    }

    it('accepts a button running an action the app provides', () => {
      expect(validateLayer(withAction('importNight'), { actions: ['importNight'] }).ok).toBe(true);
    });

    it('rejects an action the app does not provide', () => {
      const r = validateLayer(withAction('formatPhone'), { actions: ['importNight'] });

      expect(r.ok ? [] : r.errors.map((e) => e.path)).toEqual([['screens', 'history', 'body', 2, 'action']]);
    });

    it('knows no actions unless the app declares them', () => {
      expect(errorPaths(withAction('importNight'))).toEqual([['screens', 'history', 'body', 2, 'action']]);
    });
  });

  describe('computed collections', () => {
    function withComputed(): any {
      const layer = sampleLayer();
      layer.collections.moodAvg = { fields: { mean: { type: 'number' } }, compute: 'avg' };
      layer.scripts = {
        avg: {
          source: 'function main(input) { return []; }',
          tests: [{ name: 'empty', input: { collections: { diary: [] } }, expect: [] }],
        },
      };
      layer.screens.history.body.push({ type: 'chart', collection: 'moodAvg', series: ['mean'] });
      return layer;
    }

    it('accepts a collection computed by a script', () => {
      expect(validateLayer(withComputed()).ok).toBe(true);
    });

    it('rejects a computed collection whose script does not exist', () => {
      const layer = withComputed();
      layer.collections.moodAvg.compute = 'missing';

      expect(errorPaths(layer)).toEqual([['collections', 'moodAvg', 'compute']]);
    });

    it('rejects a form writing into a computed collection', () => {
      const layer = withComputed();
      layer.screens.today.body[1].collection = 'moodAvg';
      layer.screens.today.body[1].fields = [{ type: 'scale', field: 'mean', label: 'm', min: 0, max: 4 }];

      expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'collection']]);
    });

    it('rejects a script without tests', () => {
      const layer = withComputed();
      layer.scripts.avg.tests = [];

      expect(errorPaths(layer)).toContainEqual(['scripts', 'avg', 'tests']);
    });
  });

  describe('a form that offers to fill itself from other records', () => {
    function withPrefill(): any {
      const layer = sampleLayer();
      layer.collections.notes = { fields: { text: { type: 'text' }, said: { type: 'text' } } };
      layer.screens.today.body[1].prefillFrom = [{ collection: 'notes', fields: ['text', 'said'] }];
      return layer;
    }

    it('accepts a form naming a collection and the fields to read', () => {
      expect(validateLayer(withPrefill()).ok).toBe(true);
    });

    it('rejects a collection that does not exist', () => {
      const layer = withPrefill();
      layer.screens.today.body[1].prefillFrom[0].collection = 'missing';

      expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'prefillFrom', 0, 'collection']]);
    });

    it('rejects a field the collection does not have', () => {
      const layer = withPrefill();
      layer.screens.today.body[1].prefillFrom[0].fields = ['text', 'nowhere'];

      expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'prefillFrom', 0, 'fields', 1]]);
    });

    it('rejects reading a number field, which has no words to sort', () => {
      const layer = withPrefill();
      layer.collections.notes.fields.score = { type: 'number' };
      layer.screens.today.body[1].prefillFrom[0].fields = ['score'];

      expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'prefillFrom', 0, 'fields', 0]]);
    });

    it('rejects a form filling itself from its own collection, which would echo what is there', () => {
      const layer = withPrefill();
      layer.screens.today.body[1].prefillFrom = [{ collection: 'diary', fields: ['note'] }];

      expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'prefillFrom', 0, 'collection']]);
    });

    it('takes several sources, so an evening form reads the whole day', () => {
      const layer = withPrefill();
      layer.collections.checkins = { fields: { story: { type: 'text' } } };
      layer.screens.today.body[1].prefillFrom = [
        { collection: 'checkins', fields: ['story'], today: true },
        { collection: 'notes', fields: ['text'], today: true },
      ];

      expect(validateLayer(layer).ok).toBe(true);
    });

    it('names the source that is wrong, not just the form', () => {
      const layer = withPrefill();
      layer.screens.today.body[1].prefillFrom = [
        { collection: 'notes', fields: ['text'] },
        { collection: 'missing', fields: ['text'] },
      ];

      expect(errorPaths(layer)).toEqual([['screens', 'today', 'body', 1, 'prefillFrom', 1, 'collection']]);
    });

    it('accepts a limit on how many records are read', () => {
      const layer = withPrefill();
      layer.screens.today.body[1].prefillFrom[0].limit = 3;

      expect(validateLayer(layer).ok).toBe(true);
    });

    it('rejects a limit of none, which would read nothing', () => {
      const layer = withPrefill();
      layer.screens.today.body[1].prefillFrom[0].limit = 0;

      expect(errorPaths(layer)).toContainEqual(['screens', 'today', 'body', 1, 'prefillFrom', 0, 'limit']);
    });

    it('needs at least one field, because an empty list would fill nothing', () => {
      const layer = withPrefill();
      layer.screens.today.body[1].prefillFrom[0].fields = [];

      expect(errorPaths(layer)).toContainEqual(['screens', 'today', 'body', 1, 'prefillFrom', 0, 'fields']);
    });
  });

  describe('a capture node', () => {
    function withCapture(): any {
      const layer = sampleLayer();
      layer.collections.notes = {
        fields: {
          text: { type: 'text' },
          textAudio: { type: 'text' },
          why: { type: 'text' },
          state: { type: 'text' },
          channel: { type: 'text' },
          idea: { type: 'number' },
          forces: { type: 'number' },
        },
      };
      layer.screens.capture = {
        title: 'Say it',
        body: [
          {
            type: 'capture',
            collection: 'notes',
            textField: 'text',
            audioField: 'textAudio',
            whyField: 'why',
            stateField: 'state',
            submitLabel: 'Save',
            labels: [
              { field: 'idea', label: 'Idea', about: 'A thought of their own worth keeping.' },
              {
                field: 'forces',
                label: 'Forces',
                about: 'What gave them strength today.',
                payload: [{ field: 'channel', about: 'Which source', options: ['body', 'social'] }],
              },
            ],
          },
        ],
      };
      layer.tabs.push({ screen: 'capture', title: 'Say it' });
      return layer;
    }

    it('accepts a screen that records, classifies and saves one note', () => {
      expect(validateLayer(withCapture()).ok).toBe(true);
    });

    it('rejects a capture writing into a collection that does not exist', () => {
      const layer = withCapture();
      layer.screens.capture.body[0].collection = 'missing';

      expect(errorPaths(layer)).toEqual([['screens', 'capture', 'body', 0, 'collection']]);
    });

    it('rejects a capture writing into a computed collection', () => {
      const layer = withCapture();
      layer.collections.notes.compute = 'avg';
      layer.scripts = {
        avg: { source: 'function main() { return []; }', tests: [{ name: 'e', input: {}, expect: [] }] },
      };

      expect(errorPaths(layer)).toContainEqual(['screens', 'capture', 'body', 0, 'collection']);
    });

    it('rejects a text field that is not one of the collection', () => {
      const layer = withCapture();
      layer.screens.capture.body[0].textField = 'mood';

      expect(errorPaths(layer)).toEqual([['screens', 'capture', 'body', 0, 'textField']]);
    });

    it('rejects an audio field that is not text', () => {
      const layer = withCapture();
      layer.screens.capture.body[0].audioField = 'idea';

      expect(errorPaths(layer)).toEqual([['screens', 'capture', 'body', 0, 'audioField']]);
    });

    it('rejects an audio field that is the text field itself, which would overwrite the words', () => {
      const layer = withCapture();
      layer.screens.capture.body[0].audioField = 'text';

      expect(errorPaths(layer)).toEqual([['screens', 'capture', 'body', 0, 'audioField']]);
    });

    it('rejects a label stored in a field that is not a number', () => {
      const layer = withCapture();
      layer.screens.capture.body[0].labels[0].field = 'why';

      expect(errorPaths(layer)).toEqual([['screens', 'capture', 'body', 0, 'labels', 0, 'field']]);
    });

    it('rejects two labels sharing one field, which could not both be stored', () => {
      const layer = withCapture();
      layer.screens.capture.body[0].labels[1].field = 'idea';

      expect(errorPaths(layer)).toEqual([['screens', 'capture', 'body', 0, 'labels', 1, 'field']]);
    });

    it('rejects a payload field that is not a text field of the collection', () => {
      const layer = withCapture();
      layer.screens.capture.body[0].labels[1].payload[0].field = 'nowhere';

      expect(errorPaths(layer)).toEqual([
        ['screens', 'capture', 'body', 0, 'labels', 1, 'payload', 0, 'field'],
      ]);
    });

    it('rejects a capture with no labels, which would have nothing to decide', () => {
      const layer = withCapture();
      layer.screens.capture.body[0].labels = [];

      expect(errorPaths(layer)).toContainEqual(['screens', 'capture', 'body', 0, 'labels']);
    });

    it('needs a description per label, because that is what the model is told', () => {
      const layer = withCapture();
      delete layer.screens.capture.body[0].labels[0].about;

      expect(errorPaths(layer)).toContainEqual(['screens', 'capture', 'body', 0, 'labels', 0, 'about']);
    });

    it('accepts a class that opens a form once the note is saved', () => {
      const layer = withCapture();
      layer.screens.capture.body[0].labels[0].then = { screen: 'today' };

      expect(validateLayer(layer).ok).toBe(true);
    });

    it('rejects an opening that points at a screen which does not exist', () => {
      const layer = withCapture();
      layer.screens.capture.body[0].labels[0].then = { screen: 'nowhere' };

      expect(errorPaths(layer)).toEqual([
        ['screens', 'capture', 'body', 0, 'labels', 0, 'then', 'screen'],
      ]);
    });

    it('accepts a list of classes the person added, stored as one list of tags', () => {
      const layer = withCapture();
      layer.collections.notes.fields.tags = { type: 'text' };
      layer.screens.capture.body[0].tagsField = 'tags';
      layer.screens.capture.body[0].labelsFrom = { collection: 'notes', field: 'tags' };

      expect(validateLayer(layer).ok).toBe(true);
    });

    it('rejects classes added by hand with nowhere to store them', () => {
      const layer = withCapture();
      layer.collections.notes.fields.tags = { type: 'text' };
      layer.screens.capture.body[0].labelsFrom = { collection: 'notes', field: 'tags' };

      expect(errorPaths(layer)).toEqual([['screens', 'capture', 'body', 0, 'labelsFrom']]);
    });

    it('rejects a collection of classes that does not exist', () => {
      const layer = withCapture();
      layer.collections.notes.fields.tags = { type: 'text' };
      layer.screens.capture.body[0].tagsField = 'tags';
      layer.screens.capture.body[0].labelsFrom = { collection: 'missing', field: 'tags' };

      expect(errorPaths(layer)).toEqual([['screens', 'capture', 'body', 0, 'labelsFrom', 'collection']]);
    });

    it('rejects a field that is not text, having no tags to read', () => {
      const layer = withCapture();
      layer.collections.notes.fields.tags = { type: 'text' };
      layer.screens.capture.body[0].tagsField = 'tags';
      layer.screens.capture.body[0].labelsFrom = { collection: 'notes', field: 'idea' };

      expect(errorPaths(layer)).toEqual([['screens', 'capture', 'body', 0, 'labelsFrom', 'field']]);
    });

    it('rejects a tags field that is not text', () => {
      const layer = withCapture();
      layer.screens.capture.body[0].tagsField = 'idea';

      expect(errorPaths(layer)).toEqual([['screens', 'capture', 'body', 0, 'tagsField']]);
    });

    it('leaves the optional fields optional', () => {
      const layer = withCapture();
      const node = layer.screens.capture.body[0];
      delete node.audioField;
      delete node.whyField;
      delete node.stateField;

      expect(validateLayer(layer).ok).toBe(true);
    });
  });

  it('reports something readable for every error', () => {
    const r = validateLayer({ schemaVersion: 1 });

    expect(r.ok).toBe(false);
    const errors = r.ok ? [] : r.errors;
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((e) => e.message.length > 0)).toBe(true);
  });
});
