from __future__ import annotations

import queue
import shutil
import threading
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from subprocess import Popen, TimeoutExpired
from typing import Any, Literal, cast
from uuid import uuid4

from sqlalchemy import case, func, select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import Session, sessionmaker

from app.dependency_diagnostics import safe_dependency_remediation
from app.engines.audio_encoding import (
    DurableAudioFormat,
    encode_audio,
    require_encoding_available,
    validate_audio_file,
)
from app.errors import AppError, JobCancelledError
from app.models import Artifact, ChordTimeline, Job, LyricsTranscript, Project, utcnow
from app.runtime_status import (
    JobRuntimeEvent,
    JobRuntimeStage,
    runtime_event_from_payload,
    safe_runtime_detail,
    safe_runtime_device,
    safe_runtime_label,
)
from app.schemas import (
    AnalysisRequest,
    BulkJobRequest,
    BulkJobSkipReason,
    ChordRequest,
    DrumSubstemsRequest,
    LyricsGenerateRequest,
    ProjectImportRequest,
    StemRequest,
    VocalSubstemsRequest,
)
from app.services.analysis import analyze_project
from app.services.beat_backends import (
    beat_backend_runtime_device,
    recommended_beat_backend,
    require_beat_backend,
    resolve_import_beat_backend,
)
from app.services.chord_backends import FAST_CHORD_BACKEND_ID, chord_backend_runtime_device, resolve_chord_backend
from app.services.chords import detect_project_chords, project_chord_detection_source
from app.services.drum_substems import (
    generate_drum_substems,
    guard_parent_rebuild,
    validate_drum_refinement_request,
)
from app.services.lyrics import generate_project_lyrics
from app.services.project_storage import queue_project_storage_reconciliation
from app.services.projects import get_mutable_project, get_project
from app.services.section_detection import (
    generate_section_analysis,
    require_section_detection,
    section_inputs,
    sections_unavailable_reason,
)
from app.services.stem_models import (
    DEFAULT_STEM_MODEL_ID,
    DURABLE_AUDIO_ARTIFACT_TYPES,
    STEM_ARTIFACT_TYPES,
    TWO_STEMS_MODEL_ID,
    resolve_stem_model,
    resolve_stem_model_id,
    stem_runtime_support,
)
from app.services.stems import generate_stems, resolve_stem_source_artifact
from app.services.transformations import (
    build_preview_plan,
    build_single_transform_plan,
    execute_transform_plan,
    export_artifacts,
)
from app.services.vocal_audio_conversion import convert_vocal_audio_groups
from app.services.vocal_substems import (
    generate_vocal_substems,
    guard_vocal_parent_rebuild,
    validate_vocal_refinement_request,
)
from app.utils.hashing import file_sha256
from app.utils.ids import new_id


@dataclass(frozen=True)
class JobExecutionResult:
    artifact_ids: list[str]
    runtime_device: str | None = None
    export_result: dict[str, Any] | None = None
    uncommitted_directory: Path | None = None


@dataclass(frozen=True, slots=True)
class ListedJobs:
    jobs: list[Job]
    total: int


JobHandler = Callable[["JobExecutionContext", Session, Job], JobExecutionResult]
JobSortBy = Literal["activity", "created_at", "started_at", "updated_at", "status"]
JobSortOrder = Literal["asc", "desc"]
JobTimestampSortBy = Literal["created_at", "started_at", "updated_at"]
BulkActivityJobType = Literal[
    "analyze", "chords", "lyrics", "stems", "drum_substems", "vocal_substems", "convert_audio", "sections",
]
BulkActivityJobSkipReason = BulkJobSkipReason
ProjectActivityJobPayload = (
    AnalysisRequest | ChordRequest | LyricsGenerateRequest | StemRequest | DrumSubstemsRequest
    | VocalSubstemsRequest | dict[str, Any]
)

_ACTIVE_JOB_STATUSES = ("pending", "running")
_BULK_ACTIVITY_JOB_TYPES = frozenset({"analyze", "chords", "lyrics", "stems", "convert_audio", "sections"})
_CONVERSION_BATCH_CREATION_LOCK = threading.Lock()
_TERMINAL_JOB_STATUSES = ("completed", "cancelled", "failed")
_PROCESS_TERMINATION_GRACE_SECONDS = 1.0
_RUNTIME_UNSET = object()
_QUEUED_STAGE_LABEL = "Waiting to start."
_PREPARING_STAGE_LABELS = {
    "analyze": "Preparing analysis.",
    "chords": "Preparing chord detection.",
    "lyrics": "Preparing lyrics transcription.",
    "preview": "Preparing preview mix.",
    "retune": "Preparing pitch adjustment.",
    "transpose": "Preparing pitch adjustment.",
    "stems": "Preparing stem separation.",
    "drum_substems": "Preparing drum refinement.",
    "vocal_substems": "Preparing vocal refinement.",
    "export": "Preparing export.",
}


def _as_sentence(value: str) -> str:
    stripped = value.strip()
    return stripped if stripped.endswith((".", "!", "?")) else f"{stripped}."


def _job_error_message(exc: AppError) -> str:
    message = exc.message.strip() or "Job failed."
    remediation = safe_dependency_remediation(exc.details)
    if remediation is None or "next:" in message.lower():
        return message
    return f"{_as_sentence(message)} Next: {_as_sentence(remediation)}"


@dataclass(frozen=True, slots=True)
class BulkActivityJobSkippedProject:
    project_id: str
    project_name: str
    reason: BulkActivityJobSkipReason


@dataclass(frozen=True, slots=True)
class BulkActivityJobCreationResult:
    jobs: list[Job]
    total_projects: int
    skipped: list[BulkActivityJobSkippedProject]


def _job_activity_tie_breakers() -> tuple[Any, ...]:
    running_timestamp = case(
        (Job.status == "running", func.coalesce(Job.started_at, Job.created_at)),
        else_=None,
    )
    running_id = case((Job.status == "running", Job.id), else_=None)
    pending_created_at = case((Job.status == "pending", Job.created_at), else_=None)
    pending_id = case((Job.status == "pending", Job.id), else_=None)
    terminal_timestamp = case(
        (Job.status.in_(_TERMINAL_JOB_STATUSES), func.coalesce(Job.completed_at, Job.updated_at)),
        else_=None,
    )
    terminal_id = case((Job.status.in_(_TERMINAL_JOB_STATUSES), Job.id), else_=None)
    return (
        running_timestamp.asc(),
        running_id.asc(),
        pending_created_at.asc(),
        pending_id.asc(),
        terminal_timestamp.desc(),
        terminal_id.desc(),
        Job.updated_at.desc(),
        Job.id.desc(),
    )


def _job_ordering() -> tuple[Any, ...]:
    status_rank = case(
        (Job.status == "running", 0),
        (Job.status == "pending", 1),
        (Job.status.in_(_TERMINAL_JOB_STATUSES), 2),
        else_=3,
    )
    return (status_rank.asc(), *_job_activity_tie_breakers())


