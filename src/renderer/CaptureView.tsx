import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import type { DataStore, FieldValue } from '../data/store';
import type { UserLayer } from '../user-layer/document';
import type { ClassifyLabel, LabelVerdict } from '../voice/classify';
import type { VoiceRecorder } from '../voice/voice';
import { DictationControls, useDictation, type Dictation } from './Dictation';

type CaptureNode = Extract<UserLayer['screens'][string]['body'][number], { type: 'capture' }>;

/**
 * Above this the model's own confidence ticks a box for the person; below it the class is offered
 * but left unticked. The number is not a measurement — it only decides what the fast path does, and
 * a proposal that arrives ticked is a proposal nobody reads.
 */
const SURE_ENOUGH = 0.6;

/** The text input of this screen, as the dictation controls name it; it belongs to no form. */
const SAID = 'said';
const SAID_AUDIO = 'saidAudio';

type Phase = 'writing' | 'classifying' | 'proposal';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** One array identity, so `useSyncExternalStore` does not see a new value every render. */
const EMPTY: readonly { values: Record<string, FieldValue> }[] = [];

/** A class, whether the layer declares it or the person added it. `field` is also its tag. */
type Label = CaptureNode['labels'][number];

/** Tags stored as a list in one text field, or written in a text as hashtags. */
export const tagsOf = (value: unknown): string[] =>
  typeof value === 'string' ? value.split('\n').map((t) => t.trim()).filter((t) => t !== '') : [];

// After a space, the start or punctuation, but never glued to a letter or digit (`c#`, `5#`).
const HASHTAG = /(?:^|[\s.,;:!?()[\]{}«»"'“”„‘’…—–-])#([^\s#]{2,40})/gu;

/**
 * The tags written into the text itself. Saying "#" aloud is not a thing, so this is the typed way
 * to add a class: write it once and it is a class from then on, with no screen to manage them.
 */
export function hashtagsOf(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(HASHTAG)) {
    const tag = match[1]?.replace(/[.,;:!?)]+$/u, '');
    if (tag && !found.includes(tag)) found.push(tag);
  }
  return found;
}

/**
 * Every class the screen offers: the declared ones, then the ones the person has used before,
 * read as the distinct tags of `labelsFrom`. An added class has no payload and no field of its
 * own, and one whose name collides with a declared class is left out — two boxes storing one tag
 * would be a lie about which was ticked.
 */
export function allLabels(
  node: CaptureNode,
  used: readonly { values: Record<string, FieldValue> }[],
  alsoNow: readonly string[] = []
): Label[] {
  const from = node.labelsFrom;
  if (!from) return node.labels;
  const taken = new Set(node.labels.map((l) => l.field));
  const extra: Label[] = [];
  const add = (name: string) => {
    if (name === '' || taken.has(name)) return;
    taken.add(name);
    extra.push({ field: name, label: name, about: `The note is about "${name}".` });
  };
  for (const record of used) for (const tag of tagsOf(record.values[from.field])) add(tag);
  for (const tag of alsoNow) add(tag);
  return [...node.labels, ...extra];
}

/** The classes as the classifier is told them. */
function labelsOf(labels: Label[]): ClassifyLabel[] {
  return labels.map((label) => ({
    tag: label.field,
    label: label.label,
    about: label.about,
    ...(label.payload
      ? {
          payload: Object.fromEntries(
            label.payload.map((value) => [
              value.field,
              { about: value.about, ...(value.options ? { options: value.options } : {}) },
            ])
          ),
        }
      : {}),
  }));
}

/**
 * What the person's ticks and the model's payload add up to, as the record's values. A declared
 * class writes its own 0/1 field; every confirmed class, declared or added, goes into `tagsField`,
 * which is what lets a class be added without changing the schema.
 */
export function confirmedValues(
  node: CaptureNode,
  labels: Label[],
  verdicts: LabelVerdict[],
  picked: Set<string>
): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {};
  const reasons: string[] = [];
  if (node.tagsField) {
    values[node.tagsField] = labels
      .filter((l) => picked.has(l.field))
      .map((l) => l.field)
      .join('\n');
  }
  for (const label of labels) {
    const on = picked.has(label.field);
    const declared = node.labels.some((l) => l.field === label.field);
    if (declared) values[label.field] = on ? 1 : 0;
    const verdict = verdicts.find((v) => v.tag === label.field);
    if (!on || !verdict) continue;
    if (verdict.why) reasons.push(`${label.label}: ${verdict.why}`);
    // A value belongs to its class: unticking the class takes its payload with it.
    for (const value of label.payload ?? []) {
      const said = verdict.payload[value.field];
      if (said) values[value.field] = said;
    }
  }
  if (node.whyField && reasons.length) values[node.whyField] = reasons.join('; ');
  return values;
}

