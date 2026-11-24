from __future__ import annotations

import hashlib
import importlib.metadata
import json
import math
import os
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt

from app.engines.chord_labels import chord_label_to_segment
from app.utils.model_cache import (
    MODEL_CATALOG,
    ExpectedModelFile,
    InvalidModelFile,
    ModelArtifact,
    install_model_files,
    invalid_model_files,
)
from app.utils.model_cache import (
    expected_model_files as expected_artifact_files,
)

MODEL_REVISION = MODEL_CATALOG["crema"][0]["revision"]
CREMA_ARTIFACTS = tuple(ModelArtifact.from_catalog(item) for item in MODEL_CATALOG["crema"])
MODEL_FILENAME, STATE_FILENAME = (item.name for item in CREMA_ARTIFACTS)
MODEL_SHA256, STATE_SHA256 = (item.sha256 for item in CREMA_ARTIFACTS)
MODEL_SIZE, STATE_SIZE = (item.size for item in CREMA_ARTIFACTS)
_CLASSES_SHA256 = "e319b684db4725df87ab52c8c7b6df46508af23077c4b0a7dc662a6cbe6228c1"
_OUTPUTS = ("Identity:0", "Identity_1:0", "Identity_2:0", "Identity_3:0")
_OUTPUT_WIDTHS = (170, 12, 13, 13)
_PITCHES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
_DEGREES = ("1", "b2", "2", "b3", "3", "4", "b5", "5", "b6", "6", "b7", "7")
_QUALITY_INTERVALS = {
    "7": {0, 4, 7, 10}, "aug": {0, 4, 8}, "dim": {0, 3, 6}, "dim7": {0, 3, 6, 9},
    "hdim7": {0, 3, 6, 10}, "maj": {0, 4, 7}, "maj6": {0, 4, 7, 9},
    "maj7": {0, 4, 7, 11}, "min": {0, 3, 7}, "min6": {0, 3, 7, 9},
    "min7": {0, 3, 7, 10}, "minmaj7": {0, 3, 7, 11}, "sus2": {0, 2, 7},
    "sus4": {0, 5, 7},
}


def crema_onnx_cache_dir() -> Path:
    return expected_artifact_files("crema", CREMA_ARTIFACTS)[0].path.parent


def expected_model_files(root: Path | None = None) -> tuple[ExpectedModelFile, ...]:
    if root is None:
        return expected_artifact_files("crema", CREMA_ARTIFACTS)
    return tuple(
        ExpectedModelFile(f"Crema {item.name}", root / item.name, item.size, item.sha256)
        for item in CREMA_ARTIFACTS
    )


def invalid_crema_onnx_files(root: Path | None = None) -> tuple[InvalidModelFile, ...]:
    return invalid_model_files(expected_model_files(root))


def import_crema_onnx_model(source: Path, *, family_root: Path | None = None) -> None:
    if invalid_crema_onnx_files(source):
        raise RuntimeError("Crema ONNX import failed integrity verification.")
    install_model_files(
        "crema", CREMA_ARTIFACTS, family_root=family_root,
        local_files={item.name: source / item.name for item in CREMA_ARTIFACTS},
    )


def ensure_crema_onnx_files() -> tuple[Path, Path]:
    model, state = install_model_files("crema", CREMA_ARTIFACTS)
    return model.path, state.path


def load_runtime_state(path: Path) -> dict[str, Any]:
    try:
        state: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
        decoder = state["decoder"]
        preprocessing = state["preprocessing"]
        labels = decoder["labels"]
        transition = decoder["transition"]
        classes_sha256 = hashlib.sha256("\n".join(labels).encode()).hexdigest()
        valid = (
            state["schema_version"] == 1
            and state["source"]["name"] == "crema"
            and state["source"]["version"] == "0.2.0"
            and len(labels) == 170
            and classes_sha256 == decoder["classes_sha256"] == _CLASSES_SHA256
            and decoder["sample_rate"] == 44_100
            and decoder["hop_length"] == 4_096
            and transition["shape"] == [170, 170]
            and transition["encoding"] == "uniform-off-diagonal"
            and preprocessing["output_shape"] == [None, 216, 2]
        )
    except (KeyError, TypeError, ValueError, json.JSONDecodeError) as error:
        raise RuntimeError("Crema ONNX runtime state is invalid.") from error
    if not valid:
        raise RuntimeError("Crema ONNX runtime state is unsupported.")
    return state


def preprocess_audio(source_path: Path, state: dict[str, Any]) -> npt.NDArray[np.float32]:
    import librosa

    spec = state["preprocessing"]
    sample_rate = int(spec["sample_rate"])
    audio, native_sample_rate = librosa.load(source_path, sr=None, mono=True)
    if native_sample_rate != sample_rate:
        audio = librosa.resample(audio, orig_sr=native_sample_rate, target_sr=sample_rate)
    duration = librosa.get_duration(y=audio, sr=sample_rate)
    frames = int(librosa.time_to_frames(duration, sr=sample_rate, hop_length=int(spec["hop_length"])))
    channels = []
    for harmonic in spec["harmonics"]:
        cqt = librosa.cqt(
            audio,
            sr=sample_rate,
            hop_length=int(spec["hop_length"]),
            fmin=float(spec["fmin"]) * int(harmonic),
            n_bins=int(spec["octaves"]) * 12 * int(spec["oversample"]),
            bins_per_octave=12 * int(spec["oversample"]),
        )
        magnitude = np.abs(librosa.util.fix_length(cqt, size=frames, axis=-1))
        channels.append(librosa.amplitude_to_db(magnitude, ref=np.max).astype(np.float32))
    return np.transpose(np.asarray(channels, dtype=np.float32), (2, 1, 0))[np.newaxis, ...]


