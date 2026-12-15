import { z } from 'zod';

/**
 * The user layer document: data collections, screens composed from the component kit, and the tab
 * bar. It is what the on-device agent edits and what the renderer draws, so it is validated before
 * it can become a version (see `history.ts`): an invalid document never reaches the renderer.
 *
 * Validation has two passes: structure (this schema) and references between parts (screens,
 * collections, fields), which a schema cannot express.
 */

/** How a field is presented: `label` replaces the field name in charts and lists; `unit` follows values. */
const presentation = { label: z.string().optional(), unit: z.string().optional() };

const fieldSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('number'),
    ...presentation,
    /** Text shown instead of a value, on scale buttons and in lists, e.g. { "0": "нет", "1": "да" }. */
    valueLabels: z.record(z.string().regex(/^-?\d+$/, 'value labels are keyed by whole numbers'), z.string()).optional(),
  }),
  z.strictObject({ type: z.literal('text'), ...presentation }),
]);

const collectionSchema = z.strictObject({
  /** Field name → definition. Records also carry an implicit creation timestamp. */
  fields: z.record(z.string(), fieldSchema),
  /**
   * Name of a script that derives this collection from the stored ones; such a collection is
   * read-only. The script's `main({ collections })` receives every stored collection as
   * `[{ createdAt, values }]` and returns records of the same shape.
   */
  compute: z.string().optional(),
});

const scriptSchema = z.strictObject({
  /** ES5 source defining `function main(input)`; runs in the sandbox (`src/scripts/sandbox.ts`). */
  source: z.string(),
  /** Examples `main(input)` must reproduce exactly; at least one, run before a version activates. */
  tests: z.array(z.strictObject({ name: z.string(), input: z.unknown(), expect: z.unknown() })).min(1),
});

/** A scale is a row of buttons; more than this many no longer fit a phone screen. */
const MAX_SCALE_STEPS = 11;

const scaleSchema = z
  .strictObject({
    type: z.literal('scale'),
    field: z.string(),
    label: z.string(),
    min: z.number().int(),
    max: z.number().int(),
    minLabel: z.string().optional(),
    maxLabel: z.string().optional(),
    /** A short word under each button, from `min` to `max`: what that step means. */
    stepLabels: z.array(z.string()).optional(),
    /** A colour per button, from `min` to `max` (#rrggbb): a light tint until picked, filled once picked. */
    stepColors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a colour is #rrggbb')).optional(),
  })
  .refine((s) => s.min < s.max, { path: ['max'], message: 'max must be greater than min' })
  .refine((s) => s.stepLabels === undefined || s.stepLabels.length === s.max - s.min + 1, {
    path: ['stepLabels'],
    message: 'stepLabels needs one word per step, from min to max',
  })
  .refine((s) => s.stepColors === undefined || s.stepColors.length === s.max - s.min + 1, {
    path: ['stepColors'],
    message: 'stepColors needs one colour per step, from min to max',
  })
  .refine((s) => s.max - s.min < MAX_SCALE_STEPS, {
    path: ['max'],
    message: `a scale has at most ${MAX_SCALE_STEPS} steps`,
  });

const textInputSchema = z.strictObject({
  type: z.literal('textInput'),
  field: z.string(),
  label: z.string(),
  multiline: z.boolean().optional(),
  /**
   * A text field of the same collection that keeps the voice recordings dictated into this input
   * (file URIs, one per line); with it the input offers dictation when the app provides voice input.
   */
  audioField: z.string().optional(),
  /**
   * The input takes one free answer to the whole form: with the app's voice input, a button sorts
   * it into the form's other inputs for the person to check before saving. At most one per form.
   */
  fillsForm: z.boolean().optional(),
});

/** A track with a thumb, for a number that changes in small steps (a volume, a threshold). */
const sliderSchema = z
  .strictObject({
    type: z.literal('slider'),
    field: z.string(),
    label: z.string(),
    min: z.number(),
    max: z.number(),
    /** The value moves in steps of this size from `min`; 1 when absent. */
    step: z.number().positive().optional(),
    minLabel: z.string().optional(),
    maxLabel: z.string().optional(),
  })
  .refine((s) => s.min < s.max, { path: ['max'], message: 'max must be greater than min' })
  .refine((s) => s.step === undefined || s.step <= 0 || s.min >= s.max || isWholeStepCount(s.min, s.max, s.step), {
    path: ['step'],
    message: 'step must divide the range from min to max into whole steps',
  });

