# Changelog

This is a curated history of noteworthy product changes. GitHub Releases own
download, installation, verification, signature, and publication instructions.

## [Unreleased]

### Changed

- Automatically process new tracks on desktop and Android, with a switch in Settings. Android
  prepares models on first use and starts lyrics transcription with one tap.
- Use the same practice controls in a wide side panel or a narrow drawer. Export shows only
  supported destinations and keeps the selected mix for chord context.
- Generate guitar voicings faster when opening the Chord Dictionary, with the same rankings and saved choices.
- Keep downloaded models in each TuneForge profile. Verified models work offline after
  installation. Updating may require a fresh download while the older cache remains on disk.


## [1.9.0] - 2026-11-17

### Added

- Separate six stems on supported arm64 Android packages using the CPU. Download and verify the
  model on first use, then reuse it offline. Cancellation preserves prior stems, and eligible
  synced stems can supply desktop chord and lyric analysis.

- Refine six-stem Vocals into Lead and Backing on desktop. Switch between Original and Split in
  Studio and Playback, export the saved parts, or sync them to Android for playback and export.

- Detect and store named song section candidates automatically after six-stem desktop imports.
  Run detection on demand in Studio Processing or across eligible projects from Activity. Keep
  separate model and refined maps. Refinement uses beats, chords, and lyrics and preserves model
  start/end labels. Detection selects CUDA or MPS when available, supports an explicit CPU
  override, and retries an accelerator failure once on CPU. Failed or cancelled detection
  preserves existing candidates.

### Changed

- Default local packages to the isolated Test profile; require `--release` for production,
  support Linux repository-only packaging, and report build duration.

- Share chord spelling and instrument voicing rules across desktop and Android. Rank guitar
  shapes with Gingo, show nearby keyboard inversions, and distinguish standard, complete, and
  partial Stradella combinations. Preserve raw analysis labels and saved choices. Use a shared
  renderer for chord and lyrics TXT exports.

- Queue Android analysis, chords, and lyrics through full cleanup, preserve newer saved results,
  and continue processing in the background with a separate CPU-only foreground service.
- Open the mobile library before model checks finish; show model readiness and retry errors while
  keeping navigation usable.

### Fixed

- Keep the vocal and drum refinement buttons from overlapping in Studio Processing, and show
  Refresh Sections once a detection result is saved.
- Refine Vocals now lowers both parts together when needed to prevent clipping in the saved split.
- Fix CUDA setup for Refine Vocals and retry on CPU if accelerator setup fails.
- Free failed Whisper model allocations before retrying with a smaller model on CUDA.

- Restore familiar guitar seventh grips such as open C7, default piano and accordion treble to
  nearby root positions, and retain valid saved voicings beyond generated shortlists.

- Keep bundled desktop startup behind music-core initialization.

- Discover processing and export jobs while submission is still pending, share job refreshes across
  views, and preserve partial results with targeted updates.
- Persist Android export cancellation summaries atomically and recover older incomplete summaries,
  so cancelled exports retain truthful status and unavailable details remain explicit.

### Performance

- Reduce desktop startup result hydration queries, skip superseded payload reads, and avoid rewriting
  unchanged saved results while preserving revision validation, deletion handling, and legacy upgrades.

- Reuse unchanged musical labels during playback so navigation remains responsive.

- Reduce repeated desktop sync reads and staging cleanup queries for already synchronized libraries,
  while preserving conflict, deletion, and live file checks.

## [1.8.0] - 2026-10-21

### Added

- Remember browser output names and expose the Settings default. First selector opening and
  manual discovery refresh shared choices with permission guidance and immediate microphone
  cleanup when needed, while preserving saved routes.

- Added separately installable TuneForge Test packages for macOS, Android, and Linux Flatpak,
  with distinct identity, icon, data, and model caches from production packages.
- Development now defaults to separate test file storage, with TEST visuals in both modes;
  `pnpm dev --production-data` opens the existing production library and file settings.

### Performance

- Reuse computed result-revision digests during repeated Android sync reads with a bounded
  in-memory memo, while preserving payload verification and legacy hash compatibility.
- Limit desktop reconciliation revision payload reads to requested projects and referenced IDs,
  while retaining global identity checks and full payload verification.
- Reduce Android manifest import memory by reconciling revision winners from scalar fields,
  while preserving timestamp ordering and complete import integrity checks.

### Fixed

- Fix Android sync rejecting some generated lyrics and analysis numbers; preserve existing revision
  history and no-op replay while keeping payload hash verification strict.

