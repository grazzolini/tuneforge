#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
real_node="$(command -v node)"
export SETUP_DEV_TEST_REAL_NODE="${real_node}"
"${real_node}" --test "${repo_root}/scripts/setup-dev-music-core-cache.test.mjs"
tmp_root="${TMPDIR:-/tmp}"
fixture="$(mktemp -d "${tmp_root%/}/tuneforge-setup-dev-test.XXXXXX")"
trap 'rm -rf "${fixture}"' EXIT

mkdir -p \
  "${fixture}/apps/backend/.venv/bin" \
  "${fixture}/bin" \
  "${fixture}/scripts"

cp "${repo_root}/scripts/setup-dev.sh" "${fixture}/scripts/setup-dev.sh"
mkdir -p "${fixture}/apps/backend/app" "${fixture}/apps/desktop/src-tauri" "${fixture}/test-home" "${fixture}/test-cache"
for relative in \
  scripts/dev.mjs scripts/package-profile.mjs scripts/storage-profile.mjs scripts/prepare-demucs-models.mjs \
  apps/backend/app/storage-profile.json apps/desktop/src-tauri/tauri.conf.json; do
  cp "${repo_root}/${relative}" "${fixture}/${relative}"
done
export SETUP_DEV_TEST_PROFILE_LOG="${fixture}/model-profile-calls"
export SETUP_DEV_TEST_HOME="${fixture}/test-home"
cp "${repo_root}/scripts/setup-dev-music-core-cache.mjs" "${fixture}/scripts/setup-dev-music-core-cache.mjs"
export SETUP_DEV_TEST_NODE_CALLS="${fixture}/node-calls"
cp "${repo_root}/scripts/sync-backend-default.sh" "${fixture}/scripts/sync-backend-default.sh"
cp "${repo_root}/scripts/sync-backend-legacy-nvidia.sh" "${fixture}/scripts/sync-backend-legacy-nvidia.sh"
cp "${repo_root}/scripts/verify-legacy-nvidia-setup.py" \
  "${fixture}/scripts/verify-legacy-nvidia-setup.py"
cp "${repo_root}/scripts/verify-legacy-nvidia-sync.py" \
  "${fixture}/scripts/verify-legacy-nvidia-sync.py"

cat > "${fixture}/scripts/configure-tauri-build-env.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
EOF

cat > "${fixture}/bin/uv" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ -n "${SETUP_DEV_TEST_UV_ARGS:-}" ]]; then
  printf '%s\n' '[call]' "$@" >> "${SETUP_DEV_TEST_UV_ARGS}"
fi
if [[ "$1" == "sync" ]]; then
  if [[ -n "${SYNC_BACKEND_TEST_UV_ARGS:-}" ]]; then
    printf '%s\n' "$@" > "${SYNC_BACKEND_TEST_UV_ARGS}"
  fi
  mkdir -p .venv/bin
  cat > .venv/bin/python <<'PYTHON'
#!/usr/bin/env bash
set -euo pipefail
python_args_file="${SETUP_DEV_TEST_PYTHON_ARGS:-${SYNC_BACKEND_TEST_PYTHON_ARGS:-}}"
: "${python_args_file:?}"
printf '%s\n' "$@" > "${python_args_file}"
if [[ "${1:-}" != "-" && -n "${SETUP_DEV_TEST_PROFILE_LOG:-}" ]]; then
  printf '%s|%s|%s\n' "${TUNEFORGE_DATA_DIR:-}" "${TUNEFORGE_DEMUCS_MODEL_REPO:-}" \
    "${TUNEFORGE_MODEL_BUNDLE_DIR:-}" >> "${SETUP_DEV_TEST_PROFILE_LOG}"
fi
if [[ "${1:-}" == "-" ]]; then
  /bin/cat > "${SETUP_DEV_TEST_PYTHON_STDIN:-/dev/null}"
fi
PYTHON
  chmod +x .venv/bin/python
elif [[ "$1" != "pip" || "${2:-}" != "install" ]]; then
  echo "unexpected uv command: $*" >&2
  exit 1
fi
EOF