def _job_timestamp_ordering(sort_by: JobTimestampSortBy, sort_order: JobSortOrder | None) -> tuple[Any, ...]:
    timestamp_column: Any
    if sort_by == "created_at":
        timestamp_column = Job.created_at
    elif sort_by == "started_at":
        timestamp_column = Job.started_at
    else:
        timestamp_column = Job.updated_at
    direction = sort_order or "desc"
    timestamp_ordering = timestamp_column.asc() if direction == "asc" else timestamp_column.desc()
    return (timestamp_column.is_(None).asc(), timestamp_ordering, Job.id.asc())


def _job_status_ordering(sort_order: JobSortOrder | None) -> tuple[Any, ...]:
    status_rank = case(
        (Job.status == "running", 0),
        (Job.status == "pending", 1),
        (Job.status == "completed", 2),
        (Job.status == "cancelled", 3),
        (Job.status == "failed", 4),
        else_=5,
    )
    status_ordering = status_rank.desc() if sort_order == "desc" else status_rank.asc()
    return (status_ordering, *_job_activity_tie_breakers())


def _list_jobs_ordering(sort_by: JobSortBy, sort_order: JobSortOrder | None) -> tuple[Any, ...]:
    if sort_by == "activity":
        if sort_order is not None:
            raise AppError(
                "INVALID_REQUEST",
                "sort_order is not valid when sort_by is activity.",
                status_code=422,
            )
        return _job_ordering()
    if sort_by == "status":
        return _job_status_ordering(sort_order)
    if sort_by == "created_at":
        return _job_timestamp_ordering("created_at", sort_order)
    if sort_by == "started_at":
        return _job_timestamp_ordering("started_at", sort_order)
    return _job_timestamp_ordering("updated_at", sort_order)


def list_jobs(
    session: Session,
    *,
    limit: int,
    offset: int,
    statuses: Sequence[str] | None = None,
    project_id: str | None = None,
    search: str | None = None,
    sort_by: JobSortBy = "activity",
    sort_order: JobSortOrder | None = None,
) -> ListedJobs:
    filters: list[Any] = []
    status_filters = tuple(statuses or ())
    if status_filters:
        filters.append(Job.status.in_(status_filters))
    if project_id is not None:
        filters.append(Job.project_id == project_id)
    normalized_search = (search or "").strip().lower()
    search_projects = bool(normalized_search)
    if search_projects:
        filters.append(func.lower(Project.display_name).contains(normalized_search, autoescape=True))

    total_statement = select(func.count()).select_from(Job)
    jobs_statement = select(Job)
    if search_projects:
        total_statement = total_statement.join(Project, Project.id == Job.project_id)
        jobs_statement = jobs_statement.join(Project, Project.id == Job.project_id)
    if filters:
        total_statement = total_statement.where(*filters)
        jobs_statement = jobs_statement.where(*filters)

    total = session.scalar(total_statement) or 0
    jobs = list(
        session.scalars(
            jobs_statement.order_by(*_list_jobs_ordering(sort_by, sort_order)).limit(limit).offset(offset)
        )
    )
    return ListedJobs(jobs=jobs, total=total)


def validate_bulk_activity_job_type(job_type: str) -> BulkActivityJobType:
    if job_type not in _BULK_ACTIVITY_JOB_TYPES:
        raise AppError(
            "INVALID_REQUEST",
            "Unsupported bulk job type.",
            status_code=422,
            details={"supported_job_types": sorted(_BULK_ACTIVITY_JOB_TYPES)},
        )
    return cast(BulkActivityJobType, job_type)


def create_import_jobs(
    session: Session, runner: InProcessJobRunner, *, project: Project, request: ProjectImportRequest,
) -> list[Job]:
    """Build pending jobs in the import transaction. Dispatch only after commit."""
    beat = resolve_import_beat_backend(request.beat_backend if "beat_backend" in request.model_fields_set else None)
    chord = resolve_chord_backend(request.chord_backend)
    fallback_from = request.chord_backend_fallback_from
    if not chord.availability().available:
        fallback_from = fallback_from or chord.id
        chord = resolve_chord_backend(FAST_CHORD_BACKEND_ID, require_available=True)
    stem = resolve_stem_model_id(request.stem_model)
    if not stem_runtime_support(stem).available:
        stem = resolve_stem_model_id(None)
    jobs: list[Job] = []

    def add(kind: BulkActivityJobType, payload: ProjectActivityJobPayload) -> None:
        jobs.append(_create_project_activity_job(
            session, runner, project=project, job_type=kind, payload=payload,
        ))

    add("analyze", AnalysisRequest(include_tempo=False, force=False, beat_backend=beat))
    stems_supported = stem_runtime_support(stem).available
    if stems_supported:
        add("stems", StemRequest(
            mode="stems", stem_model=stem, output_format=request.output_format, force=False,
            chord_backend=chord.id, chord_backend_fallback_from=fallback_from, overwrite_chord_edits=False,
        ))
    add("chords", ChordRequest(backend=chord.id, backend_fallback_from=fallback_from, force=False))
    add("lyrics", LyricsGenerateRequest(force=False))
    if stems_supported and stem == DEFAULT_STEM_MODEL_ID and sections_unavailable_reason() is None:
        add("sections", {})
    return jobs


def _require_analysis_backend(payload: AnalysisRequest | BulkJobRequest) -> None:
    if "beat_backend" not in payload.model_fields_set:
        payload.beat_backend = recommended_beat_backend()
    require_beat_backend(payload.beat_backend)


def create_project_activity_job(
    session: Session,
    runner: InProcessJobRunner,
    *,
    project_id: str,
    job_type: BulkActivityJobType,
    payload: ProjectActivityJobPayload,
) -> Job:
    project = get_mutable_project(session, project_id)
    if job_type == "analyze" and isinstance(payload, AnalysisRequest):
        _require_analysis_backend(payload)
    job = _create_project_activity_job(session, runner, project=project, job_type=job_type, payload=payload)
    session.commit()
    session.refresh(job)
    runner.enqueue(job.id)
    return job


def create_bulk_activity_jobs(
    session: Session,
    runner: InProcessJobRunner,
    *,
    payload: BulkJobRequest,
) -> BulkActivityJobCreationResult:
    validated_job_type = validate_bulk_activity_job_type(payload.job_type)
    if validated_job_type == "sections":
        require_section_detection()
    if validated_job_type == "analyze":
        _require_analysis_backend(payload)
    if validated_job_type == "convert_audio":
        with _CONVERSION_BATCH_CREATION_LOCK:
            return _create_bulk_activity_jobs_locked(
                session,
                runner,
                payload=payload,
                validated_job_type=validated_job_type,
            )
    return _create_bulk_activity_jobs_locked(
        session,
        runner,
        payload=payload,
        validated_job_type=validated_job_type,
    )