- Validate sync content hashes and artifact identifiers before filesystem use, bound unauthenticated
  peer sessions and discovery, and verify mobile revision payloads before storage. Offline bundles
  now require a trusted device's signed version 2 metadata; unsigned bundles must be exported again.
- Keep Android provider filenames out of import staging paths, and reject malformed WAV chunks or
  excessive audio expansion before allocation while preserving normal playback samples.

- Prepare Web playback before audible count-ins at original and adjusted tempos. Cancelled or
  failed preparation cannot start the song later; explicit Play retries with a fresh count-in.

- Restore selected browser microphones in Tools and Settings, including forced-Web builds.
  Source changes release previous capture; unavailable or disconnected inputs fail without fallback.

- Sync analysis, chords and lyrics as canonical result revisions on desktop and Android.
  Reanalysis no longer conflicts over a legacy JSON artifact or prevents new stems from importing.
  Existing result files remain local; upgrades preserve recorded result times and provenance.
  Sync requires both peers to upgrade; older transport versions are rejected before data exchange.
- HTTP and mobile sync imports now use verified content staged under app-owned hash paths;
  caller-selected staging paths are rejected.

## [1.7.0] - 2026-10-02

### Added

- Added project, stem, and shared cue output routing in Playback and Studio, with inherited routes,
  explicit device choices, visible fallback state, and a separate reset for output assignments.
  Practice Controls now exposes routing on narrow desktops and mobile.
- Added optional, separate DrumSep refinement for existing six-stem Drums on native desktop,
  with Original/Split controls and durable child artifacts. An explicit Refine or Rebuild action
  authorizes native desktop to download and verify the author-hosted checkpoint when needed, then
  converts it once for safe local inference and offline reuse.
- Select one native master audio output on macOS, Linux, and Android. Desktop choices persist;
  Android choices last only for the app process. Output loss attempts one System Default recovery
  while retaining the selected device and playback position.
- Use native PipeWire for Linux playback and tuner capture, with exact microphone identity and
  `wpctl` microphone volume control. Saved older Linux microphone choices require reselection.
- Added persistent app, project, stem, count-in, and metronome volume controls with independent
  app, project, count-in, and metronome mute, accessible level reset actions, and smooth native and
  browser updates.

### Fixed

- Fixed macOS packaged stem separation failing when Demucs decodes audio through owned FFmpeg.
- Show MPS and CUDA in saved lyrics metadata when the engine reports those devices.

## [1.6.0] - 2026-09-21

### Added

- Added local GitHub Linguist language-history tooling that renders reproducible CSV, PNG, GIF, and
  MP4 artifacts while keeping generated media outside the repository.
- Added simulator-only iOS project persistence and manual TCP sync with trusted desktop peers,
  including synced project metadata in Library.
- Added simulator-only iOS playback for synced registered WAV sources, practice mixes, and stems,
  with native play, pause, stop, seek, loop, mute, and solo controls at 1.0x speed.
- Added owned, offline LGPL FFmpeg conversion for macOS arm64 and Android arm64, API 26+, with
  durable WAV, FLAC, MP3, and M4A import, preview, retune, transpose, and Android export support.
- Added local Android Advanced Beat Analysis with verified first-use model download, optional local
  model bundling, cancellable job progress, and guarded beat, bar, and tempo persistence.
- Added desktop-compatible Android key, confidence, and tuning analysis plus local Crema 0.2.0
  Advanced Chords with verified first-use assets, cancellable jobs, and optional offline bundling.
- Added full Whisper Turbo lyrics on Android with verified first-use weights, DTW-aligned words,
  owned FFmpeg input preparation, durable language provenance, automatic Vulkan selection, and CPU
  retry.

### Changed

- Android Settings and Export now expose the same four durable audio formats while keeping export
  limited to existing saved artifacts and leaving playback tempo/tuning out of export.

### Fixed

- Restored project count-ins on every fresh replay after playback reaches the natural end.

## [1.5.0] - 2026-09-08

### Added

- Moved project count-ins and playback-following metronome cues onto the native audio timeline,
  with timing-grid-aware spacing and the same short triangle click on native and Web Audio paths.
- Moved the standalone metronome onto the shared native output runtime while keeping tuner capture
  independently concurrent.

### Changed

- Made native audio required in normal Tauri sessions: startup and runtime failures now stop with
  an actionable diagnostic and require explicit recovery, while browser and explicitly forced Web
  Audio modes remain supported.

