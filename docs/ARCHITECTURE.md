# TuneForge Architecture

## Overview

TuneForge is a local-first monorepo with a desktop app, local backend, generated shared contracts, and an Android-first mobile direction. The desktop app is the primary supported runtime. Mobile reuses the frontend and contract concepts where possible, but uses a Tauri command boundary and embedded backend shape instead of the desktop FastAPI process.

The main architectural rule is:

```text
routes -> services -> engines
```

Routes stay thin. Services own orchestration, persistence, and job behavior. Engines own audio, DSP, and ML work.

## Repository Layout

```text
apps/
  backend/
    app/
      api/routes/       FastAPI route handlers
      services/         orchestration, persistence, jobs, artifacts
      engines/          analysis, chords, stems, lyrics, transforms
      benchmarks/       local benchmark helpers
      utils/            shared backend helpers
      models.py         SQLAlchemy models
      schemas.py        Pydantic request/response schemas
      config.py         environment-driven settings
      db.py             database setup and migrations
      errors.py         AppError and error response handling
    alembic/            SQLite migrations
    tests/              pytest suite
  desktop/
    src/                React/Vite/TypeScript frontend
    src-tauri/          Tauri shell, desktop backend launcher, mobile commands
packages/
  music-core/           owned Gingo C++17 core, C ABI, Python/Rust/WASM bindings
  shared-types/
    openapi.json        generated OpenAPI schema
    src/generated/      generated TypeScript contracts
scripts/                setup, packaging, Android, backend helpers
docs/                   product, architecture, API, roadmap, mobile docs
```