def _create_bulk_activity_jobs_locked(
    session: Session,
    runner: InProcessJobRunner,
    *,
    payload: BulkJobRequest,
    validated_job_type: BulkActivityJobType,
) -> BulkActivityJobCreationResult:
    if validated_job_type in {"stems", "convert_audio"}:
        require_encoding_available(payload.output_format)
    if validated_job_type == "convert_audio" and _has_active_conversion_batch(session):
        raise AppError(
            "CONVERSION_BATCH_ACTIVE",
            "A durable audio conversion batch is already active.",
            status_code=409,
        )
    projects = list(
        session.scalars(
            select(Project)
            .where(Project.sync_status != "deleted")
            .order_by(Project.updated_at.desc(), Project.id.desc())
        )
    )
    created_jobs: list[Job] = []
    skipped: list[BulkActivityJobSkippedProject] = []
    for project in projects:
        if _has_active_project_job(session, project_id=project.id, job_type=validated_job_type):
            skipped.append(
                BulkActivityJobSkippedProject(
                    project_id=project.id,
                    project_name=project.display_name,
                    reason="active_job",
                )
            )
            continue
        if not project.sync_editable:
            skipped.append(
                BulkActivityJobSkippedProject(
                    project_id=project.id,
                    project_name=project.display_name,
                    reason="locked",
                )
            )
            continue
        try:
            project_jobs: list[Job] = []
            job_payloads = _bulk_activity_job_payloads(
                session,
                project=project,
                request=payload,
                job_type=validated_job_type,
            )
            if not job_payloads:
                skipped.append(
                    BulkActivityJobSkippedProject(
                        project_id=project.id,
                        project_name=project.display_name,
                        reason="already_target_format",
                    )
                )
                continue
            for job_payload in job_payloads:
                job = _create_project_activity_job(
                    session,
                    runner,
                    project=project,
                    job_type=validated_job_type,
                    payload=job_payload,
                )
                session.flush()
                project_jobs.append(job)
            session.commit()
            for job in project_jobs:
                session.refresh(job)
            created_jobs.extend(project_jobs)
        except AppError as exc:
            session.rollback()
            if exc.code == "PROJECT_SYNC_LOCKED":
                reason: BulkActivityJobSkipReason = "locked"
            elif exc.code == "NO_EXISTING_STEMS":
                reason = "no_existing_stems"
            elif validated_job_type == "sections" and exc.code in {"SECTION_STEMS_REQUIRED", "SECTION_STEMS_MISMATCH"}:
                reason = "section_stems_required"
            elif validated_job_type == "sections" and exc.code == "SECTION_STEMS_BUSY":
                reason = "section_stems_busy"
            elif validated_job_type == "sections" and exc.code in {"ARTIFACT_NOT_FOUND", "SECTION_INPUT_UNREADABLE"}:
                reason = "section_inputs_unavailable"
            else:
                reason = "creation_failed"
            skipped.append(
                BulkActivityJobSkippedProject(
                    project_id=project.id,
                    project_name=project.display_name,
                    reason=reason,
                )
            )

    for job in created_jobs:
        runner.enqueue(job.id)

    return BulkActivityJobCreationResult(
        jobs=created_jobs,
        total_projects=len(projects),
        skipped=skipped,
    )


def _has_active_project_job(session: Session, *, project_id: str, job_type: BulkActivityJobType) -> bool:
    return (
        session.scalar(
            select(Job.id)
            .where(
                Job.project_id == project_id,
                Job.type == job_type,
                Job.status.in_(_ACTIVE_JOB_STATUSES),
            )
            .limit(1)
        )
        is not None
    )


def _has_active_conversion_batch(session: Session) -> bool:
    return session.scalar(
        select(Job.id).where(Job.type == "convert_audio", Job.status.in_(_ACTIVE_JOB_STATUSES)).limit(1)
    ) is not None


def _bulk_activity_job_payloads(
    session: Session,
    *,
    project: Project,
    request: BulkJobRequest,
    job_type: BulkActivityJobType,
) -> list[ProjectActivityJobPayload]:
    if job_type == "sections":
        section_inputs(session, project, hash_files=False)
        return [{}]
    if job_type == "convert_audio":
        artifacts = session.scalars(
            select(Artifact)
            .where(
                Artifact.project_id == project.id,
                Artifact.type.in_(tuple(DURABLE_AUDIO_ARTIFACT_TYPES)),
                func.lower(Artifact.format) != request.output_format,
            )
            .order_by(Artifact.created_at.asc(), Artifact.id.asc())
        )
        snapshots = [
            {
                "artifact_id": artifact.id,
                "content_sha256": artifact.content_sha256,
                "format": artifact.format,
                "updated_at": artifact.updated_at.isoformat(),
            }
            for artifact in artifacts
        ]
        return [{"output_format": request.output_format, "artifacts": snapshots}] if snapshots else []
    if job_type == "stems":
        source_artifact_ids = _existing_stem_source_artifact_ids(session, project_id=project.id)
        if not source_artifact_ids:
            raise AppError("NO_EXISTING_STEMS", "Project has no existing stems to refresh.")
        return [
            StemRequest(
                mode="stems",
                output_format=request.output_format,
                force=True,
                source_artifact_id=source_artifact_id,
                stem_model=request.stem_model,
                chord_backend=request.chord_backend or "default",
                chord_backend_fallback_from=request.chord_backend_fallback_from,
                overwrite_chord_edits=False,
            )
            for source_artifact_id in source_artifact_ids
        ]
    return [_default_bulk_activity_job_payload(job_type, request=request)]


def _default_bulk_activity_job_payload(
    job_type: BulkActivityJobType,
    *,
    request: BulkJobRequest,
) -> ProjectActivityJobPayload:
    if job_type == "analyze":
        return AnalysisRequest(include_tempo=False, force=True, beat_backend=request.beat_backend)
    if job_type == "chords":
        return ChordRequest(
            backend=request.chord_backend or "default",
            backend_fallback_from=request.chord_backend_fallback_from,
            force=True,
            overwrite_user_edits=True,
        )
    if job_type == "lyrics":
        return LyricsGenerateRequest(force=True)
    raise AppError("INVALID_REQUEST", "Job payload does not match job type.", status_code=422)


def _existing_stem_source_artifact_ids(session: Session, *, project_id: str) -> list[str]:
    seen: set[str] = set()
    source_artifact_ids: list[str] = []
    stmt = (
        select(Artifact)
        .where(
            Artifact.project_id == project_id,
            Artifact.type.in_(tuple(STEM_ARTIFACT_TYPES)),
        )
        .order_by(Artifact.created_at.asc(), Artifact.id.asc())
    )
    for artifact in session.scalars(stmt):
        source_artifact_id = artifact.metadata_json.get("source_artifact_id")
        if not isinstance(source_artifact_id, str) or source_artifact_id in seen:
            continue
        seen.add(source_artifact_id)
        source_artifact_ids.append(source_artifact_id)
    return source_artifact_ids


def _create_project_activity_job(
    session: Session,
    runner: InProcessJobRunner,
    *,
    project: Project,
    job_type: BulkActivityJobType,
    payload: ProjectActivityJobPayload,
) -> Job:
    job_payload = _project_activity_job_payload(session, project=project, job_type=job_type, payload=payload)
    return runner.create_job(
        session,
        project_id=project.id,
        job_type=job_type,
        payload=job_payload,
    )


