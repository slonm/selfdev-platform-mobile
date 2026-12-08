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
};

/** Voice input for form text fields: `transcribe` throws `MissingVoiceKeyError` until `saveKey` stored a key. */
export type VoiceInput = VoiceRecording & {
  transcribe(uri: string): Promise<string>;
  saveKey(key: string): Promise<void>;
};

/** Words of the dictation controls under a text input. */
export type VoiceLabels = {
  dictate: string;
  stop: string;
  transcribing: string;
  retry: string;
  keyPrompt: string;
  keySave: string;
};