Root documents such as `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `AGENTS.md`, `LICENSE`, and `THIRD_PARTY_NOTICES.md` stay at the repository root.

## Desktop Runtime

Desktop uses:

- Tauri 2 shell to host the WebView and launch the backend.
- React/Vite/TypeScript frontend.
- FastAPI backend bound to `127.0.0.1`.
- SQLite database and local filesystem artifacts.
- Python engines for audio analysis, lyrics, stems, and transforms.
- FFmpeg conversion through host tools in development, an owned LGPL runtime in packaged macOS,
  and Flatpak runtime wrappers on Linux.

Development normally runs two local processes:

```text
React/Tauri frontend -> http://127.0.0.1:8765/api/v1 -> FastAPI backend
```

Packaged desktop builds launch the bundled backend process from the Tauri shell. macOS arm64 resolves
absolute executables from its owned runtime and supplies its library path to child processes.

## Canonical Music Core

`packages/music-core` owns music theory, chord normalization, instrument knowledge, and
voicing rules. Version `0.1.0` exposes API, C ABI, instrument schema, and parity corpus
version `1`. Gingo is pinned to `eec410e6f5b09ad89a2b9d987b63e4048d9a738c`;
`sources.lock.json` records the archive hash, exact `cpp/` and license inventory, and owned patch.
An explicit producer acquires verified sources into ignored `vendor/gingo-src`; no upstream source
is tracked. CMake verifies the prepared tree and applies the owned search-policy patch in its build directory.
Gingo retains enumeration, finger-count pruning, and deduplication. TuneForge supplies required
pitch classes, a non-root-bass penalty of 24 (upstream default 20), and a numeric fret-signature
comparison for score ties. Policy searches compute each candidate's score once and compare the
stored scores during sorting. Coverage checks represent the twelve pitch classes in a bit mask.
Only the natural fifth of `7`, `maj7`, and `m7` is optional. Any explicit
slash bass remains required. Formal chord intervals and allowed sounding pitches stay unchanged.
This search does not promise exhaustive difficult-shape coverage.
Generated guitar positions carry stable position identities; an unavailable saved ID falls back
without deleting the stored preference. Optional top-level `preferredVoicingIds` accepts at most
two strings for guitar, piano, and accordion requests. Valid matches outside the normal shortlist
are appended in request order, with duplicates ignored; IDs are never decoded into candidates.
The response, C ABI, and version remain unchanged. Callers and compiled artifacts must be rebuilt
together: earlier schemas reject the new request field. Finger assignments are not verified by
this search.

One registry defines the 12 dictionary qualities and three additional Crema semantic qualities
(`maj6`, `min6`, `minmaj7`). Aliases normalize to the same IDs across bindings; raw labels remain
provenance. Symbolic case is significant (`M7`/`7M` versus `m7`). Harte labels use the same quality
aliases and explicit root-relative slash degrees. A diminished seventh projects the formal `bb7`
degree onto Gingo's existing nine-semitone interval; it does not alter the interval engine.

Piano and accordion treble use bounded close-position registers and cyclic inversions with a
stateless nearby-center comparator. `preferredTrebleRegion.centerMidi` overrides the active song
key tonic nearest middle C, then the chord root. The nearest root-position candidate is promoted
without reordering other choices; an explicit piano slash bass takes precedence. Accordion IDs
are assigned in centroid order before promotion and truncation. Piano keeps the nearest candidate
per inversion; accordion keeps six nearby choices. The active key independently governs spelling.
There is no region UI or persistence, progression optimizer, or Open/Shell voicing mode.

Stradella candidates distinguish `standard`, `complete`, and `approx` left hands. Conventional
seventh and diminished-seventh omissions remain standard, while sounding tones, requested bass,
left-hand coverage, right-hand notes, and combined coverage remain separate. Bass-only fallback
requests treble completion; it never fabricates an unsupported button or declares exhaustive
impossibility. Left-hand selection does not redefine the right-hand inversion.

### Chord Dictionary benchmarks

Run the Node benchmark against the WASM module and sibling binary from a verified Release build.
The default run measures 50 warm batches per case and samples cold openings in 15 fresh
processes for each saved-preference case. It reports initialization, call duration, and peak RSS.
The timed batches cover the ten voicing calls. The harness prepares the spellings and request
fixtures before timing begins.

```sh
node scripts/benchmark-chord-dictionary.mjs --wasm /path/to/music-core.wasm --variant baseline
node scripts/benchmark-chord-dictionary-webview.mjs --dist /path/to/desktop-dist --variant baseline
```

The macOS benchmark serves the bundle from `pnpm --filter @tuneforge/desktop build` to an isolated
WKWebView with an ephemeral data store and synthetic preferences. It measures opening the Dictionary
tab through confirmed DOM readiness and two animation frames. It reports frame cadence separately
because WebKit's frame scheduling can dominate the second measurement. `toolsReadyMs` measures
the interval from WKWebView navigation to Tools readiness. `nativeSetupMs` records runner setup before
the first navigation request. Compare baseline and candidate runs on the same machine and keep the
fixture window visible throughout each run.

Python imports the compiled `tuneforge_music_core._native` extension from the standalone
`tuneforge-music-core` distribution. Rust uses the same C ABI. The frontend loads the
locally bundled WASM module through a thin adapter. Each binding delegates to the same
CMake graph and JSON operation boundary; it must not recreate theory or instrument rules.
Missing or incompatible core artifacts fail explicitly. Runtime acquisition and alternate
music engines are unsupported.

TXT document export uses the shared API-v1 `renderDocumentText` operation, returning
one complete string. Python and native adapters prepare display/search text, tokens,
finite timestamps, and canonical chord labels. Python preserves `str(...)` coercion,
`strip().casefold()` search and original stripped-token cursor advances; Rust keeps
string-only extraction, `trim().to_lowercase()` and folded-token scalar advances.
These intentional runtime differences can produce different legacy columns for Unicode
expansions such as `ß`. No compatibility selector or new Unicode tables are needed.
The core owns scalar search/width, timed-word choice, proportional fallback, stable
chord ordering, first-overlap assignment, instrumental gaps, collision spacing, and
block joining. Plain lyrics join raw segments before CRLF/CR normalization; combined
documents normalize each display/search string before anchoring. Word tokens retain
internal newlines. Output always ends with exactly one LF, including empty output.
There is no typography, escaping, wrapping, or Unicode normalization.
The shared synthetic named tests in `packages/music-core/test/document-examples.mjs` fix
complete legacy strings and prepared requests across Python, Rust and WASM. Small input
builders parameterize repeated cases; expected text, folded tokens and labels remain
independent literals. Python and Rust host tests use the monorepo Node 26 toolchain to
load these examples once per suite. Interactive TypeScript preview still
uses timed word indexes even when a token cannot be found in display text; TXT falls
back to a scalar column. Export job timing, provider writes, hashes, cancellation,
receipts and recovery remain owned by their existing application layers.

Build artifacts carry relative-path manifests with source, toolchain, version, license,
output-size, and SHA-256 evidence. The published immutable CI image supplies verified WASM; one acquisition job installs
that payload and distributes its exact artifact ID to consumers in the same run. Consumers verify
the source fingerprint against their checkout before use.
Verification does not require an SDK or network. Native compilation, standalone wheel
installation, browser execution, WebView execution, APK linking, and device behavior are
separate proof boundaries. See [Packaging](PACKAGING.md#music-core-artifacts) for commands.

## Mobile Runtime

Mobile is Android-first and keeps the local-only product rules. It does not run the desktop Python/FastAPI backend on Android.

Current mobile shape:

```text
React frontend -> Tauri commands -> embedded Rust/Kotlin backend -> Android media APIs -> SQLite/filesystem
```

Mobile command handlers live in `apps/desktop/src-tauri/src/mobile_backend/`. They expose project, job, artifact, analysis, chords, lyrics, and capability-shaped responses where possible. Commands fail closed for unsupported generation paths.

See [MOBILE.md](./MOBILE.md) for current mobile details.

### Project workflows and runtime ownership

Python service catalogs and the Rust mobile capability report own engine support and
recommendations. A caller can use the Rust decisions and staged import jobs without a React
screen. Another native client would still need its own command connection. The TypeScript
adapter in `src/lib/capabilities.ts` maps these reports independently of preferences, jobs,
cached model bytes and viewport width. `lib/capabilities.test.ts` exercises that mapping.

| Workflow | Device capability and native ownership | Presentation, input and regression coverage |
| --- | --- | --- |
| Import and processing | Desktop uses the local HTTP service and native file dialog. Android uses document grants, app-private audio and its foreground FIFO. The iOS simulator supports synced playback only. Only the desktop client offers bulk actions. | The Library snapshots one setting per selection. Project and Activity combine prerequisites with job and edit state. See `test_projects.py`, Rust `mobile_backend::storage`, `App.library.test.tsx` and `App.activity.test.tsx`. |
| Export | Limits and supported destinations determine selection. Desktop owns paths and overwrite prompts. Android owns a fresh provider grant and verifies one file. | Shared rows, names and job feedback use the saved audio set for chord context. `App.project-export.test.tsx` covers both pickers, including a desktop profile limited to one selection. |
| Playback and practice | Audio adapters own playback sessions, command authorization and OS lifecycle. Existing results stay readable when generation is unavailable. | Width chooses a rail or a modal drawer. Pointer and keyboard access share tempo, Follow and transport actions. See `App.responsive-ui.test.tsx`, `App.mobile.test.tsx` and `App.output-routing-ui.test.tsx`. |
| Project navigation | The shell retains desktop tabs and shortcuts. The Android app bar and platform Back dismiss the topmost control before leaving playback. | Rotation changes the practice controls without remounting playback. Focus and pending tempo edits are covered by `App.mobile.test.tsx`. |

The Windows 11 x86_64 CPU fixture simulates a desktop profile with Built-in Beat Analysis,
Built-in Chords, six-source Demucs and CPU Whisper. `test_projects.py` checks the jobs queued
on import and verifies that the backend rejects unavailable engines and section detection.
`App.settings-theme.test.tsx` uses mocks to check defaults, reset, import, manual processing,
playback and export controls. These tests do not verify Windows packaging, model inference
or audio playback on a Windows device.

## Backend Layers

### Routes

Routes live under `apps/backend/app/api/routes/` and expose the `/api/v1` HTTP surface:

- health
- chord backends
- projects
- jobs
- artifacts

Routes validate request/response schemas and delegate work to services or the job runner.

### Services

Services live under `apps/backend/app/services/` and own:

- project import/update/delete
- analysis orchestration
- chord backend selection and chord generation workflow
- lyrics generation and edit persistence
- stem source resolution and stem orchestration
- transform, preview, export, and artifact management
- single-process job lifecycle and recovery

Services are the boundary between HTTP routes, database state, artifacts, and engines.

### Engines

Engines live under `apps/backend/app/engines/` and perform compute-heavy or audio-specific work:

- audio probing and feature extraction
- tuning/key/tempo-related analysis
- chord detection
- lyrics transcription
- Demucs stem separation
- FFmpeg-backed transforms and exports

Engines should not own route behavior or API concerns.

## Data Model

TuneForge uses SQLite plus filesystem artifacts.

SQLite stores:

- projects
- jobs
- analysis results
- chord timelines
- lyrics transcripts
- artifact metadata

Filesystem storage holds:

- imported source media or working copies
- preview and transformed audio
- stem artifacts
- export artifacts
- legacy result JSON files retained from earlier versions

App-owned source audio, stems, and saved practice mixes may use PCM16 WAV, FLAC level 5,
MP3 at 192 kbps, or AAC-LC M4A at 192 kbps. Each creation job captures one format; mixed-format
projects remain valid. Analysis, chord, lyric, and Demucs integrations receive scoped temporary
PCM WAV materializations when their durable input is compressed. Working WAVs are never artifacts,
never sync, and are removed when processing completes.

Artifact rows include type, format, path, size, generation metadata, delete/regenerate flags, and creation time.

Analysis, chord and lyric rows are canonical result documents. Each local generation or edit saves
the row and matching `SyncEntityRevision` in one transaction. Result imports select the higher
`(updated_at normalized to UTC, author_device_id, revision_id)` across desktop and Android.
Hydration and repair use the same winner; stale replay cannot replace it. Analysis snapshots have
no parent and only the current snapshot is advertised, while older rows remain local. Chord and
lyric revision history remains available.
Revision hashes use Python-compatible canonical JSON, including shortest decimal tie rounding.
Android recognizes verified hashes from its earlier local formatter when reading existing rows;
export and comparisons use canonical hashes without rewriting stored revisions. Incoming payloads
must still match their canonical digest. Repeated local row reads reuse a process-local FIFO memo
of at most 4,096 computed payload digests, keyed by SHA-256 of the stored raw JSON bytes. The memo
retains no payloads or claimed hashes; legacy digests are computed lazily. Each read still parses
the row and checks its current claimed hash. Payload changes, eviction or an unavailable memo
fall back to computation without changing stored rows or incoming validation.
Desktop reconciliation retains global revision identities and bindings, while loading full revision
payloads only for the requested projects and referenced revision IDs. Full selected rows pair all
bindings and payload in the same query; detached metadata snapshots cannot lazy-load payloads.
Lyrics protection fields remain eagerly loaded together. Planning and apply still perform their
existing verification, repair and cleanup.
Native current-revision reconciliation selects only entity identity, timestamp, author and revision
ID to choose winners. It does not load payload JSON or compute digests for that state-only pass;
manifest import still verifies incoming payloads and checks complete rows for ID collisions.

New results do not write JSON sidecars. Legacy `analysis_json` artifacts are excluded centrally
from sync metadata, manifests, announcements and artifact tombstones. Their files remain intact
and may hydrate analysis only when no canonical revision exists. After local identity setup,
upgrade materialization records unversioned results once using their recorded timestamps and
provenance. Existing revisions hydrate their winner instead; deleted results stay deleted.
Full-library startup hydration selects winners from streamed scalar revision headers, loading full
payloads only for winners and state-only rows for their active same-entity losers. It bulk-loads
result projections, referenced artifact ownership, and
same-project artifact deletion proofs within the startup transaction. It validates each selected
winner before comparing every persisted field, normalizes timestamps to UTC, and repairs only
changed fields. Canonical libraries require no projection writes. Project-scoped sync hydration
retains its existing path; neither path uses content hashes or timestamps to skip validation.
Analysis job completion returns an empty `result_artifact_ids` array because results are documents.

### Database Migrations

Alembic migrations run automatically on backend startup. The frozen v1 baseline is
`0021_job_runtime_status`; databases already stamped at that revision remain compatible without
rerunning schema changes.

Revisions `0001` through `0020` are unsupported pre-v1 history. To recover one, first close every
TuneForge instance, then back up the entire TuneForge data directory, including `app.sqlite`, any
SQLite sidecars, and all project and artifact files. Copying `app.sqlite` alone is insufficient.
After the backup completes, open that data directory once with TuneForge v1.0.0 so it upgrades to
`0021_job_runtime_status`, close v1.0.0, and then open it with the newer build.

## Job Model

The backend uses a single-process in-memory job runner with SQLite-persisted job state. Jobs can be pending, running, completed, failed, or cancelled.

Current job types include:

- analyze
- chords
- lyrics
- retune
- transpose
- preview
- stems
- export

On startup, previously running jobs are marked failed and pending jobs are re-enqueued. The default worker count is conservative to avoid local CPU/GPU contention.

The frontend uses one job lifecycle owner per QueryClient and runtime. It observes submission
intents before adapter acknowledgment, discovers persisted active or recently terminal jobs, and
shares paginated job queries between project views and Activity. A local intent is associated with
a job only through a returned ID. Imports discover their automatically created jobs by scope.
Unknown jobs missing from active pages are reconciled by ID rather than assumed complete.

Discovery polls jobs only. Once durable work is observed, the owner refreshes the affected project
result queries while work runs and after terminal publication, including partial results. Model
capability queries refresh at setup-stage changes and termination. The mobile report refresh runs
independently so a slow device check cannot hold an import acknowledgment. Scope cleanup and runtime
replacement dispose the shared scheduler; backend execution and cancellation remain runtime-owned.

## Contracts

The backend OpenAPI schema is generated into `packages/shared-types/openapi.json` and `packages/shared-types/src/generated/openapi.ts`.

Rules:

- Use generated frontend types from `@tuneforge/shared-types`.
- Regenerate contracts after backend route or schema changes.
- CI checks generated contract drift.
- Do not hand-edit generated OpenAPI artifacts.

## Frontend Shape

The desktop frontend lives under `apps/desktop/src/`:

- `features/projects/` owns project workspace, processing controls, inspector, playback, lyrics, chords, stems, and practice views.
- `features/settings/` owns app settings and theme/preferences UI.
- `features/tools/` owns standalone tools such as tuner workflows.
- `lib/` owns shared clients, preferences, playback persistence, theme tokens, and utilities.
- `test/` owns shared Vitest/Testing Library harness code.

The frontend talks through a TuneForge client boundary. Desktop uses HTTP/OpenAPI types. Mobile uses Tauri commands that return compatible shapes where possible.

## Error Handling

Backend user-facing failures use `AppError` and return a structured error response:

```json
{
  "error": {
    "code": "ERROR_CODE",
    "message": "Readable message.",
    "details": {}
  }
}
```

Validation failures return `INVALID_REQUEST` with serialized validation details.

## Packaging Constraints

- Development keeps host FFmpeg resolution and explicit overrides. Packaged macOS arm64 owns its
  verified LGPL runtime; Flatpak owns no Linux payload and resolves only inside its runtime.
- Normal Tauri project playback, metronome output, and tuner microphone capture use the native
  audio control plane. Native failure remains terminal until a later explicit action; it does not
  fall back to Web Audio. Browser, non-Tauri, and forced-Web Tauri builds use Web Audio.
- Native output groups own separate streams, decoders, and timelines for resolved device IDs while
  sharing logical transport commands. Browser routing uses sink-selectable destinations in one
  AudioContext where supported. Local routing preferences stay outside backend and sync contracts.
- Native desktop tempo playback uses `signalsmith-stretch` for pitch preservation.
- Native desktop playback decodes local files through a WAV fast path or Symphonia. FFmpeg remains
  separate conversion infrastructure and does not replace realtime playback.
- Native audio development notes live in [NATIVE_AUDIO.md](NATIVE_AUDIO.md).
- Cross-platform wake, sleep, and power-inhibition behavior lives in [POWER_PROTECTION.md](POWER_PROTECTION.md).
- Desktop system microphone volume control uses CoreAudio on macOS and `wpctl` against the active PipeWire session on Linux.
- Advanced Chords and Advanced Beat Analysis are default desktop/dev/package engines. Advanced Chords uses ONNX Runtime and packages the exact pinned converted Crema model/state; the Crema Python package, TensorFlow, and Keras are absent. Packaged builds must treat ONNX Runtime, model provenance, beat-this, and their runtime dependencies as default-runtime notice scope. Built-in chord and beat engines remain fallback paths when advanced dependencies are unavailable, unsupported, or explicitly excluded.
- Demucs and lyrics models follow first-use local download/cache behavior.
- The Linux legacy NVIDIA profile is an opt-in local backend environment override; it does not change the default lockfile, CI setup, or packaged dependency baseline.
- Android arm64 uses a narrow in-process FFmpeg bridge for durable conversion and dynamically linked
  libsoxr for desktop-compatible analysis resampling. It keeps platform media APIs plus
  Symphonia/Signalsmith for existing playback and validation paths.
- Android Advanced Beat Analysis computes the desktop-compatible log-mel feature shape in Rust,
  invokes the pinned FP32 Beat This program through ExecuTorch 1.4 XNNPACK, and publishes timing
  only through the guarded mobile job/artifact transaction.
- Android general analysis computes desktop-compatible HPSS, tuning, CQT/CENS, key, and confidence.
  Advanced Chords stays separate and runs the verified Crema 0.2.0 pair through ONNX Runtime 1.29.0
  FP32 CPU inference with guarded asynchronous persistence.
- Android analysis, chords, and lyrics share one durable FIFO across model preparation through
  cleanup. Only dequeued jobs become running. A queue-owned foreground service protects background
  CPU work independently of playback/sync; cancellation retains the slot through native unwind.
  Cheap platform identity mounts the mobile shell before capability verification. Blocking mobile
  submit/status/result/capability IPC uses a bounded lane independent of the compute owner.
  Database migration/recovery/identity initialization runs once per root; live missing-result revision
  repair still runs on later database opens.
- Android lyrics run full `large-v3-turbo` through patched, pinned whisper.cpp with DTW word timing.
  Its selected source is first converted through the owned FFmpeg bridge to signed 16-bit PCM at
  16 kHz mono, matching the desktop Whisper input pipeline.
  The runtime prefers Vulkan, retries once with a fresh CPU context after recoverable GPU failure,
  and atomically persists only source-current, uncancelled results.
- Mobile does not run the desktop Python/FastAPI backend today.

## Extensibility Rules

- Preserve the local-only trust boundary.
- Keep routes thin and do not call engines directly from routes.
- Keep mobile additions aligned with the existing project/job/artifact model.
- Treat practice views as consumers of project artifacts, not as separate sources of analysis truth.
- Keep display-only harmonic features such as capo-relative chords separate from audio transforms.