def run_inference(model_path: Path, features: npt.NDArray[np.float32]) -> tuple[npt.NDArray[np.float32], ...]:
    os.environ["ORT_DISABLE_TELEMETRY"] = "1"
    import onnxruntime as ort

    if hasattr(ort, "disable_telemetry_events"):
        ort.disable_telemetry_events()
    session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
    if [value.name for value in session.get_inputs()] != ["cqt_mag"]:
        raise RuntimeError("Crema ONNX model input does not match the pinned specification.")
    outputs = session.run(list(_OUTPUTS), {"cqt_mag": features})
    normalized = tuple(np.asarray(value[0], dtype=np.float32) for value in outputs)
    invalid_shape = any(
        value.ndim != 2 or value.shape[1] != width
        for value, width in zip(normalized, _OUTPUT_WIDTHS, strict=True)
    )
    if len(normalized) != 4 or invalid_shape:
        raise RuntimeError("Crema ONNX model outputs do not match the pinned specification.")
    return normalized


def _viterbi(probabilities: npt.NDArray[np.float32], state: dict[str, Any]) -> npt.NDArray[np.int64]:
    count = probabilities.shape[1]
    transition = state["decoder"]["transition"]
    matrix = np.full((count, count), transition["off_diagonal"], dtype=np.float64)
    np.fill_diagonal(matrix, transition["diagonal"])
    tiny = np.finfo(probabilities.dtype).tiny
    log_prob = np.log(probabilities + tiny) - math.log(1.0 / count)
    log_transition = np.log(matrix + tiny)
    values = np.zeros(probabilities.shape, dtype=np.float64)
    pointers = np.zeros(probabilities.shape, dtype=np.int64)
    values[0] = log_prob[0] + math.log(1.0 / count)
    for frame in range(1, probabilities.shape[0]):
        candidates = values[frame - 1][:, np.newaxis] + log_transition
        pointers[frame] = np.argmax(candidates, axis=0)
        values[frame] = log_prob[frame] + candidates[pointers[frame], np.arange(count)]
    path = np.zeros(probabilities.shape[0], dtype=np.int64)
    path[-1] = int(np.argmax(values[-1]))
    for frame in range(probabilities.shape[0] - 2, -1, -1):
        path[frame] = pointers[frame + 1, path[frame + 1]]
    return path


def decode_timeline(
    tag: npt.NDArray[np.float32], bass: npt.NDArray[np.float32], state: dict[str, Any]
) -> list[dict[str, Any]]:
    labels = state["decoder"]["labels"]
    hop = int(state["decoder"]["hop_length"])
    sample_rate = int(state["decoder"]["sample_rate"])
    path = _viterbi(tag, state)
    changes = np.where(path[1:] != path[:-1])[0]
    ends = np.unique(np.append(changes, len(path)))
    lengths = np.diff(np.append(-1, ends))
    starts = np.cumsum(np.append(0, lengths))[:-1]
    timeline: list[dict[str, Any]] = []
    for start, length in zip(starts, lengths, strict=True):
        end = int(start + length)
        label_index = int(path[start])
        label = labels[label_index]
        confidence = float(np.mean(tag[start : end + 1, label_index]))
        if label not in {"N", "X"}:
            root, quality = label.split(":", 1)
            stabilized = np.maximum(bass[start : end + 1], np.finfo(np.float32).tiny)
            bass_index = int(np.argmax(np.exp(np.mean(np.log(stabilized), axis=0))))
            relative = (bass_index - _PITCHES.index(root)) % 12 if bass_index < 12 else 0
            if relative and relative in _QUALITY_INTERVALS[quality]:
                label = f"{label}/{_DEGREES[relative]}"
        timeline.append(chord_label_to_segment(
            label,
            start_seconds=float(start * hop / sample_rate),
            end_seconds=float(end * hop / sample_rate),
            confidence=round(confidence, 3),
        ))
    return timeline


def detect_crema_onnx_timeline(source_path: Path) -> list[dict[str, Any]]:
    try:
        model_path, state_path = ensure_crema_onnx_files()
    except RuntimeError:
        raise
    except Exception as error:
        raise RuntimeError("Crema ONNX model preparation failed.") from error
    try:
        state = load_runtime_state(state_path)
    except RuntimeError:
        raise
    except Exception as error:
        raise RuntimeError("Crema ONNX runtime state could not be loaded.") from error
    try:
        features = preprocess_audio(source_path, state)
    except Exception as error:
        raise RuntimeError("Crema ONNX audio preprocessing failed.") from error
    try:
        tag, _pitch, _root, bass = run_inference(model_path, features)
    except Exception as error:
        raise RuntimeError("Crema ONNX inference failed.") from error
    try:
        return decode_timeline(tag, bass, state)
    except Exception as error:
        raise RuntimeError("Crema ONNX timeline decoding failed.") from error


def crema_onnx_metadata() -> dict[str, Any]:
    return {
        "backend_id": "crema-advanced",
        "implementation": "crema-onnx",
        "source_crema_version": "0.2.0",
        "model_revision": MODEL_REVISION,
        "model_sha256": MODEL_SHA256,
        "runtime_state_sha256": STATE_SHA256,
        "onnxruntime_version": importlib.metadata.version("onnxruntime"),
        "provider": "CPUExecutionProvider",
    }
