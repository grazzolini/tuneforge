from __future__ import annotations

import errno
import io
import urllib.error
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from threading import Event
from types import SimpleNamespace

import pytest

from app.config import get_settings
from app.engines.beat_this import BEAT_THIS_CHECKPOINT_SPECS
from app.engines.lyrics import WHISPER_MODEL_CACHE_SPECS
from app.errors import JobCancelledError
from app.utils import model_cache as cache


def artifact(name: str, payload: bytes, url: str = "https://publisher.invalid/model") -> cache.ModelArtifact:
    return cache.ModelArtifact(name, len(payload), sha256(payload).hexdigest(), url)


def respond(monkeypatch: pytest.MonkeyPatch, handler) -> None:
    monkeypatch.setattr(cache, "build_opener", lambda *_args: SimpleNamespace(open=handler))


def test_current_profiles_never_read_legacy_weights_and_warm_install_is_offline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    item = artifact("model.ckpt", b"verified input")
    legacy = tmp_path / "legacy"
    monkeypatch.setenv("TORCH_HOME", str(legacy))
    monkeypatch.setenv("HF_HUB_CACHE", str(legacy))
    monkeypatch.setenv("TUNEFORGE_LYRICS_CACHE_DIR", str(legacy))
    legacy.mkdir()
    source = legacy / item.name
    source.write_bytes(b"verified input")
    calls = []
    respond(monkeypatch, lambda url, **_kwargs: calls.append(url) or io.BytesIO(b"verified input"))

    first = cache.install_model_files("beat-this", (item,))[0].path
    assert first == get_settings().data_root / "cache/models/v1/beat-this" / item.sha256 / item.name
    assert cache.install_model_files("beat-this", (item,))[0].path == first
    assert calls == [item.url]
    assert source.read_bytes() == b"verified input"

    monkeypatch.setenv("TUNEFORGE_DATA_DIR", str(tmp_path / "independent-test-profile"))
    get_settings.cache_clear()
    second = cache.install_model_files("beat-this", (item,))[0].path
    assert second != first
    assert second.read_bytes() == first.read_bytes()
    assert calls == [item.url, item.url]


@pytest.mark.parametrize(("catalog_key", "variant", "revision"), [
    ("beat_this", "small0", "f5cfd87ab694bb7759669d76beedcbd439b8057f"),
    ("beat_this", "final0", "f563717b82884968b6ea0ae58e15fa8241280fa9"),
    *(
        (
            "whisper", variant,
            "34e945f6be37a6196fd4c15c34dbf73c109fb31a" if variant in {"large-v3-turbo", "small", "base"}
            else "642bfdfb40e81893d47de640bc86b5a32b3a4f7e",
        )
        for variant in cache.MODEL_CATALOG["whisper"]
    ),
])
def test_desktop_runtime_uses_published_models_with_the_same_cache_identity(
    catalog_key: str, variant: str, revision: str,
) -> None:
    entry = cache.MODEL_CATALOG[catalog_key][variant]
    original = cache.ModelArtifact.from_catalog({**entry, "mirror_revision": None})
    runtime_specs = {"beat_this": BEAT_THIS_CHECKPOINT_SPECS, "whisper": WHISPER_MODEL_CACHE_SPECS}
    promoted = runtime_specs[catalog_key][variant]
    family = catalog_key.replace("_", "-")

    assert original.url == entry["url"]
    assert promoted.url == f"https://huggingface.co/grazzolini/tuneforge-models/resolve/{revision}/{family}/{original.name}"
    assert cache.expected_model_files(family, (original,)) == cache.expected_model_files(family, (promoted,))


@pytest.mark.parametrize("mirror_path", [
    None,
    "whisper-priority/base.pt",
    "whisper-additional/base.pt",
    "whisper/../base.pt",
    "whisper/small.pt",
])
def test_promoted_mirror_requires_the_catalog_family_path(mirror_path: str | None) -> None:
    entry = cache.MODEL_CATALOG["whisper"]["base"]
    with pytest.raises(ValueError, match="family and filename"):
        cache.ModelArtifact.from_catalog({
            **entry, "mirror_path": mirror_path, "mirror_revision": "a" * 40,
        })


@pytest.mark.parametrize(("field", "value"), [
    ("family", "../unexpected"),
    ("name", "../model.bin"),
])
def test_converted_catalog_assets_require_safe_families_and_filenames(field: str, value: str) -> None:
    for entry in (cache.MODEL_CATALOG["android"]["beat_this"], *cache.MODEL_CATALOG["crema"]):
        with pytest.raises(ValueError, match="catalog requires a valid family and filename"):
            cache.ModelArtifact.from_catalog({**entry, field: value})