/** True when `step` fits a whole number of times (at least once) between `min` and `max`. */
function isWholeStepCount(min: number, max: number, step: number): boolean {
  const n = (max - min) / step;
  return n >= 1 - 1e-9 && Math.abs(n - Math.round(n)) < 1e-9;
}

const inputSchema = z.discriminatedUnion('type', [scaleSchema, sliderSchema, textInputSchema]);

/** A value a class needs when it applies: which channel, which book. */
const capturePayloadSchema = z.strictObject({
  /** Text field of the same collection the value is stored in. */
  field: z.string(),
  /** What the value is, in the model's own words. */
  about: z.string(),
  /** When the value is one of a fixed set, the set; a value outside it is dropped. */
  options: z.array(z.string()).min(2).optional(),
});

/** One class a captured note can be given; its 0/1 field says whether the person confirmed it. */
const captureLabelSchema = z.strictObject({
  field: z.string(),
  label: z.string(),
  /** What this class is. It is what the model is told, so it is required and not decorative. */
  about: z.string(),
  payload: z.array(capturePayloadSchema).optional(),
  /**
   * The screen to open once a note is saved with this class confirmed. It does not ask: the tick
   * is the answer, and unticking it is how the person says no — cheaper than being asked every
   * time. Only for a class that cannot wait: "how I am right now" is answered now or not at all,
   * while an evening summary is answered in the evening.
   */
  then: z.strictObject({ screen: z.string() }).optional(),
});

/**
 * When a node is shown, in one of three ways. `newer`/`than`: while the newest record of `newer` is
 * newer than every record of `than` (or `than` is empty), and, with `withinHours`, no older than
 * that — a prompt that appears when something happened and goes away once it is answered.
 * `freshFor` and `dueAfter`: while the newest record of `collection` is younger, or older, than that
 * many hours — the two sides of "done recently" and "overdue", with no record counting as overdue.
 * The age is read when the screen is drawn, so it is as current as the screen is.
 */
const showIfSchema = z.union([
  z.strictObject({
    newer: z.string(),
    than: z.string(),
    withinHours: z.number().positive().optional(),
  }),
  /** Shown while the newest record of `collection` is no older than `freshFor` hours. */
  z.strictObject({ collection: z.string(), freshFor: z.number().positive() }),
  /** Shown once the newest record of `collection` is older than `dueAfter` hours, or there is none. */
  z.strictObject({ collection: z.string(), dueAfter: z.number().positive() }),
]);

/** Properties every node may have. */
const common = { showIf: showIfSchema.optional() };

const nodeSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), value: z.string(), ...common }),
  z.strictObject({
    type: z.literal('form'),
    /** Each submit adds one record to this collection. */
    collection: z.string(),
    /** The button's words; needed unless the form saves on change. */
    submitLabel: z.string().optional(),
    /**
     * No button: a record is added, and `action` run, each time a scale is picked or a slider let
     * go, starting from the newest record's values. Scales and sliders only.
     */
    saveOnChange: z.boolean().optional(),
    fields: z.array(inputSchema).min(1),
    /**
     * Offers to fill this form from what another collection already holds: the newest records'
     * `fields` are joined into one text and sorted into the inputs, as a dictated answer is. The
     * evening questionnaire uses it to start from the day's notes instead of asking for them twice.
     */
    prefillFrom: z
      .array(
        z.strictObject({
          collection: z.string(),
          fields: z.array(z.string()).min(1),
          /** Reads only this many newest records; without it, all of them. */
          limit: z.int().positive().optional(),
          /** Reads only records of the current local day: what was written since this morning. */
          today: z.boolean().optional(),
        })
      )
      .min(1)
      .optional(),
    /** An app action run right after the record is saved, so one button answers and acts. */
    action: z.string().optional(),
    /** The button is available only once every scale has an answer; text inputs stay optional. */
    requireAll: z.boolean().optional(),
    ...common,
  }),
  z.strictObject({
    type: z.literal('list'),
    collection: z.string(),
    fields: z.array(z.string()).min(1),
    /** Shows only this many newest records, e.g. 1 for a status line. */
    limit: z.int().positive().optional(),
    ...common,
  }),
  z.strictObject({
    type: z.literal('chart'),
    collection: z.string(),
    /** Number fields plotted against record time. */
    series: z.array(z.string()).min(1),
    /** Shows only this many newest calendar days (default 90), e.g. 7 for hourly records. */
    days: z.int().positive().optional(),
    ...common,
  }),
  z.strictObject({ type: z.literal('button'), label: z.string(), navigate: z.string(), ...common }),
  /** Runs an action the app provides (see `AppAction`), e.g. importing a file. */
  z.strictObject({ type: z.literal('action'), label: z.string(), action: z.string(), ...common }),
  /**
   * Record one utterance, have it classified, and save it with the classes the person confirmed.
   * The record is written when the recording stops, before transcription or classification, so a
   * lost connection or a phone call cannot lose what was said; `stateField` follows it from there.
   */
  z.strictObject({
    type: z.literal('capture'),
    collection: z.string(),
    submitLabel: z.string(),
    /** Text field holding the words, transcribed from the recording. */
    textField: z.string(),
    /** Text field keeping the recording's file URI. */
    audioField: z.string().optional(),
    /** Text field for the classifier's one-line reason, shown beside the classes. */
    whyField: z.string().optional(),
    /** Text field following the row from `raw` through `transcribed` and `classified`. */
    stateField: z.string().optional(),
    /**
     * Text field holding the confirmed classes as one space-separated list. A class declared here
     * also writes its own 0/1 field; a class the person added later has only this, which is what
     * lets one be added without changing the schema.
     */
    tagsField: z.string().optional(),
    /**
     * Where the classes the person added come from: the distinct values of one text field, which
     * may itself be a list. Pointed at the notes' own `tagsField`, a class is added by writing it
     * once as a hashtag and is offered as a box ever after — no screen manages them. Needs
     * `tagsField`, since such a class has no field of its own.
     */
    labelsFrom: z.strictObject({ collection: z.string(), field: z.string() }).optional(),
    labels: z.array(captureLabelSchema).min(1),
    ...common,
  }),
  /** Start/stop timer; each stop adds a record with the elapsed whole seconds in number `field`. */
  z.strictObject({ type: z.literal('stopwatch'), collection: z.string(), field: z.string(), label: z.string(), ...common }),
]);