cat > "${fixture}/bin/node" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '%s %s\n' "${1##*/}" "${2:-}" >> "${SETUP_DEV_TEST_NODE_CALLS}"
if [[ "${1:-}" == "${BASH_SOURCE[0]%/bin/node}/scripts/setup-dev-music-core-cache.mjs" ]]; then
  exec "${SETUP_DEV_TEST_REAL_NODE}" "$@"
fi
if [[ "${1:-}" == "--input-type=module" ]]; then
  exec "${SETUP_DEV_TEST_REAL_NODE}" "$@"
fi
[[ "${1:-}" == "${BASH_SOURCE[0]%/bin/node}/scripts/build-music-core.mjs" ]] || exit 1
if [[ "${2:-}" == "--fetch-sources" ]]; then
  # Acquisition must happen while an existing environment is still available.
  [[ -d "${BASH_SOURCE[0]%/bin/node}/apps/backend/.venv" ]] || exit 1
  exit 0
fi
[[ "${2:-}" == "--target" && "${3:-}" == "wasm" && "${4:-}" == "--summary" ]] || exit 1
if [[ "${SETUP_DEV_TEST_BUILD_FAIL:-}" == "1" ]]; then
  echo "synthetic music-core build failure" >&2
  exit 23
fi
printf '%s\n' 'Music core wasm: reused' 'Manifest: fixture/manifest.json'
EOF
chmod +x "${fixture}/bin/node"

cat > "${fixture}/bin/uname" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
  -s)
    printf '%s\n' Linux
    ;;
  -m)
    printf '%s\n' x86_64
    ;;
  *)
    echo "unexpected uname arguments: $*" >&2
    exit 1
    ;;
esac
EOF

cat > "${fixture}/apps/backend/.venv/bin/python" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
: "${SETUP_DEV_TEST_PYTHON_ARGS:?}"
printf '%s\n' "$@" > "${SETUP_DEV_TEST_PYTHON_ARGS}"
EOF

chmod +x \
  "${fixture}/bin/uname" \
  "${fixture}/bin/uv" \
  "${fixture}/apps/backend/.venv/bin/python"

python_args_file="${fixture}/python-args"
python_stdin_file="${fixture}/python-stdin"
setup_uv_args_file="${fixture}/setup-uv-args"

run_setup_dev() {
  local label="$1"
  shift
  local output_file="${fixture}/setup-output-${label}"

  : > "${python_args_file}"
  : > "${python_stdin_file}"
  : > "${setup_uv_args_file}"
  : > "${SETUP_DEV_TEST_NODE_CALLS}"
  if ! PATH="${fixture}/bin:${PATH}" \
    SETUP_DEV_TEST_PYTHON_ARGS="${python_args_file}" \
    SETUP_DEV_TEST_PYTHON_STDIN="${python_stdin_file}" \
    SETUP_DEV_TEST_UV_ARGS="${setup_uv_args_file}" \
    HOME="${SETUP_DEV_TEST_HOME}" \
    TUNEFORGE_DATA_DIR="${fixture}/test-cache" \
    TUNEFORGE_DEMUCS_MODEL_REPO="${fixture}/production-repo" \
    TUNEFORGE_MODEL_BUNDLE_DIR="${fixture}/production-bundle" \
    /bin/bash "${fixture}/scripts/setup-dev.sh" \
      --skip-contracts \
      --skip-playwright-browsers \
      --skip-pnpm-install \
      "$@" > "${output_file}" 2>&1; then
    cat "${output_file}" >&2
    exit 1
  fi
}

assert_python_args() {
  local label="$1"
  shift
  local expected_args_file="${fixture}/expected-python-args-${label}"

  printf '%s\n' "$@" > "${expected_args_file}"

  if ! cmp -s "${expected_args_file}" "${python_args_file}"; then
    echo "unexpected prewarm_models args for ${label}" >&2
    diff -u "${expected_args_file}" "${python_args_file}" >&2 || true
    exit 1
  fi
}

