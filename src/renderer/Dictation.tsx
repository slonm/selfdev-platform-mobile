import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import type { FieldValue } from '../data/store';
import { InvalidVoiceKeyError, MissingVoiceKeyError } from '../voice/openai-transcribe';
import type { VoiceInput, VoiceLabels, VoiceRecorder } from '../voice/voice';

/** What a form needs to offer dictation: the app's voice input and the words of its controls. */
export type Dictation = { input: VoiceInput; labels: VoiceLabels };

type SetValues = (update: (values: Record<string, FieldValue>) => Record<string, FieldValue>) => void;
type Target = { field: string; label: string; audioField: string };

/** `next` after `current`, separated by `sep` when both are there. */
const joined = (current: FieldValue | undefined, next: string, sep: string) =>
  typeof current === 'string' && current !== '' ? `${current}${sep}${next}` : next;

type Phase = 'starting' | 'recording' | 'transcribing';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Dictation state of one form: at most one recording, transcription or key save at a time, guarded
 * synchronously so a double tap acts once. Each recording's URI goes into the input's `audioField`
 * as soon as it is kept, so a failed transcription never loses the audio; the transcript is added to
 * the input's text. Leaving the form cancels a running recording and discards the recordings of an
 * unsaved record, as its typed text is dropped; `reset` marks them saved.
 */
export function useDictation(recorder: VoiceRecorder | undefined, voice: VoiceInput | undefined, setValues: SetValues) {
  const [active, setActive] = useState<{ field: string; phase: Phase } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Record<string, string>>({});
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const busy = useRef(false);
  const recording = useRef(false);
  const unsaved = useRef(new Set<string>());
  const mounted = useRef(true);
  const latest = useRef({ recorder, voice });
  useEffect(() => {
    latest.current = { recorder, voice };
  });

  useEffect(
    () => () => {
      mounted.current = false;
      const { recorder: r, voice: v } = latest.current;
      if (recording.current) void r?.cancel().catch(() => {});
      for (const uri of unsaved.current) void v?.discard(uri).catch(() => {});
    },
    []
  );

  const note = (field: string, error: string | undefined, uri: string | undefined) => {
    setErrors(({ [field]: _, ...rest }) => (error === undefined ? rest : { ...rest, [field]: error }));
    setPending(({ [field]: _, ...rest }) => (uri === undefined ? rest : { ...rest, [field]: uri }));
  };

  /** Runs `step` unless another one is running; `busy` is a ref so a second tap in the same frame sees it. */
  const exclusive = async (step: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await step();
    } finally {
      busy.current = false;
    }
  };

  const transcribeNow = async (field: string, uri: string) => {
    if (!voice) return;
    setActive({ field, phase: 'transcribing' });
    try {
      const text = await voice.transcribe(uri);
      if (text) setValues((v) => ({ ...v, [field]: joined(v[field], text, ' ') }));
      note(field, undefined, undefined);
    } catch (e) {
      if (e instanceof MissingVoiceKeyError) setKeyFor(field);
      const askedOnly = e instanceof MissingVoiceKeyError && !(e instanceof InvalidVoiceKeyError);
      note(field, askedOnly ? undefined : message(e), uri);
    } finally {
      setActive(null);
    }
  };

  const start = (t: Target) =>
    exclusive(async () => {
      if (!recorder) return;
      setActive({ field: t.field, phase: 'starting' });
      try {
        await recorder.start();
        recording.current = true;
        note(t.field, undefined, undefined);
        setActive({ field: t.field, phase: 'recording' });
      } catch (e) {
        setActive(null);
        note(t.field, message(e), undefined);
      }
    });

  const stop = (t: Target) =>
    exclusive(async () => {
      if (!recorder) return;
      setActive({ field: t.field, phase: 'transcribing' });
      let uri: string;
      try {
        uri = await recorder.stop();
      } catch (e) {
        setActive(null);
        note(t.field, message(e), undefined);
        return;
      } finally {
        recording.current = false;
      }
      // The form was left while the recording was being kept: nothing will save it.
      if (!mounted.current) return void voice?.discard(uri).catch(() => {});
      unsaved.current.add(uri);
      setValues((v) => ({ ...v, [t.audioField]: joined(v[t.audioField], uri, '\n') }));
      await transcribeNow(t.field, uri);
    });

  const transcribe = (field: string, uri: string) => exclusive(() => transcribeNow(field, uri));

  const saveKey = (field: string, key: string) =>
    exclusive(async () => {
      if (!voice) return;
      setKeyFor(null);
      try {
        await voice.saveKey(key);
      } catch (e) {
        setKeyFor(field);
        note(field, message(e), pending[field]);
        return;
      }
      const uri = pending[field];
      if (uri !== undefined) await transcribeNow(field, uri);
    });

  /** The form was saved: its recordings belong to the record now, and nothing is waiting. */
  const reset = () => {
    unsaved.current.clear();
    setErrors({});
    setPending({});
    setKeyFor(null);
  };

  return { busy: active !== null, active, errors, pending, keyFor, start, stop, transcribe, saveKey, reset };
}

