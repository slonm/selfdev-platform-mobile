# On-device development: the user layer

Status: accepted 2026-10-14, not implemented.

## Why

The GitHub loop (dev console → Claude Code in Actions → OTA) needs a repository, CI and an EAS
project per app. That suits the platform's developer, not an end user customising their own copy of
an app, and it takes minutes per change. On-device development changes the running app directly,
in seconds, with nothing outside the phone except the model API.

## Three layers, three ways to change them

| Layer | What | Changed by | Delivered |
|---|---|---|---|
| Native core | Expo runtime, native modules, permissions | developer | new APK |
| Platform + app bundle | component kit, capabilities API, agent, app code | developer, GitHub loop | OTA update |
| **User layer** | screens, forms, schedules, charts, prompts, small scripts | **user + on-device agent** | instantly, stored on the device |

## Shape of the user layer

- **Declarative first.** Screens are JSON documents composed from the platform's component kit
  (list, form, slider 0–4, chart, card, chat, reminder…), bound to data via queries. Validated
  against a schema before activation; an invalid document never reaches the renderer.
- **Sandboxed scripts for logic** (derived metrics, custom rules). Run in an isolated interpreter
  with only the capabilities API exposed — no network, no file system, no access to other apps'
  data — and a time/memory limit. Scripts return data or a UI tree; they never touch React directly.
- **Versioned.** Every change is a new version of the user layer: preview, accept, undo, history.
  A crash counter puts the app into safe mode on the last good version.
- **Test-first on the device.** The agent writes tests for scripts (and fixtures for screens) and
  runs them in the sandbox before proposing the change; failing tests block activation.
- **Portable.** The user layer exports/imports as one file; optional backup/sync to the user's
  storage or a Git repository.

## Document format (schemaVersion 1)

Defined in `src/user-layer/document.ts` (zod schema, also the source of the JSON Schema the agent
will receive).

```
{ schemaVersion: 1,
  collections: { <name>: { fields: { <field>: { type: number | text, label?, unit?,
                                              valueLabels?: { "<int>": text } /* number only */ } } } },
  screens:     { <id>: { title, body: [ node… ] } },
  tabs:        [ { screen, title } ],           // at least one
  reminders?:  [ { id, time: "HH:MM", title, body?,          // daily, ids unique
                   screen?: <screen id>,                    // opened when the notification is tapped
                   weekday?: 1..7,                          // weekly: 1 Monday … 7 Sunday
                   skipIfRecorded?: { collection, withinHours } } ],  // 0 < hours <= 168
  scripts?:    { <name>: { source, tests: [ { name, input, expect } ] } },    // ≥ 1 test each
  onOpen?:     [ "<app action>" ] }   // run quietly at launch and on each return to the foreground

onOpen actions get the data store like any action; their messages are dropped and failures only
logged, so they suit background chores such as logging the weather. They rerun on return to the
foreground only after `onOpenIntervalMs` (10 min): a permission dialog also sends the app to the
background and back, and an action that asks for a permission would otherwise loop. The shell learns about the
foreground through `PlatformServices.onForeground` (AppState in the Expo services).

Every action gets an `ActionContext`: the store, the layer being shown, and — when the services
provide it — `snapshotDatabase()`, a consistent copy of the whole SQLite database in a fresh file
(VACUUM INTO, `snapshotInto`). With `exportCsv(store, layer)` (one CSV per collection with local
time, epoch ms and every field, plus `fields.csv` naming them; a field called `time` or
`createdAt` becomes column `time_` / `createdAt_`, so no CSV repeats a column name) an app can back
up or export its data anywhere without the platform knowing the destination.

A reminder with skipIfRecorded is left out on a day when `collection` already got a record within
`withinHours` before it (the diary reminder after the diary is filled in). Android cannot drop one
day of a repeating notification, so such a reminder is scheduled as one notification per day for
the next 14 days (`PLAN_DAYS`), re-planned at launch and whenever that collection changes; an app
left closed for longer stops reminding until it is opened.

A reminder with `screen` opens that screen, on top of the tabs with a Back button, when it is tapped,
also when the tap launches the app (`PlatformServices.onNotificationOpen`, `LayerView.openScreen`). Put
the form the reminder asks for alone on such a screen, so the person lands on it ready to answer.

A collection with "compute": "<script>" is derived, read-only: main({ collections }) receives every
stored collection as [{ createdAt, values }] and returns records of the same shape, restricted to
the declared fields. Scripts are ES5 and run in JS-Interpreter (no host access, step limit). Their
tests run before a proposal may preview; a broken result at runtime empties only that collection.
```

