# Deferred work context

These notes preserve context for later planning. GitHub owns status, priorities,
scheduling, and release ordering; this is not a second issue tracker. Update or
remove a note when its context is resolved. Notes do not authorize extra work.

## Android ZIP export

Consider one system picker for an archive of saved stems or TXT documents. Native archive
creation needs temporary storage, cancellation, cleanup after restart and a verified receipt.
Keep Android export limited to one item until those guarantees are in place.

## Practice control discoverability

Revisit the collapsed desktop panel during playback, the extra taps to open the Android
drawer and accidental seeks when swiping up to show system navigation.

## Mega53 as a full stem model

Evaluate full Mega53 as a possible default model alongside Demucs. Study model- and output-aware
instrument selection at import, overlapping instruments and parent/child levels, quality and runtime
on supported devices, and the workflow for choosing and revisiting output sets.

## Listra92 guitar refinement

Evaluate the Listra92 lead/rhythm model for guitar refinement using either six-stem Demucs or
Mega53 Guitar as the parent. Compare listening quality, parent reconstruction and levels, and
runtime before deciding whether to expose the split.

## Offline model bundles

Standardize the local opt-in `--model-bundle` across macOS, Linux Flatpak, and
Android. Include the model weights needed for every supported feature on each
platform, using the selected models or the platform defaults.

Verify every supported feature from a fresh installation with an empty model
cache and networking disabled. On Android, run track analysis, chord detection,
lyrics transcription, and stem separation.