export type DictationState = ReturnType<typeof useDictation>;

/** The dictation controls under one text input. */
export function DictationControls({ target, state, labels }: { target: Target; state: DictationState; labels: VoiceLabels }) {
  const [key, setKey] = useState('');
  const mine = state.active?.field === target.field ? state.active.phase : undefined;
  const other = state.active !== null && mine === undefined;
  const on = mine === 'recording';
  // A new recording while the key is asked would replace the one waiting for it.
  const off = other || mine === 'starting' || state.keyFor !== null;
  const uri = state.pending[target.field];
  const error = state.errors[target.field];

  return (
    <View style={styles.box}>
      {mine === 'transcribing' ? (
        <View style={styles.row}>
          <ActivityIndicator size="small" />
          <Text style={styles.hint}>{labels.transcribing}</Text>
        </View>
      ) : (
        <View style={styles.row}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${on ? labels.stop : labels.dictate}: ${target.label}`}
            accessibilityState={{ disabled: off }}
            disabled={off}
            onPress={() => void (on ? state.stop(target) : state.start(target))}
            style={[styles.mic, on && styles.micOn, off && styles.off]}>
            <Text style={styles.micText}>{on ? `■ ${labels.stop}` : `🎤 ${labels.dictate}`}</Text>
          </Pressable>
          {uri !== undefined && state.keyFor !== target.field && !mine && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${labels.retry}: ${target.label}`}
              disabled={other}
              onPress={() => void state.transcribe(target.field, uri)}
              style={[styles.mic, other && styles.off]}>
              <Text style={styles.micText}>{labels.retry}</Text>
            </Pressable>
          )}
        </View>
      )}
      {error !== undefined && <Text style={styles.error}>{error}</Text>}
      {state.keyFor === target.field && (
        <View style={styles.row}>
          <TextInput
            accessibilityLabel={labels.keyPrompt}
            placeholder={labels.keyPrompt}
            value={key}
            onChangeText={setKey}
            secureTextEntry
            autoCapitalize="none"
            style={styles.key}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!key.trim()}
            onPress={() => {
              void state.saveKey(target.field, key.trim());
              setKey('');
            }}
            style={[styles.mic, !key.trim() && styles.off]}>
            <Text style={styles.micText}>{labels.keySave}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  mic: { borderWidth: 1, borderColor: '#2f6fde', borderRadius: 6, paddingVertical: 6, paddingHorizontal: 10 },
  micOn: { backgroundColor: '#fde8e8', borderColor: '#c62828' },
  off: { opacity: 0.4 },
  micText: { fontSize: 14, color: '#1c4fa8' },
  hint: { fontSize: 12, color: '#777' },
  error: { fontSize: 12, color: '#b00020' },
  key: { flexGrow: 1, minWidth: 160, borderWidth: 1, borderColor: '#ccc', borderRadius: 6, padding: 6 },
});