| Node | Purpose |
|---|---|
| `text` | static text |
| `form` | adds a record to `collection` with the `submitLabel` button; optional `action` runs an app action right after saving (one button answers and acts), `requireAll` keeps the button unavailable until every scale and slider is answered; with `saveOnChange` there is no button (so no `submitLabel` or `requireAll`): the form shows the newest record of `collection`, and each picked scale or let-go slider that changes a value adds a record (the newest record's numbers with the change) and runs `action`, so it takes scales and sliders only; its action runs may overlap, so the action should read the newest record; inputs: `slider` (number field, `min` < `max`, optional `step`, 1 by default, dividing the range into whole steps, optional end labels; the value is shown with the field's unit; drawn by the app's `PlatformServices.slider`, whose values are snapped to the step and kept in the range, else as minus and plus buttons that each count as a move and a release; not sorted into by `fillsForm`), `scale` (number field, integer `min` < `max`, optional end labels, optional `stepLabels`: one short word per step from `min` to `max`, shown under each button, optional `stepColors`: one `#rrggbb` per step, a light tint until picked and filled once picked), `textInput` (text field, optional `multiline`, optional `audioField`: a text field of the same collection that keeps the URIs of recordings dictated into this input, one per line; the input offers dictation only when the app gives `PlatformServices.voice`; optional `fillsForm`, at most one per form and only beside other inputs: the input takes one free answer to the whole form, and with voice input a button has the voice service (OpenAI, or Groq when the app chooses it) sort it into the form's other inputs, which the person checks before saving; the free text stays in its own field); optional `prefillFrom` (a list of { `collection`, `fields`, optional `limit`, optional `today` }): a button offers to fill the form from the text fields other collections already hold — the day's check-ins and notes, typically — through that same sorting. It fills the inputs and saves nothing, `limit` reads only that many newest records of that source, `today` keeps only the records made on the current day, several sources are read in order and joined, and a form cannot fill itself from its own collection |
| `list` | records of `collection`, newest first, showing `fields`; a long press on a row opens an editor for the record (every declared field — a field some form asks as a scale, or a coded field with valueLabels, gets buttons while its value is one of the steps; Save, Delete with confirmation, Cancel), except for computed collections; optional `limit` keeps only that many newest (1 makes a status line); an empty list draws nothing |
| `chart` | number `series` of `collection` in time order, one bar per record, newest on the right; a day without a value is an empty cell; all series of one chart share the same days, so the days line up; dates sit under the bars where there is room; at most the newest 90 days are drawn, or the newest `days` when given (e.g. 7 for hourly records); bars are scaled to the days drawn; bars too many for their gaps touch |
| `button` | `navigate` to a screen |
| `stopwatch` | start/stop timer showing m:ss; each stop adds a record to `collection` with the elapsed whole seconds in number `field` (e.g. breath holds per round) |
| `capture` | records one utterance, has it classified against the classes the node declares, and saves it with the ones the person confirmed. The record is written when the recording **stops**, before transcription or classification, so a refused service or a dead network cannot lose what was said; `stateField` follows it through `raw`, `transcribed`, `classified`, `confirmed`. Each class names the 0/1 `field` it is stored in and an `about` the model is told; a class may declare `payload` values with their own text fields and options, and a `then` ({ `screen` }) that opens a form once the note is saved with that class confirmed — it does not ask, the tick is the answer and unticking is how the person says no, so it belongs only to a class that cannot wait. `tagsField` (text) holds the confirmed classes as one list, one per line; with it, `labelsFrom` ({ `collection`, `field` }) offers the distinct tags of that text field as classes too — pointed at the notes' own tags, a class is added by writing it once as a `#hashtag` and is a box from then on, with no screen managing them. A hashtag in the text is taken as already decided. While a note is written, the tags used before are shown as buttons that write `#tag` into it; on the proposal the words stay editable, so a dictated note can get a hashtag too (written ticks it, erased unticks it), and the words are saved as corrected |

