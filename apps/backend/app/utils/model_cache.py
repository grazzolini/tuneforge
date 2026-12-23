from __future__ import annotations

import json
import os
import re
import shutil
import stat
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
from http.client import HTTPException, HTTPMessage
from pathlib import Path
from typing import IO, BinaryIO
from urllib.parse import quote, urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener

from app.errors import JobCancelledError

MODEL_CATALOG = json.loads(Path(__file__).parents[1].joinpath("model-catalog.json").read_text())
MODEL_HUB = "https://huggingface.co/grazzolini/tuneforge-models"
MODEL_DOWNLOAD_TIMEOUT = 1800
MODEL_IO_TIMEOUT = 20


@dataclass(frozen=True)
class ExpectedModelFile:
    label: str
    path: Path
    size: int
    sha256: str
    managed: bool = False


@dataclass(frozen=True)
class InvalidModelFile:
    label: str
    path: Path
    reason: str
    expected_size: int | None = None
    actual_size: int | None = None


@dataclass(frozen=True)
class ModelArtifact:
    name: str
    size: int
    sha256: str
    url: str

    @classmethod
    def from_catalog(cls, entry: Mapping[str, str | int | None]) -> ModelArtifact:
        family = entry.get("family")
        name = entry.get("name")
        if (
            not isinstance(family, str)
            or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", family)
            or not isinstance(name, str)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._,()-]*", name)
        ):
            raise ValueError("Model catalog requires a valid family and filename.")
        revision = entry.get("mirror_revision")
        mirror_path = entry.get("mirror_path")
        expected_path = f"{family}/{name}"
        if (mirror_path is not None or revision is not None) and mirror_path != expected_path:
            raise ValueError("Model mirror path must match its family and filename.")
        url = str(entry["url"])
        if revision is not None:
            if not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{40}", revision):
                raise ValueError("Model mirror must use a verified immutable revision.")
            url = f"{MODEL_HUB}/resolve/{revision}/{quote(expected_path)}"
        return cls(name, int(str(entry["size"])), str(entry["sha256"]), url)


class ModelAcquisitionError(RuntimeError):
    def __init__(self, message: str, cache_status: str = "download_failed") -> None:
        super().__init__(message)
        self.cache_status = cache_status


def model_cache_root() -> Path:
    from app.config import get_settings

    return get_settings().cache_root / "models" / "v1"


def expected_model_files(
    family: str,
    artifacts: Sequence[ModelArtifact],
    *,
    family_root: Path | None = None,
) -> tuple[ExpectedModelFile, ...]:
    if not artifacts or any(
        Path(item.name).name != item.name or item.name in {".", ".."}
        or not re.fullmatch("[a-f0-9]{64}", item.sha256) or item.size <= 0
        for item in artifacts
    ):
        raise ValueError("Invalid model artifact catalog entry.")
    if len(artifacts) == 1:
        identity = artifacts[0].sha256
    else:
        manifest = "".join(
            f"{item.name}\t{item.size}\t{item.sha256}\n"
            for item in sorted(artifacts, key=lambda item: item.name)
        )
        identity = sha256(manifest.encode()).hexdigest()
    directory = (family_root or model_cache_root() / family) / identity
    return tuple(
        ExpectedModelFile(f"{family} {item.name}", directory / item.name, item.size, item.sha256, managed=True)
        for item in artifacts
    )


