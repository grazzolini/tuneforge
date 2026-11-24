# Contributing to Tuneforge

Thanks for the interest. Tuneforge is a local-first toolkit for musicians learning and rehearsing songs at home, so feature scope is opinionated, but bug fixes, polish, and well-scoped feature contributions are welcome.

By participating, you agree to the [Code of Conduct](./CODE_OF_CONDUCT.md).

## Scope and Philosophy

- **Local-only, single-user.** The backend binds to `127.0.0.1` and has no authentication. Features that assume network exposure or multi-user state are out of scope.
- **Built for players.** Features should help someone learn, rehearse, or play along with a song (stem isolation, key/tempo/chord detection, transpose, retune, looped playback, export). Generic DAW / production / mixing features are out of scope.
- **No telemetry, no accounts, no cloud.** The app must keep working with no internet access after the initial Demucs model download.

If unsure whether a feature fits, open a discussion or feature-request issue first before writing code.

## Prerequisites

- `pnpm` (version pinned in [package.json](./package.json))
- `uv`
- Python 3.14.7
- `ffmpeg` and `ffprobe` on your `PATH`
- Rust toolchain (for the Tauri shell)
- Linux desktop builds need Clang/libclang and PipeWire development headers for native audio
  (`sudo pacman -S clang pipewire` on Arch, or
  `sudo apt-get install clang libclang-dev libpipewire-0.3-dev libspa-0.2-dev` on Debian/Ubuntu).

## Setup

```sh
pnpm setup:dev
```

This installs workspace dependencies, checks Tauri build prerequisites, syncs the backend Python
environment with default desktop Advanced Chords and Advanced Beat Analysis dependencies,
regenerates shared API contracts, and verifies/preloads the default Demucs, Whisper, crema, and
beat-this `small0` models, the All-In-One section ensemble, and the pinned Mega53 vocal
refinement assets. Prewarm and explicit Crema imports use the same guarded Test data root
as `pnpm dev`. Use `pnpm setup:dev -- --skip-model-prewarm` to skip automatic model
verification and downloads.

Setup reuses verified pinned music-core source/tool archives from linked Git worktrees and a
user cache: `$XDG_CACHE_HOME/tuneforge-dev/music-core`, or `~/Library/Caches/tuneforge-dev/music-core`
on macOS and `~/.cache/tuneforge-dev/music-core` on Linux. Each checkout still builds and verifies
its own outputs; unavailable caches fall back to the existing producer.

Advanced Chords and Advanced Beat Analysis are default desktop/dev engines. Use opt-outs when you
need a built-in-only or unsupported-platform dependency set:

```sh
pnpm setup:dev -- --no-crema
pnpm setup:dev -- --no-advanced-chords
pnpm setup:dev -- --no-beat-this
pnpm setup:dev -- --no-advanced-beats
```

Mobile paths must keep clear fallback/disabled states and must not require desktop-only ONNX
Runtime or beat-this dependencies.

For Linux `x86_64` machines with older NVIDIA GPUs that are unsupported by the default PyTorch build, you can opt into the backend's local legacy CUDA override instead:

```sh
pnpm setup:dev -- --legacy-nvidia
```

This is a local developer override for `apps/backend/.venv`; it does not change the committed lockfile or the default CI setup. Reset back to the locked default backend environment with:

```sh
pnpm sync:backend:default
```

Both helper commands rebuild `apps/backend/.venv` from scratch so switching between the default and legacy CUDA stacks stays deterministic while still reusing the shared `uv` cache.

To combine the legacy NVIDIA profile with the default advanced desktop engines:

```sh
pnpm setup:dev -- --legacy-nvidia
```

If you later switch backend profiles directly, pass opt-outs only when you need the built-in-only
fallback stack:

```sh
pnpm sync:backend:legacy-nvidia -- --no-crema
pnpm sync:backend:default -- --no-crema
```

### TypeScript Split Toolchain

Tuneforge intentionally uses a split TypeScript toolchain. The desktop and site CLI compile with
TypeScript 7, while root tooling and the desktop/shared-types programmatic API consumers use
Microsoft's official `@typescript/typescript6` compatibility package through the `typescript`
alias. TypeScript 7.0 does not expose the programmatic compiler API required by tools such as
`typescript-eslint` and `openapi-typescript`. This is not a full single-major migration; remove the
TypeScript 6 alias only after those ecosystem consumers support the TypeScript 7 API.

## Development Loop

Two terminals:

```sh
pnpm dev:backend
pnpm dev:desktop
```

Or both at once:

```sh
pnpm dev
```

`pnpm dev` uses the production default root with a ` Test` suffix on macOS or `-test`
on Linux. Its model caches and sync state stay under that test root. Use
`pnpm dev --production-data` for the existing production file storage, model overrides,
and sync state. Both modes show TEST visuals and retain the current dev WebView identity,
origin (`http://127.0.0.1:1420`), and browser settings. The launcher selects a free backend
port, verifies child liveness and matching health metadata, and cleans up its own children
on exit. A genuinely isolated `TUNEFORGE_DATA_DIR` fixture override remains supported;
overlap with production paths requires `--production-data`. Low-level helpers use the
existing backend URL `http://127.0.0.1:8765/api/v1`.