def _project_activity_job_payload(
    session: Session,
    *,
    project: Project,
    job_type: BulkActivityJobType,
    payload: ProjectActivityJobPayload,
) -> dict[str, Any]:
    if job_type == "analyze" and isinstance(payload, AnalysisRequest):
        return payload.model_dump()
    if job_type == "chords" and isinstance(payload, ChordRequest):
        selected_backend = resolve_chord_backend(payload.backend, require_available=True)
        job_payload = payload.model_dump()
        job_payload["chord_backend"] = selected_backend.id
        job_payload["chord_source"] = project_chord_detection_source(project, backend=selected_backend.id)
        return job_payload
    if job_type == "lyrics" and isinstance(payload, LyricsGenerateRequest):
        return payload.model_dump()
    if job_type == "stems" and isinstance(payload, StemRequest):
        require_encoding_available(payload.output_format)
        source_artifact = resolve_stem_source_artifact(
            session,
            project=project,
            source_artifact_id=payload.source_artifact_id,
        )
        guard_parent_rebuild(session, project_id=project.id, source_artifact_id=source_artifact.id)
        guard_vocal_parent_rebuild(session, project.id, source_artifact.id)
        selected_chord_backend = resolve_chord_backend(payload.chord_backend, require_available=False)
        requested_stem_model = payload.stem_model
        if payload.mode == "two_stem" and requested_stem_model in {None, "default"}:
            requested_stem_model = TWO_STEMS_MODEL_ID
        selected_stem_model = resolve_stem_model(requested_stem_model)
        support = stem_runtime_support(selected_stem_model.id)
        if not support.available:
            raise AppError(
                "STEM_MODEL_UNAVAILABLE", support.unavailable_reason or "Stem model unavailable.", status_code=409
            )
        job_payload = payload.model_dump()
        job_payload["chord_backend"] = selected_chord_backend.id
        job_payload["stem_model"] = selected_stem_model.id
        job_payload["stem_model_label"] = selected_stem_model.label
        job_payload["source_artifact_id"] = source_artifact.id
        return job_payload
    if job_type == "drum_substems" and isinstance(payload, DrumSubstemsRequest):
        parent, source_id = validate_drum_refinement_request(
            session, project_id=project.id, parent_id=payload.drums_artifact_id,
            output_format=payload.output_format,
        )
        return {
            **payload.model_dump(),
            "source_artifact_id": source_id,
            "parent_sha256": parent.content_sha256,
        }
    if job_type == "vocal_substems" and isinstance(payload, VocalSubstemsRequest):
        snapshots = validate_vocal_refinement_request(
            session, project_id=project.id, parent_id=payload.vocals_artifact_id, output_format=payload.output_format,
        )
        return {**payload.model_dump(), **snapshots}
    if job_type in {"convert_audio", "sections"} and isinstance(payload, dict):
        return payload
    raise AppError("INVALID_REQUEST", "Job payload does not match job type.", status_code=422)