def install_model_files(
    family: str,
    artifacts: Sequence[ModelArtifact],
    *,
    family_root: Path | None = None,
    local_files: Mapping[str, Path] | None = None,
    is_cancelled: Callable[[], bool] | None = None,
) -> tuple[ExpectedModelFile, ...]:
    """Make one complete set visible after checking every file against its byte identity."""
    expected = expected_model_files(family, artifacts, family_root=family_root)
    destination = expected[0].path.parent
    _check_model_dirs(destination)
    _check_cancelled(is_cancelled)
    if not invalid_model_files(expected):
        return expected

    with model_install_lock(destination, is_cancelled):
        if not invalid_model_files(expected):
            return expected
        staging = destination.parent / f".{destination.name}.partial"
        _remove_staging(staging)
        staging.mkdir(mode=0o700)
        prior_invalid = {item.path for item in invalid_model_files(expected)}
        try:
            staged_identities = []
            for item, file in zip(artifacts, expected, strict=True):
                _check_cancelled(is_cancelled)
                candidate = staging / item.name
                if local_files is not None:
                    shutil.copyfile(local_files[item.name], candidate)
                elif file.path not in prior_invalid:
                    shutil.copyfile(file.path, candidate)
                else:
                    _download_model(item, candidate, is_cancelled)
                staged_file = ExpectedModelFile(file.label, candidate, file.size, file.sha256)
                if invalid_model_files((staged_file,)):
                    raise ModelAcquisitionError(
                        f"{file.label} failed size or SHA-256 verification.", "corrupt"
                    )
                with candidate.open("rb") as data:
                    os.fsync(data.fileno())
                staged_identities.append(_file_identity(candidate))
            _check_cancelled(is_cancelled)
            _remove_staging(destination)
            staging.replace(destination)
            _check_model_dirs(destination)
            if [_file_identity(item.path) for item in expected] != staged_identities:
                raise ModelAcquisitionError("Model cache failed byte verification after publication.", "corrupt")
        finally:
            _remove_staging(staging)
    return expected


@contextmanager
def model_install_lock(
    destination: Path, is_cancelled: Callable[[], bool] | None = None
) -> Iterator[None]:
    _check_model_dirs(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    lock_path = destination.parent / f".{destination.name}.lock"
    flags = os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(lock_path, flags, 0o600), "rb+") as lock:
        _lock_model_install(lock, is_cancelled)
        _check_model_dirs(destination)
        _check_cancelled(is_cancelled)
        yield


def _lock_model_install(lock: BinaryIO, is_cancelled: Callable[[], bool] | None) -> None:
    import fcntl

    expiry = time.monotonic() + MODEL_DOWNLOAD_TIMEOUT
    while True:
        _check_cancelled(is_cancelled)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except BlockingIOError as exc:
            if time.monotonic() >= expiry:
                raise ModelAcquisitionError("Model installation is busy. Retry the processing job.") from exc
            time.sleep(0.05)


def _remove_staging(path: Path) -> None:
    if path.is_symlink() or not path.is_dir():
        path.unlink(missing_ok=True)
    else:
        shutil.rmtree(path)


def _file_identity(path: Path) -> tuple[int, int, int, int]:
    info = path.lstat()
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def _check_model_dirs(destination: Path) -> None:
    # The destination, family, and versioned cache parents are private to the active profile.
    if any(path.is_symlink() for path in (destination, *tuple(destination.parents)[:4])):
        raise ModelAcquisitionError("The model cache path contains a symbolic link.")


def _check_cancelled(is_cancelled: Callable[[], bool] | None) -> None:
    if is_cancelled is not None and is_cancelled():
        raise JobCancelledError()