/**
 * Where to go once the note is saved: the first confirmed class that names a screen. A class names
 * one only when it cannot wait, so this is "how I am right now" and nothing else.
 */
export function opensAfter(node: CaptureNode, picked: Set<string>): string | undefined {
  return node.labels.find((label) => picked.has(label.field) && label.then)?.then?.screen;
}

/** A capture screen with its own recorder (`useRecorder` is a hook, so it needs its own component). */
export function VoiceCaptureView({
  node,
  store,
  voice,
  navigate,
}: {
  node: CaptureNode;
  store: DataStore;
  voice: Dictation;
  navigate: (id: string) => void;
}) {
  const recorder = voice.input.useRecorder();
  return <CaptureView node={node} store={store} voice={voice} recorder={recorder} navigate={navigate} />;
}

/**
 * Records or takes one utterance, saves it before reading it, and offers the classes for checking.
 *
 * The words are typed or dictated through the control every form uses, so a note is written where
 * everything else is written. What this screen adds is the order: the record is written the moment
 * a recording is kept (`onKept`), before transcription, so a refused service, a dead network or a
 * phone call cannot lose what was said. Nothing here knows what the classes mean.
 */
function CaptureView({
  node,
  store,
  voice,
  recorder,
  navigate,
}: {
  node: CaptureNode;
  store: DataStore;
  voice: Dictation;
  recorder: VoiceRecorder;
  navigate: (id: string) => void;
}) {
  const words = voice.labels;
  const [values, setValues] = useState<Record<string, FieldValue>>({});
  const [phase, setPhase] = useState<Phase>('writing');
  const [verdicts, setVerdicts] = useState<LabelVerdict[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  // The id lives in a ref for the async steps, which must not read a stale closure, and in state
  // for the render, which may not read a ref.
  const row = useRef<string | null>(null);
  const [hasRow, setHasRow] = useState(false);
  const waiting = useRef(false);
  // The ticks a hashtag in the words made, which erasing that hashtag may take back.
  const byHash = useRef<Set<string>>(new Set());
  // `kept` runs inside the hook below and must not name it before it exists.
  const markSaved = useRef<() => void>(() => {});
  const keepRow = (id: string | null) => {
    row.current = id;
    setHasRow(id !== null);
  };

  const text = typeof values[SAID] === 'string' ? values[SAID] : '';
  const used = useSyncExternalStore(store.subscribe, () =>
    node.labelsFrom ? store.list(node.labelsFrom.collection) : EMPTY
  );
  const written = hashtagsOf(text);
  const labels = allLabels(node, used, written);
  const known = allLabels(node, used).filter((l) => !node.labels.some((d) => d.field === l.field));

  const writeTag = (tag: string) => {
    if (written.includes(tag)) return;
    setValues((v) => {
      const now = typeof v[SAID] === 'string' ? v[SAID] : '';
      const join = now === '' || /(^|\s)#$/u.test(now) ? '' : /\s$/u.test(now) ? '#' : ' #';
      return { ...v, [SAID]: `${now}${join}${tag}` };
    });
  };

  /**
   * Words corrected on the proposal: a hashtag just written is ticked, and erasing it unticks only
   * what the hashtag itself ticked, so a class the model or the person chose survives the typing.
   */
  const edit = (next: string) => {
    const before = hashtagsOf(text);
    const after = hashtagsOf(next);
    const changed = new Set(picked);
    for (const tag of before) {
      if (!after.includes(tag) && byHash.current.delete(tag)) changed.delete(tag);
    }
    for (const tag of after) {
      if (before.includes(tag) || changed.has(tag)) continue;
      changed.add(tag);
      byHash.current.add(tag);
    }
    setPicked(changed);
    setValues((v) => ({ ...v, [SAID]: next }));
  };
  const current = () => store.list(node.collection).find((r) => r.id === row.current)?.values ?? {};
  const update = (changed: Record<string, FieldValue>) => {
    if (row.current) store.update(node.collection, row.current, { ...current(), ...changed });
  };

  /**
   * The recording is kept: write the row now. This is the line that makes the log the record of
   * what was said rather than of what was successfully processed.
   */
  const kept = (_field: string, uri: string) => {
    const started: Record<string, FieldValue> = {};
    if (node.audioField) started[node.audioField] = uri;
    if (node.stateField) started[node.stateField] = 'raw';
    if (!row.current) keepRow(store.add(node.collection, started).id);
    else update(started);
    waiting.current = true;
    setError('');
    markSaved.current();
  };

  const dictation = useDictation(recorder, voice.input, setValues, words.keyElsewhere, kept);
  // Assigned in an effect, not during render: `kept` runs later and only needs the latest one.
  useEffect(() => {
    markSaved.current = dictation.reset;
  });

  const classify = async (said: string) => {
    setPhase('classifying');
    update({ [node.textField]: said, ...(node.stateField ? { [node.stateField]: 'transcribed' } : {}) });
    try {
      const got = await voice.input.classify(said, labelsOf(labels));
      setVerdicts(got);
      // A hashtag the person wrote is already decided; the model only proposes the rest.
      const sure = got.filter((v) => v.picked && v.confidence >= SURE_ENOUGH).map((v) => v.tag);
      byHash.current = new Set(hashtagsOf(said).filter((tag) => !sure.includes(tag)));
      setPicked(new Set([...hashtagsOf(said), ...sure]));
      if (node.stateField) update({ [node.stateField]: 'classified' });
    } catch (e) {
      // A refused classifier must not hold the note hostage: it is saved with no classes.
      setError(message(e));
      setVerdicts([]);
      byHash.current = new Set(hashtagsOf(said));
      setPicked(new Set(hashtagsOf(said)));
    }
    setPhase('proposal');
  };

  // A dictation that has finished either brought words or found silence. Whisper answers a stock
  // line over silence, so nothing is classified when the words came back empty.
  useEffect(() => {
    if (!waiting.current || dictation.active !== null) return;
    waiting.current = false;
    if (dictation.errors[SAID]) return;
    const said = text.trim();
    // Deferred: the work is asynchronous anyway, and an effect must not set state as it runs.
    void (async () => {
      if (said === '') setError(words.silence ?? 'Nothing was heard');
      else await classify(said);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dictation.active]);

  const classifyWritten = () => {
    const said = text.trim();
    if (said === '' || phase !== 'writing') return;
    if (!row.current) {
      const started: Record<string, FieldValue> = {};
      if (node.stateField) started[node.stateField] = 'transcribed';
      keepRow(store.add(node.collection, started).id);
    }
    void classify(said);
  };

  const clear = () => {
    keepRow(null);
    setValues({});
    setVerdicts([]);
    setPicked(new Set());
    byHash.current = new Set();
    setError('');
    setPhase('writing');
    dictation.reset();
  };

  const remove = () => {
    if (row.current) store.remove(node.collection, row.current);
    clear();
  };

  const save = () => {
    update({
      [node.textField]: text.trim(),
      ...confirmedValues(node, labels, verdicts, picked),
      ...(node.stateField ? { [node.stateField]: 'confirmed' } : {}),
    });
    const next = opensAfter(node, picked);
    clear();
    // No question first: the tick is the answer, and unticking is how the person says no.
    if (next) navigate(next);
  };

  return (
    <View style={styles.capture}>
      {phase === 'writing' && (
        <View style={styles.field}>
          <Text style={styles.label}>{words.write ?? words.dictate}</Text>
          <TextInput
            accessibilityLabel={words.write ?? words.dictate}
            multiline
            value={text}
            onChangeText={(t) => setValues((v) => ({ ...v, [SAID]: t }))}
            style={[styles.input, styles.inputMultiline]}
          />
          <DictationControls
            target={{ field: SAID, label: words.write ?? words.dictate, audioField: SAID_AUDIO }}
            text={text}
            state={dictation}
            labels={words}
          />
          {known.length > 0 && (
            <View style={styles.tags}>
              {words.knownTags ? <Text style={styles.note}>{words.knownTags}</Text> : null}
              {known.map((l) => (
                <Pressable
                  key={l.field}
                  accessibilityRole="button"
                  accessibilityLabel={`#${l.field}`}
                  accessibilityState={{ selected: written.includes(l.field) }}
                  onPress={() => writeTag(l.field)}
                  style={[styles.tag, written.includes(l.field) && styles.tagOn]}
                >
                  <Text style={styles.tagText}>#{l.field}</Text>
                </Pressable>
              ))}
            </View>
          )}
          {text.trim() !== '' && !dictation.busy && (
            <Pressable accessibilityRole="button" onPress={classifyWritten} style={styles.button}>
              <Text style={styles.buttonText}>{words.classify ?? words.sort}</Text>
            </Pressable>
          )}
        </View>
      )}
      {phase === 'classifying' && (
        <View style={styles.working}>
          <ActivityIndicator />
          <Text style={styles.note}>{words.classifying ?? words.sorting}</Text>
        </View>
      )}
      {error !== '' && <Text style={styles.error}>{error}</Text>}
      {phase === 'proposal' && (
        <View style={styles.proposal}>
          <TextInput
            accessibilityLabel={words.write ?? words.dictate}
            multiline
            value={text}
            onChangeText={edit}
            style={[styles.input, styles.inputMultiline, styles.said]}
          />
          {labels.map((label) => {
            const verdict = verdicts.find((v) => v.tag === label.field);
            const on = picked.has(label.field);
            return (
              <Pressable
                key={label.field}
                accessibilityRole="checkbox"
                accessibilityLabel={label.label}
                accessibilityState={{ checked: on }}
                onPress={() =>
                  setPicked((chosen) => {
                    const next = new Set(chosen);
                    if (next.has(label.field)) next.delete(label.field);
                    else next.add(label.field);
                    return next;
                  })
                }
                style={styles.choice}
              >
                <Text style={[styles.box, on && styles.boxOn]}>{on ? '×' : ' '}</Text>
                <View style={styles.choiceText}>
                  <Text style={styles.choiceLabel}>{label.label}</Text>
                  {verdict?.why ? <Text style={styles.note}>{verdict.why}</Text> : null}
                </View>
              </Pressable>
            );
          })}
          {text.trim() !== '' && (
            <Pressable accessibilityRole="button" onPress={save} style={styles.button}>
              <Text style={styles.buttonText}>{words.save ?? node.submitLabel}</Text>
            </Pressable>
          )}
        </View>
      )}
      {hasRow && phase !== 'classifying' && (
        <Pressable accessibilityRole="button" onPress={remove} style={[styles.button, styles.remove]}>
          <Text style={styles.buttonText}>{words.remove ?? 'Delete'}</Text>
        </Pressable>
      )}
    </View>
  );
}

const ACCENT = '#2f5dd6';
// The same shapes the forms use, so a note is written where everything else is written.
const styles = StyleSheet.create({
  capture: { gap: 10 },
  field: { gap: 6 },
  label: { fontSize: 14, color: '#444' },
  input: { minHeight: 44, borderRadius: 8, borderWidth: 1, borderColor: '#ccd', paddingHorizontal: 12, fontSize: 16 },
  inputMultiline: { minHeight: 88, textAlignVertical: 'top', paddingTop: 10 },
  button: { minHeight: 44, borderRadius: 8, backgroundColor: ACCENT, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 16, color: '#fff', fontWeight: '600' },
  remove: { backgroundColor: '#b3261e' },
  working: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  error: { fontSize: 13, color: '#b3261e' },
  proposal: { gap: 10 },
  said: { fontSize: 16, color: '#111' },
  note: { fontSize: 13, color: '#555' },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  choiceText: { flex: 1 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  tag: { borderRadius: 14, borderWidth: 1, borderColor: ACCENT, paddingHorizontal: 10, paddingVertical: 4 },
  tagOn: { backgroundColor: '#dfe7fb' },
  tagText: { color: ACCENT, fontSize: 14 },
  choiceLabel: { fontSize: 16, color: '#111' },
  box: {
    width: 24,
    height: 24,
    lineHeight: 24,
    textAlign: 'center',
    borderRadius: 4,
    borderWidth: 1,
    borderColor: '#ccd',
    color: '#fff',
    fontSize: 16,
  },
  boxOn: { backgroundColor: ACCENT, borderColor: ACCENT },
});
