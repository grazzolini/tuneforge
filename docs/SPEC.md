# TuneForge Product Specification

## Overview

TuneForge is a local-first music practice toolkit for musicians learning, rehearsing, and playing along with songs. It imports a local media file, creates a project, runs local analysis and generation jobs, and keeps the resulting audio, chords, lyrics, and metadata on the user's machine.

The product direction is desktop-first with an active Android/mobile path. Desktop remains the primary fully supported workflow for heavy audio processing. Mobile is being developed as a local companion workflow with device-capability gates and a desktop-backed processing option for work that is too heavy for phones.

TuneForge is not a SaaS product, web service, or multi-user system. It has no account model, cloud backend, telemetry, or remote processing requirement.

## 1.0 Release Scope and Limits

- Desktop is the complete supported workflow for import, local analysis/generation, playback practice, and export.
- Android/mobile remains an in-progress local companion path, not a replacement for desktop processing.
- macOS and Linux packages are local unsigned build artifacts until release signing/notarization work exists.
- Development uses host-installed `ffmpeg` and `ffprobe`; packaged macOS arm64 and Android arm64
  ship an audited LGPL conversion runtime, while Flatpak owns no Linux codec payload.
- Advanced Chords, Advanced Beat Analysis, GPU acceleration, loopback/browser playback, BlackHole capture, and virtual-output capture require manual or special validation unless a CI workflow explicitly covers them.

## Product Goals

- Import common audio and video containers into a local project workspace.
- Analyze key, tuning reference, tempo, chords, and duration locally.
- Generate and edit timestamped lyrics locally.
- Separate vocals and instrumental stems when the local desktop environment can support it.
- Provide musician-focused playback and practice tools: follow-along lyrics, chord timelines, pitch changes, retuning, stem mix practice, previews, and exports.
- Preserve user edits to generated lyrics and chord timelines unless the user explicitly chooses to replace them.
- Keep project data portable enough for future backup, sync, and mobile handoff improvements.

## Non-Goals

- Cloud processing, remote storage, user accounts, telemetry, or hosted collaboration.
- Network-exposed backend deployment, public API hosting, reverse-proxy usage, or multi-user authorization.
- Full DAW, production, mastering, or generic audio-editor workflows.
- General-purpose FFmpeg distributions. Owned packages use the pinned, audited LGPL feature set.
- Guaranteeing generated chords, lyrics, tempo, or stems as ground truth. Outputs are editable practice aids.

## Users and Workflows

TuneForge is for musicians who want to prepare and rehearse songs locally:

- Import a song from local storage.
- Inspect analysis: key, tuning reference, tempo, chords, lyrics, and artifacts.
- Practice with source audio, stems, saved mixes, lyrics, and chords.
- Generate previews for pitch or tuning changes.
- Export practice-ready audio artifacts.
- Correct generated lyrics or chords as needed.

## Platforms

### Desktop

Desktop is the primary supported runtime. The current implementation uses:

- Tauri 2 shell.
- React, Vite, and TypeScript frontend.
- Local FastAPI backend bound to `127.0.0.1`.
- Python audio engines for analysis, Demucs stem separation, Whisper lyrics, and FFmpeg-backed transforms.
- SQLite and local filesystem project storage.
- Opt-in Linux legacy NVIDIA setup for older `x86_64` CUDA-capable GPUs that are not supported by the default PyTorch build.

### Mobile

Mobile is an active Android-first direction. The mobile path keeps the same local-first product rules, but does not run the desktop Python/FastAPI backend on Android. Instead, it uses a Tauri mobile command boundary and an embedded Rust/Kotlin backend shape where possible.

Mobile capabilities are expected to vary by device:

- Local processing for lightweight analysis, chords, and lyrics where supported.
- Desktop-backed processing for heavy ML work such as stem separation.
- Experimental mobile stems only after the capability and native media paths are reliable.

See [MOBILE.md](./MOBILE.md) for current mobile architecture notes.

## Core Capabilities

### Import and Project Model

