# TuneForge Mobile Architecture

TuneForge mobile keeps the local-only product rule: no account, no cloud backend, no telemetry, and no remote processing.

## Backend Shape

The mobile app includes its backend inside the Tauri app. It does not run the desktop Python/FastAPI backend on Android or iOS.

- Desktop: React -> Tauri -> FastAPI -> Python engines -> platform FFmpeg runtime -> SQLite/filesystem.
- Mobile: React -> Tauri commands -> embedded Rust backend -> platform services -> SQLite/filesystem. Android alone adds Kotlin, owned FFmpeg conversion, and Android media APIs.

The frontend talks through a `TuneForgeClient` boundary. Desktop uses the existing generated OpenAPI HTTP client. Mobile uses Tauri commands that return the same project, job, artifact, lyrics, chord, and analysis response shapes where possible.

## Mobile Playback

Android keeps its playback app bar, Library navigation and overflow menu. The menu includes
returning to Project, editing a transcript and importing a tab. Desktop keeps its tabs and
shortcuts. Both use a side panel above 1,100 CSS pixels and a Practice Controls drawer at or
below that width. Touch users can reach the controls without hovering. On compact Android
screens the practice area scrolls above the fixed two-row transport.

The same controls handle transpose and capo, count-in, loop alignment, tempo, mixes and
stems. The drawer traps focus. Back or Escape dismisses the topmost control. Closing the
drawer or rotating to a wide layout commits a pending tempo edit and restores focus. Follow
tracks timed lyrics in Lyrics and Both, and the chord timeline in Chords. Missing results
point to Project or desktop sync according to the available actions. See
`App.mobile.test.tsx` and `App.output-routing-ui.test.tsx`.

Synced Lead and Backing can replace Original Vocals when their parent and membership verify.
Android plays and exports these files through its existing audio paths, with one file per export.
iOS plays registered WAV artifacts. It stores synced non-WAV parts for other devices and shows
the split as unavailable when its required audio cannot play. Mega53 inference runs on desktop.

## Android Embedded Backend

Rust owns mobile project persistence, artifact records, job records, and app data paths. Kotlin/Android or Rust NDK bindings are the intended bridge for platform-only work:

- `content://` import resolution and permissions
- Android media decode/encode through `MediaExtractor`, `MediaCodec`, `MediaMuxer`, and Media3 Transformer
- GPU/NPU capability probes
- native ML runtime integration

### Import and settings

The system picker grants access to selected documents. Android reads a selected
`content://` settings document through the file plugin off the UI thread. Local JSON files
retain path and extension checks. The reader rejects other URI schemes and requests no
additional storage permission. See the Rust `file_dialog_scope` tests.

A valid settings backup replaces current preferences after validation and any lossy audio
warning. Canceling or selecting an invalid file leaves preferences unchanged. Android replaces
LV Chordia with Crema, two-source Demucs with six-source Demucs and desktop output or tuner
device IDs with System Default. It keeps supported choices, including Built-in engines and
engines that need a download. The same rule applies to stored preferences once device support
is known. Session audio routes stay separate. Settings restore starts no jobs. Version 6 saves
`autoProcessImports`. Earlier backups default it to on. See `App.settings-theme.test.tsx`.

**Automatically process new imports** starts on. Settings describes the jobs it queues.
While it is on, the Android Library warns that first use may require large model downloads.
The Library passes one `auto_process` choice for the selection.
Turning it off keeps storage, duplicate checks and playback preparation while skipping model
acquisition and all automatic jobs. It leaves the existing queue alone. The iOS simulator has
neither a track picker nor this processing setting.

## Mobile Processing Gates

Android recommends Beat This and Crema. The native report checks the installed runtime
without hashing the weight cache. An available engine with `unchecked` weights can run.
Its job verifies a local copy or acquires and verifies the pinned model. After an offline
first-use failure, reconnect and retry the action in Project. Verified models work offline.
The capability report includes these fields.

- `gpuBackend`: `vulkan`, `nnapi`, `qnn`, `coreml`, or `null`
- `isEmulator`
- `recommendedBeatBackend` and `recommendedChordBackend`
- `analysisAvailable`
- `beatThisAvailable`
- `beatThisModelStatus` reports `unchecked` before inspection, or `ready`, `download-required`, `corrupt` or `unavailable`
- `basicChordsAvailable`
- `cremaAvailable`
- `cremaModelStatus` reports `unchecked` before inspection, or `ready`, `download-required`, `corrupt` or `unavailable`
- `whisperAvailable`
- `whisperModelStatus` reports `unchecked` before inspection, or `ready`, `download-required`, `corrupt` or `unavailable`
- `stemSeparationAvailable`
- `generationTestingAvailable`
- `maxRecommendedModel`
- `cpuFallbackAllowed`