assert_legacy_version_verifier() {
  local label="$1"
  local fake_module_dir="${fixture}/fake-python-modules-${label}"
  local output_file="${fixture}/version-verifier-output-${label}"

  mkdir -p "${fake_module_dir}"
  cat > "${fake_module_dir}/torch.py" <<'PYTHON'
import os

__version__ = os.environ["FAKE_TORCH_VERSION"]


class _Version:
    cuda = os.environ["FAKE_TORCH_CUDA"]


version = _Version()
PYTHON
  cat > "${fake_module_dir}/torchaudio.py" <<'PYTHON'
import os

__version__ = os.environ["FAKE_TORCHAUDIO_VERSION"]
PYTHON

  if ! PYTHONPATH="${fake_module_dir}" \
    FAKE_TORCH_VERSION="2.13.0+cu126" \
    FAKE_TORCH_CUDA="12.6" \
    FAKE_TORCHAUDIO_VERSION="2.11.0+cu126" \
    python3 - < "${python_stdin_file}" > "${output_file}" 2>&1; then
    cat "${output_file}" >&2
    echo "${label} verifier rejected the matched legacy NVIDIA profile" >&2
    exit 1
  fi

  if PYTHONPATH="${fake_module_dir}" \
    FAKE_TORCH_VERSION="2.13.0+cu126" \
    FAKE_TORCH_CUDA="12.6" \
    FAKE_TORCHAUDIO_VERSION="2.6.0+cu126" \
    python3 - < "${python_stdin_file}" > "${output_file}" 2>&1; then
    echo "${label} verifier accepted mismatched torch and torchaudio versions" >&2
    exit 1
  fi
  grep -F \
    'Expected torchaudio 2.11.0+cu126 for the legacy NVIDIA profile, found 2.6.0+cu126.' \
    "${output_file}" > /dev/null
}

: > "${SETUP_DEV_TEST_NODE_CALLS}"
failure_output="${fixture}/setup-output-build-failure"
if PATH="${fixture}/bin:${PATH}" SETUP_DEV_TEST_BUILD_FAIL=1 \
  /bin/bash "${fixture}/scripts/setup-dev.sh" \
    --skip-contracts --skip-playwright-browsers --skip-pnpm-install > "${failure_output}" 2>&1; then
  echo "expected music-core build failure to stop setup" >&2
  exit 1
else
  [[ "$?" == "23" ]] || exit 1
fi
grep -F 'synthetic music-core build failure' "${failure_output}" > /dev/null
printf '%s\n' 'setup-dev-music-core-cache.mjs seed' 'build-music-core.mjs --target' > "${fixture}/expected-node-calls"
cmp "${fixture}/expected-node-calls" "${SETUP_DEV_TEST_NODE_CALLS}"

run_setup_dev "default"
printf '%s\n' 'setup-dev-music-core-cache.mjs seed' 'build-music-core.mjs --target' \
  'setup-dev-music-core-cache.mjs store' '--input-type=module -e' > "${fixture}/expected-node-calls"
cmp "${fixture}/expected-node-calls" "${SETUP_DEV_TEST_NODE_CALLS}"
assert_python_args "default" \
  -m \
  app.cli.prewarm_models \
  --include-sections \
  --include-vocal-refinement \
  --include-crema \
  --include-beat-this \
  --include-lv-chordia

run_setup_dev "opt-out" --no-crema --no-beat-this --no-lv-chordia
assert_python_args "opt-out" \
  -m \
  app.cli.prewarm_models \
  --include-sections \
  --include-vocal-refinement

run_setup_dev "onnx" --crema-onnx
grep -Fx -- "advanced-chords" "${setup_uv_args_file}"
assert_python_args "onnx" \
  -m \
  app.cli.prewarm_models \
  --include-sections \
  --include-vocal-refinement \
  --include-crema \
  --include-beat-this \
  --include-lv-chordia

conflict_output_file="${fixture}/setup-output-conflict"
if PATH="${fixture}/bin:${PATH}" \
  /bin/bash "${fixture}/scripts/setup-dev.sh" \
    --crema --no-crema-onnx \
    --skip-contracts --skip-playwright-browsers --skip-pnpm-install > "${conflict_output_file}" 2>&1; then
  echo "expected conflicting Advanced Chords selectors to fail" >&2
  exit 1