### Fixed

- Reduced Android sync reconciliation memory use for libraries with many pending projects.
- Prevented Sync Evidence exports from hanging on macOS and Linux when a native save path is used.
- Preserved project playback position across native output changes, rejected stale transport
  completions, cancelled pending native and Web starts, kept native loop restarts reliable, and
  kept playback-following native and Web metronome timing aligned through tempo changes.
- Avoided opening Web Audio during native stem selection and kept Linux native playback alive while
  CPAL recovers a transient output xrun.

## [1.4.0] - 2026-09-01

### Changed

- Upgraded the desktop backend to Python 3.14 and refreshed its dependency graph.
- Made the ONNX implementation the sole Advanced Chords runtime while preserving its engine ID,
  default selection, package aliases, and pinned model; removed Crema, TensorFlow, and Keras.
- Kept the Flatpak application CPU-only and split NVIDIA and legacy NVIDIA Torch stacks into
  matching, marker-validated Core/Runtime extensions with independent size and hash evidence;
  Flatpak builds can select CPU alone or either accelerator pair.
- Replaced legacy Demucs pickle checkpoints with pinned Hugging Face YAML+safetensors for first-use
  downloads, offline caches, local model repositories, and explicit model bundles.

## [1.3.0] - 2026-08-28

### Added

- Added an opt-in Crema ONNX implementation for Advanced Chords while retaining Crema/TensorFlow
  as the default setup and package profile.
- Added optional bundled LV Chordia submission chord detection for desktop; Advanced Chords remains
  the default while further default evaluation is deferred.

### Changed

- Made Advanced Beat Analysis the default beat-analysis request. Built-in Beat Analysis remains an
  explicit mobile, dependency-excluded-package, and opt-out choice; advanced beat runtime failures
  fail the job without silently switching engines.

### Fixed

- Restored Linux developer setup on unsupported default CUDA architectures and repaired legacy
  NVIDIA Flatpak packaging while retaining LV Chordia support.

## [1.2.0] - 2026-08-24

### Added

