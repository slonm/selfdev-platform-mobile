import type { ClassifyLabel, LabelVerdict } from './classify';
import type { FillAnswers, FillQuestion } from './openai-fill';

/**
 * Records one dictation at a time: `stop` resolves to the URI of the kept recording, `cancel` stops
 * a running one and keeps nothing.
 */
export type VoiceRecorder = { start(): Promise<void>; stop(): Promise<string>; cancel(): Promise<void> };

/**
 * What an app gives for dictation: `useRecorder` is a React hook (one recorder per form) and must be
 * a stable function; `discard` deletes a kept recording that no saved record points to;
 * `languages` (ISO 639-1) are the languages spoken. The shell adds transcription.
 */
export type VoiceRecording = {
  useRecorder: () => VoiceRecorder;
  discard(uri: string): Promise<void>;
  languages?: string[];
  /** Who transcribes and sorts: OpenAI (default, sharing the agent's key) or Groq (its own key). */
  service?: 'openai' | 'groq';
  /** The upload part for a recording; see `createOpenAiTranscriber`'s `fileOf`. */
  fileOf?: (uri: string) => unknown;
  /**
   * A sentence or two in the spoken language, written the way a transcript should read. Whisper
   * takes it as the style to continue, which is how punctuation is asked for: it places full stops
   * by pauses, so a monologue said without them comes back as one unbroken line. Nothing of the
   * hint reaches the transcript.
   */
  transcriptionHint?: string;
};

/**
 * Voice input for form text fields: `transcribe` and `fill` (one free answer sorted into a form's
 * questions) throw `MissingVoiceKeyError` until `saveKey` stored a key.
 */
export type VoiceInput = VoiceRecording & {
  transcribe(uri: string): Promise<string>;
  fill(text: string, questions: FillQuestion[]): Promise<FillAnswers>;
  /** Labels one note against a list of classes, for the person to correct before it is saved. */
  classify(text: string, labels: ClassifyLabel[]): Promise<LabelVerdict[]>;
  saveKey(key: string): Promise<void>;
  /** Whether a key is saved; with `keyElsewhere`, no recording starts without one. */
  hasKey?(): Promise<boolean>;
};

/** Words of the dictation controls under a text input. */
export type VoiceLabels = {
  dictate: string;
  stop: string;
  transcribing: string;
  retry: string;
  keyPrompt: string;
  keySave: string;
  sort: string;
  sorting: string;
  /** Word on the button that fills a form from another collection (`prefillFrom`). */
  prefill?: string;
  /** Words of the capture screen: recording, typing, what it is doing, and what to do with a note. */
  record?: string;
  classifying?: string;
  save?: string;
  /** Label of the text field for a note that is typed rather than said. */
  write?: string;
  /** Button that classifies what is written, when nothing was dictated. */
  classify?: string;
  /** Heading over the tags used before, each of which writes itself into the note when pressed. */
  knownTags?: string;
  /** Button that throws the note away, e.g. one Whisper wrote over silence. */
  remove?: string;
  /** Said when the recording held no speech, which Whisper answers with a stock line anyway. */
  silence?: string;
  /** Said under the field when the key is missing or refused, instead of asking for it there. */
  keyElsewhere?: string;
};
