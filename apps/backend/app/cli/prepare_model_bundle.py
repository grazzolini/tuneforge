from __future__ import annotations

import argparse
import json
import shutil
import sys
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime
from pathlib import Path

from app.config import get_settings
from app.engines.beat_this import (
    BEAT_THIS_CHECKPOINT,
    BEAT_THIS_CHECKPOINT_SPECS,
    expected_beat_this_checkpoint_file,
    invalid_beat_this_checkpoint_cache_files,
    preload_beat_this_checkpoint,
)
from app.engines.crema_onnx import (
    CREMA_ARTIFACTS,
    MODEL_REVISION,
    ensure_crema_onnx_files,
    invalid_crema_onnx_files,
)
from app.engines.crema_onnx import (
    expected_model_files as expected_crema_onnx_files,
)
from app.engines.demucs_cache import (
    demucs_artifacts,
    preload_demucs_hf_cache,
    read_demucs_hf_models,
    resolved_demucs_hf_cache_files,
)
from app.engines.lyrics import (
    WHISPER_MODEL_CACHE_SPECS,
    expected_whisper_model_cache_file,
    invalid_whisper_model_cache_files,
    preload_whisper_model,
    resolve_whisper_model_candidates,
)
from app.services.drum_substem_model import (
    DRUMSEP_CHECKPOINT_CLASS,
    DRUMSEP_MODEL_ID,
    drumsep_artifact,
    read_drumsep_checkpoint,
    resolve_drumsep_checkpoint,
)
from app.utils.model_bundle import demucs_model_bundle_repo
from app.utils.model_cache import (
    ExpectedModelFile,
    import_prepared_model_files,
    install_model_files,
    invalid_model_files,
)


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    settings = get_settings()
    lyrics_models = resolve_whisper_model_candidates(args.lyrics_model or settings.lyrics_model, device="cuda")

    try:
        prepare_model_bundle(
            output_dir=args.output,
            include_beat_this=args.include_beat_this,
            include_crema_onnx=args.include_crema_onnx,
            lyrics_models=lyrics_models,
            crema_only=args.crema_only,
            source_cache=args.source_cache,
            source_model_repo=args.source_model_repo,
            source_model_bundle=args.source_model_bundle,
        )
    except Exception as exc:
        sys.stderr.write(f"Model bundle preparation failed: {exc}\n")
        return 1
    return 0


def prepare_model_bundle(
    *,
    output_dir: Path,
    include_beat_this: bool = False,
    include_crema_onnx: bool = False,
    lyrics_models: Sequence[str],
    crema_only: bool = False,
    source_cache: Path | None = None,
    source_model_repo: Path | None = None,
    source_model_bundle: Path | None = None,
) -> None:
    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True)

    demucs_entries = [] if crema_only else _prepare_demucs_entries(output_dir, source_cache)
    drumsep_entry = None if crema_only else _prepare_drumsep_entry(
        output_dir, source_cache, source_model_repo, source_model_bundle
    )
    torch_entries = _prepare_beat_this_entries(output_dir, source_cache) if include_beat_this and not crema_only else []
    whisper_entries = [] if crema_only else _prepare_whisper_entries(output_dir, lyrics_models, source_cache)
    crema_onnx_entries = (
        _prepare_crema_onnx_entries(output_dir, source_cache) if include_crema_onnx or crema_only else []
    )

    manifest: dict[str, object] = {
        "version": 2,
        "prepared_at": datetime.now(UTC).isoformat(),
        "torch_checkpoints": torch_entries,
        "demucs_hf_models": demucs_entries,
        "whisper_models": whisper_entries,
        "crema_onnx_files": crema_onnx_entries,
    }
    if drumsep_entry is not None:
        manifest["drumsep_checkpoint"] = drumsep_entry
    (output_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    sys.stdout.write(f"Prepared model bundle in {output_dir}\n")


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.cli.prepare_model_bundle",
        description="Prepare package model bundle resources from verified default caches.",
    )
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--include-beat-this", action="store_true")
    parser.add_argument("--include-crema-onnx", action="store_true")
    parser.add_argument("--lyrics-model", default=None)
    parser.add_argument("--crema-only", action="store_true")
    parser.add_argument("--source-cache", type=Path, help="Read-only TuneForge model cache root.")
    parser.add_argument("--source-model-repo", type=Path, help="Explicit read-only vetted DrumSep repository.")
    parser.add_argument("--source-model-bundle", type=Path, help="Explicit read-only verified model bundle.")
    return parser


def _prepare_demucs_entries(output_dir: Path, source_cache: Path | None) -> list[dict[str, object]]:
    models = read_demucs_hf_models()
    for model in models:
        import_prepared_model_files(source_cache, "demucs", demucs_artifacts(model))
    preload_demucs_hf_cache()
    entries: list[dict[str, object]] = []
    for model in models:
        canonical_files = {file.file_name: file for file in model.files}
        files: list[dict[str, object]] = []
        for expected_file in resolved_demucs_hf_cache_files(model.id):
            relative_path = Path("demucs") / model.id / model.revision / expected_file.path.name
            entry = _copy_to_bundle(output_dir, expected_file, relative_path)
            entry["label"] = canonical_files[expected_file.path.name].label
            files.append(entry)
        entries.append(
            {
                "id": model.id,
                "mode": model.mode,
                "repo_id": model.repo_id,
                "revision": model.revision,
                "yaml_file": model.yaml_file,
                "bag_order": list(model.bag_order),
                "files": files,
            }
        )
    return entries