- Accept local media paths on desktop.
- Accept Android file/content URIs on mobile where the mobile shell supports them.
- Save app-managed audio and prepare playback independently of model checks.
- Enable **Automatically process new imports** by default. Apply the choice to future selections.
  A new Android song queues analysis, chords, six-source stems and lyrics. Desktop queues analysis,
  supported stems, chords and lyrics, then sections on qualified six-source builds.
- Describe the queued jobs in Settings. When automatic processing is on, warn in the Android
  Library that first use may require large model downloads. Reuse verified models offline.
- Keep manual actions available when automatic processing is off. Opening, syncing or importing
  a duplicate starts no new processing. Keep playable audio and previous results after a failure.
- Store project records, source metadata, generated artifacts, and job history locally.
- Support project rename and source-key override updates.

### Analysis

Analysis is local and project-scoped:

- Estimate musical key and confidence.
- Estimate tuning reference and tuning offset.
- Store duration, sample rate, and channel count when available.
- Tempo detection exists as an API option and should evolve into a durable beat/tempo-map artifact.

### Chords and Harmony

- Generate chord timelines from source audio with Advanced Chords on desktop/dev/package builds by default.
- Keep built-in chord generation available when the desktop-only ONNX Advanced Chords stack is unavailable, unsupported, explicitly excluded, or disabled by the mobile runtime platform.
- Store generated chord segments with timing, labels, confidence, pitch-class metadata, source kind, and user-edit state.
- Preserve user-edited chord timelines unless overwrite is explicitly requested.
- Provide a chord dictionary for six-string guitar, 88-key piano, and 41-key accordion with
  120-bass Stradella accompaniment, including lookup and live follow of the displayed project chord.
- Place piano and accordion treble suggestions near the displayed song-key tonic, or the chord
  root when no song key is available. Use close inversions within the instrument's range; the
  song key independently informs note spelling. Default to the nearest root position; an explicit
  piano slash bass takes precedence. Keep accordion treble and left-hand bass independent.
- Allow the natural fifth to be omitted from guitar dominant, major, and minor sevenths, while
  retaining root, third, seventh, and any explicit slash bass. Other qualities keep full coverage.
- Restore valid saved project choices before global choices, then use the generated default.
  Keep valid saved choices available beyond the normal shortlist; unavailable IDs remain stored
  and fall back without changing the generated default.
- Distinguish accordion left-hand realizations as Standard conventional button combinations,
  Complete alternatives, or partial options marked Approx. Conventional seventh and diminished
  seventh omissions remain Standard. A bass-only option stays partial when treble completes the
  harmony.
- Keep accordion treble inversions and left-hand combinations independently selectable, and
  honor the requested bass in slash chords.
- Future harmony work includes bar-based chord display, better beat/downbeat alignment, and tab-assisted correction.

Capo-relative display is a harmonic presentation feature. It should not alter audio pitch, tuning, or playback speed.

### Lyrics

- Generate lyrics locally with Whisper on desktop and Android.
- Store source and edited transcript segments.
- Preserve user edits during transcript refresh unless replacement is explicitly requested.
- Follow timed lyrics in Lyrics and Both, and the chord timeline in Chords. Show practice controls
  in a side panel above 1,100 CSS pixels and in a drawer on narrower screens.
- Show Whisper setup status beside **Generate Lyrics** on Android. One tap starts a cancellable
  job that downloads or repairs the model when needed, verifies it and transcribes the song.
  Keep the current transcript on failure or cancellation. Confirm replacement and clearing.

### Stems

- Generate desktop stems with Demucs, defaulting to the 6-stem `htdemucs_6s` model.
- Also support the 2-stem `htdemucs_ft` model for vocals/instrumental workflows.
- Store generated stem artifacts as project-local practice assets.
- Allow practice playback against source audio or generated stems.
- Separate six sources on supported Android builds, preparing the verified model on first use.

### Transforms, Preview, and Export

- Retune audio by reference frequency or cents offset.
- Transpose audio by semitones.
- Generate cached previews for practice before export.
- Use the dedicated project Export workspace to target one Source Track or Practice Mix at a time.
- Export the track, selected stems, all stems, or the track with all stems. Desktop multi-file exports
  can target a folder or ZIP. Android saves one item through the native create-document picker.