## Release Media

The GitHub Pages site presents screenshots and video generated from deterministic synthetic app
states. Its release-media capture catalog is an explicit list in
`scripts/capture-release-media.mjs`; it does not crawl every route automatically.

When a material user-visible feature changes, evaluate whether it belongs in the catalog. Add media
only when the feature is visually distinct, useful to site visitors, and deterministic:

- Use a screenshot for a stable state.
- Use a short silent video for behavior over time, such as playback, sync progress, or tuner
  movement.
- Skip backend-only, duplicate, trivial, hardware-dependent, or non-deterministic states.

Use synthetic fixtures only. Never capture user files, copyrighted audio, accounts, or external
services. Each catalog entry must use a fixed viewport and theme, wait for a semantic ready state,
and provide meaningful visitor-facing metadata. Video entries also need a poster image.

Generate the complete set locally, then inspect every screenshot, video, poster, and manifest entry:

```sh
node scripts/capture-release-media.mjs --run
```

Do not use `--allow-partial` for final validation. Generated output under
`apps/site/public/media/generated/` is local build material and must never be committed.

## Before You Open a PR

Run all of these locally and make sure they pass:

```sh
pnpm lint
pnpm typecheck
pnpm test
```

If you changed any FastAPI route, request schema, or response schema, regenerate the shared contracts and commit the result:

```sh
pnpm contracts:generate
```

CI will fail if `packages/shared-types/src/generated/openapi.ts` is out of sync.

### Cross-runtime integration matrix

For changes to result sync between Python and Rust, run this from the repository
root in Bash after [development setup](#setup), with CMake 3.20+ on `PATH`.

```bash
(
  set -e
  export PATH="$PWD/apps/backend/.venv/bin:$PATH"
  source scripts/configure-tauri-build-env.sh
  node scripts/build-soxr.mjs --target host-test
  node scripts/build-music-core.mjs --fetch-sources
  TUNEFORGE_SOXR_ROOT="$PWD/packaging/soxr/generated/host-test" \
    node scripts/ci-cross-runtime.mjs
)
```

## Commit Messages

Tuneforge enforces [Conventional Commits](https://www.conventionalcommits.org/) via `commitlint`. The `commit-msg` Husky hook is installed automatically by `pnpm install`, and CI re-checks every commit on a PR plus the PR title (because the PR title becomes the squash commit message on `main`).

Format:

```
<type>(<optional scope>): <subject>

One or more lines describing what changed.
```

Allowed types: `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `revert`.

Examples:

```
feat(backend): add chord smoothing window

Add a configurable smoothing pass to reduce noisy chord transitions.

fix(desktop): keep playback position on tab switch

Keep the shared playback clock mounted while navigating project views.

ci: pin commitlint action to v6.2.1

Use the same action version across branch and pull request checks.

docs: clarify ffmpeg runtime ownership

Explain the development, packaged macOS and Android, and Flatpak FFmpeg sources.
```

Rules:

- Use a concise, imperative subject (`add ...`, not `added ...` / `adds ...`).
- Subject must not start with a capitalised word, PascalCase, or all-caps.
- Header (full first line) must be ≤ 100 characters.
- Include at least one body line describing the change.
- Body and footer lines must be ≤ 100 characters.
- Reference issues in the body or footer with `Fixes #123` / `Refs #123`.
- Keep unrelated changes in separate PRs.

## Pull Requests

- Open against `main`.
- Fill in the PR template (summary, motivation, test plan).
- Mark the PR as draft if it is not ready for review.
- Keep PRs focused. Large refactors should be split or discussed first.

### One Commit Per PR (Recommended)

`main` is protected by a ruleset that enforces **squash merges** and **linear history**, so every PR ends up as a single commit on `main` regardless of how many commits were in the PR branch.

To keep the PR diff and the eventual squash commit message clean, the recommended workflow is:

1. Make your change in a branch.
2. Commit it (one commit).
3. If review feedback or your own follow-ups require changes, **amend** the existing commit instead of adding new ones:
   ```sh
   git add -A
   git commit --amend --no-edit       # or omit --no-edit to also rewrite the message
   git push --force-with-lease
   ```
4. Use `--force-with-lease` (not `--force`) so you don't clobber someone else's push.

Multiple commits are still allowed — they will simply be squashed at merge time — but a single, well-described commit avoids any surprise about what the squash commit message becomes.

## Reporting Bugs

Use the bug report template. Include:

- OS and version
- Tuneforge commit SHA
- Steps to reproduce
- Expected vs. actual behavior
- A minimal sample audio file when relevant (do not commit copyrighted material)

## Security Issues

Do **not** open a public issue. See [SECURITY.md](./SECURITY.md) for the private disclosure process.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](./LICENSE).