def _prepare_drumsep_entry(
    output_dir: Path,
    source_cache: Path | None,
    source_model_repo: Path | None,
    source_model_bundle: Path | None,
) -> dict[str, object] | None:
    checkpoint = read_drumsep_checkpoint()
    if checkpoint is None:
        return None
    relative_path = Path("demucs") / DRUMSEP_MODEL_ID / checkpoint.revision / checkpoint.file_name
    artifact = drumsep_artifact(checkpoint)
    if source_model_repo is None and source_model_bundle is not None:
        source_model_repo = demucs_model_bundle_repo(source_model_bundle)
    if source_model_repo is not None:
        local = source_model_repo / relative_path.relative_to("demucs")
        install_model_files(DRUMSEP_MODEL_ID, (artifact,), local_files={artifact.name: local})
    else:
        import_prepared_model_files(source_cache, DRUMSEP_MODEL_ID, (artifact,))
    _, cached_path = resolve_drumsep_checkpoint(allow_download=True)
    _copy_to_bundle(
        output_dir,
        ExpectedModelFile("DrumSep checkpoint", cached_path, checkpoint.size_bytes, checkpoint.sha256),
        relative_path,
    )
    return {
        "id": DRUMSEP_MODEL_ID,
        "class": DRUMSEP_CHECKPOINT_CLASS,
        "repo_id": checkpoint.repo_id,
        "revision": checkpoint.revision,
        "file_name": checkpoint.file_name,
        "sha256": checkpoint.sha256,
        "size_bytes": checkpoint.size_bytes,
        "license": checkpoint.license,
        "rights_record": checkpoint.rights_record,
        "relative_path": relative_path.as_posix(),
    }


def _prepare_whisper_entries(
    output_dir: Path, lyrics_models: Sequence[str], source_cache: Path | None
) -> list[dict[str, object]]:
    entries: list[dict[str, object]] = []
    copied_paths: set[str] = set()
    for model_name in lyrics_models:
        artifact = WHISPER_MODEL_CACHE_SPECS.get(model_name)
        if artifact is not None:
            import_prepared_model_files(source_cache, "whisper", (artifact,))
        invalid_files = invalid_whisper_model_cache_files(model_name)
        if invalid_files:
            preload_whisper_model(model_name)
        _raise_if_invalid(f"Whisper {model_name}", invalid_whisper_model_cache_files(model_name))
        expected_file = expected_whisper_model_cache_file(model_name)
        relative_path = Path("whisper") / expected_file.path.name
        entry = _copy_to_bundle(output_dir, expected_file, relative_path)
        entry["model"] = model_name
        if str(relative_path) not in copied_paths:
            copied_paths.add(str(relative_path))
            entries.append(entry)
    return entries


def _prepare_beat_this_entries(output_dir: Path, source_cache: Path | None) -> list[dict[str, object]]:
    import_prepared_model_files(source_cache, "beat-this", (BEAT_THIS_CHECKPOINT_SPECS[BEAT_THIS_CHECKPOINT],))
    invalid_files = invalid_beat_this_checkpoint_cache_files(BEAT_THIS_CHECKPOINT)
    if invalid_files:
        preload_beat_this_checkpoint(BEAT_THIS_CHECKPOINT)
    _raise_if_invalid("beat-this", invalid_beat_this_checkpoint_cache_files(BEAT_THIS_CHECKPOINT))
    expected_file = expected_beat_this_checkpoint_file(BEAT_THIS_CHECKPOINT)
    entry = _copy_to_bundle(
        output_dir,
        expected_file,
        Path("torch") / "hub" / "checkpoints" / expected_file.path.name,
    )
    entry["checkpoint"] = BEAT_THIS_CHECKPOINT
    return [entry]


def _prepare_crema_onnx_entries(output_dir: Path, source_cache: Path | None) -> list[dict[str, object]]:
    import_prepared_model_files(source_cache, "crema", CREMA_ARTIFACTS)
    if invalid_crema_onnx_files():
        ensure_crema_onnx_files()
    _raise_if_invalid("Crema ONNX", invalid_crema_onnx_files())
    relative_root = Path("crema") / "0.2.0" / MODEL_REVISION
    return [
        _copy_to_bundle(output_dir, expected_file, relative_root / expected_file.path.name)
        for expected_file in expected_crema_onnx_files()
    ]


def _copy_to_bundle(
    output_dir: Path,
    expected_file: ExpectedModelFile,
    relative_path: Path,
) -> dict[str, object]:
    destination = output_dir / relative_path
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(expected_file.path, destination)
    copied_expected = ExpectedModelFile(
        label=expected_file.label,
        path=destination,
        size=expected_file.size,
        sha256=expected_file.sha256,
    )
    _raise_if_invalid(expected_file.label, invalid_model_files((copied_expected,)))
    return {
        "label": expected_file.label,
        "file_name": expected_file.path.name,
        "relative_path": relative_path.as_posix(),
        "size": expected_file.size,
        "sha256": expected_file.sha256,
    }


def _raise_if_invalid(label: str, invalid_files: Iterable[object]) -> None:
    invalid_tuple = tuple(invalid_files)
    if invalid_tuple:
        raise RuntimeError(f"{label} cache remains invalid after preload")


if __name__ == "__main__":
    raise SystemExit(main())