fi
grep -F -- "Conflicting Advanced Chords selectors" "${conflict_output_file}"

run_setup_dev "legacy-lv" --legacy-nvidia
assert_python_args "legacy-lv" \
  -m \
  app.cli.prewarm_models \
  --include-sections \
  --include-vocal-refinement \
  --include-crema \
  --include-beat-this \
  --include-lv-chordia
printf '%s\n' \
  '[call]' sync --all-groups --extra advanced-chords --extra advanced-beats --extra lv-chordia \
  '[call]' pip install --python .venv/bin/python --torch-backend cu126 \
  --reinstall-package torch --reinstall-package torchaudio \
  'torch==2.13.0' 'torchaudio==2.11.0' > "${fixture}/expected-setup-legacy-uv-args"
cmp "${fixture}/expected-setup-legacy-uv-args" "${setup_uv_args_file}"
grep -F 'expected_torch = "2.13.0+cu126"' "${python_stdin_file}" > /dev/null
grep -F 'expected_torchaudio = "2.11.0+cu126"' "${python_stdin_file}" > /dev/null
grep -F 'torch.__version__ != expected_torch' "${python_stdin_file}" > /dev/null
grep -F 'torchaudio.__version__ != expected_torchaudio' "${python_stdin_file}" > /dev/null
grep -F 'torch.version.cuda != "12.6"' "${python_stdin_file}" > /dev/null
assert_legacy_version_verifier "setup-dev"

run_setup_dev "skip-prewarm" --skip-model-prewarm
if [[ -s "${python_args_file}" ]]; then
  echo "unexpected model prewarm for --skip-model-prewarm" >&2
  exit 1
fi

sync_uv_args_file="${fixture}/sync-uv-args"
sync_python_args_file="${fixture}/sync-python-args"

run_sync_backend() {
  local label="$1"
  shift
  local output_file="${fixture}/sync-output-${label}"

  : > "${sync_uv_args_file}"
  : > "${sync_python_args_file}"
  if ! PATH="${fixture}/bin:${PATH}" \
    SYNC_BACKEND_TEST_UV_ARGS="${sync_uv_args_file}" \
    SYNC_BACKEND_TEST_PYTHON_ARGS="${sync_python_args_file}" \
    /bin/bash "${fixture}/scripts/sync-backend-default.sh" \
      --no-crema \
      --no-beat-this \
      "$@" > "${output_file}" 2>&1; then
    cat "${output_file}" >&2
    exit 1
  fi
}

run_sync_backend "default"
printf '%s\n' sync --all-groups --extra lv-chordia > "${fixture}/expected-sync-uv-args"
cmp "${fixture}/expected-sync-uv-args" "${sync_uv_args_file}"
printf '%s\n' \
  -m \
  app.cli.prewarm_models \
  --skip-demucs \
  --skip-whisper \
  --include-lv-chordia > "${fixture}/expected-sync-python-args"
cmp "${fixture}/expected-sync-python-args" "${sync_python_args_file}"

run_sync_backend "opt-out" --no-lv-chordia
printf '%s\n' sync --all-groups > "${fixture}/expected-sync-opt-out-uv-args"
cmp "${fixture}/expected-sync-opt-out-uv-args" "${sync_uv_args_file}"
if [[ -s "${sync_python_args_file}" ]]; then
  echo "unexpected LV Chordia prewarm for sync opt-out" >&2
  exit 1
fi

run_sync_legacy_backend() {
  local label="$1"
  shift
  local output_file="${fixture}/sync-legacy-output-${label}"

  : > "${setup_uv_args_file}"
  : > "${sync_uv_args_file}"
  : > "${sync_python_args_file}"
  : > "${python_stdin_file}"
  if ! PATH="${fixture}/bin:${PATH}" \
    SETUP_DEV_TEST_UV_ARGS="${setup_uv_args_file}" \
    SETUP_DEV_TEST_PYTHON_STDIN="${python_stdin_file}" \
    SYNC_BACKEND_TEST_UV_ARGS="${sync_uv_args_file}" \
    SYNC_BACKEND_TEST_PYTHON_ARGS="${sync_python_args_file}" \
    /bin/bash "${fixture}/scripts/sync-backend-legacy-nvidia.sh" \
      --no-crema \
      --no-beat-this \
      "$@" > "${output_file}" 2>&1; then
    cat "${output_file}" >&2
    exit 1
  fi
}