@pytest.mark.parametrize("failure", [b"bad!", urllib.error.URLError("fixture offline")])
def test_failed_attempt_has_one_source_and_retry_repairs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failure: bytes | Exception
) -> None:
    upstream = "https://publisher.invalid/exact"
    entry = {
        "name": "model.bin", "url": upstream, "sha256": sha256(b"good").hexdigest(),
        "size": 4, "family": "models", "mirror_revision": "a" * 40, "mirror_path": "models/model.bin",
    }
    item = cache.ModelArtifact.from_catalog(entry)
    expected = cache.expected_model_files("models", (item,))[0]
    calls = []

    def open_model(url: str, **_kwargs):
        calls.append(url)
        if len(calls) == 1:
            if isinstance(failure, Exception):
                raise failure
            return io.BytesIO(failure)
        return io.BytesIO(b"good")

    respond(monkeypatch, open_model)
    with pytest.raises(cache.ModelAcquisitionError):
        cache.install_model_files("models", (item,))
    assert not expected.path.exists()
    assert not list(expected.path.parent.parent.glob("*.partial"))
    assert calls == [item.url]
    assert item.url != upstream
    assert cache.install_model_files("models", (item,))[0].path.read_bytes() == b"good"
    assert calls == [item.url, item.url]


def test_simultaneous_installers_publish_the_complete_group_once(monkeypatch: pytest.MonkeyPatch) -> None:
    payloads = {"layout.json": b"abcd", "model.bin": b"12345"}
    specs = tuple(artifact(name, contents) for name, contents in payloads.items())
    entered = Event()
    proceed = Event()
    calls = []

    def stage(item, destination, _cancelled):
        calls.append(item.name)
        destination.write_bytes(payloads[item.name])
        if item.name == "layout.json":
            entered.set()
            assert proceed.wait(3)

    monkeypatch.setattr(cache, "_download_model", stage)
    expected = cache.expected_model_files("ensemble", specs)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(cache.install_model_files, "ensemble", specs)
        assert entered.wait(3)
        second = pool.submit(cache.install_model_files, "ensemble", specs)
        try:
            assert all(not item.path.exists() for item in expected)
        finally:
            proceed.set()
        assert first.result(timeout=5) == second.result(timeout=5) == expected

    assert calls == list(payloads)
    assert {item.path.name: item.path.read_bytes() for item in expected} == payloads


def test_cancelled_group_discards_staged_files_and_recovers_on_retry(monkeypatch: pytest.MonkeyPatch) -> None:
    specs = (artifact("a.bin", b"one"), artifact("b.bin", b"two"))
    stop = Event()
    expected = cache.expected_model_files("ensemble", specs)
    # Simulate process interruption after creating a staging directory.
    parent = expected[0].path.parent
    old_staging = parent.with_name(f".{parent.name}.partial")
    old_staging.mkdir(parents=True)
    (old_staging / "unexpected").write_bytes(b"incomplete")

    def interrupt(item, destination, _cancelled):
        destination.write_bytes(b"one")
        stop.set()

    monkeypatch.setattr(cache, "_download_model", interrupt)
    with pytest.raises(JobCancelledError):
        cache.install_model_files("ensemble", specs, is_cancelled=stop.is_set)
    assert not parent.exists()
    assert not old_staging.exists()

    stop.clear()
    payloads = {"a.bin": b"one", "b.bin": b"two"}
    monkeypatch.setattr(
        cache, "_download_model",
        lambda item, destination, _cancelled: destination.write_bytes(payloads[item.name]),
    )
    assert cache.install_model_files("ensemble", specs, is_cancelled=stop.is_set) == expected
    assert {item.path.name: item.path.read_bytes() for item in expected} == payloads


def test_package_seed_uses_only_verified_read_only_source(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    item = artifact("a.bin", b"one")
    source_root = tmp_path / "prewarm"
    [source] = cache.expected_model_files("fixture", (item,), family_root=source_root / "fixture")
    source.path.parent.mkdir(parents=True)
    source.path.write_bytes(b"one")
    respond(monkeypatch, lambda *_args, **_kwargs: pytest.fail("seed must stay offline"))
    assert cache.import_prepared_model_files(source_root, "fixture", (item,))
    [staged] = cache.install_model_files("fixture", (item,))
    assert staged.path.read_bytes() == source.path.read_bytes() == b"one"
    assert staged.path != source.path


def test_whisper_local_disk_full_never_becomes_a_network_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.engines import lyrics
    from app.errors import AppError

    item = artifact("test.pt", b"one")
    monkeypatch.setitem(lyrics.WHISPER_MODEL_CACHE_SPECS, "fixture", item)
    respond(monkeypatch, lambda _url, **_kwargs: io.BytesIO(b"one"))
    original_open = Path.open

    def open_file(path, mode="r", *args, **kwargs):
        if mode == "xb" and path.name == item.name:
            raise OSError(errno.ENOSPC, "synthetic filesystem full")
        return original_open(path, mode, *args, **kwargs)

    monkeypatch.setattr(Path, "open", open_file)
    with pytest.raises(AppError) as captured:
        lyrics._load_verified_whisper(object(), "fixture", "cpu", tmp_path / "whisper")
    assert captured.value.details["cache_status"] == "storage_full"
    assert "Free up space" in captured.value.details["remediation"]
