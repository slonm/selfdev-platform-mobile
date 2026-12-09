# Decisions

Newest last. Each entry: context → decision → consequences. App-specific decisions (Polar SDK,
HRV method) live in the app's repository.

## 2026-10-14 — Over-the-air UI, not reinstall-per-change

**Context.** An app must be changeable from a prompt without installing a new APK.
**Decision.** Thin native shell + JS delivered over the air.
**Consequences.** Native capability must be planned ahead; capabilities are generic.

## 2026-10-14 — React Native + Expo over WebView (Capacitor) and Flutter

**Context.** WebView UI feels non-native (scrolling, keyboard, gestures); Flutter's code push
(Shorebird) is a third-party commercial service; JSON-driven UI would limit what AI can build.
**Decision.** React Native + Expo (SDK 57), expo-updates for OTA with rollback; cloud builds on EAS.
**Consequences.** TypeScript throughout; native views; Expo continuous native generation — never
edit `android/` by hand, configure through `app.json` and config plugins.

## 2026-10-14 — AI: dev agent in CI, analysis via API key

**Context.** The user has a Claude subscription. Anthropic's terms do not permit subscription OAuth
tokens inside third-party apps; `claude-code-action` documents `CLAUDE_CODE_OAUTH_TOKEN` for Pro/Max,
while the legal page limits subscription OAuth to "ordinary use of Claude Code".
**Decision.** Code changes are made by Claude Code in GitHub Actions, never by an agent loop on the
phone. In-app analysis uses a Claude API key in native secure storage.
**Consequences.** Auth for the Action (subscription token vs API key) is an open choice per app.
Model defaults: Sonnet 5.5 for code, Opus 5.5 on request, Haiku 5.5 for in-app chat.

## 2026-10-14 — Platform split from the first app

**Context.** The self-extension machinery (console, OTA, CI) is independent of the HRV diary and
should serve future apps.
**Decision.** Two repositories: `selfdev-platform-mobile` (library) and one repository per app. Each app is
its own APK and depends on a pinned platform version. Not a single host APK with mini-apps: loading
several JS bundles into one React Native runtime is non-standard and fragile.
**Consequences.** A platform change is its own PR and release, then a dependency bump in the app.
Platform-specific knowledge lives here; app knowledge in the app.

## 2026-10-14 — On-device development and end-user customisation

**Context.** Development must also happen directly on the device, and the platform may later serve
other people who customise their own apps; the GitHub loop does not scale to them.
**Decision.** Accepted (user). Add a third layer — the user layer: declarative screens from a component
kit plus sandboxed scripts, versioned on the device, edited by an on-device agent with tests run in
the sandbox. The GitHub loop remains for the platform/app code and native changes.
**Consequences.** The component kit and capabilities API become the platform's main product and
public contract. See [user-layer.md](user-layer.md).

## 2026-10-14 — Thin platform, everything possible in the user layer

**Decision.** Accepted (user). The platform stays as thin as possible: runtime for the user layer,
component kit, capabilities API, agent, versioning. App features — including the HRV diary,
reminders and charts of the first app — are built as user-layer documents and scripts. Only what
cannot be expressed there (native modules such as Polar BLE, heavy maths if the sandbox is too slow)
lives in app code, exposed to the user layer as a capability.

## 2026-10-14 — Provider-neutral AI