run_sync_legacy_backend "default"
printf '%s\n' sync --all-groups --extra lv-chordia > "${fixture}/expected-legacy-sync-uv-args"
cmp "${fixture}/expected-legacy-sync-uv-args" "${sync_uv_args_file}"
printf '%s\n' \
  -m \
  app.cli.prewarm_models \
  --skip-demucs \
  --skip-whisper \
  --include-lv-chordia > "${fixture}/expected-legacy-sync-python-args"
cmp "${fixture}/expected-legacy-sync-python-args" "${sync_python_args_file}"
printf '%s\n' \
  '[call]' sync --all-groups --extra lv-chordia \
  '[call]' pip install --python .venv/bin/python --torch-backend cu126 \
  --reinstall-package torch --reinstall-package torchaudio \
  'torch==2.13.0' 'torchaudio==2.11.0' > "${fixture}/expected-legacy-sync-all-uv-args"
cmp "${fixture}/expected-legacy-sync-all-uv-args" "${setup_uv_args_file}"
grep -F 'expected_torch = "2.13.0+cu126"' "${python_stdin_file}" > /dev/null
grep -F 'expected_torchaudio = "2.11.0+cu126"' "${python_stdin_file}" > /dev/null
grep -F 'torch.__version__ != expected_torch' "${python_stdin_file}" > /dev/null
grep -F 'torchaudio.__version__ != expected_torchaudio' "${python_stdin_file}" > /dev/null
grep -F 'torch.version.cuda != "12.6"' "${python_stdin_file}" > /dev/null
assert_legacy_version_verifier "sync-backend-legacy-nvidia"

run_sync_legacy_backend "opt-out" --no-lv-chordia
printf '%s\n' sync --all-groups > "${fixture}/expected-legacy-sync-opt-out-uv-args"
cmp "${fixture}/expected-legacy-sync-opt-out-uv-args" "${sync_uv_args_file}"
printf '%s\n' - > "${fixture}/expected-legacy-sync-opt-out-python-args"
cmp "${fixture}/expected-legacy-sync-opt-out-python-args" "${sync_python_args_file}"

# Explicit local Crema import and the documented cache-only command use the same guarded root.
: > "${SETUP_DEV_TEST_PROFILE_LOG}"
run_setup_dev "explicit-model-import" --crema-onnx-model-dir "${fixture}/verified-crema"
cat > "${fixture}/scripts/run-backend-module.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == "app.cli.prepare_demucs_models" && "$2" == "--cache-only" ]]
printf '%s|%s|%s\n' "${TUNEFORGE_DATA_DIR:-}" "${TUNEFORGE_DEMUCS_MODEL_REPO:-}" \
  "${TUNEFORGE_MODEL_BUNDLE_DIR:-}" >> "${SETUP_DEV_TEST_PROFILE_LOG}"
EOF
HOME="${SETUP_DEV_TEST_HOME}" TUNEFORGE_DATA_DIR="${fixture}/test-cache" \
  TUNEFORGE_DEMUCS_MODEL_REPO="${fixture}/production-repo" \
  TUNEFORGE_MODEL_BUNDLE_DIR="${fixture}/production-bundle" \
  "${real_node}" "${fixture}/scripts/prepare-demucs-models.mjs" --cache-only
[[ "$(wc -l < "${SETUP_DEV_TEST_PROFILE_LOG}" | tr -d ' ')" == "3" ]]
[[ "$(sort -u "${SETUP_DEV_TEST_PROFILE_LOG}")" == "${fixture}/test-cache||" ]]
[[ ! -e "${fixture}/production-repo" && ! -e "${fixture}/production-bundle" ]]

echo "setup-dev and backend sync profile tests passed"