class _ModelRedirect(HTTPRedirectHandler):
    def redirect_request(
        self, req: Request, fp: IO[bytes], code: int, msg: str, headers: HTTPMessage, newurl: str
    ) -> Request | None:
        if urlparse(newurl).scheme != "https":
            raise ModelAcquisitionError("Model publisher redirected to an unsupported connection.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _download_model(item: ModelArtifact, destination: Path, cancelled: Callable[[], bool] | None) -> None:
    if urlparse(item.url).scheme != "https":
        raise ModelAcquisitionError("Model publisher must use HTTPS.")
    expiry = time.monotonic() + MODEL_DOWNLOAD_TIMEOUT
    failure = f"{item.name} could not be downloaded from its model publisher. Connect and retry."
    try:
        response = build_opener(_ModelRedirect()).open(item.url, timeout=MODEL_IO_TIMEOUT)
    except (OSError, HTTPException) as exc:
        raise ModelAcquisitionError(failure) from exc
    with response, destination.open("xb") as output:
        remaining = item.size + 1
        while remaining:
            _check_cancelled(cancelled)
            if time.monotonic() >= expiry:
                raise ModelAcquisitionError(failure)
            try:
                chunk = response.read1(min(1024 * 1024, remaining))
            except (OSError, HTTPException) as exc:
                raise ModelAcquisitionError(failure) from exc
            if not chunk:
                break
            output.write(chunk)
            remaining -= len(chunk)


@contextmanager
def verified_model_file(expected: ExpectedModelFile) -> Iterator[BinaryIO]:
    """Hold and verify the regular file that the weights-only loader will actually read."""
    _check_model_dirs(expected.path.parent)
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(expected.path, flags), "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size != expected.size:
            raise ModelAcquisitionError(f"{expected.label} has an invalid file size.", "corrupt")
        digest = sha256()
        while chunk := source.read(8 * 1024 * 1024):
            digest.update(chunk)
        if digest.hexdigest() != expected.sha256:
            raise ModelAcquisitionError(f"{expected.label} failed SHA-256 verification.", "corrupt")
        source.seek(0)
        yield source


def import_prepared_model_files(
    source_root: Path | None, family: str, artifacts: Sequence[ModelArtifact]
) -> bool:
    """Seed isolated packaging storage from an explicitly selected canonical cache."""
    if source_root is None:
        return False
    source = expected_model_files(family, artifacts, family_root=source_root / family)
    _check_model_dirs(source[0].path.parent)
    if invalid_model_files(source):
        return False
    install_model_files(family, artifacts, local_files={item.path.name: item.path for item in source})
    return True


def invalid_model_files(expected_files: Sequence[ExpectedModelFile]) -> tuple[InvalidModelFile, ...]:
    invalid_files = tuple(_invalid_model_file(expected_file) for expected_file in expected_files)
    return tuple(invalid_file for invalid_file in invalid_files if invalid_file is not None)


def format_invalid_model_files(invalid_files: Sequence[InvalidModelFile]) -> str:
    return "; ".join(
        f"{invalid_file.label}: {invalid_file.reason} at {invalid_file.path}"
        for invalid_file in invalid_files
    )


def sha256_file(path: Path) -> str:
    digest = sha256()
    with path.open("rb") as file:
        while chunk := file.read(1024 * 1024 * 8):
            digest.update(chunk)
    return digest.hexdigest()


def _invalid_model_file(expected_file: ExpectedModelFile) -> InvalidModelFile | None:
    try:
        if expected_file.managed:
            _check_model_dirs(expected_file.path.parent)
        if expected_file.path.is_symlink():
            return InvalidModelFile(expected_file.label, expected_file.path, "unsafe-symlink")
        is_file = expected_file.path.is_file()
    except (OSError, ModelAcquisitionError):
        return InvalidModelFile(
            label=expected_file.label,
            path=expected_file.path,
            reason="unreadable",
            expected_size=expected_file.size,
        )
    if not is_file:
        return InvalidModelFile(
            label=expected_file.label,
            path=expected_file.path,
            reason="missing",
            expected_size=expected_file.size,
        )

    try:
        actual_size = expected_file.path.stat().st_size
    except OSError:
        return InvalidModelFile(
            label=expected_file.label,
            path=expected_file.path,
            reason="unreadable",
            expected_size=expected_file.size,
        )
    if actual_size != expected_file.size:
        return InvalidModelFile(
            label=expected_file.label,
            path=expected_file.path,
            reason="size",
            expected_size=expected_file.size,
            actual_size=actual_size,
        )

    try:
        actual_sha256 = sha256_file(expected_file.path)
    except OSError:
        return InvalidModelFile(
            label=expected_file.label,
            path=expected_file.path,
            reason="unreadable",
            expected_size=expected_file.size,
            actual_size=actual_size,
        )
    if actual_sha256 != expected_file.sha256:
        return InvalidModelFile(
            label=expected_file.label,
            path=expected_file.path,
            reason="sha256",
            expected_size=expected_file.size,
            actual_size=actual_size,
        )
    return None