**Decision.** Users choose AI provider, model, intermediary and payment: own key with any supported
provider, or the platform author's proxy. A `ModelProvider` interface with adapters (Anthropic SDK
incl. Microsoft Foundry/Bedrock/Vertex; OpenAI-compatible; platform proxy). See
[user-layer.md](user-layer.md#model-providers).

## 2026-10-14 — Naming and publication

`selfdev-platform-mobile` (a web counterpart will be `selfdev-platform-web`). Public repository.
Nothing is pushed until the idea is bootstrapped locally.

## 2026-12-08 — Dictation into text inputs, transcribed by OpenAI

**Context.** The first app's owner wants every free-text answer either typed or dictated, with the
recording kept next to the transcript; ChatGPT-grade Russian recognition was the bar. Claude's API
has no speech-to-text; on-device options (Android's recogniser, whisper.rn) need a new APK and are
weaker on Russian.
**Decision.** Accepted (user). A `textInput` may name an `audioField`; when the app passes a
`VoiceRecording` (`PlatformServices.voice`), the input shows a dictate button. The recorder is the
app's (a React hook, so this package needs no audio dependency); the shell transcribes with
`createOpenAiTranscriber` (model `gpt-transcribe`, the person's own OpenAI key, asked for inline on
first use). While the agent uses OpenAI, dictation shares its key and a key entered under a field
becomes the agent's key; otherwise dictation keeps its own (`openai-api-key`).
Each recording's URI is written to `audioField` before transcription, so a failed transcription
loses no audio.
One recording, transcription or key save runs at a time per form; leaving a form unsaved cancels
its running recording and has the app `discard` its recordings, as its typed text is dropped. A
transcription with no answer in two minutes is aborted, and a key OpenAI refuses (401) is asked
for again. The record editor does not show audio fields, and keeps them on save.
**Consequences.** Audio leaves the device only on the person's tap, to OpenAI. Apps own the audio
files and decide whether their backups include them; deleting a record leaves its file.

## 2026-12-08 — OpenAI as an agent service; an app may name its service

**Context.** The first app's owner did not want two AI accounts once dictation needed OpenAI.
**Decision.** Accepted (user). `createOpenAiProvider` adapts the Responses API by plain fetch,
statelessly (`store: false`, encrypted reasoning resent with each turn). The settings form offers
OpenAI next to Claude API and Foundry. `SelfDevApp`'s `ai` prop names an app's service and model:
the form then asks only for the key, the app's settings win over saved ones, and a key saved for
another service is asked for again. Output is capped at 64 000 tokens, reasoning included (the
model allows 128 000); a cut-off or refused answer is said on the agent screen.
**Consequences.** One OpenAI key serves the agent and dictation. The Anthropic adapters stay for
apps that choose Claude.

## 2026-12-08 — One free answer sorted into a form's questions

**Context.** The first app's owner would rather tell a questionnaire in one go, typed or dictated,
than answer it item by item.
**Decision.** Accepted (user). A `textInput` may be marked `fillsForm`. Under it, a button sends its
text and the form's other inputs (scales with their steps and words, text inputs with their labels)
to OpenAI's Responses API with a strict JSON schema, one nullable answer per input. The answers
fill the form; they are not saved until the person saves. A scale answer replaces a pick, a text
answer goes after what is typed; an answer that is not a step of its scale is dropped. The free
text is kept in the record, its recordings in its `audioField`. Key and model are dictation's: the
agent's while it uses OpenAI.
**Consequences.** Sorting is per form, never across forms. The text goes to OpenAI only on the
person's tap. Without the app's voice input the field is plain text.

## 2026-12-08 — Groq as an alternative dictation and sorting service

**Context.** The first app's owner wants dictation and form sorting on Groq's free tier; the agent
stays on OpenAI.
**Decision.** Accepted (user). `VoiceRecording.service: 'groq'` sends transcription to Groq's
Whisper (`whisper-large-v3`, told the first spoken language) and sorting to Groq's chat completions
(`openai/gpt-oss-120b`, strict JSON schema, low reasoning effort), with Groq's own key
(`groq-api-key`), asked for under the field as OpenAI's is. Without it nothing changes: OpenAI,
sharing the agent's key.
**Consequences.** Two keys when the agent uses OpenAI. Groq's free tier is rate-limited (about
2 000 transcriptions and 1 000 sortings a day, 8 000 tokens a minute for sorting); a 429 shows
Groq's own message. Groq does not retain inference requests by default.

## 2026-12-09 — The app gives the upload part; Groq's key lives on the AI screen

**Context.** On the phone every transcription failed with "Unsupported FormDataPart implementation":
Expo 57 replaces the global `fetch` with its own, which sends only strings, Blobs and objects with
`bytes()`, not React Native's `{ uri, name, type }` file part. The owner also found the key asked
under a text field an unexpected place.
**Decision.** Accepted (user). `VoiceRecording.fileOf(uri)` gives the upload part (an Expo app
returns an expo-file-system `File`); without it the old part is sent. With Groq, the AI screen has
its own key row (saved or not, replace), and a missing or refused key is said under the field with
a pointer there instead of a key input. The sorting instructions send whatever answers no question
to a comment question when the form has one.
**Consequences.** Without a key no recording starts (`VoiceInput.hasKey`), so nothing dictated is
lost on the way to the AI screen; answers already given on an unsaved form still are, as always.