const screenSchema = z.strictObject({ title: z.string(), body: z.array(nodeSchema) });

const reminderSchema = z.strictObject({
  /** Unique within the layer. */
  id: z.string(),
  /** Local time of day, 24-hour `HH:MM`. */
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time must be HH:MM, 00:00-23:59'),
  /** Makes the reminder weekly, on this ISO weekday: 1 Monday … 7 Sunday. */
  weekday: z.int().min(1).max(7).optional(),
  title: z.string(),
  body: z.string().optional(),
  /** Screen the app opens when the notification is tapped, so the form it asks for is right there. */
  screen: z.string().optional(),
  /**
   * Leaves out a day's reminder when `collection` got a record within `withinHours` before it,
   * e.g. the diary reminder once the diary is already filled in.
   */
  skipIfRecorded: z
    .strictObject({ collection: z.string(), withinHours: z.number().positive().max(168) })
    .optional(),
});

export const userLayerSchema = z.strictObject({
  schemaVersion: z.literal(1),
  collections: z.record(z.string(), collectionSchema),
  screens: z.record(z.string(), screenSchema),
  tabs: z.array(z.strictObject({ screen: z.string(), title: z.string() })).min(1),
  /** Daily notifications; the platform keeps the OS schedule equal to this list. */
  reminders: z.array(reminderSchema).optional(),
  /** Named scripts, used by computed collections. */
  scripts: z.record(z.string(), scriptSchema).optional(),
  /** App actions run quietly at launch and whenever the app returns to the foreground. */
  onOpen: z.array(z.string()).optional(),
});

export type Reminder = z.infer<typeof reminderSchema>;

export type UserLayer = z.infer<typeof userLayerSchema>;

export type ValidationError = { path: (string | number)[]; message: string };
export type ValidationResult = { ok: true; layer: UserLayer } | { ok: false; errors: ValidationError[] };

/**
 * Checks a candidate user layer; errors carry the JSON path of the offending value. `actions` are
 * the names of the app's actions; an `action` node naming anything else is rejected.
 */
export function validateLayer(input: unknown, opts: { actions?: readonly string[] } = {}): ValidationResult {
  const parsed = userLayerSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.flatMap((i) => {
        const path = i.path.filter((p): p is string | number => typeof p !== 'symbol');
        // One error per unknown property, pointing at it, so a typo is located exactly.
        return i.code === 'unrecognized_keys'
          ? i.keys.map((k) => ({ path: [...path, k], message: `unknown property "${k}"` }))
          : [{ path, message: i.message }];
      }),
    };
  }
  const errors = checkReferences(parsed.data, opts.actions ?? []);
  return errors.length ? { ok: false, errors } : { ok: true, layer: parsed.data };
}