def _as_utc_datetime(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _apply_runtime_status_fields(
    job: Job,
    *,
    stage: JobRuntimeStage | None,
    stage_label: str | None,
    progress: int | None,
    runtime_device: object,
    runtime_detail: object,
    monotonic_progress: bool = False,
) -> None:
    if stage is not None:
        job.stage = stage
    if stage_label is not None:
        job.stage_label = safe_runtime_label(stage_label)
    if progress is not None:
        bounded_progress = min(100, max(0, progress))
        if monotonic_progress and job.status == "running":
            job.progress = max(job.progress, bounded_progress)
        else:
            job.progress = bounded_progress
    if runtime_device is not _RUNTIME_UNSET:
        job.runtime_device = safe_runtime_device(runtime_device) if runtime_device is not None else None
    if runtime_detail is not _RUNTIME_UNSET:
        job.runtime_detail = safe_runtime_detail(runtime_detail) if runtime_detail is not None else None


class JobExecutionContext:
    def __init__(self, runner: InProcessJobRunner, job_id: str, session: Session) -> None:
        self.runner = runner
        self.job_id = job_id
        self.session = session
        self._owner_thread_id = threading.get_ident()

    def set_progress(self, progress: int) -> None:
        self.update_runtime_status(progress=progress)

    def set_export_result(self, export_result: dict[str, Any]) -> None:
        job = self.session.get(Job, self.job_id)
        if job is None or job.type != "export":
            return
        job.payload_json = {**job.payload_json, "export_result": export_result}
        self.session.commit()

    def update_runtime_status(
        self,
        *,
        stage: JobRuntimeStage | None = None,
        stage_label: str | None = None,
        progress: int | None = None,
        runtime_device: object = _RUNTIME_UNSET,
        runtime_detail: object = _RUNTIME_UNSET,
    ) -> None:
        if threading.get_ident() == self._owner_thread_id:
            job = self.session.get(Job, self.job_id)
            if job is None or job.status in _TERMINAL_JOB_STATUSES:
                return
            _apply_runtime_status_fields(
                job,
                stage=stage,
                stage_label=stage_label,
                progress=progress,
                runtime_device=runtime_device,
                runtime_detail=runtime_detail,
            )
            self.session.commit()
            return
        self.runner.update_runtime_status(
            self.job_id,
            stage=stage,
            stage_label=stage_label,
            progress=progress,
            runtime_device=runtime_device,
            runtime_detail=runtime_detail,
        )

    def handle_runtime_event(self, payload: dict[str, Any]) -> None:
        event = runtime_event_from_payload(payload)
        if event is None:
            return
        self.apply_runtime_event(event)

    def apply_runtime_event(self, event: JobRuntimeEvent) -> None:
        self.runner.update_runtime_status(
            self.job_id,
            stage=event.stage,
            stage_label=event.stage_label,
            progress=event.progress,
            runtime_device=event.runtime_device if event.runtime_device is not None else _RUNTIME_UNSET,
            runtime_detail=event.runtime_detail if event.runtime_detail is not None else _RUNTIME_UNSET,
            monotonic_progress=True,
        )

    def progress_reporter(self) -> _JobProgressReporter:
        return _JobProgressReporter(self)

    def should_cancel(self) -> bool:
        return self.runner.is_cancel_requested(self.job_id)

    def ensure_not_cancelled(self) -> None:
        if self.should_cancel():
            raise JobCancelledError()

    def register_process(self, process: Popen[str]) -> None:
        self.runner.register_process(self.job_id, process)

    def unregister_process(self) -> None:
        self.runner.unregister_process(self.job_id)


class _JobProgressReporter:
    def __init__(self, context: JobExecutionContext) -> None:
        self._context = context

    def __call__(self, progress: int) -> None:
        self._context.set_progress(progress)

    def runtime_event(self, payload: dict[str, Any]) -> None:
        self._context.handle_runtime_event(payload)


class InProcessJobRunner:
    def __init__(self, session_factory: sessionmaker, *, max_workers: int = 1) -> None:
        self.session_factory = session_factory
        self.max_workers = max_workers
        self._queue: queue.Queue[str | None] = queue.Queue()
        self._stop_event = threading.Event()
        self._thread = threading.Thread(target=self._worker, name="tuneforge-job-runner", daemon=True)
        self._handlers: dict[str, JobHandler] = {
            "sections": self._handle_sections,
            "analyze": self._handle_analyze,
            "chords": self._handle_chords,
            "lyrics": self._handle_lyrics,
            "preview": self._handle_preview,
            "retune": self._handle_single_transform,
            "transpose": self._handle_single_transform,
            "stems": self._handle_stems,
            "drum_substems": self._handle_drum_substems,
            "vocal_substems": self._handle_vocal_substems,
            "export": self._handle_export,
            "convert_audio": self._handle_convert_audio,
        }
        self._active_processes: dict[str, Popen[str]] = {}
        self._lock = threading.Lock()

    def start(self) -> None:
        if not self._thread.is_alive():
            self._thread.start()
        self.recover_pending_jobs()

    def stop(self) -> None:
        self._stop_event.set()
        self._queue.put(None)
        with self._lock:
            for process in self._active_processes.values():
                if process.poll() is None:
                    process.terminate()
        self._thread.join(timeout=2)

    def enqueue(self, job_id: str) -> None:
        self._queue.put(job_id)

    def create_job(self, session: Session, *, project_id: str | None, job_type: str, payload: dict[str, Any]) -> Job:
        if project_id is not None:
            get_mutable_project(session, project_id)
        job_payload = _job_payload_for_create(job_type=job_type, payload=payload)
        job = Job(
            id=new_id("job"),
            project_id=project_id,
            type=job_type,
            status="pending",
            progress=0,
            stage="queued",
            stage_label=_QUEUED_STAGE_LABEL,
            runtime_detail=None,
            payload_json=job_payload,
            result_artifact_ids_json=[],
            cancel_requested=False,
        )
        session.add(job)
        session.flush()
        return job

    def recover_running_jobs(self) -> None:
        with self.session_factory() as session:
            running_jobs = list(session.scalars(select(Job).where(Job.status == "running")))
            for job in running_jobs:
                job.status = "failed"
                job.error_message = "Job interrupted during previous shutdown."
                self._ensure_terminal_runtime_status(job)
                self._mark_job_finished(job)
            session.commit()

    def recover_pending_jobs(self) -> None:
        with self.session_factory() as session:
            for job in session.scalars(select(Job).where(Job.status == "pending").order_by(Job.created_at.asc())):
                self.enqueue(job.id)

    def cancel(self, job_id: str) -> Job:
        with self.session_factory() as session:
            job = session.get(Job, job_id)
            if job is None:
                raise AppError("JOB_NOT_FOUND", "Job not found.", status_code=404)
            job.cancel_requested = True
            if job.status == "pending":
                job.status = "cancelled"
                job.progress = 0
                self._ensure_terminal_runtime_status(job)
                self._mark_job_finished(job)
            session.commit()
            self._terminate_registered_process(job_id)
            session.refresh(job)
            return job

    def update_job(
        self,
        job_id: str,
        *,
        status: str | None = None,
        progress: int | None = None,
        error_message: str | None = None,
        result_artifact_ids: list[str] | None = None,
        runtime_device: str | None = None,
    ) -> None:
        with self.session_factory() as session:
            job = session.get(Job, job_id)
            if job is None:
                return
            if status is not None:
                job.status = status
            if progress is not None:
                job.progress = progress
            if error_message is not None:
                job.error_message = error_message
            if result_artifact_ids is not None:
                job.result_artifact_ids_json = result_artifact_ids
            if runtime_device is not None:
                job.runtime_device = runtime_device
            if status in {"completed", "failed", "cancelled"}:
                self._ensure_terminal_runtime_status(job)
                self._mark_job_finished(job)
            session.commit()

    def update_runtime_status(
        self,
        job_id: str,
        *,
        stage: JobRuntimeStage | None = None,
        stage_label: str | None = None,
        progress: int | None = None,
        runtime_device: object = _RUNTIME_UNSET,
        runtime_detail: object = _RUNTIME_UNSET,
        monotonic_progress: bool = False,
    ) -> None:
        with self.session_factory() as session:
            job = session.get(Job, job_id)
            if job is None or job.status in _TERMINAL_JOB_STATUSES:
                return
            _apply_runtime_status_fields(
                job,
                stage=stage,
                stage_label=stage_label,
                progress=progress,
                runtime_device=runtime_device,
                runtime_detail=runtime_detail,
                monotonic_progress=monotonic_progress,
            )
            session.commit()

    def is_cancel_requested(self, job_id: str) -> bool:
        with self.session_factory() as session:
            job = session.get(Job, job_id)
            return bool(job and job.cancel_requested)

    def register_process(self, job_id: str, process: Popen[str]) -> None:
        with self._lock:
            self._active_processes[job_id] = process

    def unregister_process(self, job_id: str) -> None:
        with self._lock:
            self._active_processes.pop(job_id, None)

    def _terminate_registered_process(self, job_id: str) -> None:
        with self._lock:
            process = self._active_processes.get(job_id)
        if process is None or process.poll() is not None:
            return
        process.terminate()
        try:
            process.wait(timeout=_PROCESS_TERMINATION_GRACE_SECONDS)
        except TimeoutExpired:
            if process.poll() is None:
                process.kill()
            try:
                process.wait(timeout=_PROCESS_TERMINATION_GRACE_SECONDS)
            except TimeoutExpired:
                pass

    def _worker(self) -> None:
        while not self._stop_event.is_set():
            job_id = self._queue.get()
            if job_id is None:
                return
            self._execute_job(job_id)

    def _mark_job_finished(self, job: Job) -> None:
        completed_at = utcnow()
        job.completed_at = completed_at
        if job.started_at is None:
            job.duration_seconds = None
            return
        started_at = _as_utc_datetime(job.started_at)
        job.duration_seconds = max(0.0, (_as_utc_datetime(completed_at) - started_at).total_seconds())

    def _ensure_terminal_runtime_status(self, job: Job) -> None:
        if job.stage is None:
            job.stage = "finalizing" if job.started_at is not None else "queued"
        if job.stage_label is None:
            if job.status == "cancelled":
                job.stage_label = (
                    "Cancelled before work finished." if job.started_at is not None else _QUEUED_STAGE_LABEL
                )
            elif job.status == "failed":
                job.stage_label = "Job stopped before it could finish."
            else:
                job.stage_label = "Finishing job."

    def _execute_job(self, job_id: str) -> None:
        with self.session_factory() as session:
            job = session.get(Job, job_id)
            if job is None or job.status == "cancelled":
                return
            job.status = "running"
            job.progress = 5
            job.stage = "preparing"
            job.stage_label = _preparing_stage_label(job.type)
            job.error_message = None
            job.runtime_device = None
            job.runtime_detail = None
            job.started_at = utcnow()
            job.completed_at = None
            job.duration_seconds = None
            session.commit()

        uncommitted_directory = None
        try:
            with self.session_factory() as session:
                job = session.get(Job, job_id)
                if job is None:
                    return
                context = JobExecutionContext(self, job_id, session)
                handler = self._handlers.get(job.type)
                if handler is None:
                    raise AppError("PROCESSING_FAILED", f"Unsupported job type: {job.type}")
                if job.project_id is not None:
                    get_mutable_project(session, job.project_id)
                context.ensure_not_cancelled()
                result = handler(context, session, job)
                uncommitted_directory = result.uncommitted_directory
                session.refresh(job, attribute_names=["stage", "stage_label", "runtime_device", "runtime_detail"])
                job.status = "completed"
                job.progress = 100
                job.result_artifact_ids_json = result.artifact_ids
                if result.export_result is not None:
                    job.payload_json = {**job.payload_json, "export_result": result.export_result}
                if result.runtime_device is not None:
                    job.runtime_device = result.runtime_device
                self._ensure_terminal_runtime_status(job)
                self._mark_job_finished(job)
                if job.project_id is not None and job.type != "export":
                    queue_project_storage_reconciliation(session, job.project_id)
                session.commit()
                uncommitted_directory = None
        except JobCancelledError:
            self._mark_export_result_cancelled(job_id)
            self.update_job(job_id, status="cancelled", error_message=None)
        except AppError as exc:
            if self.is_cancel_requested(job_id):
                self._mark_export_result_cancelled(job_id)
                self.update_job(job_id, status="cancelled", error_message=None)
            else:
                self.update_job(job_id, status="failed", error_message=_job_error_message(exc))
        except Exception as exc:  # pragma: no cover - defensive fallback
            if self.is_cancel_requested(job_id):
                self._mark_export_result_cancelled(job_id)
                self.update_job(job_id, status="cancelled", error_message=None)
            else:
                self.update_job(job_id, status="failed", error_message=str(exc))

        finally:
            if uncommitted_directory is not None:
                shutil.rmtree(uncommitted_directory, ignore_errors=True)

    def _handle_sections(self, context: JobExecutionContext, session: Session, job: Job) -> JobExecutionResult:
        project = get_project(session, job.project_id or "")
        context.update_runtime_status(stage="preparing", stage_label="Preparing section inputs.", progress=10)
        runtime_device = None

        def report(event: JobRuntimeEvent) -> None:
            nonlocal runtime_device
            if event.runtime_device is not None:
                runtime_device = event.runtime_device
            context.apply_runtime_event(event)

        generate_section_analysis(
            session, project, should_cancel=context.should_cancel,
            register_process=context.register_process, unregister_process=context.unregister_process,
            on_runtime_event=report,
        )
        return JobExecutionResult(artifact_ids=[], runtime_device=runtime_device)

    def _handle_analyze(self, context: JobExecutionContext, session: Session, job: Job) -> JobExecutionResult:
        project = get_project(session, job.project_id or "")
        payload = AnalysisRequest.model_validate(job.payload_json)
        job.payload_json = {**job.payload_json, "beat_backend": payload.beat_backend, "beat_input": "source"}
        session.flush()
        runtime_device = beat_backend_runtime_device(payload.beat_backend)
        context.update_runtime_status(
            stage="processing",
            stage_label=_analysis_stage_label(payload.beat_backend, runtime_device),
            progress=20,
            runtime_device=runtime_device,
        )
        analyze_project(session, project, beat_backend=payload.beat_backend)
        job.payload_json = {
            **job.payload_json,
            "beat_backend": payload.beat_backend,
            "beat_input": "source",
        }
        context.update_runtime_status(
            stage="finalizing",
            stage_label="Saving analysis results.",
            progress=90,
            runtime_device=runtime_device,
        )
        return JobExecutionResult(
            artifact_ids=[],
            runtime_device=runtime_device,
        )

    def _handle_preview(self, context: JobExecutionContext, session: Session, job: Job) -> JobExecutionResult:
        project = get_project(session, job.project_id or "")
        payload = job.payload_json
        plan, cached = build_preview_plan(
            session,
            project=project,
            retune=payload.get("retune"),
            transpose=payload.get("transpose"),
            output_format=payload.get("output_format", "wav"),
        )
        if cached:
            context.update_runtime_status(
                stage="finalizing",
                stage_label="Using cached preview mix.",
                progress=100,
            )
            return JobExecutionResult(artifact_ids=[cached.id])
        context.update_runtime_status(
            stage="processing",
            stage_label="Processing preview mix with FFmpeg.",
            progress=20,
            runtime_device="cpu",
        )
        artifact = execute_transform_plan(
            session,
            project=project,
            plan=plan,
            on_progress=context.progress_reporter(),
            should_cancel=context.should_cancel,
            register_process=context.register_process,
            unregister_process=context.unregister_process,
        )
        context.update_runtime_status(
            stage="finalizing",
            stage_label="Saving preview mix.",
            progress=90,
            runtime_device="cpu",
        )
        return JobExecutionResult(artifact_ids=[artifact.id])

    def _handle_chords(self, context: JobExecutionContext, session: Session, job: Job) -> JobExecutionResult:
        project = get_project(session, job.project_id or "")
        backend = str(job.payload_json.get("backend", "default"))
        selected_backend = resolve_chord_backend(backend, require_available=True)
        job.payload_json = {
            **job.payload_json,
            "chord_backend": selected_backend.id,
            "chord_source": project_chord_detection_source(project, backend=selected_backend.id),
        }
        session.flush()
        runtime_device = chord_backend_runtime_device(selected_backend.id)
        context.update_runtime_status(
            stage="processing",
            stage_label=_chord_stage_label(selected_backend.id, runtime_device),
            progress=20,
            runtime_device=runtime_device,
        )
        chords = detect_project_chords(
            session,
            project,
            backend=backend,
            backend_fallback_from=job.payload_json.get("backend_fallback_from")
            if isinstance(job.payload_json.get("backend_fallback_from"), str)
            else None,
            force=bool(job.payload_json.get("force", False)),
            overwrite_user_edits=bool(job.payload_json.get("overwrite_user_edits", False)),
        )
        context.update_runtime_status(
            stage="finalizing",
            stage_label="Saving chord timeline.",
            progress=90,
            runtime_device=runtime_device,
        )
        result_runtime_device = chords.metadata_json.get("runtime_device")
        return JobExecutionResult(
            artifact_ids=[],
            runtime_device=result_runtime_device if isinstance(result_runtime_device, str) else runtime_device,
        )

    def _handle_lyrics(self, context: JobExecutionContext, session: Session, job: Job) -> JobExecutionResult:
        project = get_project(session, job.project_id or "")
        payload = LyricsGenerateRequest.model_validate(job.payload_json)
        context.update_runtime_status(
            stage="loading_model",
            stage_label="Loading Whisper model.",
            progress=15,
        )
        lyrics = generate_project_lyrics(
            session,
            project=project,
            force=payload.force,
            language_override=payload.language_override,
            should_cancel=context.should_cancel,
            register_process=context.register_process,
            unregister_process=context.unregister_process,
            on_runtime_event=context.handle_runtime_event,
        )
        job.payload_json = {
            **job.payload_json,
            "lyrics_source": _lyrics_job_source(lyrics.source_kind),
            "source_artifact_id": lyrics.source_artifact_id,
        }
        session.flush()
        context.update_runtime_status(
            stage="finalizing",
            stage_label="Saving lyrics.",
            progress=90,
            runtime_device=lyrics.device,
        )
        return JobExecutionResult(artifact_ids=[], runtime_device=lyrics.device)

    def _handle_single_transform(self, context: JobExecutionContext, session: Session, job: Job) -> JobExecutionResult:
        project = get_project(session, job.project_id or "")
        plan = build_single_transform_plan(session, project=project, transform_type=job.type, payload=job.payload_json)
        context.update_runtime_status(
            stage="processing",
            stage_label=_transform_stage_label(job.type),
            progress=20,
            runtime_device="cpu",
        )
        artifact = execute_transform_plan(
            session,
            project=project,
            plan=plan,
            on_progress=context.progress_reporter(),
            should_cancel=context.should_cancel,
            register_process=context.register_process,
            unregister_process=context.unregister_process,
        )
        context.update_runtime_status(
            stage="finalizing",
            stage_label="Saving transformed audio.",
            progress=90,
            runtime_device="cpu",
        )
        return JobExecutionResult(artifact_ids=[artifact.id])

    def _handle_export(self, context: JobExecutionContext, session: Session, job: Job) -> JobExecutionResult:
        project = get_project(session, job.project_id or "")
        payload = job.payload_json
        lyrics = session.get(LyricsTranscript, project.id)
        chords = session.get(ChordTimeline, project.id)
        lyrics_segments = list(lyrics.segments_json) if lyrics is not None else []
        chord_segments = list(chords.segments_json) if chords is not None else []
        generated_document_ids = list(payload.get("generated_document_ids", []))
        if generated_document_ids and not any(
            isinstance(segment, dict)
            and isinstance(segment.get("text"), str)
            and segment["text"].strip()
            for segment in lyrics_segments
        ):
            raise AppError("EXPORT_LYRICS_UNAVAILABLE", "Saved lyrics are no longer available.")
        if "lyrics_with_chords" in generated_document_ids and not chord_segments:
            raise AppError("EXPORT_CHORDS_UNAVAILABLE", "Saved chords are no longer available.")
        context.update_runtime_status(
            stage="writing",
            stage_label="Writing export.",
            progress=25,
            runtime_device="cpu",
        )
        batch = export_artifacts(
            session,
            project=project,
            artifact_ids=list(payload.get("artifact_ids", [])),
            generated_document_ids=generated_document_ids,
            lyrics_segments=lyrics_segments,
            chord_segments=chord_segments,
            document_chord_context=(
                dict(payload["document_chord_context"])
                if isinstance(payload.get("document_chord_context"), dict)
                else None
            ),
            output_format=payload.get("output_format", "wav"),
            destination=dict(payload.get("destination", {})),
            output_names=list(payload.get("output_names", [])),
            on_progress=context.progress_reporter(),
            on_result=context.set_export_result,
            should_cancel=context.should_cancel,
            register_process=context.register_process,
            unregister_process=context.unregister_process,
        )
        context.update_runtime_status(
            stage="finalizing",
            stage_label="Saving export.",
            progress=90,
            runtime_device="cpu",
        )
        if batch.export_result["outcome"] == "failed":
            job.payload_json = {**job.payload_json, "export_result": batch.export_result}
            session.commit()
            raise AppError("PROCESSING_FAILED", "No selected items could be exported.")
        return JobExecutionResult(artifact_ids=batch.artifact_ids, export_result=batch.export_result)

    def _mark_export_result_cancelled(self, job_id: str) -> None:
        with self.session_factory() as session:
            job = session.get(Job, job_id)
            if job is None or job.type != "export":
                return
            result = job.payload_json.get("export_result")
            if not isinstance(result, dict):
                return
            items = result.get("items")
            if not isinstance(items, list):
                return
            cancelled_items: list[dict[str, Any]] = []
            for raw_item in items:
                if not isinstance(raw_item, dict):
                    continue
                item = dict(raw_item)
                if item.get("status") in {"pending", "running"}:
                    item["status"] = "cancelled"
                cancelled_items.append(item)
            job.payload_json = {
                **job.payload_json,
                "export_result": {
                    **result,
                    "outcome": "cancelled",
                    "items": cancelled_items,
                },
            }
            session.commit()

    def _handle_stems(self, context: JobExecutionContext, session: Session, job: Job) -> JobExecutionResult:
        project = get_project(session, job.project_id or "")
        payload = job.payload_json
        context.update_runtime_status(
            stage="loading_model",
            stage_label="Loading Demucs model.",
            progress=10,
        )
        stem_result = generate_stems(
            session,
            project=project,
            source_artifact_id=payload.get("source_artifact_id"),
            output_format=payload.get("output_format", "wav"),
            force=bool(payload.get("force", False)),
            stem_model=payload.get("stem_model") if isinstance(payload.get("stem_model"), str) else None,
            on_progress=context.progress_reporter(),
            should_cancel=context.should_cancel,
            register_process=context.register_process,
            unregister_process=context.unregister_process,
        )
        artifacts = stem_result.artifacts
        runtime_device = next(
            (
                artifact.metadata_json.get("device")
                for artifact in artifacts
                if isinstance(artifact.metadata_json.get("device"), str)
            ),
            None,
        )
        context.update_runtime_status(
            stage="finalizing",
            stage_label="Saving stems.",
            progress=90,
            runtime_device=runtime_device,
        )
        return JobExecutionResult(
            artifact_ids=[artifact.id for artifact in artifacts],
            runtime_device=runtime_device,
        )

    def _handle_drum_substems(
        self, context: JobExecutionContext, session: Session, job: Job,
    ) -> JobExecutionResult:
        project = get_project(session, job.project_id or "")
        payload = job.payload_json
        context.update_runtime_status(
            stage="loading_model", stage_label="Loading DrumSep model.", progress=10,
        )
        artifacts = generate_drum_substems(
            session, project=project,
            parent_id=str(payload["drums_artifact_id"]),
            parent_sha256=str(payload["parent_sha256"]),
            output_format=cast(DurableAudioFormat, payload["output_format"]),
            force=bool(payload.get("force", False)),
            allow_download=bool(payload.get("allow_download", False)),
            on_progress=context.progress_reporter(),
            should_cancel=context.should_cancel,
            register_process=context.register_process,
            unregister_process=context.unregister_process,
        )
        runtime_device = next((
            value for artifact in artifacts
            if isinstance(value := artifact.metadata_json.get("device"), str)
        ), None)
        context.update_runtime_status(
            stage="finalizing", stage_label="Saving refined drums.", progress=90,
            runtime_device=runtime_device,
        )
        return JobExecutionResult([artifact.id for artifact in artifacts], runtime_device)

    def _handle_vocal_substems(
        self, context: JobExecutionContext, session: Session, job: Job,
    ) -> JobExecutionResult:
        project = get_project(session, job.project_id or "")
        context.update_runtime_status(stage="loading_model", stage_label="Verifying Mega53 model.", progress=10)
        result = generate_vocal_substems(
            session, project=project, payload=job.payload_json, output_format=job.payload_json["output_format"],
            on_runtime_event=context.apply_runtime_event, should_cancel=context.should_cancel,
            register_process=context.register_process, unregister_process=context.unregister_process,
        )
        return JobExecutionResult(
            [artifact.id for artifact in result.artifacts], result.device,
            uncommitted_directory=result.installed_dir,
        )

    def _handle_convert_audio(
        self,
        context: JobExecutionContext,
        session: Session,
        job: Job,
    ) -> JobExecutionResult:
        output_format = cast(DurableAudioFormat, job.payload_json["output_format"])
        snapshots = cast(list[dict[str, Any]], job.payload_json["artifacts"])
        require_encoding_available(output_format)
        claimed, converted_ids = convert_vocal_audio_groups(
            session, project_id=job.project_id or "", snapshots=snapshots, output_format=output_format,
            should_cancel=context.should_cancel, register_process=context.register_process,
            unregister_process=context.unregister_process,
        )
        for raw_snapshot in snapshots:
            if raw_snapshot["artifact_id"] in claimed:
                continue
            context.ensure_not_cancelled()
            converted = _convert_artifact_audio(
                context,
                session,
                project_id=job.project_id or "",
                snapshot=raw_snapshot,
                output_format=output_format,
            )
            if converted:
                converted_ids.append(cast(str, raw_snapshot["artifact_id"]))
        return JobExecutionResult(artifact_ids=converted_ids, runtime_device="cpu")


def _convert_artifact_audio(
    context: JobExecutionContext,
    session: Session,
    *,
    project_id: str,
    snapshot: dict[str, Any],
    output_format: DurableAudioFormat,
) -> bool:
    artifact_id = cast(str, snapshot["artifact_id"])
    snapshot_hash = snapshot.get("content_sha256")
    snapshot_format = snapshot.get("format")
    snapshot_updated_raw = snapshot.get("updated_at")
    try:
        snapshot_updated_at = datetime.fromisoformat(cast(str, snapshot_updated_raw).replace("Z", "+00:00"))
    except (AttributeError, ValueError) as exc:
        raise AppError("INVALID_REQUEST", "Audio conversion snapshot is invalid.", status_code=422) from exc

    artifact = session.get(Artifact, artifact_id)
    if artifact is None or artifact.project_id != project_id or artifact.type not in DURABLE_AUDIO_ARTIFACT_TYPES:
        raise AppError("ARTIFACT_NOT_FOUND", "Audio conversion artifact is no longer available.", status_code=409)
    session.refresh(artifact)
    if artifact.format.lower() == output_format:
        return False
    if (
        artifact.content_sha256 != snapshot_hash
        or artifact.format != snapshot_format
        or _as_utc_datetime(artifact.updated_at) != _as_utc_datetime(snapshot_updated_at)
    ):
        raise AppError(
            "ARTIFACT_CHANGED",
            "Audio changed after the conversion job was queued. Run re-process again.",
            status_code=409,
        )

    source_path = Path(artifact.path)
    if not source_path.is_file():
        raise AppError("ARTIFACT_FILE_MISSING", "Audio file is missing or unreadable.", status_code=409)
    destination_path = source_path.with_suffix(f".{output_format}")
    if destination_path.exists():
        raise AppError(
            "ARTIFACT_DESTINATION_EXISTS",
            "Converted audio destination already exists.",
            status_code=409,
        )
    temp_path = destination_path.with_name(
        f".{destination_path.stem}.convert-{uuid4().hex}.{output_format}"
    )
    installed = False
    try:
        encode_audio(
            source_path,
            temp_path,
            output_format,
            should_cancel=context.should_cancel,
            register_process=context.register_process,
            unregister_process=context.unregister_process,
        )
        context.ensure_not_cancelled()
        validate_audio_file(temp_path, output_format)
        converted_hash = file_sha256(temp_path)
        if converted_hash is None:
            raise AppError("PROCESSING_FAILED", "Converted audio could not be hashed.")
        converted_size = temp_path.stat().st_size
        result = cast(
            CursorResult[Any],
            session.execute(
                update(Artifact)
                .where(
                    Artifact.id == artifact_id,
                    Artifact.content_sha256 == snapshot_hash,
                    Artifact.updated_at == snapshot_updated_at,
                )
                .values(
                    format=output_format,
                    path=str(destination_path.resolve(strict=False)),
                    content_sha256=converted_hash,
                    size_bytes=converted_size,
                    cache_key=None,
                    updated_at=utcnow(),
                )
            ),
        )
        if result.rowcount != 1:
            session.rollback()
            raise AppError(
                "ARTIFACT_CHANGED",
                "Audio changed while conversion was running. Run re-process again.",
                status_code=409,
            )
        temp_path.replace(destination_path)
        installed = True
        if artifact.type == "source_audio":
            project = get_project(session, project_id)
            project.imported_path = str(destination_path.resolve(strict=False))
        queue_project_storage_reconciliation(session, project_id)
        session.commit()
        installed = False
        return True
    finally:
        try:
            temp_path.unlink(missing_ok=True)
            if installed:
                destination_path.unlink(missing_ok=True)
        except OSError:
            pass


def _job_payload_for_create(*, job_type: str, payload: dict[str, Any]) -> dict[str, Any]:
    if job_type == "analyze":
        return {**payload, "beat_input": "source"}
    return payload


def _preparing_stage_label(job_type: str) -> str:
    return _PREPARING_STAGE_LABELS.get(job_type, "Preparing job.")


def _device_display_label(runtime_device: str | None) -> str | None:
    if runtime_device is None:
        return None
    return runtime_device.upper()


def _analysis_stage_label(beat_backend: str | None, runtime_device: str | None) -> str:
    device_label = _device_display_label(runtime_device)
    prefix = "Running advanced beat analysis" if beat_backend == "beat-this" else "Running beat analysis"
    return f"{prefix} on {device_label}." if device_label else f"{prefix}."


def _chord_stage_label(backend_id: str, runtime_device: str | None) -> str:
    device_label = _device_display_label(runtime_device)
    if backend_id == "crema-advanced":
        prefix = "Detecting advanced chords"
    elif backend_id == "lv-chordia-submission":
        prefix = "Detecting chords with LV Chordia"
    else:
        prefix = "Detecting chords"
    return f"{prefix} on {device_label}." if device_label else f"{prefix}."


def _transform_stage_label(job_type: str) -> str:
    if job_type == "retune":
        return "Processing retuned audio with FFmpeg."
    if job_type == "transpose":
        return "Processing transposed audio with FFmpeg."
    return "Processing audio with FFmpeg."


def _lyrics_job_source(source_kind: str | None) -> str | None:
    if source_kind == "vocal_stem":
        return "vocals"
    if source_kind == "instrumental":
        return "none"
    if source_kind == "ai":
        return "source_preferred"
    return None
