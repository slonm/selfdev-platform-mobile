import { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import type { DataStore, FieldValue } from '../data/store';
import type { UserLayer } from '../user-layer/document';
import type { ClassifyLabel, LabelVerdict } from '../voice/classify';
import type { VoiceRecorder } from '../voice/voice';
import type { Dictation } from './Dictation';

type CaptureNode = Extract<UserLayer['screens'][string]['body'][number], { type: 'capture' }>;

/**
 * Above this the model's own confidence ticks a box for the person; below it the class is offered
 * but left unticked. The number is not a measurement — it only decides what the fast path does, and
 * a proposal that arrives ticked is a proposal nobody reads.
 */
const SURE_ENOUGH = 0.6;

type Phase = 'idle' | 'recording' | 'transcribing' | 'classifying' | 'proposal';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The classes as the classifier is told them, from what the layer declares. */
function labelsOf(node: CaptureNode): ClassifyLabel[] {
  return node.labels.map((label) => ({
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

/** What the person's ticks and the model's payload add up to, as the record's values. */
function confirmedValues(node: CaptureNode, verdicts: LabelVerdict[], picked: Set<string>): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {};
  const reasons: string[] = [];
  for (const label of node.labels) {
    const on = picked.has(label.field);
    values[label.field] = on ? 1 : 0;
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
 * Where to go once the note is saved: the first confirmed class that names a screen. A class names
 * one only when it cannot wait, so this is "how I am right now" and nothing else.
 */
export function opensAfter(node: CaptureNode, picked: Set<string>): string | undefined {
  return node.labels.find((label) => picked.has(label.field) && label.then)?.then?.screen;
}

/**
 * Records one utterance and saves it before reading it.
 *
 * The order matters and is the whole point: `stop` writes the record with the audio and `raw`
 * straight away, so a refused transcription, a dead network or a phone call cannot lose what was
 * said. Transcription and classification then update that same record; the person corrects the
 * classes and confirms. Nothing here knows what the classes mean.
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
  const [phase, setPhase] = useState<Phase>('idle');
  const [text, setText] = useState('');
  const [verdicts, setVerdicts] = useState<LabelVerdict[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  // The id lives in a ref for the async steps, which must not read a stale closure, and in state
  // for the render, which may not read a ref.
  const row = useRef<string | null>(null);
  const [hasRow, setHasRow] = useState(false);
  const busy = useRef(false);
  const keepRow = (id: string | null) => {
    row.current = id;
    setHasRow(id !== null);
  };

  const words = voice.labels;
  const update = (values: Record<string, FieldValue>) => {
    if (row.current) store.update(node.collection, row.current, { ...current(), ...values });
  };
  const current = () =>
    store.list(node.collection).find((r) => r.id === row.current)?.values ?? {};

  const start = async () => {
    if (busy.current) return;
    busy.current = true;
    setError('');
    try {
      await recorder.start();
      setPhase('recording');
    } catch (e) {
      setError(message(e));
      setPhase('idle');
    } finally {
      busy.current = false;
    }
  };

  /** Reads the words and shows the proposal. A refused classifier leaves the note savable. */
  const classifyNow = async (said: string) => {
    setPhase('classifying');
    try {
      const got = await voice.input.classify(said, labelsOf(node));
      setVerdicts(got);
      setPicked(new Set(got.filter((v) => v.picked && v.confidence >= SURE_ENOUGH).map((v) => v.tag)));
      if (node.stateField) update({ [node.stateField]: 'classified' });
    } catch (e) {
      // A refused classifier must not hold the note hostage: it is saved with no classes.
      setError(message(e));
      setVerdicts([]);
      setPicked(new Set());
    }
    setPhase('proposal');
  };

  /** A note typed rather than said. The row is written here, as `stop` writes it for a recording. */
  const classifyWritten = async () => {
    if (busy.current || text.trim() === '') return;
    busy.current = true;
    setError('');
    try {
      const values: Record<string, FieldValue> = { [node.textField]: text.trim() };
      if (node.stateField) values[node.stateField] = 'transcribed';
      if (!row.current) keepRow(store.add(node.collection, values).id);
      else update(values);
      await classifyNow(text.trim());
    } finally {
      busy.current = false;
    }
  };

  const remove = () => {
    if (row.current) store.remove(node.collection, row.current);
    keepRow(null);
    setPhase('idle');
    setText('');
    setVerdicts([]);
    setPicked(new Set());
    setError('');
  };

  const stop = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const uri = await recorder.stop();
      // Written first, read afterwards: this is the line that makes the log the record of what
      // was said rather than of what was successfully processed.
      const values: Record<string, FieldValue> = {};
      if (node.audioField) values[node.audioField] = uri;
      if (node.stateField) values[node.stateField] = 'raw';
      keepRow(store.add(node.collection, values).id);
      setPhase('transcribing');
      let said: string;
      try {
        said = await voice.input.transcribe(uri);
      } catch (e) {
        setError(message(e));
        setPhase('idle');
        return;
      }
      if (said === '') {
        // Silence. The recording stays, so a wrong verdict loses nothing, but nothing is
        // classified: Whisper writes a stock line over silence and it would be labelled as a note.
        setError(words.silence ?? 'Nothing was heard');
        setPhase('idle');
        return;
      }
      setText(said);
      update({ [node.textField]: said, ...(node.stateField ? { [node.stateField]: 'transcribed' } : {}) });
      await classifyNow(said);
    } catch (e) {
      setError(message(e));
      setPhase('idle');
    } finally {
      busy.current = false;
    }
  };

  const toggle = (field: string) =>
    setPicked((on) => {
      const next = new Set(on);
      if (next.has(field)) next.delete(field);
      else next.add(field);
      return next;
    });

  const save = () => {
    update({ ...confirmedValues(node, verdicts, picked), ...(node.stateField ? { [node.stateField]: 'confirmed' } : {}) });
    const next = opensAfter(node, picked);
    keepRow(null);
    setPhase('idle');
    setText('');
    setVerdicts([]);
    setPicked(new Set());
    setError('');
    // No question first: the tick is the answer, and unticking is how the person says no.
    if (next) navigate(next);
  };

  const working = phase === 'transcribing' || phase === 'classifying';
  return (
    <View style={styles.capture}>
      {phase === 'idle' && (
        <View style={styles.capture}>
          <TextInput
            accessibilityLabel={words.write ?? words.dictate}
            multiline
            value={text}
            onChangeText={setText}
            style={styles.input}
          />
          <Pressable accessibilityRole="button" onPress={start} style={styles.button}>
            <Text style={styles.buttonText}>{words.record ?? words.dictate}</Text>
          </Pressable>
          {text.trim() !== '' && (
            <Pressable accessibilityRole="button" onPress={() => void classifyWritten()} style={styles.button}>
              <Text style={styles.buttonText}>{words.classify ?? words.sort}</Text>
            </Pressable>
          )}
          {hasRow && (
            <Pressable accessibilityRole="button" onPress={remove} style={[styles.button, styles.recording]}>
              <Text style={styles.buttonText}>{words.remove ?? 'Delete'}</Text>
            </Pressable>
          )}
        </View>
      )}
      {phase === 'recording' && (
        <Pressable accessibilityRole="button" onPress={stop} style={[styles.button, styles.recording]}>
          <Text style={styles.buttonText}>{words.stop}</Text>
        </Pressable>
      )}
      {working && (
        <View style={styles.working}>
          <ActivityIndicator />
          <Text style={styles.note}>
            {phase === 'transcribing' ? words.transcribing : (words.classifying ?? words.sorting)}
          </Text>
        </View>
      )}
      {error !== '' && <Text style={styles.error}>{error}</Text>}
      {phase === 'proposal' && (
        <View style={styles.proposal}>
          <Text style={styles.said}>{text}</Text>
          {node.labels.map((label) => {
            const verdict = verdicts.find((v) => v.tag === label.field);
            const on = picked.has(label.field);
            return (
              <Pressable
                key={label.field}
                accessibilityRole="checkbox"
                accessibilityLabel={label.label}
                accessibilityState={{ checked: on }}
                onPress={() => toggle(label.field)}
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
          <Pressable accessibilityRole="button" onPress={save} style={styles.button}>
            <Text style={styles.buttonText}>{words.save ?? node.submitLabel}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={remove} style={[styles.button, styles.recording]}>
            <Text style={styles.buttonText}>{words.remove ?? 'Delete'}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const ACCENT = '#2f5dd6';
const styles = StyleSheet.create({
  capture: { gap: 10 },
  button: { minHeight: 44, borderRadius: 8, backgroundColor: ACCENT, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 16, color: '#fff', fontWeight: '600' },
  recording: { backgroundColor: '#b3261e' },
  working: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  error: { fontSize: 13, color: '#b3261e' },
  proposal: { gap: 10 },
  said: { fontSize: 16, color: '#111' },
  input: { minHeight: 88, borderRadius: 8, borderWidth: 1, borderColor: '#ccd', paddingHorizontal: 12,
    paddingTop: 10, fontSize: 16, textAlignVertical: 'top' },
  note: { fontSize: 13, color: '#555' },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  choiceText: { flex: 1 },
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