function checkReferences(layer: UserLayer, actions: readonly string[]): ValidationError[] {
  const errors: ValidationError[] = [];
  const fail = (path: (string | number)[], message: string) => errors.push({ path, message });
  const hasScreen = (id: string) => Object.hasOwn(layer.screens, id);
  const fieldType = (collection: string, field: string) => {
    const fields = Object.hasOwn(layer.collections, collection) ? layer.collections[collection]?.fields : undefined;
    return fields && Object.hasOwn(fields, field) ? fields[field]?.type : undefined;
  };

  layer.tabs.forEach((tab, i) => {
    if (!hasScreen(tab.screen)) fail(['tabs', i, 'screen'], `no screen "${tab.screen}"`);
  });

  const reminderIds = new Set<string>();
  layer.reminders?.forEach((r, i) => {
    if (reminderIds.has(r.id)) fail(['reminders', i, 'id'], `duplicate reminder id "${r.id}"`);
    reminderIds.add(r.id);
    if (r.screen !== undefined && !hasScreen(r.screen)) fail(['reminders', i, 'screen'], `no screen "${r.screen}"`);
    const skip = r.skipIfRecorded?.collection;
    if (skip !== undefined && !Object.hasOwn(layer.collections, skip)) {
      fail(['reminders', i, 'skipIfRecorded', 'collection'], `no collection "${skip}"`);
    }
  });

  layer.onOpen?.forEach((action, i) => {
    if (!actions.includes(action)) fail(['onOpen', i], `the app has no action "${action}"`);
  });

  for (const [name, c] of Object.entries(layer.collections)) {
    if (c.compute !== undefined && !Object.hasOwn(layer.scripts ?? {}, c.compute)) {
      fail(['collections', name, 'compute'], `no script "${c.compute}"`);
    }
  }

  for (const [screenId, screen] of Object.entries(layer.screens)) {
    screen.body.forEach((node, n) => {
      const at = ['screens', screenId, 'body', n];
      for (const key of ['newer', 'than', 'collection'] as const) {
        const c = node.showIf !== undefined && key in node.showIf ? (node.showIf as Record<string, unknown>)[key] : undefined;
        if (typeof c === 'string' && !Object.hasOwn(layer.collections, c)) fail([...at, 'showIf', key], `no collection "${c}"`);
      }
      if (node.type === 'action') {
        if (!actions.includes(node.action)) fail([...at, 'action'], `the app has no action "${node.action}"`);
        return;
      }
      if (node.type === 'button') {
        if (!hasScreen(node.navigate)) fail([...at, 'navigate'], `no screen "${node.navigate}"`);
        return;
      }
      if (node.type === 'text') return;
      if (!Object.hasOwn(layer.collections, node.collection)) {
        fail([...at, 'collection'], `no collection "${node.collection}"`);
        return;
      }
      if (node.type === 'form' && node.action !== undefined && !actions.includes(node.action)) {
        fail([...at, 'action'], `the app has no action "${node.action}"`);
      }
      if (
        (node.type === 'form' || node.type === 'stopwatch' || node.type === 'capture') &&
        layer.collections[node.collection]?.compute !== undefined
      ) {
        fail([...at, 'collection'], `"${node.collection}" is computed and cannot be written`);
        return;
      }
      if (node.type === 'capture') {
        const text = (key: 'textField' | 'audioField' | 'whyField' | 'stateField' | 'tagsField') => {
          const field = node[key];
          if (field === undefined) return;
          if (fieldType(node.collection, field) !== 'text') {
            fail([...at, key], `"${field}" is not a text field of "${node.collection}"`);
          } else if (key !== 'textField' && field === node.textField) {
            fail([...at, key], `"${field}" already holds the words of the note`);
          }
        };
        (['textField', 'audioField', 'whyField', 'stateField', 'tagsField'] as const).forEach(text);
        if (node.labelsFrom) {
          const from = node.labelsFrom;
          const at2 = [...at, 'labelsFrom'];
          if (node.tagsField === undefined) {
            fail(at2, 'classes added by hand need `tagsField`, having no field of their own');
          } else if (!Object.hasOwn(layer.collections, from.collection)) {
            fail([...at2, 'collection'], `no collection "${from.collection}"`);
          } else if (fieldType(from.collection, from.field) !== 'text') {
            fail([...at2, 'field'], `"${from.field}" is not a text field of "${from.collection}"`);
          }
        }
        node.labels.forEach((label, l) => {
          const path = [...at, 'labels', l];
          if (fieldType(node.collection, label.field) !== 'number') {
            fail([...path, 'field'], `"${label.field}" is not a number field of "${node.collection}"`);
          } else if (node.labels.findIndex((other) => other.field === label.field) < l) {
            fail([...path, 'field'], `"${label.field}" already stores another class`);
          }
          label.payload?.forEach((value, v) => {
            if (fieldType(node.collection, value.field) !== 'text') {
              fail([...path, 'payload', v, 'field'], `"${value.field}" is not a text field of "${node.collection}"`);
            }
          });
          if (label.then !== undefined && !hasScreen(label.then.screen)) {
            fail([...path, 'then', 'screen'], `no screen "${label.then.screen}"`);
          }
        });
        return;
      }
      if (node.type === 'form' && node.prefillFrom !== undefined) {
        node.prefillFrom.forEach((from, s) => {
          const at2 = [...at, 'prefillFrom', s];
          if (!Object.hasOwn(layer.collections, from.collection)) {
            fail([...at2, 'collection'], `no collection "${from.collection}"`);
          } else if (from.collection === node.collection) {
            fail([...at2, 'collection'], `"${from.collection}" is what this form writes, so it cannot fill it`);
          } else {
            from.fields.forEach((field, f) => {
              if (fieldType(from.collection, field) !== 'text') {
                fail([...at2, 'fields', f], `"${field}" is not a text field of "${from.collection}"`);
              }
            });
          }
        });
      }
      if (node.type === 'form') {
        if (!node.saveOnChange && node.submitLabel === undefined) {
          fail([...at, 'submitLabel'], 'a form saved with a button needs submitLabel (or saveOnChange)');
        }
        if (node.saveOnChange) {
          if (node.submitLabel !== undefined) fail([...at, 'submitLabel'], 'a form that saves on change has no button to label');
          if (node.requireAll !== undefined) fail([...at, 'requireAll'], 'a form that saves on change has no button to hold back');
        }
        node.fields.forEach((input, f) => {
          if (node.saveOnChange && input.type === 'textInput') {
            fail([...at, 'fields', f], 'a form that saves on change takes only scales and sliders');
          }
          const want = input.type === 'textInput' ? 'text' : 'number';
          const got = fieldType(node.collection, input.field);
          if (got !== want) {
            fail(
              [...at, 'fields', f, 'field'],
              got ? `"${input.field}" is ${got}, ${input.type} needs ${want}` : `no field "${input.field}"`
            );
          } else if (node.fields.findIndex((other) => other.field === input.field) < f) {
            fail([...at, 'fields', f, 'field'], `"${input.field}" already has an input in this form`);
          }
          if (input.type === 'textInput' && input.fillsForm) {
            if (node.fields.length < 2) {
              fail([...at, 'fields', f, 'fillsForm'], 'a form answered in one text needs other inputs to fill');
            } else if (node.fields.findIndex((other) => other.type === 'textInput' && other.fillsForm) < f) {
              fail([...at, 'fields', f, 'fillsForm'], 'this form already has an input that answers it whole');
            }
          }
          if (input.type === 'textInput' && input.audioField !== undefined) {
            const audio = input.audioField;
            if (fieldType(node.collection, audio) !== 'text') {
              fail([...at, 'fields', f, 'audioField'], `"${audio}" is not a text field of "${node.collection}"`);
            } else if (node.fields.some((other) => other.field === audio)) {
              fail([...at, 'fields', f, 'audioField'], `"${audio}" is also asked by this form`);
            }
          }
        });
      } else if (node.type === 'stopwatch') {
        if (fieldType(node.collection, node.field) !== 'number') {
          fail([...at, 'field'], `"${node.field}" is not a number field of "${node.collection}"`);
        }
      } else if (node.type === 'chart') {
        node.series.forEach((field, s) => {
          if (fieldType(node.collection, field) !== 'number') {
            fail([...at, 'series', s], `"${field}" is not a number field of "${node.collection}"`);
          } else if (node.series.indexOf(field) < s) {
            fail([...at, 'series', s], `"${field}" is already plotted`);
          }
        });
      } else {
        node.fields.forEach((field, f) => {
          if (!fieldType(node.collection, field)) fail([...at, 'fields', f], `no field "${field}"`);
          else if (node.fields.indexOf(field) < f) fail([...at, 'fields', f], `"${field}" is already listed`);
        });
      }
    });
  }
  return errors;
}