Any node may carry `showIf: { newer, than, withinHours? }`: it is shown only while the newest
record of collection `newer` is newer than every record of `than` (or `than` is empty), and with
`withinHours` only while that record is at most so old. Typical use: a follow-up question that
appears when an app action records something (e.g. a deviation) and disappears once its form is
saved into `than`.

Two other shapes answer "is this done or overdue": `showIf: { collection, freshFor }` shows the node
while the newest record of `collection` is at most that many hours old, and
`showIf: { collection, dueAfter }` shows it once that record is older than that, or when the
collection is empty. One green line and one red line on the same screen are the two of them with the
same hours. The age is read when the screen is drawn.

While an action runs (an `action` node, or a `form` with `action`), a spinner and the shell's
`running` string stand under its button; then its message or error replaces them. The outcome is
kept per node for as long as the layer is shown, so switching tabs mid-run does not lose it.

Objects are strict: an unknown property (a typo such as `remniders`) is an error pointing at that
property, never silently dropped. Validation reports every error with its JSON path; references (tabs/buttons → screens,
form/list/chart → collections, inputs/columns/series → fields of the right type) are checked after
the structure. The kit grows by adding node types here, test-first.

## The on-device agent

A tool-use loop inside the app (`src/agent/loop.ts`) over a provider-neutral conversation model.
Implemented tools (`src/agent/layer-tools.ts`):

| Tool | Does |
|---|---|
| `read_layer` | the layer currently shown (incl. a pending preview) as JSON |
| `propose_layer` | validates a complete new layer; errors come back with JSON paths, success opens a preview — only the user accepts |
| `describe_data` | per collection: record count and last save time; never values |

The layer format's JSON Schema (from the zod schema) is the input schema of `propose_layer`, so the
model sees the format up front. The default system prompt (`src/agent/system-prompt.ts`) is extended
by each app's guide. Planned: script tools and an on-device test runner (bootstrap step 6). Default
model Sonnet 5.5; Haiku 5.5 for small edits. Requests the platform cannot satisfy (new component,
new native capability) are answered plainly instead of worked around.

## Model providers

The user chooses provider, model, intermediary and payment; the platform does not lock them in.
Agent code talks to a `ModelProvider` interface (messages + tool use + streaming); adapters:

| Adapter | Covers |
|---|---|
| Anthropic SDK | Claude API, Claude in Microsoft Foundry, Bedrock, Vertex |
| OpenAI Responses API (`createOpenAiProvider`) | OpenAI; an app may name it as its only service (`SelfDevApp`'s `ai`) |
| Platform proxy | the platform author's hosted service with its own billing (offered, never required) |

Keys live in native secure storage. Claude subscription credentials of end users must not be routed
through the app. Tool use is required of a provider; the agent degrades to "explain only" without it.

## Open questions

- Which interpreter isolates scripts (e.g. QuickJS as a native module vs. evaluating in Hermes);
  to be decided by a prototype.
- Store policy: interpreted JS is permitted on Google Play; AI-generated content rules apply to a
  public release.

## Default layer updates

An app update may ship a new default layer. On launch the shell compares it with the default seen
last time (`default-layer` in the key-value table) and applies `adoptDefaultLayer`: an untouched
layer switches to the new default (undo leads back), a changed one gets it as a preview.