- Added durable WAV, FLAC, MP3, and M4A storage, including byte-preserving Android receive and
  playback support ([#465](https://github.com/grazzolini/tuneforge/pull/465),
  [#467](https://github.com/grazzolini/tuneforge/pull/467)).
- Added opt-in, memory-only, bounded, sanitized diagnostics for native playback
  ([#464](https://github.com/grazzolini/tuneforge/pull/464)).
- Added Activity re-processing for durable audio with timestamp-based last-write-wins sync
  replacement ([#471](https://github.com/grazzolini/tuneforge/pull/471)).

### Fixed

- Applied repeat desktop-to-Android sync changes to existing project metadata and artifacts
  ([#469](https://github.com/grazzolini/tuneforge/pull/469)).
- Preserved project playback across native output-route changes and interruptions
  ([#466](https://github.com/grazzolini/tuneforge/pull/466)).

## [1.1.0] - 2026-08-18

### Added

- A dedicated project Export workspace for selecting one source track or practice mix and packaging
  its track and stems as a file, folder, or ZIP
  ([#428](https://github.com/grazzolini/tuneforge/pull/428),
  [#429](https://github.com/grazzolini/tuneforge/pull/429)).
- Saved per-project Export choices that safely reconcile with available audio and device capabilities
  ([#433](https://github.com/grazzolini/tuneforge/pull/433)).
- Desktop TXT export for saved lyrics and lyrics with chords, alone or packaged with selected audio
  ([#440](https://github.com/grazzolini/tuneforge/pull/440)).
- Android system-picker export for one existing WAV, Lyrics TXT, or mix-aware Lyrics + chords TXT,
  with verified local receipt history when provider readback is available
  ([#451](https://github.com/grazzolini/tuneforge/pull/451)).

### Changed

- Polished Export destination controls and defaulted new stemmed selections to track plus all stems
  ([#437](https://github.com/grazzolini/tuneforge/pull/437)).
- Matched Lyrics + chords TXT to the selected source or practice mix, including corrected key,
  transpose, enharmonic spelling, slash chords, and compact chronological instrumental rows
  ([#440](https://github.com/grazzolini/tuneforge/pull/440)).

## [1.0.1] - 2026-08-13

### Added

- Mobile storage parity, a practice workspace, synced lyrics and chords, and native tuner capture
  ([#339](https://github.com/grazzolini/tuneforge/pull/339),
  [#354](https://github.com/grazzolini/tuneforge/pull/354),
  [#364](https://github.com/grazzolini/tuneforge/pull/364),
  [#367](https://github.com/grazzolini/tuneforge/pull/367),
  [#369](https://github.com/grazzolini/tuneforge/pull/369)).
- Cross-platform wake inhibition for playback and sync
  ([#361](https://github.com/grazzolini/tuneforge/pull/361)).
- Dedicated Android release signing for publishable APKs
  ([#422](https://github.com/grazzolini/tuneforge/pull/422)).
- Added this curated product changelog ([#424](https://github.com/grazzolini/tuneforge/pull/424)).

### Changed

- Improved synced mobile lyrics, native and Web Audio playback, and responsive controls
  ([#352](https://github.com/grazzolini/tuneforge/pull/352),
  [#359](https://github.com/grazzolini/tuneforge/pull/359),
  [#368](https://github.com/grazzolini/tuneforge/pull/368),
  [#370](https://github.com/grazzolini/tuneforge/pull/370)).
- Strengthened sync and project-storage handling across mobile and desktop
  ([#328](https://github.com/grazzolini/tuneforge/pull/328),
  [#341](https://github.com/grazzolini/tuneforge/pull/341),
  [#343](https://github.com/grazzolini/tuneforge/pull/343),
  [#344](https://github.com/grazzolini/tuneforge/pull/344),
  [#348](https://github.com/grazzolini/tuneforge/pull/348),
  [#349](https://github.com/grazzolini/tuneforge/pull/349),
  [#350](https://github.com/grazzolini/tuneforge/pull/350),
  [#351](https://github.com/grazzolini/tuneforge/pull/351),
  [#365](https://github.com/grazzolini/tuneforge/pull/365)).
- Consolidated pre-v1 migration history into a v1 database baseline
  ([#372](https://github.com/grazzolini/tuneforge/pull/372)).
- Updated Android packaging prerequisites and made package commands self-contained
  ([#378](https://github.com/grazzolini/tuneforge/pull/378),
  [#382](https://github.com/grazzolini/tuneforge/pull/382)).

### Fixed

- Corrected playback layout and sync provenance/status display
  ([#330](https://github.com/grazzolini/tuneforge/pull/330),
  [#363](https://github.com/grazzolini/tuneforge/pull/363)).
- Preserved stem playback controls and improved project renaming
  ([#375](https://github.com/grazzolini/tuneforge/pull/375)).
- Improved sync-transfer wake handling and stale-screen protection
  ([#408](https://github.com/grazzolini/tuneforge/pull/408),
  [#413](https://github.com/grazzolini/tuneforge/pull/413)).
- Fixed Android sync-evidence copy and export
  ([#414](https://github.com/grazzolini/tuneforge/pull/414)).
- Allowed Flatpak logind inhibition during playback
  ([#416](https://github.com/grazzolini/tuneforge/pull/416)).
- Corrected generated Android app icons and JNI/release-build compatibility
  ([#327](https://github.com/grazzolini/tuneforge/pull/327),
  [#381](https://github.com/grazzolini/tuneforge/pull/381),
  [#412](https://github.com/grazzolini/tuneforge/pull/412)).

## [1.0.0] - 2026-07-03

### Added

- Imported local audio and video into projects stored in an on-device library.
- Analyzed key, tempo, chords, and lyrics; edited lyrics and followed the transcript during playback.
- Separated tracks into Demucs-generated stems for mix and practice control.
- Practiced with persistent desktop playback, tempo changes, loops, count-in, and OS media
  controls.
- Previewed pitch-shifted and retuned mixes, then exported custom practice versions.
- Included a chromatic tuner plus guitar, piano, and accordion chord dictionaries with live chord
  follow.
- Made import and processing work visible through Activity queues, runtime status, and progress.
- Kept the desktop experience local-only and single-user: no account, upload, or cloud service.

### Changed

- Development used `0.1.0` metadata; `v1.0.0` was the first tagged release.

[Unreleased]: https://github.com/grazzolini/tuneforge/compare/v1.9.0...main
[1.9.0]: https://github.com/grazzolini/tuneforge/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/grazzolini/tuneforge/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/grazzolini/tuneforge/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/grazzolini/tuneforge/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/grazzolini/tuneforge/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/grazzolini/tuneforge/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/grazzolini/tuneforge/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/grazzolini/tuneforge/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/grazzolini/tuneforge/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/grazzolini/tuneforge/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/grazzolini/tuneforge/releases/tag/v1.0.0