Android packages include the app-private CPU runtime for six-stem `htdemucs_6s` separation.
The Separate action uses the protected processing queue shared with analysis, chords, and lyrics.
First use obtains the pinned author's checkpoint, verifies its size and SHA-256, and promotes it
into app-private storage. An explicit `--model-bundle` enables first-use separation offline.
A verified cached checkpoint works offline on later runs. CPU inference uses Torch intra-op 4,
Torch inter-op 1, and pthread OpenBLAS 1. Source audio or a saved practice mix is rendered through
the owned FFmpeg runtime as stereo 44.1 kHz PCM16. Android supports six-source separation with
this model. See [Android CPU stem runtime](PACKAGING.md#android-cpu-stem-runtime) for packaging.

Every returned source must match the six-source mapping, sample rate, channels, input frame
count, and SHA-256. Six durable outputs are staged and published in one database transaction,
with standard stem types, source identity, runtime provenance, and readable mixer paths.
Cancellation, source replacement, newer saved stems, and conversion/publication failure preserve
the previous set. Runtime cancellation waits for native worker exit before queue cleanup.
This integration does not establish physical-device performance or listening quality.

**Generate Lyrics** shows Whisper setup status. One tap starts a cancellable job that
downloads or repairs the model when needed, verifies it and transcribes the song.
Refreshing or clearing a transcript still asks for confirmation. Marking a song
instrumental skips Whisper. Failure and cancellation preserve the current transcript.

Android lyrics use the exact full `large-v3-turbo` GGML weights. First use downloads them from the
pinned TuneForge Hugging Face revision, verifies their SHA-256, and atomically promotes them into app-private
storage. Interrupted or failed replacement keeps a previously verified model. Retry and repair start
with fresh staging; TuneForge does not claim byte resume. A verified installation works offline.

Advanced Beat Analysis runs locally through ExecuTorch 1.4 XNNPACK. The first use downloads the
pinned `small0` program into app-private storage unless the local/dev APK was prepared with
`--model-bundle`. TuneForge verifies the expected byte length and SHA-256 before loading, stages
downloads atomically, and reports download, verification, inference, saving, cancellation, and
failure through the existing Analyze job. A failed Advanced run keeps the prior analysis and ends
with `ADVANCED_BEAT_BACKEND_FAILED`; it never publishes empty timing or switches to Built-in.
Built-in remains an explicit choice and saves key/tuning with null tempo and timing.

General Android analysis uses the desktop harmonic feature, key, confidence, reference-pitch, and
tuning calculations for both Built-in and Advanced Beat Analysis. Chord generation stays a separate
job. Built-in Chords is always selectable. Advanced Chords runs Crema 0.2.0 through ONNX Runtime
1.29.0's FP32 CPU provider, reports asset preparation/download/verification, inference, and saving
through the existing job UI, and never switches to Built-in after an explicit Crema failure. Failed,
cancelled, or interrupted refreshes retain the previously readable and edited chord timeline.

Lyrics generation accepts the same nullable `language_override` payload as desktop. `null`, omission,
or blank text keeps Whisper language detection on auto. Mobile validates explicit overrides against
`none`, `en`, `pt`, `es`, `fr`, `de`, `it`, `ja`, `ko`, `zh`, and `hi`. `none` records an empty lyrics
transcript without model setup. Other values run Turbo with desktop decoding thresholds, DTW word
alignment, no carried context, and real word boundaries. Missing alignment fails without replacing
saved lyrics.

Android prefers a usable Vulkan backend and records the backend that actually ran. A recoverable
Vulkan initialization or inference failure releases that context and retries the full transcription
once on CPU. Cancellation never starts fallback. Model setup, inference, and saving report progress
through the existing lyrics job; cancellation and source-revision checks happen before transactional
replacement.

Android keeps downloaded model artifacts in `Context.getFilesDir()/cache/models/v1`.
Test and release packages use separate app-private directories. The signed package
contains the selected Whisper GGML URL, publisher revision, byte size, and SHA-256 in
`models/whisper.properties`. The installer uses the descriptor's single pinned URL for
`whisper/ggml-large-v3-turbo.bin` in the TuneForge Hugging Face repository.
A verified installed copy works offline.

Before Whisper runs, Android uses the owned FFmpeg bridge to decode, downmix, and resample the
selected source to signed 16-bit PCM at 16 kHz mono, matching the desktop Whisper input pipeline.
The hidden job-owned WAV is removed after success, failure, or cancellation; interrupted-job
reconciliation removes it after a process restart.

## FFmpeg Policy

Android arm64, API 26+, packages the audited LGPL FFmpeg/LAME runtime. Rust owns operation lifetime,
cancellation, staging, validation, and persistence; a narrow C shim owns opaque libav contexts.

- Import decodes the selected first audio stream and creates the requested durable WAV/PCM16,
  FLAC level 5, MP3 192 kbps, or AAC-LC M4A 192 kbps artifact in app storage.
- Analysis and realtime playback keep their existing WAV, Android media, Symphonia, and
  Signalsmith paths. The conversion engine does not replace them.
- Preview, retune, and transpose use bounded in-process conversion on background workers, validate
  before promotion, and compensate failed or interrupted filesystem/database work.
- Lyrics preparation uses the same bridge for its job-owned 16 kHz mono PCM input without changing
  the analysis or realtime playback decoders.
- Source hashes identify the selected input; artifact hashes always describe the converted bytes.
- Network, GPL, nonfree, version3, and unused FFmpeg features are disabled.

## Processing queue and background lifetime

Android stages and converts a selected source outside the storage lock. It rechecks source
ownership before saving and commits the project and pending jobs together. Only new songs
enter automatic processing. Live duplicates, opening a song, sync and restoring a placeholder
start no automatic work. The native FIFO runs analysis, chords, supported six-source stems
and lyrics in order. Foreground startup failure marks the affected jobs failed and leaves
the song playable for manual retry. Rust storage and processing queue tests cover admission.

Each job snapshots its options at admission. `started_at` begins only when the job dequeues. Model verification,
audio preparation, inference, CPU fallback, result persistence, and temporary-file cleanup all hold
the same execution slot. Duplicate active submissions for a project and job type return the existing
job. Saved results remain available while work waits. New source or saved-result revisions prevent
an older queued job from overwriting newer work.

Canceling a waiting job skips its native work. Canceling active work signals the native engine;
the next job waits for unwind and cleanup. Failure or a caught Rust panic advances the queue.
Process restart marks interrupted pending/running work failed and preserves saved results; retry is
explicit. The app does not restart processing automatically.

The mobile shell selects its embedded client through a cheap platform command before model checks.
Library and navigation remain usable while dependent actions show **Checking models…** or a retryable
model-check error. Activity remains the shared source of queue positions, stages, and cancellation.
Progress changes publish at most four times per second within a stage; stage and terminal changes
publish immediately.

A dedicated Android processing foreground service starts from a visible user submission and must
acknowledge foreground acquisition before compute starts. Its notification remains until the FIFO
drains. It holds a partial CPU wake lock during execution and never keeps the screen on. Android 15+
uses `mediaProcessing`; older supported versions use `dataSync` for local-file work. Playback and
sync keep their separate service. Screen-off, backgrounding, and dismissing the task can continue
while the process lives; force-stop, process death, device power policy, and service timeout can stop
work. Start failure or timeout fails waiting jobs retryably, cancels active work, and releases service
protection; execution ownership remains until cleanup completes. Notification permission denial does
not itself prohibit foreground acquisition.

### Physical-device processing benchmark

No Vulkan wait-policy change is included. The existing ggml final-fence waits remain in place until
comparable physical-device evidence justifies a candidate. Host tests and emulator timings cannot
establish that evidence.

Use a dedicated synthetic fixture directory and the separate benchmark package identity. Never
import personal audio or inspect production/Test app data. Build each immutable baseline/candidate
in its own checkout and output directory using the same toolchain and optimized profile:

```sh
pnpm package:android -- --profile --package-name com.tuneforge.desktop.bench
```

The user installs and operates the APK on their device. Confirm package identity and profileable
build metadata before collecting anything. Keep the full Whisper `large-v3-turbo` model, SHA-256
verification, FP16 disabled, language setting, token/word alignment, and CPU fallback policy identical.
Record APK/source hashes, an anonymous device alias, Android API/ABI, coarse thermal/charging
conditions, screen state, fixture SHA-256/duration, and installed-model cache state. Use the same
device for comparisons without collecting device or hardware identifiers. Use locally synthesized
speech with known text plus synthetic harmonic audio; retain no copyrighted or personal material.

Run baseline/candidate/baseline, three measured repetitions per condition, allowing the device to
return to the same thermal state between runs. Separate cold verification from warm verified-cache
runs. For each build: submit analysis, chords, and lyrics across at least two projects; confirm one
running job and ordered pending jobs. Measure submission-to-pending, pending-to-start, each stage,
active duration, cleanup-to-next-start, and queue drain. Repeat with queued cancellation, active
cancellation, a controlled failure, backgrounding, screen-off, task dismissal, notification denial,
service-start failure, service timeout, and process-death/restart recovery. Repeat lyrics with auto
language detection and explicit English/Portuguese, including a reload of saved results. Verify the
next job waits for cleanup, saved results survive, interrupted jobs require explicit retry, and the
processing notification/wake lock disappear at drain.
Record real stage timestamps rather than treating displayed percentages as timing measurements.

Use Android Studio's profiler with the profileable benchmark APK to compare process CPU time,
runnable/blocked time, scheduler wakeups, and native Vulkan fence stacks. Use app-scoped traces only
temporarily to derive sanitized aggregates; exclude raw traces and private identifiers from retained
or published handoff evidence. Report aggregate timings, observed backend, medians and ranges,
alignment/text correctness, fallback count, peak memory, and cancellation latency. Admit a future
wait-policy candidate only if repeated fence-spin evidence shows reduced CPU/wakeups without
throughput, timing/alignment, or cancellation regressions. Document thermal/provider variance;
otherwise retain the current waits. Device runs remain a user-operated handoff.

## Android Export

The project Export workspace uses Android's native create-document picker for exactly one
deliverable at a time. Existing local audio artifacts can be serialized as WAV, FLAC, MP3, or M4A;
saved Lyrics and Lyrics + chords remain UTF-8 TXT. A new selection replaces the previous one.
The suggested name explains the one-file limit. Unsupported destinations are hidden. See
`App.project-export.test.tsx` for selection, cancellation, focus and unverified writes.

The renderer sends only the selected artifact or document, a suggested file-name base, and document
chord context. It never supplies a destination or URI. The native picker owns the fresh provider
grant, final name, location, and collision behavior. TuneForge does not retain `content://` state in
the Export draft and does not delete provider-owned output.

Audio is converted from the selected saved artifact only. Export does not create a practice mix or
apply current playback tempo, tuning, pitch, gains, or mutes. TXT is rendered from a snapshot of the
current saved lyrics and chords in memory and is never staged under
project storage. Lyrics + chords uses the selected Source Track or Practice Mix as its chord context,
including corrected source key, mix transpose, and the current enharmonic display mode. Retune-only
mixes do not transpose chord labels.

After writing, TuneForge reopens the provider output when supported and requires a matching nonempty
size and SHA-256. Verified exports atomically complete the job and add a local `export_mix` receipt.
If provider readback is unsupported, the job completes as unverified and no receipt is created. Empty
or mismatched readback fails the job and creates no receipt. Cancellation and app restart also create
no receipt or automatic retry; a partial provider file may remain after an interrupted write.

Export creation persists its initial summary atomically with the job. Cancellation persists a
consistent cancelled summary before acknowledging it; whichever transaction commits first decides
whether cancellation or verified completion wins. Cancellation does not prove worker shutdown or
provider-file removal. Startup also normalizes older cancelled exports with unfinished summaries;
unknown item details remain unavailable instead of being reconstructed. The Export view gives the
job's cancelled or failed status precedence over conflicting summary data and says when details are
unavailable.

Desktop does not preserve the original import as a separate canonical file. WAV/PCM remains the
default; Settings can choose WAV/PCM, FLAC, MP3 at 192 kbps, or AAC-LC M4A at 192 kbps for each new
durable source, stem set, saved mix, or bulk stem refresh. The choice is captured before the action
starts. Later changes affect future artifacts only, existing and queued work remains unchanged, and
temporary processing audio remains WAV. Mixed-format libraries and projects remain readable. MP3
and M4A require an explicit irreversible-quality confirmation. A later explicit background job may
transcode existing durable files without rerunning analysis, stems, lyrics, chords, beats, or other
model pipelines.

Sync preserves the format received from the sender instead of applying a receiving preference.
Android accepts exact `wav`/`.wav`, `flac`/`.flac`, `mp3`/`.mp3`, and `m4a`/`.m4a` pairs for sources,
practice mixes, and stems. It verifies size and SHA-256, then performs a bounded container, codec,
and first-packet readability probe before database commit. Received bytes are not transcoded or
proxied, and project/artifact identity, format, path, hash, size, metadata, and manifest version are
preserved. All peers are assumed to run the latest TuneForge; there is no version negotiation,
compatibility transcode, or sync protocol redesign.

## Desktop vs Mobile Persistence Parity

Android output selection is session-only native process state. The selected master output survives
a WebView remount or background/foreground transition, but resets to System Default after process
restart. Android may route an AAudio request to a different physical output; TuneForge reports the
request as unverified. If a selected output is lost, playback attempts System Default once (which
may use the phone speaker) and retains the selected choice for the session. A failed recovery
pauses at the current position until Play. Settings imports, exports, and local preferences never
store an Android output device ID.

Practice Controls include project, stem and shared cue routes. Android keeps
explicit project route IDs only for the current process, alongside the global choice; Follow and
System Default survive locally. iOS remains System Default only and keeps unsupported saved choices
visible without claiming a physical route. These preferences are installation-local, not synced.

Mobile stores synced desktop outputs as library data, not as ad hoc downloads. Generation capability
is separate from data readability: unsupported mobile generation shows `Unavailable on this device`,
not a failed or pending job.

Healthy readable local data has no sync-status badge. Status labels describe actionable availability,
transfer, recovery, or conflict states rather than where the data originated.

| Data | Persisted source or contract | Mobile behavior | Truthful user-facing state |
| --- | --- | --- | --- |
| Projects | Project response and sync manifest project entry with `project_id`, `source_sha256`, display name, and timestamps. | Persist as mobile project rows with the same identity; import through mobile services, not by copying desktop SQLite rows. | Healthy editable local data has no badge. `Not on this device` when only metadata exists. `Missing` when required source or artifact bytes were expected but absent. |
| Source artifacts | `source_audio` artifact manifest with relative path, content SHA-256, size, format, and metadata; source SHA-256 remains project identity. | Store bytes in app-local project storage, verify hashes, and decode through WAV/PCM or Android media paths. | Healthy readable local data has no badge. `Not on this device` before bytes arrive. `Missing` if the local file is absent. `Unreadable` if hash or decode fails. |
| Generated artifacts | Artifact manifest rows for app-owned stems, practice mixes, previews, and cache artifacts, including type, format, metadata, and content SHA-256. | Preserve readable desktop-generated files as first-class artifacts. Regenerate only when a mobile capability exists. | Healthy readable local data has no badge. `Not on this device`, `Missing`, or `Unreadable` follows byte state. Unsupported generation is `Unavailable on this device`. |
| Export history | Verified local `export_mix` artifact rows record external deliverables, including provider reference, format, hash, size, and job linkage. Export mixes are excluded from sync manifests and sync metadata. | Keep export history local. Do not transfer or delete provider-owned exported files, require an external destination to remain present, or create a receipt for unverified output. | Missing external exports never create sync warnings, failures, or transfer counts. |
| Analysis | Canonical SQLite result and `analysis` entity revision with nullable key, tuning, tempo, complete timing, backend/version metadata, source provenance, and recorded timestamps. | Persist generated and imported results atomically with their revisions. Recompute only when `analysisAvailable` is true and source bytes are readable. | Healthy readable local data has no badge. `Missing` if no analysis result exists. Invalid payloads are `Unreadable`. |
| Timing | Timing arrays embedded in the analysis document. | Keep complete arrays with analysis so playback and practice do not depend on lazy fragments. | Healthy readable local data has no badge. `Missing` if analysis lacks timing. `Unreadable` if the timing schema is invalid. |
| Chords | Chord document or entity revision with source and current timelines, backend, source artifact, source kind, edit state, metadata, and timestamps. | Render and edit imported timelines. Basic mobile chords may generate only when available; advanced desktop output remains valid data. | Healthy readable local data has no badge. Empty timeline means no chords, not failure. Invalid schema is `Unreadable`. Unsupported generation is `Unavailable on this device`. |
| Lyrics | Lyrics document or entity revision with source and edited segments, backend, model/device metadata, language fields, edit state, and timestamps. | Render and edit imported transcripts. Generate only when local Whisper is available, or record empty lyrics for `language_override: "none"`. | Healthy readable local data has no badge. Empty lyrics can be valid. `Missing` means expected lyrics were absent. A supported runtime prepares missing weights on first use. |
| Stems | Generated stem artifact rows with type, format, stem model, source artifact metadata, content hash, and size. | Play synced stem files from app-local storage when readable. Android can generate six sources with its bundled runtime and verified weights. | Healthy readable local data has no badge. `Not on this device`, `Missing`, or `Unreadable` follows byte state. Create action is `Unavailable on this device` when the embedded runtime is unavailable. |
| Edits | Project updates plus lyrics, chord, section, and tab-apply edits persisted as project documents or entity revisions. | Persist mobile edits locally and sync as revisions. Desktop-synced edits stay editable documents, not flattened files. | Healthy editable local data has no badge. Local edits use normal unsynced or conflicted states, not generation failure states. |
| Sync revisions | `entity_revisions` with revision identity, entity type, source artifact, content hash, state, author device, payload, metadata, and timestamps. | Select the higher `(updated_at in UTC, author_device_id, revision_id)` for concurrent writes. Apply tombstones before accepting older revisions. | Healthy accepted revisions have no badge. `Missing` if referenced payload is absent. `Unreadable` if hash or schema validation fails. |
| Tombstones | `delete_tombstones` for deleted projects, artifacts, and entity revisions, with author, target, group/project context, and prior metadata. | Persist delete markers and suppress resurrected records from offline peers. | Deleted records stay deleted or hidden, not `Missing`. Invalid tombstones are `Unreadable`; accepted tombstones have no status badge. |

Analysis, chords and lyrics use the same canonical revision payloads on desktop and Android.
New results and edits do not write JSON sidecars. Existing `analysis_json` artifacts are excluded
from sync; old files remain available as a fallback only when no canonical analysis revision exists.
Upgrade materialization uses recorded result timestamps, preserves provenance, and does not
resurrect deleted results. Analysis exports one current independent snapshot per project while
retaining older revisions locally. Both peers need this revision-based result support and transport
`tuneforge-sync-transport-v6`. TCP and Iroh reject older transport versions during authentication,
before exchanging manifests or transferring library data. Upgrade both peers before syncing.

## iOS Simulator

The iOS target currently provides a simulator-only runtime. It bundles the normal React frontend,
reports iOS capabilities through Tauri IPC, and fails closed when the embedded API is not available.
It never falls back to the desktop HTTP backend at `127.0.0.1:8765`.

iOS stores synced projects and their artifacts in its Tauri app-private data directory. Activity
supports manual pairing and TCP sync with a trusted desktop peer; it does not start Iroh or nearby
device discovery. Library shows synced project metadata and opens a constrained playback workspace
for registered WAV source audio, practice mixes, and stems. Playback uses the shared native mixer at
1.0x speed with play, pause, stop, seek, loop, mute, solo, and reset controls. Non-WAV artifacts stay
stored unchanged and remain unavailable unless sync registered an existing WAV playback proxy.
Suspending the app pauses playback, tears down output, retains the confirmed position, and requires
an explicit Play after the app becomes active again. Import, processing, rich project readers,
evidence export, and QR pairing remain unavailable. Local-network permission copy comes from the
source `Info.ios.plist`; no Bonjour or
multicast entitlement is required for manual TCP endpoints.

For same-Mac simulator validation, start only the desktop listener, pair the simulator, then initiate
Sync Now from iOS. The simulator shares the host network, so simultaneous desktop and simulator
listeners need separate ports. Physical devices use separate network stacks, and Sync Now keeps its
normal bidirectional semantics.

The debug startup smoke verifies an in-memory SQLite query, synthetic WAV decode, Signalsmith
construction and processing, and CPAL/CoreAudio output initialization. The app uses the isolated
debug identifier `com.tuneforge.simulator`; no Apple signing team is required for a simulator build.
Desktop Python, model, and FFmpeg resources are excluded from the iOS bundle.

Install CocoaPods and the simulator Rust target once, then prepare or build from the repository root
with Xcode selected per command and pnpm 11.22.0 pinned for that invocation:

```sh
pod --version
rustup target add aarch64-apple-ios-sim --toolchain stable
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  npm exec --yes --package=pnpm@11.22.0 -- \
  pnpm --filter @tuneforge/desktop ios:prepare
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  npm exec --yes --package=pnpm@11.22.0 -- \
  pnpm --filter @tuneforge/desktop ios:build:debug
```

Preparation uses `tauri ios init --skip-targets-install`, preserves any existing ignored scaffold
under `apps/desktop/src-tauri/target/`, and regenerates the ignored AppIcon catalog from the existing
TuneForge source icon. The build script creates ignored command shims so Xcode child processes keep
the selected developer directory and stable Rust toolchain without changing global configuration.
The unsigned simulator app is written below
`apps/desktop/src-tauri/gen/apple/build/arm64-sim/TuneForge.app`.

## Android Setup

Linux x86_64 and macOS x86_64/arm64 use the same packaging flow. Packaging discovers the newest
complete compatible profile of installed JDK, SDK platform/build-tools, and stable NDK through PATH
and standard user/system SDK and JVM locations. The validated baseline remains available when the
newer profile is incomplete; profile selection follows installed capabilities on either host.
Java and Android root overrides are optional and authoritative;
invalid overrides or conflicting aliases fail. Versions beyond the validated baseline warn. The
commands do not install host toolchain components; real APK builds still need testing on each host.

Current requirements and versions live in the [packaging preflight](../scripts/package-android.mjs),
[shared selector](../scripts/android-toolchain.mjs), and
[scaffold configurator](../scripts/android-configure-toolchain.mjs). Preparation safely migrates
recognized scaffold toolchain blocks in either profile direction, preserving signing, app source,
and custom files. Unknown
required structures fail before toolchain files change. The compilation SDK can advance while
runtime `targetSdk` and `minSdk` remain unchanged.

Use the root commands to build Android APKs without opening Android Studio:

```sh
pnpm package:android:prepare
pnpm package:android:debug
pnpm package:android
pnpm package:android --release
```

Each build command validates the JDK, Android SDK, selected NDK, Rust target, and Tauri tools;
builds or reuses verified FFmpeg/LAME/libsoxr runtimes; initializes an absent target; generates
icons; and applies TuneForge's generated Android preparation under one packaging lock. Running
`pnpm package:android:prepare` separately remains useful for preparation-only checks but is optional;
it stops before Gradle, APK creation, and signing.
Preparation rejects package identity options and stores no identity choice. Explicit native-runtime
overrides are validated but never rebuilt.

Bare `pnpm package:android` (or explicit `--test`) produces an optimized local release-profile APK, debug-key signed.
`pnpm package:android:debug` produces the corresponding debug APK. These local outputs remain under
the generated Android project:

- Debug: `apps/desktop/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`
- Release: `apps/desktop/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk`

Packaging verifies the exact Gradle variant metadata and output path, a successful `apksigner`
check, the expected debuggable state, and a non-empty release mapping. The local release-profile APK
is not the direct-distribution artifact. Both local commands default to
`com.tuneforge.desktop.test`; pass `--package-name <id>` to either command for a temporary valid
non-production application ID. `--test-identity` remains a redundant compatibility alias. The
selected ID applies only to that build and generated Gradle configuration is restored on success or
failure. Local APKs reuse `~/.android/tuneforge-test.keystore`; packaging creates it only when absent
and rejects an invalid existing file without replacing it.

`pnpm package:android --release` (also `-- --release`, `package:android:release`, or
`--publishable`) is a manual signing step and builds the direct GitHub Release APK with TuneForge's stable signing
identity. The manual-only release protection applies to every spelling. Release rejects
Test identity, custom IDs, profiling, debug, or preparation selectors before mutations.
Each build prints one `BUILD time` on success or failure; preparation-only runs omit it.
It requires the five environment
variables documented in [Packaging](PACKAGING.md#android), verifies the PKCS12 file, private-key alias,
passwords, expected certificate fingerprint, signer count, and manifest version, then atomically
writes `apps/desktop/src-tauri/target/release/bundle/apk/TuneForge_<version>_android_aarch64_publishable.apk`.
Packaging never installs, launches, uploads, tags, or publishes the app.

Pass `--model-bundle` to the chosen preparation or build command to verify and
embed the pinned Android Beat This program plus the coherent Crema model/runtime-state pair. Default
Android builds omit these assets and download the same verified bytes on first use.

Normal Android Tauri requires native `android-aaudio` playback. Native capability, decode, startup,
or runtime failure stays terminal for native playback: TuneForge freezes the last authoritative
position, cancels pending count-in and cues, clears busy state, and shows the transport error. It
never starts Web Audio or retries itself. A later explicit Play creates one fresh native attempt.

Browser/non-Tauri Android uses Web Audio. A Tauri build compiled with
`VITE_TUNEFORGE_FORCE_WEB_AUDIO=1` also uses Web Audio only; it is a build-time development override,
not a mobile setting, and makes no native audio calls. Playback state and clocks change only after
the active native session or Web media confirms the transition.

Settings diagnostics identify the active policy as `Native required`, `Web Audio (forced)`, or
`Web Audio`. A valid `device_changed` report is advisory while the stream remains usable; it does
not stop playback or trigger retry. Diagnostics do not present a `Native preferred` or
`Web Audio (fallback)` path.

On Android forced-Web playback, Web Audio reads project artifacts through a private seekable server
bound to an ephemeral `127.0.0.1` port. Routes contain only opaque artifact IDs, revalidate the current
app-owned project file for every request, and support bounded streaming plus single byte ranges.
The URL includes an unguessable per-process capability segment. Origin-less Android media requests
are accepted, while requests that name a foreign browser origin are rejected. The server starts only
when Web Audio is selected and stops with the app. Desktop Web Audio keeps using its existing asset
or backend transport.

## Android Tuner Capture

Normal Android Tauri tuner capture requires native CPAL/AAudio. A native capability, permission,
startup, device, or stream failure produces a truthful recoverable tuner error and never falls
through to Web Audio or retries automatically. Only explicit Retry or input selection creates a
fresh capture attempt. `VITE_TUNEFORGE_FORCE_WEB_AUDIO=1` remains an explicit all-Web build override
shared with playback and the metronome.

The tuner requests `RECORD_AUDIO` at start and distinguishes prompt, prompting, granted, denied,
blocked, microphone-privacy blocked, and unavailable states. A blocked state points to Android
Settings > Apps > TuneForge > Permissions and offers Retry without opening Settings. Capture polls
permission/privacy state while active, stops on revocation or privacy blocking, and emits only safe
structured failure codes. Android suspension tears capture down; returning to the app never restarts
the microphone automatically.

Android input routing is `System Default` only, and microphone monitoring remains unavailable. Live
state is generation-scoped so late samples from a stopped or replaced stream cannot update pitch or
input level. Capture runs independently from the shared output runtime: tuner start/stop never stops
playback or the standalone metronome. Settings keeps native capability, selection policy, permission,
current path/state, last confirmed path, and latest safe historical failure as separate facts. Active
capture is never restored after reload.

Android power protection follows confirmed work automatically; no manual toggle exists. See
[POWER_PROTECTION.md](./POWER_PROTECTION.md) for the shared owner, backend, diagnostic, and
validation model. Android-specific behavior remains:

- Confirmed native tuner capture keeps the visible Activity screen on through `keepScreenOn`.
  Tuner-only protection starts no foreground service, notification, or partial wake lock and does
  not claim background microphone continuation.
- Confirmed native playback uses a `mediaPlayback` foreground service and also keeps the foreground
  Activity screen on.
- An active sync listener uses `connectedDevice`, and an active transfer also uses `dataSync`.
  Listener and transfer work hold a bounded, renewable partial wake lock; playback relies on
  Android's media path for CPU wakefulness.
- The ongoing notification states whether playback, sync, or both are active; tuner-only work never
  requests notification permission.

On Android 13 and newer, TuneForge requests notification permission only when a user action starts
protected playback or sync work. Denial does not cancel that work; diagnostics report the missing
notification visibility while Android's system active-app controls remain available.

Settings diagnostics distinguish acquiring, active, unsupported, failed, releasing, and
`release-failed` states. They report `android-activity-screen` with confirmed screen coverage and no
background coverage only for tuner-only protection. Playback or sync service ownership uses
`android-foreground-service`; combined tuner/service transitions preserve both owners. Tuner,
Activity -> Sync, and playback status show concise reliability warnings for unsupported or failed
protection without changing capture or work state. Android 15 `dataSync` timeout is reported as a
failure and clears the transfer reason while preserving other owners; it is never shown as a
completed transfer.

`pnpm package:android:prepare` updates the generated Android target before a build. It keeps these
manifest permissions present:

- `android.permission.INTERNET` for same-LAN TCP/QUIC/UDP sync sockets.
- `android.permission.RECORD_AUDIO` and `android.permission.MODIFY_AUDIO_SETTINGS` for mobile audio
  flows.
- `android.permission.CAMERA` for the Android-only QR pairing scanner.
- foreground-service permissions for `mediaPlayback`, `connectedDevice`, and `dataSync`, plus
  `android.permission.WAKE_LOCK`, for truthful playback and sync lifetime ownership.
- `android.permission.POST_NOTIFICATIONS` so supported Android versions can expose active work.
- `android.permission.CHANGE_NETWORK_STATE` for connected-device foreground sync work.

These are package-level permissions only. They do not change the local-only product rule, and they
must not be used to add cloud, telemetry, account, or remote-processing behavior. Do not add
Android nearby-device, Bluetooth, location, or Wi-Fi multicast permissions until a concrete local
discovery implementation requires them.
The barcode scanner capability is scoped to `android` in the mobile capability file. Keep scanner
permissions out of other platform capabilities unless a separate scanner flow is designed.

## Mobile Sync Validation

Real mobile sync validation must use an initialized Android target, a debug or release APK built
through the package scripts above, and a physical Android device when collecting CPU and battery
evidence. Use the privacy-safe evidence model and validation checklist in
[MULTI_DEVICE_LIBRARY_SYNC_SPIKE.md](./MULTI_DEVICE_LIBRARY_SYNC_SPIKE.md#sync-validation-evidence-model).
Record the selected transport path in the notes for each run:

- `tuneforge-sync+tcp`
- `tuneforge-sync+iroh`
- fallback path and fallback reason, if any

The default Android/desktop listener uses TCP port `47619` and a stable adjacent Iroh UDP
port `47620`; custom listener ports use `tcp_port + 1` for Iroh.

Also record whether Android reports sync transport support. If `sync_transport_status.supported` is
`false`, the APK is still using the Android stub and cannot satisfy real transport validation; only
pairing/storage/playback checks can proceed.

For accepted mobile sync evidence today, sync at least one desktop project to Android, play the
synced WAV source and synced WAV stem artifacts from app-local storage, and compare battery, CPU,
storage, and transfer costs against AAC/M4A or another compressed baseline. After WAV/FLAC storage
support lands, add desktop-to-Android and Android-to-desktop mixed-format cases that prove matching
format, suffix, size, and content hash are preserved. Mobile sync remains library sync only; remote
processing stays out of scope.

For Android-to-desktop validation, import or change durable library data on Android, sync it to a
desktop peer, and record redacted project import cadence, TTFA, transfer counts, selected transport,
fallback reason/code, backend/mobile staging throughput, reconciliation apply time, and scratch or
staging peaks. Do not record audio content, file contents, filenames, absolute paths, display names,
raw device/project/artifact IDs, endpoint hints, or pairing payloads.

For listener lifecycle validation, start, stop, restart, pause, and resume the Android listener where
the build supports it. The UI records native-only lifecycle events through
`sync_transport_record_lifecycle_event`: desktop background events from `visibilitychange` hidden,
window blur, and `pagehide` stay passive; Android hidden/pagehide records `android_background`, and
Android window blur records `android_screen_lock`. Both Android events stay passive so the listener
and active transfers continue while the app is backgrounded or the screen is locked.
Foreground events from window focus, `visibilitychange` visible, and `pageshow` refresh listener
state; Android foreground uses `android_foreground`. Browser `online` and `offline` events record
network recovery/interruption. Offline interruptions may expose native retry guidance and a trusted
peer ID; when they do, the UI shows Retry Sync and reuses the normal preflight plus Sync Now path,
including nearby endpoint hints.

Also inspect Android service and power state with `adb` using the evidence model in
[POWER_PROTECTION.md](./POWER_PROTECTION.md#validation): confirmed playback must show the
`mediaPlayback` foreground-service type; listener and transfer must add `connectedDevice` and
`dataSync` as applicable. Confirmed tuner-only capture must keep the visible screen awake without a
`PowerInhibitionService` foreground-service entry, notification, or partial wake lock. Verify tuner
stop, interruption, and Android suspension restore normal screen timeout; then overlap tuner with
playback and sync owners to confirm each release preserves remaining work. Notification copy must
match active service work. Verify every terminal path clears its reason, and exercise a shortened
Android 15 data-sync timeout in a synthetic debug run. A live transfer still requires an isolated
desktop peer; automated lifecycle tests do not prove that end-to-end path.

Desktop sleep/wake has no native command bridge. The UI uses an elapsed-time check while visible: a
long timer gap records `sleep` followed by `wake`, while ordinary desktop hidden/blur/pagehide remains
passive. Current Android builds still do not expose a separate OS screen-lock callback to React, so
screen lock is inferred from Android focus/visibility changes.
Record whether desktop peers recover, whether fallback was used, and whether synced projects remain
deduped after reconnect. If Android still reports the transport stub, record that blocker and limit
the run to pairing, storage, and playback checks.

For QR pairing validation, grant the camera permission, scan a pairing QR code with the Android
build, and record whether the scan produced the expected pairing payload before trusting the peer.
If the camera permission is denied or the scanner is unavailable, record that blocker and do not
count QR pairing as validated.

## Android Studio

For Android Studio repo-root import, run `pnpm android:studio:shim` after Android init. The script
writes ignored root Gradle files that point Studio at `apps/desktop/src-tauri/gen/android`, set the
experiment to arm64-only, and keep machine-local SDK paths out of git. Use `pnpm dev:android:studio`
when you want Studio-driven dev runs. Both flows follow the generated SDK platform and recorded NDK
path/revision; conflicting overrides require `pnpm package:android:prepare` with matching settings.
SDK selection requires stable platform metadata, `build.prop`, and `android.jar`; dotted APIs use
the pinned AGP's recognized `package.xml` platform identity.
Package revisions with a positive preview number are excluded. A generated `sdk.dir` is authoritative;
align or remove conflicting entries before selecting another SDK, including for Studio runs.
A plain Studio Run can hit Tauri's `android-studio-script`
websocket guard if the Tauri CLI dev command is not running. For smoke testing an APK, build with
`pnpm package:android:debug` and install the generated APK onto an emulator or device.

## Fallback Rule

Stay with Tauri mobile while these primitives remain clean:

- file import
- audio playback
- app-local storage
- native ML bridge
- large artifacts
- permissions
- resumable local jobs

Switch the mobile shell to React Native only if Tauri fights those primitives. The embedded project/job/artifact backend model should remain the same either way.