Standard release commands omit `--model-bundle`. See the
[release package policy](THIRD_PARTY_NOTICES.md#release-package-policy).

## Use TuneForge’s FFmpeg builds for tests

Run local and CI tests with TuneForge’s pinned builds of `ffmpeg` and `ffprobe` on
every supported test platform. Use the same binaries for fixture generation and
application code so host codec differences cannot change test results.

With a different FFmpeg first on `PATH`, verify that fixture transcoding and the
M4A vocal stem tests still use the pinned tools.

## Project navigation integrity checks

Projects with refined drums or vocals reread and hash their parts and parent files
when listing artifacts; vocal refinement also checks the source mix. Unrefined
artifact listings avoid this work. Separately, drum model capability queries rehash
the checkpoint; vocal model verification already caches unchanged files.

Move repeated verification off project navigation. Explore managed DB/FS state and
reuse of verification for unchanged files, with explicit invalidation and integrity
checks at processing and sync boundaries. Keep this separate from vocal refinement.
Related: [startup hydration](https://github.com/grazzolini/tuneforge/issues/636)
and [manifest precomputation](https://github.com/grazzolini/tuneforge/issues/617).

## Section playback and editing

Consolidate the section UI before defining detailed follow-up issues. Future work
can use timed sections for playback navigation and practice, and provide an editor
for the working sections. This is expected to be considered after 2.0.0, without a
committed milestone or release date. Detection alone does not implement a section
editor or display.

The local per-project result separates three roles:

- `raw_sections_json`: model output.
- `refined_sections_json`: automatic refinement using musical cues.
- `sections_json`: working copy, initially copied from the refined result and
  intended to hold future user edits.

A successful explicit reprocess from Studio or bulk processing replaces the
working copy, so warn before overwriting edits. Failed or cancelled reruns preserve
the last result. Plan editing and reprocessing together so that behavior remains
clear to users.

## Tab import and section reconciliation

Rework tab import with its lyric and chord context in mind. Untimed tab section
labels need reconciliation with timed detected or edited sections, but the
alignment method and resulting storage design remain open. Do not merge the stores
prematurely.

Revisit the meaning, name, and storage responsibility of the existing tab-derived
`song_sections` table during that rework. Its labels are separate from chord and
lyric overrides, which have their own tables. Keep new detection results in
`section_analysis_results` separate until the design is ready.

## Section sync and revision storage

Plan sync for editable section results with last-writer-wins semantics once the
editable representation, storage, and corresponding runtime support are settled.
New section detection results remain local for now: generation must not create
entity revisions or sync tombstones. Existing tab section and revision flows stay
unchanged.

Separately, evaluate duplication between result-table JSON and
`sync_entity_revisions` payloads. Define authoritative state, derived data, and
necessary history before reducing copies or hydration. Future planning must address
migration, provenance, and last-writer-wins consequences. The existing
[manifest precomputation issue](https://github.com/grazzolini/tuneforge/issues/617)
is related, but does not encompass a general storage or JSON redesign.

Source pointers: [models](apps/backend/app/models.py),
[section detection](apps/backend/app/services/section_detection.py),
[tab import](apps/backend/app/services/tabs.py), and
[sync revisions](apps/backend/app/services/sync_revisions.py).

## Processing concurrency

Evaluate bounded parallel execution of independent processing work while projects
remain queued and required per-project processing order and dependencies are
preserved. Before changing the single-worker scheduler, define CPU, GPU, and memory
budgets and contention, plus cancellation and failure behavior. The scheduler
implementation remains a separate future decision.

Source pointer: [job service](apps/backend/app/services/jobs.py).

## Android stem CPU profile

Consolidate the fixed Demucs CPU profile in [the runtime lock](packaging/demucs-android/runtime-lock.json),
the job payload and runtime metrics in [stems.rs](apps/desktop/src-tauri/src/mobile_backend/stems.rs),
and the manifest and worker checks in [DemucsRunner.java](apps/desktop/src-tauri/android/java/com/tuneforge/desktop/DemucsRunner.java).
Test that the Torch and OpenBLAS settings agree across all three and that mismatches still
fail validation. Preserve the current thread counts and runtime behavior.

## Android stem acceleration and alternate runtimes

Defer GPU and alternate-runtime work. The pinned Termux Torch recipe sets
`USE_VULKAN=ON`. PyTorch's eager Vulkan backend is unmaintained, and the complex
FFT operators HTDemucs uses lack Vulkan dispatch in the pinned Torch version.
[PyTorch Vulkan maintenance note](https://docs.pytorch.org/tutorials/unstable/vulkan_workflow.html)
and [Torch 2.15 FFT dispatch](https://github.com/pytorch/pytorch/blob/v2.15.0/aten/src/ATen/native/native_functions.yaml).

If a concrete need warrants revisiting acceleration, consider ExecuTorch's Vulkan
delegate or ONNX Runtime. Verify actual operator placement, CPU/GPU partitioning,
and transfer costs. Establish output parity against CPU with the same checkpoint
and fixtures before comparing end-to-end timings. Keep new exports and their
provenance in the `tuneforge-models` repository. Revisit adaptive CPU thread
settings beyond the fixed profile only when matched-fixture results identify a
concrete need.

Use the existing pinned `htdemucs_6s` weights directly for the CPU production path.
CPU correctness, model acquisition and caching, mixed formats, metadata and
last-writer-wins behavior, licensing and native audits, and shipping validation
remain part of that work. Additional stem families remain separate under #590.

Add Android support for two-stem separation (vocals and instrumental) in a future
change, reusing the existing stem runtime and job pipeline.

Compare source decoding, channel conversion, resampling, and working WAV
precision on matched desktop and Android fixtures. Measure whether differences
affect stem output before changing either input path.

Android's built-in and Advanced Chords paths analyze the imported track.
Evaluate adding the desktop source-plus-stem chord mix and timeline augmentation
on Android. Android Whisper also prepares the imported track. Evaluate choosing
an eligible vocal stem with the imported track as fallback.

After 2.0.0, revisit sharing the desktop and Android backends. Compare running
the desktop Python backend on Android with the Termux-built runtime against a
shared Rust backend that retains Python where inference requires it. Reassess
the earlier preference for Rust using the new runtime evidence. Verify full
backend compatibility separately from the embedded stem worker.

See the [runtime lock](packaging/demucs-android/runtime-lock.json),
[CPU worker](packaging/demucs-android/runner.py), and
[Android stem packaging](docs/PACKAGING.md#android-cpu-stem-runtime).