- Export saved Lyrics or Lyrics + chords as UTF-8 TXT. Desktop can export them alone or in the same ordered
  folder or ZIP batch as audio. Missing lyrics or chords remain visible with a Studio-directed reason.
- Android offers one WAV, FLAC, MP3, M4A, Lyrics TXT, or Lyrics + chords TXT in one unified choice. The selected Source
  Track or Practice Mix remains a separate chord context for document-only export.
- Keep plain Lyrics TXT source-faithful. Spell and transpose Lyrics + chords TXT for the selected
  Source Track or Practice Mix, using the current enharmonic display setting and any corrected
  source key, while leaving capo and other playback-only shifts out of exported documents.
- Render each instrumental gap as one chronological, space-separated chord row and keep lyric-bound
  chord placement above its saved lyric block.
- Document-only exports do not require FFmpeg. Generated TXT is written to the user's destination
  and represented only by local receipt history; TuneForge stores no app-owned copy and does not sync it.
- On Android, the renderer never sends or persists a destination URI. The system picker owns its fresh
  provider grant and collision behavior. Render the saved audio in the chosen format and TXT in memory.
- Android creates local `export_mix` receipt history only after nonempty provider readback matches the
  written size and SHA-256. Unsupported readback completes as unverified without a receipt; mismatch,
  cancellation, or restart fails or cancels without a receipt, retry, provider deletion, or stale URI.
- Preserve deterministic, friendly output names based on the project, audio set, and stem label.
- Desktop transform/export paths use host FFmpeg in development, the owned runtime in packaged
  macOS, and runtime-owned wrappers in Flatpak.

### Playback and Practice UX

- Persist per-project playback session state.
- Support source playback, saved mixes, and stem playback.
- Route project audio, individual stems, and shared metronome/count-in cues to available outputs.
  Settings supplies the global route; projects, stems, and cues can follow their parent or choose
  System Default or an exact device. Refined drum parts inherit Drums. Keep these choices local to
  the installation, with browser and native device identities separate. Show both the saved choice
  and effective fallback, and clear route overrides independently of mute and solo.
- Persist app, count-in, and metronome output gain and mute per installation, plus per-project
  project gain, project mute, and stem gains. Stem gain is applied before project gain; separate
  count-in and metronome levels join after project audio; app gain controls the final output. Muting
  preserves each configured gain.
- Support playback-level tempo changes by BPM without rendering new audio files.
- Support lyrics-only, chords-only, and combined practice displays.
- Future practice work should build from beat/bar artifacts: current bar/beat highlight, count-in, loop-by-bars, and section practice.

## Data and Storage

TuneForge stores project state locally:

- SQLite database for projects, jobs, analysis rows, lyrics transcripts, chord timelines, and artifact metadata.
- Filesystem artifacts for imported audio, transformed audio, previews, stems, exports, and future timing artifacts.
- Generated TypeScript contracts in `packages/shared-types` from the backend OpenAPI schema.

Project portability should improve over time without changing the local-first assumption.

## API and Contract Rules

- Backend HTTP APIs are versioned under `/api/v1`.
- Routes stay thin and delegate to services.
- Services orchestrate persistence, jobs, and engines.
- Engines perform audio/DSP/ML work.
- Shared frontend types come from generated OpenAPI contracts.
- Backend route or schema changes require contract regeneration.

See [API.md](./API.md) for the documented endpoint surface.

## Privacy and Security

- The desktop backend binds to `127.0.0.1`.
- There is no auth/session/user model by design.
- The app should not expose a network service or require internet after first-use model downloads.
- TuneForge must not log file contents, audio contents, or private user material.
- Security policy and disclosure process live in [../SECURITY.md](../SECURITY.md).

## Quality Expectations

- Use synthetic test fixtures for backend audio tests instead of committed copyrighted audio.
- Keep frontend tests focused on user-visible behavior.
- Keep generated contracts in sync with backend API changes.
- Preserve local-only behavior and dependency-license constraints.
