import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { ActionContext, AppActions } from '../capabilities/actions';
import { withComputed } from '../data/computed-store';
import type { DataRecord, DataStore, FieldValue } from '../data/store';
import type { UserLayer } from '../user-layer/document';
import { layoutDays, spanOf, type Cell, type Point, type Span } from './chart-days';
import { VoiceCaptureView } from './CaptureView';
import { DictationControls, type DictationState, useDictation, type Dictation } from './Dictation';
import type { FillQuestion } from '../voice/openai-fill';
import type { VoiceRecorder } from '../voice/voice';

type Screen = UserLayer['screens'][string];
type Node = Screen['body'][number];
type NodeOf<T extends Node['type']> = Extract<Node, { type: T }>;

/**
 * What a layer `slider` input gives the app's slider: `onChange` while the thumb moves, `onRelease`
 * once it is let go (a form that saves on change saves then), with the final value when the slider
 * reports it only there. Values are snapped to the step and kept in the range.
 */
export type SliderProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  onRelease: (value?: number) => void;
};
export type SliderComponent = ComponentType<SliderProps>;

/**
 * Draws a validated user layer: a tab bar over the layer's tabs, a stack of screens reached with
 * `button` nodes, and each node of the component kit bound to the data store.
 */
export function LayerView({
  layer,
  store: baseStore,
  actions = {},
  runningLabel = 'Working…',
  context = {},
  editLabels = defaultEditLabels,
  openScreen,
  voice,
  slider,
}: {
  layer: UserLayer;
  store: DataStore;
  /** App actions that `action` nodes may run. */
  actions?: AppActions;
  /** Shown under a button while its action runs. */
  runningLabel?: string;
  /** What the shell adds to every action's context; the store and the layer come from here. */
  context?: Omit<ActionContext, 'store' | 'layer'>;
  /** Words of the record editor opened by a long press on a list row. */
  editLabels?: EditLabels;
  /** Shows screen `id` on top of the tabs, e.g. the one a tapped reminder names; a higher `seq` asks again. */
  openScreen?: { id: string; seq: number };
  /** Dictation for text inputs that name an `audioField`; without it they are typed only. */
  voice?: Dictation;
  /** Draws `slider` inputs; without it they are minus and plus buttons. */
  slider?: SliderComponent;
}) {
  const store = useMemo(
    () => withComputed(baseStore, layer, { onError: (c, m) => console.warn(`computed collection "${c}": ${m}`) }),
    [baseStore, layer]
  );
  const [tabState, setTab] = useState(0);
  const [stackState, setStack] = useState<string[]>([]);
  // The layer can change under the view (preview, accept, undo): never point past it.
  const tab = tabState < layer.tabs.length ? tabState : 0;
  const stack = stackState.filter((id) => Object.hasOwn(layer.screens, id));
  const screenId = stack.at(-1) ?? layer.tabs[tab]?.screen;
  const current = screenId === undefined ? undefined : layer.screens[screenId];
  const navigate = (id: string) => setStack([...stack, id]);
  // Only a new request opens a screen; a layer change must not pull the person back to it.
  const [openedSeq, setOpenedSeq] = useState<number | undefined>();
  if (openScreen && openScreen.seq !== openedSeq) {
    setOpenedSeq(openScreen.seq);
    if (Object.hasOwn(layer.screens, openScreen.id)) setStack([openScreen.id]);
  }
  const generation = layerGeneration(layer);
  const scales = useMemo(() => scaleInputsOf(layer), [layer]);
  const recorded = useMemo(() => recordingFieldsOf(layer), [layer]);
  // Held here rather than in the node, so a run that finishes while another tab is open still reports.
  const [runs, setRuns] = useState<Record<string, RunState>>({});
  const runAction = async (key: string, name: string) => {
    const update = (s: RunState) => setRuns((r) => ({ ...r, [key]: s }));
    const action = actions[name];
    if (!action) return update({ running: false, message: { text: `No action "${name}"`, error: true } });
    update({ running: true });
    try {
      const text = await action.run({ ...context, store, layer });
      update({ running: false, message: text ? { text, error: false } : undefined });
    } catch (e) {
      update({ running: false, message: { text: e instanceof Error ? e.message : String(e), error: true } });
    }
  };
  // Unreachable for a validated layer (at least one tab, tabs point at screens).
  if (!current) return null;

  return (
    <View style={styles.root}>
      {stack.length > 0 ? (
        // The whole row goes back: the arrow alone is too small a target for a thumb.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => setStack(stack.slice(0, -1))}
          style={({ pressed }) => [styles.header, styles.backRow, pressed && styles.backPressed]}
        >
          <Text style={styles.back}>‹</Text>
          <Text accessibilityRole="header" style={styles.title}>
            {current.title}
          </Text>
        </Pressable>
      ) : (
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>
            {current.title}
          </Text>
        </View>
      )}
      {/* Keyed by screen: a screen opened from a button starts at its top, not at the last one's offset. */}
      <ScrollView key={screenId} testID="layer-scroll" contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {current.body.map((node, i) => {
          // A new layer remounts nodes, so form input made against the old one is dropped.
          const key = `${generation}-${screenId}-${i}`;
          const view = (
            <NodeView
              key={key}
              node={node}
              store={store}
              navigate={navigate}
              run={{ state: runs[key], start: (name) => void runAction(key, name), label: runningLabel }}
              collections={layer.collections}
              scales={scales}
              recorded={recorded}
              editLabels={editLabels}
              voice={voice}
              slider={slider}
            />
          );
          return node.showIf ? (
            <ShownIf key={key} when={node.showIf} store={store}>
              {view}
            </ShownIf>
          ) : (
            view
          );
        })}
      </ScrollView>
      <View style={styles.tabs}>
        {layer.tabs.map((t, i) => (
          <Pressable
            key={t.screen + i}
            accessibilityRole="tab"
            accessibilityState={{ selected: i === tab && stack.length === 0 }}
            onPress={() => {
              setTab(i);
              setStack([]);
            }}
            style={styles.tab}>
            <Text style={i === tab ? styles.tabActive : styles.tabText}>{t.title}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function NodeView({
  node,
  store,
  navigate,
  run,
  collections,
  scales,
  recorded,
  editLabels,
  voice,
  slider,
}: {
  node: Node;
  store: DataStore;
  navigate: (id: string) => void;
  run: Run;
  collections: UserLayer['collections'];
  scales: ScaleInputs;
  recorded: RecordingFields;
  editLabels: EditLabels;
  voice: Dictation | undefined;
  slider: SliderComponent | undefined;
}) {
  const fields = 'collection' in node ? (collections[node.collection]?.fields ?? {}) : {};
  switch (node.type) {
    case 'text':
      return <Text style={styles.text}>{node.value}</Text>;
    case 'form':
      // A form that saves on change takes scales and sliders only, so it has nothing to prefill.
      if (node.saveOnChange) return <SavingFormView node={node} store={store} fields={fields} run={run} slider={slider} />;
      return voice &&
        (node.prefillFrom !== undefined ||
          node.fields.some((i) => i.type === 'textInput' && (i.audioField !== undefined || i.fillsForm))) ? (
        <VoiceFormView node={node} store={store} fields={fields} run={run} slider={slider} voice={voice} />
      ) : (
        <FormView node={node} store={store} fields={fields} run={run} slider={slider} />
      );
    case 'list':
      return (
        <ListView
          node={node}
          store={store}
          fields={fields}
          scales={scales[node.collection] ?? {}}
          recorded={recorded[node.collection] ?? []}
          editable={collections[node.collection]?.compute === undefined}
          labels={editLabels}
        />
      );
    case 'chart':
      return <ChartView node={node} store={store} fields={fields} />;
    case 'action':
      return <ActionButton node={node} run={run} />;
    case 'stopwatch':
      return <StopwatchView node={node} store={store} />;
    case 'capture':
      // Without the app's voice input there is nothing to record with, so the node shows nothing.
      return voice ? <VoiceCaptureView node={node} store={store} voice={voice} navigate={navigate} /> : null;
    case 'button':
      return (
        <Pressable accessibilityRole="button" onPress={() => navigate(node.navigate)} style={styles.button}>
          <Text style={styles.buttonText}>{node.label}</Text>
        </Pressable>
      );
  }
}

const generations = new WeakMap<UserLayer, number>();
let nextGeneration = 0;

/** A number that changes whenever a different layer object is shown. */
function layerGeneration(layer: UserLayer): number {
  let n = generations.get(layer);
  if (n === undefined) generations.set(layer, (n = ++nextGeneration));
  return n;
}

type RunState = { running: boolean; message?: { text: string; error: boolean } };

/** A node's view of the action it runs: its latest state, how to start it, and the "running" wording. */
type Run = { state: RunState | undefined; start: (action: string) => void; label: string };

function RunStatus({ run }: { run: Run }) {
  const { state } = run;
  if (state?.running) {
    return (
      <View style={styles.running}>
        <ActivityIndicator size="small" />
        <Text style={styles.hint}>{run.label}</Text>
      </View>
    );
  }
  if (!state?.message) return null;
  return <Text style={state.message.error ? styles.error : styles.hint}>{state.message.text}</Text>;
}

function ActionButton({ node, run }: { node: NodeOf<'action'>; run: Run }) {
  const running = !!run.state?.running;
  return (
    <View style={styles.field}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: running, busy: running }}
        disabled={running}
        onPress={() => run.start(node.action)}
        style={[styles.button, running && styles.buttonDisabled]}>
        <Text style={styles.buttonText}>{node.label}</Text>
      </Pressable>
      <RunStatus run={run} />
    </View>
  );
}

/** Renders `children` only while the condition of a node's `showIf` holds; follows the store live. */
function ShownIf({ when, store, children }: { when: NonNullable<Node['showIf']>; store: DataStore; children: ReactNode }) {
  const asked = 'collection' in when ? when.collection : when.newer;
  const newest = useCollection(store, asked).at(-1);
  const answered = useCollection(store, 'than' in when ? when.than : asked).at(-1);
  // Read once per mount: hours-long windows do not need a ticking clock, and screens remount on tab switches.
  const [mountedAt] = useState(() => Date.now());
  const age = newest === undefined ? undefined : mountedAt - newest.createdAt;
  if ('dueAfter' in when) return age === undefined || age > when.dueAfter * HOUR ? <>{children}</> : null;
  if ('freshFor' in when) return age !== undefined && age <= when.freshFor * HOUR ? <>{children}</> : null;
  if (age === undefined) return null;
  if (when.withinHours !== undefined && age > when.withinHours * HOUR) return null;
  if (answered && newest && answered.createdAt >= newest.createdAt) return null;
  return <>{children}</>;
}

const HOUR = 3_600_000;

/** Start/stop timer: shows m:ss while running and saves the whole seconds as a record on stop. */
function StopwatchView({ node, store }: { node: NodeOf<'stopwatch'>; store: DataStore }) {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (startedAt === null) return;
    const tick = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(tick);
  }, [startedAt]);
  const running = startedAt !== null;
  const seconds = running ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;
  const press = () => {
    const t = Date.now();
    if (startedAt === null) {
      setStartedAt(t);
      setNow(t);
      return;
    }
    store.add(node.collection, { [node.field]: Math.floor((t - startedAt) / 1000) });
    setStartedAt(null);
  };
  return (
    <View style={styles.field}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${node.label}: ${running ? 'stop' : 'start'}`}
        onPress={press}
        style={[styles.button, running && styles.buttonRunning]}>
        <Text style={styles.buttonText}>{`${running ? '■' : '▶'} ${node.label}`}</Text>
      </Pressable>
      {running && <Text style={styles.stopwatch}>{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}</Text>}
    </View>
  );
}

function useCollection(store: DataStore, collection: string): readonly DataRecord[] {
  return useSyncExternalStore(store.subscribe, () => store.list(collection));
}

type FormProps = { node: NodeOf<'form'>; store: DataStore; fields: Fields; run: Run; slider: SliderComponent | undefined };

/** A form with dictation: one recorder for all its text inputs (`useRecorder` is a hook). */
function VoiceFormView({ voice, ...props }: FormProps & { voice: Dictation }) {
  const recorder = voice.input.useRecorder();
  return <FormView {...props} voice={voice} recorder={recorder} />;
}

function FormView({ node, store, fields, run, slider, voice, recorder }: FormProps & { voice?: Dictation; recorder?: VoiceRecorder }) {
  const [values, setValues] = useState<Record<string, FieldValue>>({});
  const dictation = useDictation(recorder, voice?.input, setValues, voice?.labels.keyElsewhere);
  const running = !!run.state?.running;
  const set = (field: string, value: FieldValue) => setValues((v) => ({ ...v, [field]: value }));
  const empty = Object.values(values).every((v) => v === '');
  const unanswered = !!node.requireAll && node.fields.some((i) => i.type !== 'textInput' && values[i.field] === undefined);
  const blocked = empty || unanswered || running || dictation.busy;
  const questions = questionsOf(node, fields);

  // Saves first, so the answers are kept even when the follow-up action fails.
  const submit = () => {
    store.add(node.collection, Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '')));
    setValues({});
    dictation.reset();
    if (node.action !== undefined) run.start(node.action);
  };

  return (
    <View style={styles.card}>
      {voice && node.prefillFrom && (
        <PrefillButton
          from={node.prefillFrom}
          store={store}
          questions={questions}
          state={dictation}
          label={voice.labels.prefill ?? voice.labels.sort}
        />
      )}
      {node.fields.map((input) =>
        input.type === 'scale' ? (
          <ScaleButtons
            key={input.field}
            input={input}
            def={fields[input.field]}
            value={values[input.field]}
            onPick={(v) => set(input.field, v)}
          />
        ) : input.type === 'slider' ? (
          <SliderField
            key={input.field}
            input={input}
            def={fields[input.field]}
            value={values[input.field]}
            slider={slider}
            onChange={(v) => set(input.field, v)}
            onRelease={() => {}}
          />
        ) : (
          <View key={input.field} style={styles.field}>
            <Text style={styles.label}>{input.label}</Text>
            <TextInput
              accessibilityLabel={input.label}
              multiline={input.multiline}
              value={typeof values[input.field] === 'string' ? (values[input.field] as string) : ''}
              onChangeText={(t) => set(input.field, t)}
              style={[styles.input, input.multiline && styles.inputMultiline]}
            />
            {voice && (input.audioField !== undefined || input.fillsForm) && (
              <DictationControls
                target={{
                  field: input.field,
                  label: input.label,
                  audioField: input.audioField,
                  questions: input.fillsForm ? questions : undefined,
                }}
                text={typeof values[input.field] === 'string' ? (values[input.field] as string) : ''}
                state={dictation}
                labels={voice.labels}
              />
            )}
          </View>
        )
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: blocked, busy: running }}
        disabled={blocked}
        onPress={submit}
        style={[styles.button, blocked && styles.buttonDisabled]}>
        <Text style={styles.buttonText}>{node.submitLabel}</Text>
      </Pressable>
      <RunStatus run={run} />
    </View>
  );
}

/**
 * What a form asks besides the input that answers it whole, as the model is told it. A scale without
 * step words takes its field's value words when they name every step (a yes/no flag).
 */
type PrefillSource = { collection: string; fields: string[]; limit?: number; today?: boolean };

/** Whether a record was written on the same local day as `now`. */
const onDay = (at: number, now: number) => new Date(at).toDateString() === new Date(now).toDateString();

// A moment that stays the same all day. `useSyncExternalStore` compares snapshots, so reading the
// clock straight would make every snapshot differ and loop the render.
let dayMark = 0;
function stableDay(): number {
  const at = Date.now();
  if (!onDay(dayMark, at)) dayMark = at;
  return dayMark;
}

/** The words one source holds, as one text. */
function textOfOne(store: DataStore, from: PrefillSource, now: number): string {
  const all = store.list(from.collection);
  const records = from.today ? all.filter((r) => onDay(r.createdAt, now)) : all;
  // `list` is oldest first, and a limit means the newest ones: "what I just said", not "what I said first".
  return (from.limit === undefined ? records : records.slice(-from.limit))
    .map((record) =>
      from.fields
        .map((field) => record.values[field])
        .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
        .join(' ')
    )
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * Everything the sources hold, as one text: what a prefill is sorted from. Several sources, because
 * an evening form is filled from the whole day, and the check-ins and the notes of that day are
 * different collections — asking for them one at a time would be asking twice.
 */
function textOf(store: DataStore, from: readonly PrefillSource[], now: number): string {
  const lines = from.flatMap((source) => textOfOne(store, source, now).split('\n'));
  // A note written here is also pulled back from a shared table, and saying it twice weighs it twice.
  return [...new Set(lines)].filter((line) => line !== '').join('\n');
}

/**
 * Offers to fill the form from what another collection holds — the day's notes, typically — through
 * the same sorting a dictated answer goes through. It fills the inputs and saves nothing: the
 * person still reads and submits.
 */
function PrefillButton({
  from,
  store,
  questions,
  state,
  label,
}: {
  from: readonly PrefillSource[];
  store: DataStore;
  questions: FillQuestion[];
  state: DictationState;
  label: string;
}) {
  // Any source changing redraws the button: it appears as soon as one of them holds something.
  // The day goes through the same snapshot, so the clock is read where a store value is read.
  const snapshot = useSyncExternalStore(store.subscribe, () =>
    [stableDay(), ...from.map((f) => store.list(f.collection).length)].join('|')
  );
  const today = Number(snapshot.split('|')[0]);
  const text = textOf(store, from, today);
  if (text === '') return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: state.busy }}
      disabled={state.busy}
      onPress={() => void state.sort(PREFILL_FIELD, text, questions)}
      style={[styles.button, state.busy && styles.buttonDisabled]}
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

/** The prefill is not one input's doing, so it tracks its progress under a name no field has. */
const PREFILL_FIELD = '';

function questionsOf(node: NodeOf<'form'>, fields: Fields): FillQuestion[] {
  return node.fields.flatMap((i): FillQuestion[] => {
    if (i.type === 'textInput') return i.fillsForm ? [] : [{ type: 'text', field: i.field, label: i.label }];
    // A slider is set by hand: the sorted answer has no exact number for it.
    if (i.type === 'slider') return [];
    const { type, field, label, min, max, minLabel, maxLabel } = i;
    const def = fields[field];
    const named = def?.type === 'number' ? def.valueLabels : undefined;
    const words = range(min, max).map((v) => named?.[String(v)]);
    const stepLabels = i.stepLabels ?? (words.every((w) => w !== undefined) ? (words as string[]) : undefined);
    const q: FillQuestion = { type, field, label, min, max, minLabel, maxLabel, stepLabels };
    return [Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined)) as FillQuestion];
  });
}

type ScaleInput = Extract<NodeOf<'form'>['fields'][number], { type: 'scale' }>;

/** A row of buttons from `min` to `max`, each with its step word and colour when the scale has them. */
function ScaleButtons({
  input,
  def,
  value,
  onPick,
}: {
  input: ScaleInput;
  def: Fields[string] | undefined;
  value: FieldValue | undefined;
  onPick: (v: number) => void;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{input.label}</Text>
      <View style={styles.scale}>
        {range(input.min, input.max).map((v) => {
          const on = value === v;
          const word = input.stepLabels?.[v - input.min];
          const shown = valueText(v, def, false);
          const color = input.stepColors?.[v - input.min];
          const tint = color && { borderColor: color, backgroundColor: on ? color : `${color}4d` };
          return (
            <Pressable
              key={v}
              accessibilityRole="button"
              accessibilityLabel={[input.label, shown, word].filter(Boolean).join(' ')}
              accessibilityState={{ selected: on }}
              onPress={() => onPick(v)}
              style={[styles.step, on && styles.stepOn, tint]}>
              <Text style={on ? styles.stepTextOn : styles.stepText}>{shown}</Text>
              {word !== undefined && <Text style={[styles.stepWord, on && styles.stepWordOn]}>{word}</Text>}
            </Pressable>
          );
        })}
      </View>
      {(input.minLabel || input.maxLabel) && (
        <View style={styles.scaleEnds}>
          <Text style={styles.hint}>{input.minLabel}</Text>
          <Text style={styles.hint}>{input.maxLabel}</Text>
        </View>
      )}
    </View>
  );
}

/** The form's number fields as a record has them. */
function numbersOf(node: NodeOf<'form'>, record: DataRecord | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { field } of node.fields) {
    const v = record?.values[field];
    if (typeof v === 'number') out[field] = v;
  }
  return out;
}

/**
 * A form without a button: it shows the newest record of its collection, and each picked scale or
 * let-go slider adds a record (that record's values with the change) and runs the form's action.
 * Nothing is saved when nothing changed. Runs may overlap, so the action should read the newest record.
 */
function SavingFormView({ node, store, fields, run, slider }: FormProps) {
  const records = useCollection(store, node.collection);
  const [moving, setMoving] = useState<Record<string, number>>({});
  // A slider may report its last move and its release before a re-render: the release reads this.
  const pending = useRef<Record<string, number>>({});
  const move = (field: string, value: number) => {
    pending.current = { ...pending.current, [field]: value };
    setMoving(pending.current);
  };
  const commit = () => {
    const changes = pending.current;
    pending.current = {};
    setMoving({});
    // Read again rather than from this render: a record may have been added since.
    const base = numbersOf(node, store.list(node.collection).at(-1));
    if (Object.entries(changes).every(([f, v]) => base[f] === v)) return;
    store.add(node.collection, { ...base, ...changes });
    if (node.action !== undefined) run.start(node.action);
  };
  const shown = { ...numbersOf(node, records.at(-1)), ...moving };

  return (
    <View style={styles.card}>
      {node.fields.map((input) =>
        input.type === 'scale' ? (
          <ScaleButtons
            key={input.field}
            input={input}
            def={fields[input.field]}
            value={shown[input.field]}
            onPick={(v) => {
              move(input.field, v);
              commit();
            }}
          />
        ) : input.type === 'slider' ? (
          <SliderField
            key={input.field}
            input={input}
            def={fields[input.field]}
            value={shown[input.field]}
            slider={slider}
            onChange={(v) => move(input.field, v)}
            onRelease={commit}
          />
        ) : null
      )}
      <RunStatus run={run} />
    </View>
  );
}

type SliderInput = Extract<NodeOf<'form'>['fields'][number], { type: 'slider' }>;

/** A slider input: its value after the label, drawn by the app's slider or as minus and plus buttons. */
function SliderField({
  input,
  def,
  value,
  slider: AppSlider,
  onChange,
  onRelease,
}: {
  input: SliderInput;
  def: Fields[string] | undefined;
  value: FieldValue | undefined;
  slider: SliderComponent | undefined;
  onChange: (v: number) => void;
  onRelease: () => void;
}) {
  const step = input.step ?? 1;
  const current = typeof value === 'number' ? value : undefined;
  // On the step grid and within the range, whatever the app's slider reports.
  const snap = (v: number) =>
    Number(Math.min(input.max, Math.max(input.min, input.min + Math.round((v - input.min) / step) * step)).toFixed(10));
  const at = snap(current ?? input.min);
  const change = (v: number) => onChange(snap(v));
  const release = (v?: number) => {
    if (v !== undefined) change(v);
    onRelease();
  };
  const nudge = (dir: 1 | -1) => {
    const next = snap(at + dir * step);
    if (current !== undefined && (dir > 0 ? next <= current : next >= current)) return;
    onChange(next);
    onRelease();
  };
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{`${input.label}: ${current === undefined ? '—' : valueText(current, def, true)}`}</Text>
      {AppSlider ? (
        <AppSlider label={input.label} value={at} min={input.min} max={input.max} step={step} onChange={change} onRelease={release} />
      ) : (
        <View style={styles.scale}>
          {([-1, 1] as const).map((dir) => (
            <Pressable
              key={dir}
              accessibilityRole="button"
              accessibilityLabel={`${input.label} ${dir < 0 ? '−' : '+'}`}
              onPress={() => nudge(dir)}
              style={styles.step}>
              <Text style={styles.stepText}>{dir < 0 ? '−' : '+'}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {(input.minLabel || input.maxLabel) && (
        <View style={styles.scaleEnds}>
          <Text style={styles.hint}>{input.minLabel}</Text>
          <Text style={styles.hint}>{input.maxLabel}</Text>
        </View>
      )}
    </View>
  );
}

/** collection → field → the first form scale that asks it, so the record editor can offer the same buttons. */
type ScaleInputs = Record<string, Record<string, ScaleInput>>;

function scaleInputsOf(layer: UserLayer): ScaleInputs {
  const out: ScaleInputs = {};
  for (const s of Object.values(layer.screens)) {
    for (const n of s.body) {
      if (n.type !== 'form') continue;
      const byField = (out[n.collection] ??= {});
      for (const i of n.fields) if (i.type === 'scale') byField[i.field] ??= i;
    }
  }
  return out;
}

/** Per collection, the fields some form fills with recording paths rather than typed text. */
type RecordingFields = Record<string, string[]>;

function recordingFieldsOf(layer: UserLayer): RecordingFields {
  const out: RecordingFields = {};
  for (const s of Object.values(layer.screens)) {
    for (const n of s.body) {
      if (n.type !== 'form') continue;
      for (const i of n.fields) if (i.type === 'textInput' && i.audioField) (out[n.collection] ??= []).push(i.audioField);
    }
  }
  return out;
}

/** Buttons over the value words of a coded number field that no form asks, e.g. a 0/1 flag. */
function codedScale(field: string, def: Fields[string]): ScaleInput | undefined {
  if (def.type !== 'number' || !def.valueLabels) return undefined;
  const values = Object.keys(def.valueLabels).map(Number);
  if (values.length < 2) return undefined;
  return { type: 'scale', field, label: def.label ?? field, min: Math.min(...values), max: Math.max(...values) };
}

/** True when a stored value is absent or one of the scale's steps, so the buttons can show it. */
function fitsScale(v: FieldValue | undefined, s: ScaleInput): boolean {
  return v === undefined || (typeof v === 'number' && Number.isInteger(v) && v >= s.min && v <= s.max);
}

function ListView({
  node,
  store,
  fields,
  scales,
  recorded,
  editable,
  labels,
}: {
  node: NodeOf<'list'>;
  store: DataStore;
  fields: Fields;
  scales: Record<string, ScaleInput>;
  recorded: string[];
  editable: boolean;
  labels: EditLabels;
}) {
  const records = useCollection(store, node.collection);
  const [editing, setEditing] = useState<string | null>(null);
  if (records.length === 0) return null;
  return (
    <View testID="list" style={styles.card}>
      {[...records].reverse().slice(0, node.limit).map((r) => {
        if (r.id === editing) {
          return (
            <RecordEditor
              key={r.id}
              record={r}
              collection={node.collection}
              // Recording paths are not edited by hand; the editor keeps fields it is not given.
              fields={Object.fromEntries(Object.entries(fields).filter(([f]) => !recorded.includes(f)))}
              scales={scales}
              store={store}
              labels={labels}
              onClose={() => setEditing(null)}
            />
          );
        }
        const parts = node.fields.flatMap((f) => {
          const v = r.values[f];
          return v === undefined ? [] : [`${fields[f]?.label ?? f}: ${valueText(v, fields[f], true)}`];
        });
        return (
          <Pressable
            key={r.id}
            testID="list-row"
            accessible
            accessibilityLabel={`${formatTime(r.createdAt)} — ${parts.join(', ')}`}
            onLongPress={editable ? () => setEditing(r.id) : undefined}
            style={styles.row}>
            <Text style={styles.hint}>{formatTime(r.createdAt)}</Text>
            <Text style={styles.text}>{parts.join(' · ')}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Words of the record editor; the shell passes its own (translated) strings. */
export type EditLabels = {
  save: string;
  delete: string;
  cancel: string;
  confirmDelete: string;
  yes: string;
  no: string;
  notANumber: string;
};

export const defaultEditLabels: EditLabels = {
  save: 'Save',
  delete: 'Delete',
  cancel: 'Cancel',
  confirmDelete: 'Delete this record?',
  yes: 'Yes',
  no: 'No',
  notANumber: 'Not a number:',
};

/**
 * Edits one stored record in place (opened by a long press on its list row): a field some form asks
 * as a scale, or a coded field with value words, gets buttons when its value is one of the steps; every other
 * declared field is text, empty meaning "no value"; fields the layer no longer declares are kept as
 * they are. Deleting asks first.
 */
function RecordEditor({
  record,
  collection,
  fields,
  scales,
  store,
  labels,
  onClose,
}: {
  record: DataRecord;
  collection: string;
  fields: Fields;
  scales: Record<string, ScaleInput>;
  store: DataStore;
  labels: EditLabels;
  onClose: () => void;
}) {
  const declared = Object.entries(fields);
  const [text, setText] = useState<Record<string, string>>(() =>
    Object.fromEntries(declared.map(([f]) => [f, record.values[f] === undefined ? '' : String(record.values[f])]))
  );
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    const values: Record<string, FieldValue> = Object.fromEntries(
      Object.entries(record.values).filter(([f]) => !Object.hasOwn(fields, f))
    );
    for (const [f, def] of declared) {
      const raw = text[f] ?? '';
      if (raw.trim() === '') continue;
      if (def.type === 'number') {
        const n = Number(raw.trim().replace(',', '.'));
        if (!Number.isFinite(n)) return setError(`${labels.notANumber} ${def.label ?? f}`);
        values[f] = n;
      } else {
        values[f] = raw;
      }
    }
    store.update(collection, record.id, values);
    onClose();
  };

  return (
    <View style={styles.editor}>
      <Text style={styles.hint}>{formatTime(record.createdAt)}</Text>
      {declared.map(([f, def]) => {
        const scale = def.type === 'number' ? (scales[f] ?? codedScale(f, def)) : undefined;
        if (scale && fitsScale(record.values[f], scale)) {
          const raw = text[f] ?? '';
          return (
            <ScaleButtons
              key={f}
              input={scale}
              def={def}
              value={raw === '' ? undefined : Number(raw)}
              onPick={(v) => setText((old) => ({ ...old, [f]: String(v) }))}
            />
          );
        }
        const name = def.label ?? f;
        const choices =
          'valueLabels' in def && def.valueLabels
            ? Object.entries(def.valueLabels)
                .map(([v, l]) => `${v} = ${l}`)
                .join(', ')
            : undefined;
        return (
          <View key={f} style={styles.field}>
            <Text style={styles.label}>{def.unit ? `${name}, ${def.unit}` : name}</Text>
            <TextInput
              accessibilityLabel={name}
              value={text[f] ?? ''}
              onChangeText={(t) => setText((old) => ({ ...old, [f]: t }))}
              keyboardType={def.type === 'number' ? 'numeric' : 'default'}
              multiline={def.type === 'text'}
              style={[styles.input, def.type === 'text' && styles.inputMultiline]}
            />
            {choices && <Text style={styles.hint}>{choices}</Text>}
          </View>
        );
      })}
      {error && <Text style={styles.error}>{error}</Text>}
      {confirming ? (
        <View style={styles.editorButtons}>
          <Text style={styles.text}>{labels.confirmDelete}</Text>
          <EditorButton label={labels.yes} danger onPress={() => store.remove(collection, record.id)} />
          <EditorButton label={labels.no} onPress={() => setConfirming(false)} />
        </View>
      ) : (
        <View style={styles.editorButtons}>
          <EditorButton label={labels.save} onPress={save} />
          <EditorButton label={labels.delete} danger onPress={() => setConfirming(true)} />
          <EditorButton label={labels.cancel} onPress={onClose} />
        </View>
      )}
    </View>
  );
}

function EditorButton({ label, onPress, danger }: { label: string; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={[styles.editorButton, danger && styles.buttonRunning]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const CHART_HEIGHT = 80;
const BAR_MAX = 16;
const BAR_GAP = 3;
/** Below this many dp per bar the bars touch, with no gap between them. */
const MIN_PITCH = 6;
/** Room one date label needs, in dp: dates closer than this are thinned out. */
const DATE_WIDTH = 46;

function ChartView({ node, store, fields }: { node: NodeOf<'chart'>; store: DataStore; fields: Fields }) {
  const records = useCollection(store, node.collection);
  const pointsOf = (field: string): Point[] =>
    records.flatMap((r) => (typeof r.values[field] === 'number' ? [{ id: r.id, t: r.createdAt, v: r.values[field] as number }] : []));
  // One span for every series of the chart, so the same day sits at the same place in each.
  const days = spanOf(node.series.flatMap(pointsOf), node.days);
  return (
    <View style={styles.card}>
      {node.series.map((field) => {
        return (
          <View key={field} style={styles.field}>
            <Text style={styles.label}>
              {[fields[field]?.label ?? field, fields[field]?.unit].filter(Boolean).join(', ')}
            </Text>
            <DayBars field={field} points={pointsOf(field)} days={days} />
          </View>
        );
      })}
    </View>
  );
}

/** Bars in time order with an empty cell per day without data, and dates under them where there is room. */
function DayBars({ field, points, days }: { field: string; points: Point[]; days: Span | undefined }) {
  const [width, setWidth] = useState(0);
  const cells = layoutDays(points, days);
  // Bars grow from the lowest value shown (or zero), so negatives stay distinguishable.
  const values = cells.flatMap((c) => (c.kind === 'bar' ? [c.v] : []));
  const lo = Math.min(0, ...values);
  const span = Math.max(0, ...values) - lo || 1;
  const pitch = Math.min(BAR_MAX + BAR_GAP, width / Math.max(cells.length, 1));
  // Too many bars for the gaps: the gaps alone would squeeze every bar to nothing.
  const gap = pitch >= MIN_PITCH ? BAR_GAP : 0;
  const dated = datedCells(cells, pitch);
  return (
    <View>
      <View
        testID={`bars-${field}`}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={[styles.bars, { height: CHART_HEIGHT, gap }]}
      >
        {cells.map((c, i) =>
          c.kind === 'bar' ? (
            <View
              key={c.id}
              accessible
              accessibilityLabel={`${field} ${c.v}`}
              style={[styles.bar, { height: 2 + ((c.v - lo) / span) * (CHART_HEIGHT - 2) }]}
            />
          ) : (
            <View key={`gap-${i}`} accessible accessibilityLabel={`${field} no data`} style={[styles.bar, styles.gap]} />
          )
        )}
      </View>
      <View style={[styles.bars, { gap }]}>
        {cells.map((c, i) => (
          <View key={i} style={styles.dateCell}>
            {dated.has(i) && <Text style={styles.date}>{c.label}</Text>}
          </View>
        ))}
      </View>
    </View>
  );
}

/** Indexes of the dated cells whose date has room: at least DATE_WIDTH after the previous one shown. */
function datedCells(cells: Cell[], pitch: number): Set<number> {
  const shown = new Set<number>();
  if (pitch <= 0) return shown;
  let last = -Infinity;
  cells.forEach((c, i) => {
    if (c.label !== undefined && i * pitch - last >= DATE_WIDTH) {
      shown.add(i);
      last = i * pitch;
    }
  });
  return shown;
}

type Fields = UserLayer['collections'][string]['fields'];

/** A value as the user reads it: its value label if the field has one, else the value and unit. */
function valueText(v: FieldValue, def: Fields[string] | undefined, withUnit: boolean): string {
  const named = def?.type === 'number' ? def.valueLabels?.[String(v)] : undefined;
  if (named !== undefined) return named;
  return withUnit && def?.unit ? `${v} ${def.unit}` : String(v);
}

function range(min: number, max: number): number[] {
  return Array.from({ length: max - min + 1 }, (_, i) => min + i);
}

function formatTime(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const ACCENT = '#2f6fdf';

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f6f7f9' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  backRow: { minHeight: 48 },
  backPressed: { backgroundColor: '#e6ebf3' },
  back: { fontSize: 28, color: ACCENT },
  title: { fontSize: 22, fontWeight: '600', color: '#111' },
  body: { padding: 16, gap: 12 },
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 16, gap: 12 },
  text: { fontSize: 16, color: '#222' },
  label: { fontSize: 14, fontWeight: '600', color: '#333' },
  hint: { fontSize: 12, color: '#777' },
  running: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  buttonRunning: { backgroundColor: '#b3261e' },
  stopwatch: { fontSize: 40, fontWeight: '600', textAlign: 'center', color: '#111', fontVariant: ['tabular-nums'] },
  error: { fontSize: 13, color: '#b3261e' },
  field: { gap: 6 },
  scale: { flexDirection: 'row', gap: 8 },
  scaleEnds: { flexDirection: 'row', justifyContent: 'space-between' },
  step: { flex: 1, minHeight: 44, borderRadius: 8, borderWidth: 1, borderColor: '#ccd', alignItems: 'center', justifyContent: 'center' },
  stepOn: { backgroundColor: ACCENT, borderColor: ACCENT },
  stepText: { fontSize: 16, color: '#222' },
  stepTextOn: { fontSize: 16, color: '#fff', fontWeight: '600' },
  stepWord: { fontSize: 10, lineHeight: 12, color: '#444', textAlign: 'center', paddingHorizontal: 2 },
  stepWordOn: { color: '#fff' },
  input: { minHeight: 44, borderRadius: 8, borderWidth: 1, borderColor: '#ccd', paddingHorizontal: 12, fontSize: 16 },
  inputMultiline: { minHeight: 88, textAlignVertical: 'top', paddingTop: 10 },
  button: { minHeight: 44, borderRadius: 8, backgroundColor: ACCENT, alignItems: 'center', justifyContent: 'center' },
  buttonDisabled: { opacity: 0.4 },
  buttonText: { fontSize: 16, color: '#fff', fontWeight: '600' },
  row: { gap: 2, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#ddd' },
  editor: { gap: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#ddd' },
  editorButtons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  editorButton: { minHeight: 40, paddingHorizontal: 14, borderRadius: 8, backgroundColor: ACCENT, alignItems: 'center', justifyContent: 'center' },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: BAR_GAP },
  bar: { flex: 1, maxWidth: BAR_MAX, backgroundColor: ACCENT, borderRadius: 2 },
  gap: { height: 2, backgroundColor: '#c9d3e6' },
  dateCell: { flex: 1, maxWidth: BAR_MAX, height: 14 },
  date: { position: 'absolute', top: 2, left: (BAR_MAX - DATE_WIDTH) / 2, width: DATE_WIDTH, textAlign: 'center', fontSize: 9, color: '#6b7280' },
  tabs: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#ccc', backgroundColor: '#fff' },
  tab: { flex: 1, minHeight: 52, alignItems: 'center', justifyContent: 'center' },
  tabText: { fontSize: 14, color: '#666' },
  tabActive: { fontSize: 14, color: ACCENT, fontWeight: '600' },
});
