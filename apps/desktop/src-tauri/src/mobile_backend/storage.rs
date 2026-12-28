use super::staging_cleanup::{
    merge_staging_metadata, prepare_staging_destination, public_staging_metadata,
    register_staged_reference, remove_staging_file_if_unchanged, replace_staging_file,
    staging_file_matches, staging_mutation_guard,
};
use super::*;
#[cfg(all(test, not(target_os = "android")))]
use serde_json::json;
use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

#[cfg(all(test, not(target_os = "android")))]
fn local_tombstone_superseded_by_live_target(
    _connection: &Connection,
    _tombstone: &SyncDeleteTombstoneSchema,
) -> Result<bool, String> {
    Ok(false)
}

#[cfg(all(test, not(target_os = "android")))]
fn spawn_playback_proxy_generation(
    _root: PathBuf,
    _project_root: PathBuf,
    _source_path: PathBuf,
    _artifact_id: String,
) {
}

#[cfg(all(test, not(target_os = "android")))]
fn record_local_delete_tombstone(
    _connection: &Connection,
    _project_id: &str,
    _target_type: &str,
    _target_id: &str,
    _prior_metadata: Value,
) -> Result<(), String> {
    Ok(())
}

#[cfg(all(test, not(target_os = "android")))]
fn ensure_source_playback_proxy_metadata(
    _connection: &Connection,
    _root: &Path,
    _project_id: &str,
) -> Result<(), String> {
    Ok(())
}

#[derive(Clone, Debug)]
pub struct MobileSyncTransportArtifactFile {
    pub path: PathBuf,
    pub size_bytes: u64,
    pub media: Result<MobileMediaArtifactFile, String>,
}

#[derive(Clone, Debug)]
pub struct MobileMediaArtifactFile {
    pub path: PathBuf,
    pub size_bytes: u64,
    pub format: String,
}
pub(super) const DEFAULT_PROJECTS_LIMIT: usize = 50;
pub(super) const MAX_PROJECTS_LIMIT: usize = 200;
pub(super) const DEFAULT_JOBS_LIMIT: usize = 50;
pub(super) const MAX_JOBS_LIMIT: usize = 200;
pub(super) const PROJECT_COLUMNS: &str = "id, display_name, source_key_override, source_sha256, source_path, imported_path, duration_seconds, sample_rate, channels, sync_status, sync_status_reason, sync_required_artifact_ids_json, sync_provider_device_ids_json, sync_conflict_count, created_at, updated_at";
pub(super) const ARTIFACT_COLUMNS: &str = "id, project_id, type, format, path, content_sha256, size_bytes, generated_by, can_delete, can_regenerate, metadata_json, cache_key, created_at, updated_at";
pub(super) const JOB_COLUMNS: &str = "id, project_id, type, status, progress, source_artifact_id, result_artifact_ids_json, error_message, runtime_device, started_at, completed_at, duration_seconds, created_at, updated_at, payload_json";
pub(super) const SYNC_STAGED_ARTIFACT_COLUMNS: &str = "content_sha256, size_bytes, relative_path, provider_device_id, metadata_json, verified_at, created_at, updated_at";
pub(super) const SYNC_ENTITY_REVISION_COLUMNS: &str = "id, project_id, entity_type, entity_id, revision_type, base_revision_id, author_device_id, source_artifact_id, content_sha256, state, metadata_json, payload_json, created_at, updated_at";
pub(super) const SYNC_DELETE_TOMBSTONE_COLUMNS: &str = "id, sync_group_id, project_id, target_type, target_id, author_device_id, deleted_at, prior_metadata_json, created_at, updated_at";

pub(super) fn is_syncable_artifact_type(artifact_type: &str) -> bool {
    !matches!(artifact_type, "export_mix" | "analysis_json")
}

pub(super) fn is_syncable_delete_tombstone(tombstone: &SyncDeleteTombstoneSchema) -> bool {
    !tombstone
        .target_type
        .trim()
        .eq_ignore_ascii_case("artifact")
        || tombstone
            .prior_metadata
            .get("type")
            .and_then(Value::as_str)
            .map(is_syncable_artifact_type)
            .unwrap_or(true)
}

pub(super) const MOBILE_CORE_SCHEMA_SQL: &str = r#"
    CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        source_key_override TEXT,
        source_sha256 TEXT,
        source_path TEXT NOT NULL,
        imported_path TEXT NOT NULL,
        duration_seconds REAL,
        sample_rate INTEGER,
        channels INTEGER,
        sync_status TEXT NOT NULL DEFAULT 'local',
        sync_status_reason TEXT,
        sync_required_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
        sync_provider_device_ids_json TEXT NOT NULL DEFAULT '[]',
        sync_conflict_count INTEGER NOT NULL DEFAULT 0,
        sync_status_updated_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        type TEXT NOT NULL,
        format TEXT NOT NULL,
        path TEXT NOT NULL,
        content_sha256 TEXT,
        size_bytes INTEGER NOT NULL,
        generated_by TEXT NOT NULL,
        can_delete INTEGER NOT NULL,
        can_regenerate INTEGER NOT NULL,
        metadata_json TEXT NOT NULL,
        cache_key TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z'
    );
    CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        type TEXT NOT NULL,
        status TEXT NOT NULL,
        progress INTEGER NOT NULL,
        source_artifact_id TEXT,
        result_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
        error_message TEXT,
        runtime_device TEXT,
        payload_json TEXT NOT NULL DEFAULT '{}',
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        started_at TEXT,
        completed_at TEXT,
        duration_seconds REAL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS analysis_results (
        project_id TEXT PRIMARY KEY,
        source_artifact_id TEXT,
        estimated_key TEXT,
        key_confidence REAL,
        estimated_reference_hz REAL,
        tuning_offset_cents REAL,
        tempo_bpm REAL,
        timing_json TEXT,
        analysis_version TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS chord_timelines (
        project_id TEXT PRIMARY KEY,
        source_segments_json TEXT NOT NULL,
        segments_json TEXT NOT NULL DEFAULT '[]',
        timeline_json TEXT NOT NULL,
        backend TEXT,
        source_artifact_id TEXT,
        source_kind TEXT NOT NULL DEFAULT 'generated',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        has_user_edits INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS lyrics_transcripts (
        project_id TEXT PRIMARY KEY,
        backend TEXT NOT NULL,
        source_artifact_id TEXT,
        source_kind TEXT NOT NULL,
        requested_device TEXT,
        device TEXT,
        model_name TEXT,
        language TEXT,
        language_override TEXT,
        source_segments_json TEXT NOT NULL,
        segments_json TEXT NOT NULL,
        has_user_edits INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
"#;

pub(super) const MOBILE_SYNC_SCHEMA_SQL: &str = r#"
    CREATE TABLE IF NOT EXISTS sync_result_materialization (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        completed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sync_local_identities (
        id TEXT PRIMARY KEY,
        sync_group_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        public_key TEXT NOT NULL,
        private_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (id = 'local')
    );
    CREATE INDEX IF NOT EXISTS ix_sync_local_identities_sync_group_id
        ON sync_local_identities(sync_group_id);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_local_identities_device_id
        ON sync_local_identities(device_id);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_local_identities_public_key
        ON sync_local_identities(public_key);

    CREATE TABLE IF NOT EXISTS sync_trusted_peers (
        device_id TEXT PRIMARY KEY,
        sync_group_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        public_key TEXT NOT NULL,
        endpoint_hints_json TEXT NOT NULL DEFAULT '[]',
        trusted_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_sync_trusted_peers_sync_group_id
        ON sync_trusted_peers(sync_group_id);
    CREATE INDEX IF NOT EXISTS ix_sync_trusted_peers_revoked_at
        ON sync_trusted_peers(revoked_at);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_trusted_peers_public_key
        ON sync_trusted_peers(public_key);

    CREATE TABLE IF NOT EXISTS sync_pairing_offers (
        id TEXT PRIMARY KEY,
        secret_hash TEXT NOT NULL,
        endpoint_hints_json TEXT NOT NULL DEFAULT '[]',
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_sync_pairing_offers_expires_at
        ON sync_pairing_offers(expires_at);
    CREATE INDEX IF NOT EXISTS ix_sync_pairing_offers_used_at
        ON sync_pairing_offers(used_at);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_pairing_offers_secret_hash
        ON sync_pairing_offers(secret_hash);

    CREATE TABLE IF NOT EXISTS sync_staged_artifacts (
        content_sha256 TEXT PRIMARY KEY CHECK (length(content_sha256) = 64),
        size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
        relative_path TEXT NOT NULL,
        provider_device_id TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        verified_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_sync_staged_artifacts_provider_device_id
        ON sync_staged_artifacts(provider_device_id);
    CREATE INDEX IF NOT EXISTS ix_sync_staged_artifacts_verified_at
        ON sync_staged_artifacts(verified_at);

    CREATE TABLE IF NOT EXISTS sync_entity_revisions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        revision_type TEXT NOT NULL,
        base_revision_id TEXT,
        source_artifact_id TEXT,
        content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
        author_device_id TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'active',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_sync_entity_revisions_project_entity
        ON sync_entity_revisions(project_id, entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS ix_sync_entity_revisions_base_revision_id
        ON sync_entity_revisions(base_revision_id);
    CREATE INDEX IF NOT EXISTS ix_sync_entity_revisions_author_device_id
        ON sync_entity_revisions(author_device_id);
    CREATE INDEX IF NOT EXISTS ix_sync_entity_revisions_state
        ON sync_entity_revisions(state);

    CREATE TABLE IF NOT EXISTS sync_delete_tombstones (
        id TEXT PRIMARY KEY,
        sync_group_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        author_device_id TEXT NOT NULL,
        deleted_at TEXT NOT NULL,
        prior_metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_delete_tombstones_group_target
        ON sync_delete_tombstones(sync_group_id, target_type, target_id);
    CREATE INDEX IF NOT EXISTS ix_sync_delete_tombstones_project_id
        ON sync_delete_tombstones(project_id);
    CREATE INDEX IF NOT EXISTS ix_sync_delete_tombstones_target
        ON sync_delete_tombstones(target_type, target_id);
    CREATE INDEX IF NOT EXISTS ix_sync_delete_tombstones_author_device_id
        ON sync_delete_tombstones(author_device_id);
    CREATE INDEX IF NOT EXISTS ix_sync_delete_tombstones_deleted_at
        ON sync_delete_tombstones(deleted_at);
"#;
pub(super) fn normalized_projects_limit(value: Option<i64>) -> Result<usize, String> {
    let limit = value.unwrap_or(DEFAULT_PROJECTS_LIMIT as i64);
    if limit < 1 {
        return Err("Project list limit must be at least 1.".to_string());
    }
    if limit > MAX_PROJECTS_LIMIT as i64 {
        return Err(format!(
            "Project list limit must be less than or equal to {MAX_PROJECTS_LIMIT}."
        ));
    }
    Ok(limit as usize)
}

pub(super) fn normalized_projects_offset(value: Option<i64>) -> Result<usize, String> {
    let offset = value.unwrap_or(0);
    if offset < 0 {
        return Err("Project list offset must be at least 0.".to_string());
    }
    Ok(offset as usize)
}

pub(super) fn normalized_jobs_limit(value: Option<i64>) -> Result<usize, String> {
    let limit = value.unwrap_or(DEFAULT_JOBS_LIMIT as i64);
    if limit < 1 {
        return Err("Job list limit must be at least 1.".to_string());
    }
    if limit > MAX_JOBS_LIMIT as i64 {
        return Err(format!(
            "Job list limit must be less than or equal to {MAX_JOBS_LIMIT}."
        ));
    }
    Ok(limit as usize)
}

pub(super) fn normalized_jobs_offset(value: Option<i64>) -> Result<usize, String> {
    let offset = value.unwrap_or(0);
    if offset < 0 {
        return Err("Job list offset must be at least 0.".to_string());
    }
    Ok(offset as usize)
}

pub(super) fn new_id(prefix: &str) -> String {
    format!(
        "{prefix}_{}",
        Utc::now().timestamp_nanos_opt().unwrap_or_default()
    )
}

pub(super) fn app_data_root(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    Ok(root)
}

pub(super) fn db(app: &AppHandle) -> Result<Connection, String> {
    let root = app_data_root(app)?;
    if crate::sync_transport::preauth_database_deadline().is_some() {
        return auth_db_at_root(&root);
    }
    db_at_root(&root)
}

fn auth_db_at_root(root: &Path) -> Result<Connection, String> {
    // Listener startup initializes the database before it accepts peers. Authentication
    // reads that initialized state; an unauthenticated peer cannot trigger migrations,
    // job recovery, identity creation, or revision materialization.
    let mut connection = Connection::open_with_flags(root.join("mobile.sqlite3"), rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|error| error.to_string())?;
    crate::sync_transport::configure_preauth_database(&mut connection)?;
    connection.query_row("SELECT 1 FROM sync_local_identities WHERE id = 'local'", [], |row| row.get::<_, i64>(0))
        .map_err(|error| format!("Sync authentication requires an initialized local identity: {error}"))?;
    Ok(connection)
}

pub(super) fn db_at_root(root: &Path) -> Result<Connection, String> {
    fs::create_dir_all(root).map_err(|error| error.to_string())?;
    let connection =
        Connection::open(root.join("mobile.sqlite3")).map_err(|error| error.to_string())?;
    static INITIALIZED: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    let key = fs::canonicalize(root).map_err(|error| error.to_string())?;
    let mut initialized = INITIALIZED.get_or_init(|| Mutex::new(HashSet::new())).lock()
        .map_err(|_| "Mobile database initialization lock was poisoned.".to_string())?;
    if !initialized.contains(&key) {
        migrate_mobile_db(&connection)?;
        #[cfg(target_os = "ios")]
        relocate_ios_paths(&connection, root)?;
        mark_interrupted_jobs_on_first_open(root, &connection)?;
        ensure_local_identity(&connection)?;
        // Failed initialization remains retryable.
        initialized.insert(key);
    }
    drop(initialized);
    // Legacy manifest hydration can insert read models after initialization.
    materialize_pending_result_revisions(&connection)?;
    Ok(connection)
}

#[cfg(any(target_os = "ios", test))]
fn ios_relocated_path(root: &Path, project_id: &str, stored_path: &str) -> Result<PathBuf, String> {
    let stored_path = Path::new(stored_path);
    let stored_path_text = stored_path
        .to_str()
        .ok_or_else(|| "Stored iOS project path is not valid UTF-8.".to_string())?;
    let separator = std::path::MAIN_SEPARATOR;
    let marker = format!("{separator}projects{separator}{project_id}{separator}");
    let mut parts = stored_path_text.split(&marker);
    let (Some(prefix), Some(relative), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err("Stored iOS project path cannot be safely relocated.".to_string());
    };
    if !stored_path.is_absolute() || prefix.is_empty() || relative.is_empty() {
        return Err("Stored iOS project path cannot be safely relocated.".to_string());
    }
    let project_root = project_root_path(root, project_id)?;
    Ok(project_root.join(safe_relative_path(relative)?))
}

#[cfg(any(target_os = "ios", test))]
pub(super) fn relocate_ios_paths(connection: &Connection, root: &Path) -> Result<(), String> {
    let _storage_guard = super::storage_cleanup::project_storage_mutation_guard();
    let transaction =
        rusqlite::Transaction::new_unchecked(connection, rusqlite::TransactionBehavior::Immediate)
            .map_err(|error| error.to_string())?;
    let rows = {
        let mut statement = transaction
            .prepare(&format!(
                "SELECT {ARTIFACT_COLUMNS} FROM artifacts WHERE project_id IN (SELECT id FROM projects WHERE sync_status != 'deleted')"
            ))
            .map_err(|error| error.to_string())?;
        let mapped = statement
            .query_map([], row_artifact)
            .map_err(|error| error.to_string())?;
        mapped
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    let mut changes = Vec::new();
    for artifact in rows {
        if Path::new(&artifact.path).starts_with(root) {
            continue;
        }
        let new_path = ios_relocated_path(root, &artifact.project_id, &artifact.path)?;
        let expected_sha256 = artifact
            .content_sha256
            .as_deref()
            .ok_or_else(|| "Stored iOS artifact lacks SHA-256 metadata.".to_string())
            .and_then(|value| normalize_sha256(value, "content_sha256"))?;
        let metadata = fs::symlink_metadata(&new_path)
            .map_err(|_| "Relocated iOS artifact is missing.".to_string())?;
        if !metadata.file_type().is_file() {
            return Err("Relocated iOS artifact is not a regular file.".to_string());
        }
        let project_root = project_root_path(root, &artifact.project_id)?;
        let owned =
            super::storage_cleanup::capture_owned_project_file(root, &project_root, &new_path)?;
        super::storage_cleanup::require_owned_project_file(&owned)?;
        if metadata.len() as i64 != artifact.size_bytes
            || file_sha256(&new_path)? != expected_sha256
        {
            return Err("Relocated iOS artifact does not match its registration.".to_string());
        }
        super::storage_cleanup::require_owned_project_file(&owned)?;
        changes.push((artifact.id, artifact.project_id, artifact.path, new_path));
    }
    for (artifact_id, project_id, old_path, new_path) in &changes {
        let new_path = new_path.to_string_lossy();
        transaction
            .execute(
                "UPDATE artifacts SET path = ?1 WHERE id = ?2 AND path = ?3",
                params![new_path.as_ref(), artifact_id, old_path],
            )
            .map_err(|error| error.to_string())?;
        transaction
                .execute(
                    "UPDATE projects SET source_path = CASE WHEN source_path = ?1 THEN ?2 ELSE source_path END, imported_path = CASE WHEN imported_path = ?1 THEN ?2 ELSE imported_path END WHERE id = ?3",
                    params![old_path, new_path.as_ref(), project_id],
                )
                .map_err(|error| error.to_string())?;
    }
    let paths = {
        let mut statement = transaction
            .prepare(
                "SELECT source_path, imported_path FROM projects WHERE sync_status != 'deleted'",
            )
            .map_err(|error| error.to_string())?;
        let mapped = statement
            .query_map([], |row| {
                Ok([row.get::<_, String>(0)?, row.get::<_, String>(1)?])
            })
            .map_err(|error| error.to_string())?;
        mapped
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    if paths
        .into_iter()
        .flatten()
        .any(|path| !path.is_empty() && !Path::new(&path).starts_with(root))
    {
        return Err("Stored iOS project path has no verified artifact registration.".to_string());
    }
    transaction.commit().map_err(|error| error.to_string())
}

fn mark_interrupted_jobs_on_first_open(root: &Path, connection: &Connection) -> Result<(), String> {
    use std::sync::{Mutex, OnceLock};

    static OPENED_DATABASES: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    let database_path = root.join("mobile.sqlite3");
    let mut opened = OPENED_DATABASES
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .map_err(|_| "Mobile database open-state lock was poisoned.".to_string())?;
    if !opened.contains(&database_path) {
        let mut statement = connection
            .prepare(
                "SELECT DISTINCT project_id FROM jobs WHERE project_id IS NOT NULL AND status IN ('pending', 'running') AND type IN ('analyze', 'chords', 'lyrics', 'export', 'preview', 'retune', 'transpose', 'stems')",
            )
            .map_err(|error| error.to_string())?;
        let project_ids = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        #[cfg(any(target_os = "android", test))]
        super::export::fail_interrupted_exports(connection)?;
        fail_interrupted_analyses(connection)?;
        fail_interrupted_chords(connection)?;
        fail_interrupted_lyrics(connection)?;
        fail_interrupted_audio_transforms(connection)?;
        fail_interrupted_stems(connection)?;
        for project_id in project_ids {
            reconcile_project_storage_after_commit(connection, root, &project_id);
        }
        opened.insert(database_path);
    }
    Ok(())
}

fn fail_interrupted_analyses(connection: &Connection) -> Result<(), String> {
    let timestamp = now_iso();
    let jobs = {
        let mut statement = connection.prepare(
            "SELECT id, payload_json FROM jobs WHERE status IN ('pending', 'running') AND type = 'analyze'",
        ).map_err(|error| error.to_string())?;
        let mapped = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        mapped
    };
    for (job_id, payload_raw) in jobs {
        let mut payload = serde_json::from_str::<Value>(&payload_raw).unwrap_or_else(|_| json!({}));
        payload["stage"] = json!("interrupted");
        payload["stage_label"] = json!("Analysis interrupted");
        connection.execute(
            "UPDATE jobs SET status = 'failed', progress = 0, payload_json = ?1, error_message = 'TuneForge restarted before analysis finished. Retry analysis.', completed_at = ?2, updated_at = ?2 WHERE id = ?3 AND status IN ('pending', 'running')",
            params![payload.to_string(), timestamp, job_id],
        ).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn fail_interrupted_chords(connection: &Connection) -> Result<(), String> {
    let timestamp = now_iso();
    let jobs = {
        let mut statement = connection.prepare(
            "SELECT id, payload_json FROM jobs WHERE status IN ('pending', 'running') AND type = 'chords'",
        ).map_err(|error| error.to_string())?;
        let mapped = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        mapped
    };
    for (job_id, payload_raw) in jobs {
        let mut payload = serde_json::from_str::<Value>(&payload_raw).unwrap_or_else(|_| json!({}));
        payload["stage"] = json!("interrupted");
        payload["stage_label"] = json!("Chord generation interrupted");
        connection.execute(
            "UPDATE jobs SET status = 'failed', progress = 0, payload_json = ?1, error_message = 'TuneForge restarted before chord generation finished. Retry chord generation.', completed_at = ?2, updated_at = ?2 WHERE id = ?3 AND status IN ('pending', 'running')",
            params![payload.to_string(), timestamp, job_id],
        ).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn fail_interrupted_lyrics(connection: &Connection) -> Result<(), String> {
    let timestamp = now_iso();
    let jobs = {
        let mut statement = connection.prepare(
            "SELECT id, payload_json FROM jobs WHERE status IN ('pending', 'running') AND type = 'lyrics'",
        ).map_err(|error| error.to_string())?;
        let mapped = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        mapped
    };
    for (job_id, payload_raw) in jobs {
        let mut payload = serde_json::from_str::<Value>(&payload_raw).unwrap_or_else(|_| json!({}));
        payload["stage"] = json!("interrupted");
        payload["stage_label"] = json!("Whisper Turbo setup stopped");
        connection.execute(
            "UPDATE jobs SET status = 'failed', progress = 0, payload_json = ?1, error_message = 'Whisper Turbo setup stopped. Retry downloads the full model from the beginning.', completed_at = ?2, updated_at = ?2 WHERE id = ?3 AND status IN ('pending', 'running')",
            params![payload.to_string(), timestamp, job_id],
        ).map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub(super) fn fail_interrupted_stems(connection: &Connection) -> Result<(), String> {
    connection.execute("UPDATE jobs SET status='failed', progress=0, payload_json=json_set(payload_json,'$.stage','interrupted','$.stage_label','Stem separation interrupted'), error_message='Stem separation was interrupted when TuneForge restarted. Retry the operation.', completed_at=?1, updated_at=?1 WHERE status IN ('pending','running') AND type='stems'",params![now_iso()])
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn fail_interrupted_audio_transforms(connection: &Connection) -> Result<(), String> {
    let timestamp = now_iso();
    connection
        .execute(
            "UPDATE jobs SET status = 'failed', progress = 0, error_message = 'Audio conversion was interrupted when TuneForge restarted. Retry the operation.', completed_at = ?1, updated_at = ?1 WHERE status IN ('pending', 'running') AND type IN ('preview', 'retune', 'transpose')",
            params![timestamp],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn migrate_mobile_db(connection: &Connection) -> Result<(), String> {
    let current_version = connection
        .query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
        .map_err(|error| error.to_string())?;
    if current_version > MOBILE_DB_VERSION {
        return Err(format!(
            "Mobile database version {current_version} is newer than supported version {MOBILE_DB_VERSION}."
        ));
    }
    if current_version == MOBILE_DB_VERSION {
        return Ok(());
    }

    connection
        .execute_batch(MOBILE_CORE_SCHEMA_SQL)
        .map_err(|error| error.to_string())?;
    add_mobile_sync_columns(connection)?;
    connection
        .execute_batch(
            r#"
            CREATE UNIQUE INDEX IF NOT EXISTS uq_artifacts_cache_key
                ON artifacts(cache_key)
                WHERE cache_key IS NOT NULL;
            "#,
        )
        .map_err(|error| error.to_string())?;
    connection
        .execute_batch(MOBILE_SYNC_SCHEMA_SQL)
        .map_err(|error| error.to_string())?;
    connection
        .pragma_update(None, "user_version", MOBILE_DB_VERSION)
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn add_mobile_sync_columns(connection: &Connection) -> Result<(), String> {
    add_column_if_missing(connection, "projects", "source_sha256", "TEXT")?;
    add_column_if_missing(
        connection,
        "projects",
        "sync_status",
        "TEXT NOT NULL DEFAULT 'local'",
    )?;
    add_column_if_missing(connection, "projects", "sync_status_reason", "TEXT")?;
    add_column_if_missing(
        connection,
        "projects",
        "sync_required_artifact_ids_json",
        "TEXT NOT NULL DEFAULT '[]'",
    )?;
    add_column_if_missing(
        connection,
        "projects",
        "sync_provider_device_ids_json",
        "TEXT NOT NULL DEFAULT '[]'",
    )?;
    add_column_if_missing(
        connection,
        "projects",
        "sync_conflict_count",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(
        connection,
        "projects",
        "sync_status_updated_at",
        "TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z'",
    )?;
    add_column_if_missing(connection, "artifacts", "content_sha256", "TEXT")?;
    add_column_if_missing(connection, "artifacts", "cache_key", "TEXT")?;
    add_column_if_missing(
        connection,
        "artifacts",
        "updated_at",
        "TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z'",
    )?;
    connection
        .execute(
            "UPDATE artifacts SET updated_at = created_at WHERE updated_at = '1970-01-01T00:00:00.000Z'",
            [],
        )
        .map_err(|error| error.to_string())?;
    connection
        .execute_batch(
            "CREATE TRIGGER IF NOT EXISTS artifacts_updated_at_after_insert
             AFTER INSERT ON artifacts
             WHEN NEW.updated_at = '1970-01-01T00:00:00.000Z'
             BEGIN
                 UPDATE artifacts SET updated_at = NEW.created_at WHERE id = NEW.id;
             END;",
        )
        .map_err(|error| error.to_string())?;
    add_column_if_missing(
        connection,
        "lyrics_transcripts",
        "language_override",
        "TEXT",
    )?;
    add_column_if_missing(connection, "analysis_results", "timing_json", "TEXT")?;
    add_column_if_missing(connection, "analysis_results", "updated_at", "TEXT")?;
    add_column_if_missing(
        connection,
        "analysis_results",
        "metadata_json",
        "TEXT NOT NULL DEFAULT '{}'",
    )?;
    connection
        .execute(
            "UPDATE analysis_results SET updated_at = created_at WHERE updated_at IS NULL",
            [],
        )
        .map_err(|error| error.to_string())?;
    add_column_if_missing(
        connection,
        "chord_timelines",
        "segments_json",
        "TEXT NOT NULL DEFAULT '[]'",
    )?;
    add_column_if_missing(
        connection,
        "chord_timelines",
        "source_kind",
        "TEXT NOT NULL DEFAULT 'generated'",
    )?;
    add_column_if_missing(
        connection,
        "chord_timelines",
        "metadata_json",
        "TEXT NOT NULL DEFAULT '{}'",
    )?;
    connection
        .execute(
            "UPDATE chord_timelines SET segments_json = timeline_json WHERE segments_json = '[]' AND timeline_json IS NOT NULL",
            [],
        )
        .map_err(|error| error.to_string())?;
    connection
        .execute(
            "UPDATE chord_timelines SET source_kind = 'user-edited' WHERE has_user_edits != 0 AND source_kind = 'generated'",
            [],
        )
        .map_err(|error| error.to_string())?;
    add_column_if_missing(
        connection,
        "jobs",
        "result_artifact_ids_json",
        "TEXT NOT NULL DEFAULT '[]'",
    )?;
    add_column_if_missing(
        connection,
        "jobs",
        "payload_json",
        "TEXT NOT NULL DEFAULT '{}'",
    )?;
    add_column_if_missing(
        connection,
        "jobs",
        "cancel_requested",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    Ok(())
}

pub(super) fn add_column_if_missing(
    connection: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<(), String> {
    if table_has_column(connection, table, column)? {
        return Ok(());
    }
    let sql = format!("ALTER TABLE {table} ADD COLUMN {column} {definition}");
    connection
        .execute(&sql, [])
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn table_has_column(
    connection: &Connection,
    table: &str,
    column: &str,
) -> Result<bool, String> {
    let mut statement = connection
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|error| error.to_string())?;
    for row in rows {
        if row.map_err(|error| error.to_string())? == column {
            return Ok(true);
        }
    }
    Ok(false)
}
pub(super) fn row_project(row: &Row<'_>) -> rusqlite::Result<ProjectSchema> {
    let sync_status: String = row.get(9)?;
    let sync_required_artifact_ids_json: String = row
        .get::<_, Option<String>>(11)?
        .unwrap_or_else(|| DEFAULT_SYNC_LIST_JSON.to_string());
    let sync_provider_device_ids_json: String = row
        .get::<_, Option<String>>(12)?
        .unwrap_or_else(|| DEFAULT_SYNC_LIST_JSON.to_string());
    Ok(ProjectSchema {
        id: row.get(0)?,
        display_name: row.get(1)?,
        source_key_override: row.get(2)?,
        source_sha256: row.get(3)?,
        source_path: row.get(4)?,
        imported_path: row.get(5)?,
        duration_seconds: row.get(6)?,
        sample_rate: row.get(7)?,
        channels: row.get(8)?,
        sync_editable: sync_editable(&sync_status),
        sync_status,
        sync_status_reason: row.get(10)?,
        sync_required_artifact_ids: string_list_from_json(&sync_required_artifact_ids_json),
        sync_provider_device_ids: string_list_from_json(&sync_provider_device_ids_json),
        sync_conflict_count: row.get(13)?,
        created_at: row.get(14)?,
        updated_at: row.get(15)?,
    })
}

pub(super) fn row_artifact(row: &Row<'_>) -> rusqlite::Result<ArtifactSchema> {
    let metadata_raw: String = row.get(10)?;
    Ok(ArtifactSchema {
        id: row.get(0)?,
        project_id: row.get(1)?,
        r#type: row.get(2)?,
        format: row.get(3)?,
        path: row.get(4)?,
        content_sha256: row.get(5)?,
        size_bytes: row.get(6)?,
        file_integrity: None,
        generated_by: row.get(7)?,
        can_delete: row.get::<_, i64>(8)? != 0,
        can_regenerate: row.get::<_, i64>(9)? != 0,
        metadata: serde_json::from_str(&metadata_raw).unwrap_or_else(|_| json!({})),
        cache_key: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

pub(super) fn row_job(row: &Row<'_>) -> rusqlite::Result<JobSchema> {
    let result_artifact_ids_json: String = row
        .get::<_, Option<String>>(6)?
        .unwrap_or_else(|| DEFAULT_SYNC_LIST_JSON.to_string());
    let payload_raw: String = row
        .get::<_, Option<String>>(14)?
        .unwrap_or_else(|| "{}".to_string());
    let payload = serde_json::from_str::<Value>(&payload_raw).unwrap_or_else(|_| json!({}));
    Ok(JobSchema {
        id: row.get(0)?,
        project_id: row.get(1)?,
        r#type: row.get(2)?,
        status: row.get(3)?,
        progress: row.get(4)?,
        stage: payload
            .get("stage")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        stage_label: payload
            .get("stage_label")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        source_artifact_id: row.get(5)?,
        result_artifact_ids: string_list_from_json(&result_artifact_ids_json),
        beat_backend: payload
            .get("beat_backend")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        analysis_request: payload.get("beat_backend").map(|_| {
            let mut request = serde_json::Map::new();
            for field in ["beat_backend", "force", "include_tempo"] {
                if let Some(value) = payload.get(field) {
                    request.insert(field.to_string(), value.clone());
                }
            }
            Value::Object(request)
        }),
        chord_backend: payload
            .get("chord_backend")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        chord_backend_fallback_from: payload
            .get("chord_backend_fallback_from")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        chord_source: payload
            .get("chord_source")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        error_message: row.get(7)?,
        runtime_device: row.get(8)?,
        runtime_detail: payload
            .get("runtime_detail")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        started_at: row.get(9)?,
        completed_at: row.get(10)?,
        duration_seconds: row.get(11)?,
        export_result: payload.get("export_result").cloned(),
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

pub(super) fn list_project_display_names(
    connection: &Connection,
) -> Result<HashMap<String, String>, String> {
    let mut statement = connection
        .prepare("SELECT id, display_name FROM projects")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?;
    let mut display_names = HashMap::new();
    for row in rows {
        let (project_id, display_name) = row.map_err(|error| error.to_string())?;
        display_names.insert(project_id, display_name);
    }
    Ok(display_names)
}

pub(super) fn row_trusted_peer(row: &Row<'_>) -> rusqlite::Result<SyncTrustedPeerSchema> {
    let endpoint_hints_json: String = row.get(4)?;
    Ok(SyncTrustedPeerSchema {
        device_id: row.get(0)?,
        sync_group_id: row.get(1)?,
        display_name: row.get(2)?,
        public_key: row.get(3)?,
        endpoint_hints: string_list_from_json(&endpoint_hints_json),
        trusted_at: row.get(5)?,
        revoked_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

pub(super) fn row_staged_artifact(row: &Row<'_>) -> rusqlite::Result<SyncStagedArtifactSchema> {
    let metadata_raw: String = row.get(4)?;
    Ok(SyncStagedArtifactSchema {
        content_sha256: row.get(0)?,
        size_bytes: row.get(1)?,
        relative_path: row.get(2)?,
        provider_device_id: row.get(3)?,
        metadata: public_staging_metadata(
            serde_json::from_str(&metadata_raw).unwrap_or_else(|_| json!({})),
        ),
        verified_at: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

const REVISION_PAYLOAD_DIGEST_CACHE_CAPACITY: usize = 4096;

#[derive(Clone)]
struct RevisionPayloadDigests {
    canonical: String,
    legacy: Option<String>,
}

#[derive(Default)]
struct RevisionPayloadDigestMemo {
    entries: HashMap<[u8; 32], RevisionPayloadDigests>,
    insertion_order: VecDeque<[u8; 32]>,
}

impl RevisionPayloadDigestMemo {
    fn insert(&mut self, key: [u8; 32], digests: RevisionPayloadDigests) {
        if let Some(existing) = self.entries.get_mut(&key) {
            if existing.legacy.is_none() {
                existing.legacy = digests.legacy;
            }
            return;
        }
        if self.entries.len() == REVISION_PAYLOAD_DIGEST_CACHE_CAPACITY {
            if let Some(oldest) = self.insertion_order.pop_front() {
                self.entries.remove(&oldest);
            }
        }
        self.entries.insert(key, digests);
        self.insertion_order.push_back(key);
    }
}

#[derive(Default)]
struct RevisionPayloadDigestCache {
    memo: Mutex<RevisionPayloadDigestMemo>,
    #[cfg(test)]
    canonical_computations: std::sync::atomic::AtomicUsize,
    #[cfg(test)]
    legacy_computations: std::sync::atomic::AtomicUsize,
}

fn revision_payload_digest_cache() -> &'static RevisionPayloadDigestCache {
    static CACHE: OnceLock<RevisionPayloadDigestCache> = OnceLock::new();
    CACHE.get_or_init(RevisionPayloadDigestCache::default)
}

fn revision_payload_digests(
    cache: &RevisionPayloadDigestCache,
    payload_raw: &str,
    payload: &Value,
    stored_hash: &str,
) -> RevisionPayloadDigests {
    // Cache only computed digests of the actual payload bytes, never a row's claimed hash.
    let key: [u8; 32] = Sha256::digest(payload_raw.as_bytes()).into();
    let cached = cache
        .memo
        .lock()
        .ok()
        .and_then(|memo| memo.entries.get(&key).cloned());
    let missing = cached.is_none();
    let mut digests = cached.unwrap_or_else(|| {
        #[cfg(test)]
        cache
            .canonical_computations
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        RevisionPayloadDigests {
            canonical: revision_payload_sha256(payload),
            legacy: None,
        }
    });
    let needs_legacy = stored_hash != digests.canonical && digests.legacy.is_none();
    if needs_legacy {
        #[cfg(test)]
        cache
            .legacy_computations
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        digests.legacy = Some(legacy_revision_payload_sha256(payload));
    }
    // Formatting and hashing stay outside the mutex; duplicate misses may compute independently.
    if missing || needs_legacy {
        if let Ok(mut memo) = cache.memo.lock() {
            memo.insert(key, digests.clone());
        }
    }
    digests
}

pub(super) fn row_entity_revision(
    row: &Row<'_>,
) -> rusqlite::Result<SyncProjectManifestEntityRevisionSchema> {
    row_entity_revision_with_cache(row, revision_payload_digest_cache())
}

fn row_entity_revision_with_cache(
    row: &Row<'_>,
    cache: &RevisionPayloadDigestCache,
) -> rusqlite::Result<SyncProjectManifestEntityRevisionSchema> {
    let metadata_raw: String = row.get(10)?;
    let payload_raw: String = row.get(11)?;
    let payload = serde_json::from_str(&payload_raw);
    let valid_payload = payload.is_ok();
    let mut revision = SyncProjectManifestEntityRevisionSchema {
        revision_id: row.get(0)?,
        project_id: row.get(1)?,
        entity_type: row.get(2)?,
        entity_id: row.get(3)?,
        revision_type: row.get(4)?,
        base_revision_id: row.get(5)?,
        author_device_id: row.get(6)?,
        source_artifact_id: row.get(7)?,
        content_sha256: row.get(8)?,
        state: row.get(9)?,
        metadata: serde_json::from_str(&metadata_raw).unwrap_or_else(|_| json!({})),
        payload: payload.unwrap_or_else(|_| json!({})),
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
    };
    if valid_payload {
        let digests = revision_payload_digests(
            cache,
            &payload_raw,
            &revision.payload,
            &revision.content_sha256,
        );
        // Recheck this row's current claim even when another row populated the digest cache.
        if revision.content_sha256 != digests.canonical
            && digests.legacy.as_deref() == Some(revision.content_sha256.as_str())
        {
            revision.content_sha256 = digests.canonical;
        }
    }
    Ok(revision)
}

pub(super) fn row_delete_tombstone(row: &Row<'_>) -> rusqlite::Result<SyncDeleteTombstoneSchema> {
    let prior_metadata_raw: String = row.get(7)?;
    let prior_metadata =
        serde_json::from_str::<Value>(&prior_metadata_raw).unwrap_or_else(|_| json!({}));
    Ok(SyncDeleteTombstoneSchema {
        tombstone_id: row.get(0)?,
        sync_group_id: row.get(1)?,
        project_id: row.get(2)?,
        target_type: row.get(3)?,
        target_id: row.get(4)?,
        author_device_id: row.get(5)?,
        deleted_at: row.get(6)?,
        prior_metadata: sanitize_sync_manifest_value(&prior_metadata),
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

pub(super) fn get_project_schema(
    connection: &Connection,
    project_id: &str,
) -> Result<ProjectSchema, String> {
    connection
        .query_row(
            &format!("SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ?1"),
            params![project_id],
            row_project,
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "Project not found.".to_string())
}

pub(super) fn require_sync_editable_project(
    connection: &Connection,
    project_id: &str,
) -> Result<ProjectSchema, String> {
    let project = get_project_schema(connection, project_id)?;
    require_sync_editable_status(&project.sync_status)?;
    Ok(project)
}

pub(super) fn create_failed_job(
    connection: &Connection,
    project_id: &str,
    job_type: &str,
    message: &str,
) -> Result<JobSchema, String> {
    let timestamp = now_iso();
    let job = JobSchema {
        id: new_id("job"),
        project_id: Some(project_id.to_string()),
        r#type: job_type.to_string(),
        status: "failed".to_string(),
        progress: 0,
        stage: None,
        stage_label: None,
        source_artifact_id: None,
        result_artifact_ids: Vec::new(),
        beat_backend: None,
        analysis_request: None,
        chord_backend: None,
        chord_backend_fallback_from: None,
        chord_source: None,
        error_message: Some(message.to_string()),
        runtime_device: None,
        runtime_detail: None,
        started_at: Some(timestamp.clone()),
        completed_at: Some(timestamp.clone()),
        duration_seconds: Some(0.0),
        export_result: None,
        created_at: timestamp.clone(),
        updated_at: timestamp,
    };
    connection
        .execute(
            "INSERT INTO jobs (id, project_id, type, status, progress, source_artifact_id, result_artifact_ids_json, error_message, runtime_device, started_at, completed_at, duration_seconds, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                job.id,
                job.project_id,
                job.r#type,
                job.status,
                job.progress,
                job.source_artifact_id,
                DEFAULT_SYNC_LIST_JSON,
                job.error_message,
                job.runtime_device,
                job.started_at,
                job.completed_at,
                job.duration_seconds,
                job.created_at,
                job.updated_at,
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(job)
}

pub(super) fn create_completed_job(
    connection: &Connection,
    project_id: &str,
    job_type: &str,
    source_artifact_id: Option<String>,
) -> Result<JobSchema, String> {
    let timestamp = now_iso();
    let job = JobSchema {
        id: new_id("job"),
        project_id: Some(project_id.to_string()),
        r#type: job_type.to_string(),
        status: "completed".to_string(),
        progress: 100,
        stage: None,
        stage_label: None,
        source_artifact_id,
        result_artifact_ids: Vec::new(),
        beat_backend: None,
        analysis_request: None,
        chord_backend: None,
        chord_backend_fallback_from: None,
        chord_source: None,
        error_message: None,
        runtime_device: Some("cpu".to_string()),
        runtime_detail: None,
        started_at: Some(timestamp.clone()),
        completed_at: Some(timestamp.clone()),
        duration_seconds: Some(0.0),
        export_result: None,
        created_at: timestamp.clone(),
        updated_at: timestamp,
    };
    connection
        .execute(
            "INSERT INTO jobs (id, project_id, type, status, progress, source_artifact_id, result_artifact_ids_json, error_message, runtime_device, started_at, completed_at, duration_seconds, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                job.id,
                job.project_id,
                job.r#type,
                job.status,
                job.progress,
                job.source_artifact_id,
                DEFAULT_SYNC_LIST_JSON,
                job.error_message,
                job.runtime_device,
                job.started_at,
                job.completed_at,
                job.duration_seconds,
                job.created_at,
                job.updated_at,
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(job)
}

pub(super) fn create_pending_processing_job(
    connection: &Connection, project_id: &str, job_type: &str, source_artifact_id: Option<String>,
) -> Result<JobSchema, String> {
    let mut job = create_running_job(connection, project_id, job_type, source_artifact_id)?;
    connection.execute("UPDATE jobs SET status = 'pending', progress = 0, started_at = NULL WHERE id = ?1", params![job.id]).map_err(|error| error.to_string())?;
    job.status = "pending".into(); job.progress = 0; job.started_at = None;
    Ok(job)
}

pub(super) fn dequeue_processing_job(connection: &Connection, job_id: &str) -> Result<bool, String> {
    let timestamp = now_iso();
    connection.execute("UPDATE jobs SET status = 'running', progress = 0, started_at = ?1, updated_at = ?1 WHERE id = ?2 AND status = 'pending' AND cancel_requested = 0", params![timestamp, job_id])
        .map(|count| count == 1).map_err(|error| error.to_string())
}

pub(super) fn processing_result_revision(connection: &Connection, project_id: &str, kind: &str) -> Result<Option<String>, String> {
    let sql = match kind {
        "chords" => "SELECT json_array(source_segments_json, segments_json, timeline_json, has_user_edits, updated_at) FROM chord_timelines WHERE project_id = ?1",
        "analyze" => "SELECT json_array(source_artifact_id, estimated_key, key_confidence, estimated_reference_hz, tuning_offset_cents, tempo_bpm, timing_json, analysis_version, updated_at, metadata_json) FROM analysis_results WHERE project_id = ?1",
        _ => return Err("Unsupported processing result.".into()),
    };
    let snapshot: Option<String> = connection.query_row(sql, params![project_id], |row| row.get(0)).optional().map_err(|error| error.to_string())?;
    Ok(snapshot.map(|value| Sha256::digest(value.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()))
}

pub(super) fn validate_processing_revision(connection: &Connection, project_id: &str, kind: &str, job_id: &str) -> Result<(), String> {
    let raw: String = connection.query_row("SELECT payload_json FROM jobs WHERE id = ?1", params![job_id], |row| row.get(0)).map_err(|error| error.to_string())?;
    let payload: Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
    if let Some(expected) = payload.get("result_revision") {
        if expected.as_str() != processing_result_revision(connection, project_id, kind)?.as_deref() {
            return Err("Saved results changed while this job was waiting or running. Newer results were preserved. Retry this job.".into());
        }
    }
    Ok(())
}

pub(super) fn create_running_job(
    connection: &Connection,
    project_id: &str,
    job_type: &str,
    source_artifact_id: Option<String>,
) -> Result<JobSchema, String> {
    let timestamp = now_iso();
    let job = JobSchema {
        id: new_id("job"),
        project_id: Some(project_id.to_string()),
        r#type: job_type.to_string(),
        status: "running".to_string(),
        progress: 5,
        stage: None,
        stage_label: None,
        source_artifact_id,
        result_artifact_ids: Vec::new(),
        beat_backend: None,
        analysis_request: None,
        chord_backend: None,
        chord_backend_fallback_from: None,
        chord_source: None,
        error_message: None,
        runtime_device: Some("cpu".to_string()),
        runtime_detail: None,
        started_at: Some(timestamp.clone()),
        completed_at: None,
        duration_seconds: None,
        export_result: None,
        created_at: timestamp.clone(),
        updated_at: timestamp,
    };
    connection
        .execute(
            "INSERT INTO jobs (id, project_id, type, status, progress, source_artifact_id, result_artifact_ids_json, error_message, runtime_device, started_at, completed_at, duration_seconds, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                job.id,
                job.project_id,
                job.r#type,
                job.status,
                job.progress,
                job.source_artifact_id,
                DEFAULT_SYNC_LIST_JSON,
                job.error_message,
                job.runtime_device,
                job.started_at,
                job.completed_at,
                job.duration_seconds,
                job.created_at,
                job.updated_at,
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(job)
}

pub(super) fn set_job_runtime_device(
    connection: &Connection,
    job: &mut JobSchema,
    runtime_device: Option<&str>,
) -> Result<(), String> {
    let timestamp = now_iso();
    let updated = connection
        .execute(
            "UPDATE jobs SET runtime_device = ?1, updated_at = ?2 WHERE id = ?3",
            params![runtime_device, timestamp, job.id],
        )
        .map_err(|error| error.to_string())?;
    if updated != 1 {
        return Err("Job runtime device could not be updated.".to_string());
    }
    job.runtime_device = runtime_device.map(ToString::to_string);
    job.updated_at = timestamp;
    Ok(())
}

pub(super) fn create_lyrics_running_job(
    connection: &Connection,
    project_id: &str,
    source_artifact_id: Option<String>,
) -> Result<JobSchema, String> {
    let mut job = create_pending_processing_job(connection, project_id, "lyrics", source_artifact_id)?;
    set_job_runtime_device(connection, &mut job, None)?;
    Ok(job)
}

pub(super) fn create_lyrics_completed_job(
    connection: &Connection,
    project_id: &str,
    source_artifact_id: Option<String>,
) -> Result<JobSchema, String> {
    let transaction = connection
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let mut job = create_completed_job(&transaction, project_id, "lyrics", source_artifact_id)?;
    set_job_runtime_device(&transaction, &mut job, None)?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(job)
}

pub(super) fn lyrics_transcript_revision(
    connection: &Connection,
    project_id: &str,
) -> Result<Option<String>, String> {
    let revision = connection
        .query_row(
            "SELECT source_segments_json, segments_json, has_user_edits, updated_at FROM lyrics_transcripts WHERE project_id = ?1",
            params![project_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    Ok(revision.map(|(source, current, edited, updated)| {
        let mut digest = Sha256::new();
        for value in [source.as_bytes(), current.as_bytes(), updated.as_bytes()] {
            digest.update((value.len() as u64).to_le_bytes());
            digest.update(value);
        }
        digest.update(edited.to_le_bytes());
        digest
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    }))
}

pub(super) fn register_job_staging_path(
    connection: &Connection,
    job_id: &str,
    staging_path: &Path,
) -> Result<(), String> {
    let _storage_guard = super::storage_cleanup::project_storage_mutation_guard();
    let payload_raw = connection
        .query_row(
            "SELECT payload_json FROM jobs WHERE id = ?1 AND status IN ('pending', 'running')",
            params![job_id],
            |row| row.get::<_, String>(0),
        )
        .map_err(|error| error.to_string())?;
    let mut payload = serde_json::from_str::<Value>(&payload_raw).unwrap_or_else(|_| json!({}));
    payload["staging_path"] = json!(staging_path.to_string_lossy());
    connection
        .execute(
            "UPDATE jobs SET payload_json = ?1, updated_at = ?2 WHERE id = ?3 AND status IN ('pending', 'running')",
            params![payload.to_string(), now_iso(), job_id],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn update_job_progress(
    connection: &Connection,
    job_id: &str,
    progress: i64,
) -> Result<(), String> {
    connection
        .execute(
            "UPDATE jobs SET progress = ?1, updated_at = ?2 WHERE id = ?3 AND status IN ('pending', 'running')",
            params![progress, now_iso(), job_id],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[derive(Default)]
struct ProgressStamp { stage: String, label: String, progress: i64, at: Option<std::time::Instant> }

pub(super) fn update_job_stage(
    connection: &Connection,
    job_id: &str,
    progress: i64,
    stage: &str,
    stage_label: &str,
) -> Result<(), String> {
    static STAMPS: OnceLock<Mutex<HashMap<(String, String), ProgressStamp>>> = OnceLock::new();
    let database = connection.path().unwrap_or("").to_string();
    let mut stamps = STAMPS.get_or_init(|| Mutex::new(HashMap::new())).lock().map_err(|_| "Progress lock was poisoned.".to_string())?;
    let key = (database, job_id.to_string());
    if let Some(stamp) = stamps.get(&key) {
        if stamp.stage == stage && ((stamp.progress == progress && stamp.label == stage_label)
            || stamp.at.is_some_and(|at| at.elapsed() < std::time::Duration::from_millis(250))) { return Ok(()); }
    }
    let payload_raw = connection
        .query_row(
            "SELECT payload_json FROM jobs WHERE id = ?1",
            params![job_id],
            |row| row.get::<_, String>(0),
        )
        .map_err(|error| error.to_string())?;
    let mut payload = serde_json::from_str::<Value>(&payload_raw).unwrap_or_else(|_| json!({}));
    payload["stage"] = json!(stage);
    payload["stage_label"] = json!(stage_label);
    connection.execute(
        "UPDATE jobs SET progress = ?1, payload_json = ?2, updated_at = ?3 WHERE id = ?4 AND status = 'running' AND cancel_requested = 0",
        params![progress, payload.to_string(), now_iso(), job_id],
    ).map_err(|error| error.to_string())?;
    if stamps.len() >= 512 { stamps.clear(); }
    stamps.insert(key, ProgressStamp { stage: stage.to_string(), label: stage_label.to_string(), progress, at: Some(std::time::Instant::now()) });
    Ok(())
}

pub(super) fn complete_running_job(
    connection: &Connection,
    job_id: &str,
    duration_seconds: f64,
) -> Result<(), String> {
    let timestamp = now_iso();
    connection
        .execute(
            "UPDATE jobs SET status = 'completed', progress = 100, error_message = NULL, runtime_device = 'cpu', completed_at = ?1, duration_seconds = ?2, updated_at = ?1 WHERE id = ?3 AND status IN ('pending', 'running')",
            params![timestamp, duration_seconds, job_id],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn fail_running_job(
    connection: &Connection,
    job_id: &str,
    message: &str,
    duration_seconds: f64,
) -> Result<(), String> {
    let timestamp = now_iso();
    connection
        .execute(
            "UPDATE jobs SET status = 'failed', progress = 0, error_message = ?1, completed_at = ?2, duration_seconds = ?3, updated_at = ?2 WHERE id = ?4 AND status IN ('pending', 'running')",
            params![message, timestamp, duration_seconds, job_id],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn get_source_artifact(
    connection: &Connection,
    project_id: &str,
) -> Result<ArtifactSchema, String> {
    connection
        .query_row(
            &format!("SELECT {ARTIFACT_COLUMNS} FROM artifacts WHERE project_id = ?1 AND type = 'source_audio' ORDER BY created_at DESC LIMIT 1"),
            params![project_id],
            row_artifact,
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "Source audio is missing.".to_string())
}

pub(super) fn project_root_path(root: &Path, project_id: &str) -> Result<PathBuf, String> {
    let canonical_project_id = validate_canonical_project_id(project_id)?;
    let projects_root = root.join("projects");
    let project_root = projects_root.join(canonical_project_id);
    if !project_root.starts_with(&projects_root) {
        return Err("Project path escapes the mobile app data root.".to_string());
    }
    Ok(project_root)
}

pub(super) fn project_cleanup_root_path(root: &Path, project_id: &str) -> Result<PathBuf, String> {
    if let Ok(project_root) = project_root_path(root, project_id) {
        return Ok(project_root);
    }
    let project_id = safe_legacy_project_id_component(project_id)?;
    let projects_root = root.join("projects");
    let project_root = projects_root.join(project_id);
    if !project_root.starts_with(&projects_root) {
        return Err("Project cleanup path escapes the mobile app data root.".to_string());
    }
    Ok(project_root)
}

pub(super) fn safe_relative_path(relative_path: &str) -> Result<PathBuf, String> {
    let mut path = PathBuf::new();
    for part in safe_sync_relative_path_parts(relative_path)? {
        path.push(part);
    }
    Ok(path)
}

pub(super) fn ensure_mobile_project_dirs(root: &Path, project_id: &str) -> Result<(), String> {
    let project_root = project_root_path(root, project_id)?;
    for directory in [
        project_root.clone(),
        project_root.join("source"),
        project_root.join("analysis"),
        project_root.join("previews"),
        project_root.join("stems"),
        project_root.join("exports"),
    ] {
        fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub(super) fn relative_artifact_path(root: &Path, artifact: &ArtifactSchema) -> Option<String> {
    let project_root = project_root_path(root, &artifact.project_id)
        .ok()?
        .canonicalize()
        .ok()
        .or_else(|| project_root_path(root, &artifact.project_id).ok());
    let artifact_path = Path::new(&artifact.path)
        .canonicalize()
        .ok()
        .or_else(|| Some(PathBuf::from(&artifact.path)))?;
    artifact_path
        .strip_prefix(project_root?)
        .ok()
        .map(|relative| relative.to_string_lossy().replace('\\', "/"))
}

pub(super) fn manifest_artifact_from_artifact(
    root: &Path,
    artifact: ArtifactSchema,
) -> Result<SyncProjectManifestArtifactSchema, String> {
    let relative_path = relative_artifact_path(root, &artifact)
        .ok_or_else(|| "Project artifact path is outside the mobile app data root.".to_string())?;
    safe_relative_path(&relative_path)?;
    let content_sha256 = artifact
        .content_sha256
        .as_ref()
        .ok_or_else(|| "Project artifact is missing content SHA-256 metadata.".to_string())
        .and_then(|value| normalize_sha256(value, "content_sha256"))?;
    let metadata = fs::metadata(&artifact.path)
        .map_err(|_| "Project artifact file is missing.".to_string())?;
    if !metadata.is_file() {
        return Err("Project artifact path is not a file.".to_string());
    }
    let actual_size = metadata.len() as i64;
    if actual_size != artifact.size_bytes {
        return Err("Project artifact file size does not match its metadata.".to_string());
    }
    Ok(SyncProjectManifestArtifactSchema {
        artifact_id: artifact.id,
        project_id: artifact.project_id,
        r#type: artifact.r#type,
        format: artifact.format,
        relative_path,
        content_sha256,
        size_bytes: artifact.size_bytes,
        generated_by: artifact.generated_by,
        can_delete: artifact.can_delete,
        can_regenerate: artifact.can_regenerate,
        cache_key: artifact.cache_key,
        metadata: sanitize_sync_manifest_value(&artifact.metadata),
        created_at: normalize_sync_timestamp_utc(&artifact.created_at, "artifact created_at")?,
        updated_at: Some(normalize_sync_timestamp_utc(
            &artifact.updated_at,
            "artifact updated_at",
        )?),
    })
}

pub(super) fn project_source_sha256(project: &ProjectSchema) -> Result<String, String> {
    let source_sha256 = project.source_sha256.as_ref().ok_or_else(|| {
        "Project cannot be exported for sync because it is missing source SHA-256 metadata."
            .to_string()
    })?;
    let normalized = normalize_sha256(source_sha256, "source_sha256")?;
    let expected_project_id = source_hash_to_project_id(&normalized)?;
    if project.id != expected_project_id {
        return Err(
            "Project cannot be exported for sync because its project ID is not canonical."
                .to_string(),
        );
    }
    Ok(normalized)
}

pub(super) fn find_existing_project_source(
    connection: &Connection,
    project_id: &str,
    source_sha256: &str,
) -> Result<Option<ProjectSchema>, String> {
    connection
        .query_row(
            &format!(
                "SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ?1 OR source_sha256 = ?2 ORDER BY created_at ASC, id ASC LIMIT 1"
            ),
            params![project_id, source_sha256],
            row_project,
        )
        .optional()
        .map_err(|error| error.to_string())
}

pub(super) fn list_project_artifacts(
    connection: &Connection,
    project_id: &str,
) -> Result<Vec<ArtifactSchema>, String> {
    let mut statement = connection
        .prepare(&format!(
            "SELECT {ARTIFACT_COLUMNS} FROM artifacts WHERE project_id = ?1 ORDER BY created_at ASC, id ASC"
        ))
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![project_id], row_artifact)
        .map_err(|error| error.to_string())?;
    let mut artifacts = Vec::new();
    for row in rows {
        artifacts.push(row.map_err(|error| error.to_string())?);
    }
    Ok(artifacts)
}

pub(super) fn list_project_entity_revisions(
    connection: &Connection,
    project_id: &str,
) -> Result<Vec<SyncProjectManifestEntityRevisionSchema>, String> {
    let mut statement = connection
        .prepare(&format!(
            "SELECT {SYNC_ENTITY_REVISION_COLUMNS} FROM sync_entity_revisions WHERE project_id = ?1 ORDER BY entity_type ASC, entity_id ASC, created_at ASC, id ASC"
        ))
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![project_id], row_entity_revision)
        .map_err(|error| error.to_string())?;
    let mut revisions = Vec::new();
    for row in rows {
        let mut revision = row.map_err(|error| error.to_string())?;
        revision.created_at =
            normalize_sync_timestamp_utc(&revision.created_at, "revision created_at")?;
        revision.updated_at =
            normalize_sync_timestamp_utc(&revision.updated_at, "revision updated_at")?;
        if matches!(
            revision.entity_type.as_str(),
            "analysis" | "chords" | "lyrics"
        ) {
            revision.source_artifact_id = super::manifests::result_source_artifact_id(
                connection,
                project_id,
                revision.source_artifact_id,
                "Result revision",
            )?;
        }
        revisions.push(revision);
    }
    let analysis_winner = revisions
        .iter()
        .filter(|revision| {
            revision.entity_type == "analysis"
                && matches!(revision.state.as_str(), "active" | "current")
        })
        .max_by_key(|revision| revision_lww_key(revision))
        .map(|revision| revision.revision_id.clone());
    revisions.retain(|revision| {
        revision.entity_type != "analysis"
            || analysis_winner.as_deref() == Some(&revision.revision_id)
    });
    Ok(revisions)
}

pub(super) fn revision_lww_key(
    revision: &SyncProjectManifestEntityRevisionSchema,
) -> (i64, String, String) {
    (
        parse_sync_timestamp_utc(&revision.updated_at, "revision updated_at")
            .map(|timestamp| timestamp.timestamp_micros())
            .unwrap_or(i64::MIN),
        revision.author_device_id.clone(),
        revision.revision_id.clone(),
    )
}

pub(super) fn current_result_revision(
    connection: &Connection,
    project_id: &str,
    entity_type: &str,
) -> Result<Option<SyncProjectManifestEntityRevisionSchema>, String> {
    let mut statement = connection.prepare(&format!(
        "SELECT {SYNC_ENTITY_REVISION_COLUMNS} FROM sync_entity_revisions WHERE project_id = ?1 AND entity_type = ?2 AND entity_id = ?1 AND state IN ('active', 'current')"
    )).map_err(|error| error.to_string())?;
    let revisions = statement
        .query_map(params![project_id, entity_type], row_entity_revision)
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(revisions.into_iter().max_by_key(revision_lww_key))
}

// Match Python json.dumps(ensure_ascii=True, sort_keys=True, separators=(",", ":")).
pub(super) fn canonical_revision_payload(value: &Value) -> String {
    canonical_revision_payload_with_format(value, false)
}

fn canonical_revision_payload_with_format(value: &Value, legacy_float_format: bool) -> String {
    match value {
        Value::Object(object) => {
            let sorted = object.iter().collect::<BTreeMap<_, _>>();
            format!(
                "{{{}}}",
                sorted
                    .into_iter()
                    .map(|(key, value)| {
                        format!(
                            "{}:{}",
                            canonical_revision_payload_with_format(
                                &Value::String(key.clone()), legacy_float_format,
                            ),
                            canonical_revision_payload_with_format(value, legacy_float_format)
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(",")
            )
        }
        Value::Array(values) => format!(
            "[{}]",
            values
                .iter()
                .map(|value| canonical_revision_payload_with_format(value, legacy_float_format))
                .collect::<Vec<_>>()
                .join(",")
        ),
        Value::String(_) => {
            let mut escaped = String::new();
            for ch in value.to_string().chars() {
                if ch.is_ascii() && ch != '\u{7f}' {
                    escaped.push(ch);
                } else {
                    for unit in ch.encode_utf16(&mut [0; 2]).iter() {
                        escaped.push_str(&format!("\\u{unit:04x}"));
                    }
                }
            }
            escaped
        }
        Value::Number(number) if number.is_f64() => {
            python_float_json(
                number.as_f64().expect("finite JSON float"), legacy_float_format,
            )
        }
        _ => value.to_string(),
    }
}

fn python_float_json(value: f64, legacy_float_format: bool) -> String {
    let raw = if legacy_float_format {
        format!("{value:?}")
    } else {
        // Debug formatting breaks Python's shortest-decimal ties-to-even convention.
        serde_json::to_string(&value).expect("finite JSON float")
    };
    let (negative, raw) = raw
        .strip_prefix('-')
        .map_or((false, raw.as_str()), |raw| (true, raw));
    let (coefficient, exponent) =
        raw.split_once('e')
            .map_or((raw, 0), |(coefficient, exponent)| {
                (
                    coefficient,
                    exponent.parse::<i32>().expect("float exponent"),
                )
            });
    let point = coefficient.find('.').unwrap_or(coefficient.len()) as i32;
    let digits = coefficient.replace('.', "");
    let first = digits.find(|ch| ch != '0').unwrap_or(0);
    let significant = digits[first..].trim_end_matches('0');
    let prefix = if negative { "-" } else { "" };
    if significant.is_empty() {
        return format!("{prefix}0.0");
    }
    let exponent = exponent + point - first as i32 - 1;
    if !(-4..16).contains(&exponent) {
        let tail = if significant.len() > 1 {
            format!(".{}", &significant[1..])
        } else {
            String::new()
        };
        format!(
            "{prefix}{}{tail}e{}{abs:02}",
            &significant[..1],
            if exponent < 0 { "-" } else { "+" },
            abs = exponent.abs()
        )
    } else {
        let point = exponent + 1;
        if point <= 0 {
            format!("{prefix}0.{}{significant}", "0".repeat((-point) as usize))
        } else if point as usize >= significant.len() {
            format!(
                "{prefix}{significant}{}.0",
                "0".repeat(point as usize - significant.len())
            )
        } else {
            format!(
                "{prefix}{}.{}",
                &significant[..point as usize],
                &significant[point as usize..]
            )
        }
    }
}

fn legacy_revision_payload_sha256(payload: &Value) -> String {
    hex_digest(&Sha256::digest(
        canonical_revision_payload_with_format(payload, true).as_bytes(),
    ))
}

pub(super) fn revision_payload_sha256(payload: &Value) -> String {
    hex_digest(&Sha256::digest(
        canonical_revision_payload(payload).as_bytes(),
    ))
}

#[cfg(test)]
mod revision_payload_digest_tests {
    use super::*;
    use std::sync::atomic::Ordering;
    use std::sync::{Arc, Barrier};

    fn database(raw: &str, claim: &str) -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE sync_entity_revisions (id TEXT, project_id TEXT, entity_type TEXT, entity_id TEXT, revision_type TEXT, base_revision_id TEXT, author_device_id TEXT, source_artifact_id TEXT, content_sha256 TEXT, state TEXT, metadata_json TEXT, payload_json TEXT, created_at TEXT, updated_at TEXT);").unwrap();
        connection.execute("INSERT INTO sync_entity_revisions VALUES ('synthetic-revision','synthetic-project','lyrics','synthetic-entity','user_edit','synthetic-base','synthetic-author','synthetic-source',?1,'active','{\"synthetic\":true}',?2,'2026-01-01T00:00:00Z','2026-01-02T00:00:00Z')", params![claim, raw]).unwrap();
        connection
    }

    fn read(connection: &Connection, cache: &RevisionPayloadDigestCache) -> Value {
        let writes = connection.total_changes();
        let revision = connection
            .query_row(
                &format!("SELECT {SYNC_ENTITY_REVISION_COLUMNS} FROM sync_entity_revisions"),
                [],
                |row| row_entity_revision_with_cache(row, cache),
            )
            .unwrap();
        assert_eq!(connection.total_changes(), writes);
        let value = serde_json::to_value(revision).unwrap();
        assert_eq!(value.as_object().unwrap().len(), 14);
        value
    }

    fn expected(raw: &str, claim: &str) -> Value {
        let parsed = serde_json::from_str::<Value>(raw);
        let returned_hash = match &parsed {
            Ok(payload) if claim == legacy_revision_payload_sha256(payload) => {
                revision_payload_sha256(payload)
            }
            _ => claim.to_string(),
        };
        json!({
            "revision_id":"synthetic-revision", "project_id":"synthetic-project",
            "entity_type":"lyrics", "entity_id":"synthetic-entity", "revision_type":"user_edit",
            "base_revision_id":"synthetic-base", "author_device_id":"synthetic-author",
            "source_artifact_id":"synthetic-source", "content_sha256":returned_hash,
            "state":"active", "metadata":{"synthetic":true},
            "payload":parsed.unwrap_or_else(|_| json!({})),
            "created_at":"2026-01-01T00:00:00Z", "updated_at":"2026-01-02T00:00:00Z"
        })
    }

    fn counts(cache: &RevisionPayloadDigestCache) -> (usize, usize) {
        (
            cache.canonical_computations.load(Ordering::Relaxed),
            cache.legacy_computations.load(Ordering::Relaxed),
        )
    }

    #[test]
    fn cold_and_warm_rows_preserve_all_fields_and_stored_bytes() {
        let vectors: Vec<Value> = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../packages/shared-types/fixtures/result-revisions.json"
        )))
        .unwrap();
        let payloads = vectors
            .into_iter()
            .map(|vector| vector["payload"].clone())
            .chain([
                Value::Null,
                json!(true),
                json!([1.0, -0.0]),
                json!("synthetic"),
            ]);
        for payload in payloads {
            let raw = payload.to_string();
            let canonical = revision_payload_sha256(&payload);
            let legacy = legacy_revision_payload_sha256(&payload);
            for claim in [
                canonical.clone(),
                legacy.clone(),
                "0".repeat(64),
                canonical.to_uppercase(),
                legacy.to_uppercase(),
            ] {
                let cache = RevisionPayloadDigestCache::default();
                let connection = database(&raw, &claim);
                let cold = read(&connection, &cache);
                let cold_counts = counts(&cache);
                assert_eq!(cold, expected(&raw, &claim));
                assert_eq!(read(&connection, &cache), cold);
                assert_eq!(counts(&cache), cold_counts);
                assert_eq!(cold_counts, (1, usize::from(claim != canonical)));
                let stored: (String, String) = connection
                    .query_row(
                        "SELECT payload_json, content_sha256 FROM sync_entity_revisions",
                        [],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .unwrap();
                assert_eq!(stored, (raw.clone(), claim));
            }
        }
    }

    #[test]
    fn current_claim_is_rechecked_and_legacy_digest_is_lazy() {
        let payload = json!({"seconds":11.000991821289062});
        let raw = payload.to_string();
        let canonical = revision_payload_sha256(&payload);
        let legacy = legacy_revision_payload_sha256(&payload);
        assert_ne!(canonical, legacy);
        let cache = RevisionPayloadDigestCache::default();
        let connection = database(&raw, &canonical);
        assert_eq!(read(&connection, &cache), expected(&raw, &canonical));
        assert_eq!(counts(&cache), (1, 0));
        for claim in [
            &legacy,
            &"invalid-claim".to_string(),
            &canonical.to_uppercase(),
        ] {
            connection
                .execute(
                    "UPDATE sync_entity_revisions SET content_sha256=?1",
                    params![claim],
                )
                .unwrap();
            assert_eq!(read(&connection, &cache), expected(&raw, claim));
            assert_eq!(counts(&cache), (1, 1));
        }
        connection
            .execute(
                "UPDATE sync_entity_revisions SET content_sha256=?1",
                params![canonical],
            )
            .unwrap();
        assert_eq!(read(&connection, &cache), expected(&raw, &canonical));
        assert_eq!(counts(&cache), (1, 1));
        let memo = cache.memo.lock().unwrap();
        assert_eq!(memo.entries.len(), 1);
        assert_eq!(memo.insertion_order.len(), 1);
    }

    #[test]
    fn changed_payload_under_same_identity_gets_new_computed_digests() {
        let raw = r#"{"seconds":11.000991821289062}"#;
        let payload: Value = serde_json::from_str(raw).unwrap();
        let legacy = legacy_revision_payload_sha256(&payload);
        let connection = database(raw, &legacy);
        let cache = RevisionPayloadDigestCache::default();
        assert_eq!(read(&connection, &cache), expected(raw, &legacy));
        let changed = r#"{"seconds":12.0}"#;
        connection
            .execute(
                "UPDATE sync_entity_revisions SET payload_json=?1",
                params![changed],
            )
            .unwrap();
        assert_eq!(read(&connection, &cache), expected(changed, &legacy));
        assert_eq!(read(&connection, &cache)["content_sha256"], legacy);
        assert_eq!(counts(&cache), (2, 2));
        assert_eq!(cache.memo.lock().unwrap().entries.len(), 2);
    }

    #[test]
    fn cross_database_reuse_keeps_each_rows_claim_identity_and_state() {
        let raw = r#"{"seconds":11.000991821289062}"#;
        let payload: Value = serde_json::from_str(raw).unwrap();
        let legacy = legacy_revision_payload_sha256(&payload);
        let cache = RevisionPayloadDigestCache::default();
        let first = database(raw, &legacy);
        assert_eq!(read(&first, &cache), expected(raw, &legacy));
        let second = database(raw, "wrong-current-claim");
        second.execute("UPDATE sync_entity_revisions SET id='other-revision',project_id='other-project',entity_type='analysis',entity_id='other-entity',revision_type='generated',base_revision_id=NULL,author_device_id='other-author',source_artifact_id=NULL,state='deleted',metadata_json='{\"other\":true}',created_at='2026-02-01T00:00:00Z',updated_at='2026-02-02T00:00:00Z'", []).unwrap();
        let mut wanted = expected(raw, "wrong-current-claim");
        for (key, value) in [
            ("revision_id", json!("other-revision")),
            ("project_id", json!("other-project")),
            ("entity_type", json!("analysis")),
            ("entity_id", json!("other-entity")),
            ("revision_type", json!("generated")),
            ("base_revision_id", Value::Null),
            ("author_device_id", json!("other-author")),
            ("source_artifact_id", Value::Null),
            ("state", json!("deleted")),
            ("metadata", json!({"other":true})),
            ("created_at", json!("2026-02-01T00:00:00Z")),
            ("updated_at", json!("2026-02-02T00:00:00Z")),
        ] {
            wanted[key] = value;
        }
        assert_eq!(read(&second, &cache), wanted);
        assert_eq!(read(&first, &cache), expected(raw, &legacy));
        assert_eq!(counts(&cache), (1, 1));
    }

    #[test]
    fn malformed_json_bypasses_memo_and_raw_format_changes_get_distinct_keys() {
        let cache = RevisionPayloadDigestCache::default();
        for raw in ["{", "not-json", "[1,"] {
            let connection = database(raw, "wrong-current-claim");
            assert_eq!(
                read(&connection, &cache),
                expected(raw, "wrong-current-claim")
            );
        }
        assert_eq!(counts(&cache), (0, 0));
        assert!(cache.memo.lock().unwrap().entries.is_empty());
        for raw in [
            r#"{"seconds":11.000991821289062}"#,
            "{ \"seconds\" : 11.000991821289062 }",
        ] {
            let payload: Value = serde_json::from_str(raw).unwrap();
            let canonical = revision_payload_sha256(&payload);
            let connection = database(raw, &canonical);
            assert_eq!(read(&connection, &cache), expected(raw, &canonical));
        }
        assert_eq!(counts(&cache), (2, 0));
        assert_eq!(cache.memo.lock().unwrap().entries.len(), 2);
    }

    #[test]
    fn concurrent_misses_and_lazy_upgrades_keep_one_complete_fifo_entry() {
        let cache = Arc::new(RevisionPayloadDigestCache::default());
        let payload = Arc::new(json!({"seconds":11.000991821289062,"values":vec![0.5;4096]}));
        let raw = Arc::new(payload.to_string());
        let canonical = revision_payload_sha256(&payload);
        let legacy = legacy_revision_payload_sha256(&payload);
        for claim in [&canonical, &legacy] {
            let start = Arc::new(Barrier::new(8));
            std::thread::scope(|scope| {
                for _ in 0..8 {
                    let (cache, payload, raw, start) =
                        (cache.clone(), payload.clone(), raw.clone(), start.clone());
                    scope.spawn(move || {
                        start.wait();
                        let digests = revision_payload_digests(&cache, &raw, &payload, claim);
                        assert_eq!(digests.canonical, revision_payload_sha256(&payload));
                        if claim != &digests.canonical {
                            assert_eq!(digests.legacy.as_deref(), Some(claim.as_str()));
                        }
                    });
                }
            });
        }
        let memo = cache.memo.lock().unwrap();
        assert_eq!(memo.entries.len(), 1);
        assert_eq!(memo.insertion_order.len(), 1);
        assert_eq!(
            memo.entries.values().next().unwrap().legacy.as_ref(),
            Some(&legacy)
        );
        let (canonical_count, legacy_count) = counts(&cache);
        assert!((1..=8).contains(&canonical_count));
        assert!((1..=8).contains(&legacy_count));
    }

    #[test]
    fn fifo_capacity_bounds_both_collections_and_duplicate_updates_preserve_legacy() {
        let cache = RevisionPayloadDigestCache::default();
        let mut first_key = [0; 32];
        for index in 0..REVISION_PAYLOAD_DIGEST_CACHE_CAPACITY {
            let payload = json!({"index":index});
            let raw = payload.to_string();
            let canonical = revision_payload_sha256(&payload);
            revision_payload_digests(&cache, &raw, &payload, &canonical);
            if index == 0 {
                first_key = Sha256::digest(raw.as_bytes()).into();
            }
        }
        let first = json!({"index":0});
        revision_payload_digests(
            &cache,
            &first.to_string(),
            &first,
            &revision_payload_sha256(&first),
        );
        assert_eq!(counts(&cache).0, REVISION_PAYLOAD_DIGEST_CACHE_CAPACITY);
        for index in
            REVISION_PAYLOAD_DIGEST_CACHE_CAPACITY..REVISION_PAYLOAD_DIGEST_CACHE_CAPACITY + 9
        {
            let payload = json!({"index":index});
            revision_payload_digests(
                &cache,
                &payload.to_string(),
                &payload,
                &revision_payload_sha256(&payload),
            );
        }
        {
            let mut memo = cache.memo.lock().unwrap();
            assert_eq!(memo.entries.len(), REVISION_PAYLOAD_DIGEST_CACHE_CAPACITY);
            assert_eq!(
                memo.insertion_order.len(),
                REVISION_PAYLOAD_DIGEST_CACHE_CAPACITY
            );
            assert!(
                !memo.entries.contains_key(&first_key),
                "hits must not change FIFO order"
            );
            let key = *memo.insertion_order.front().unwrap();
            let canonical = memo.entries[&key].canonical.clone();
            memo.insert(
                key,
                RevisionPayloadDigests {
                    canonical: canonical.clone(),
                    legacy: Some("computed-legacy-digest".into()),
                },
            );
            memo.insert(
                key,
                RevisionPayloadDigests {
                    canonical,
                    legacy: None,
                },
            );
            assert_eq!(
                memo.entries[&key].legacy.as_deref(),
                Some("computed-legacy-digest")
            );
            assert_eq!(
                memo.insertion_order.len(),
                REVISION_PAYLOAD_DIGEST_CACHE_CAPACITY
            );
            assert_eq!(
                memo.insertion_order.iter().collect::<HashSet<_>>().len(),
                REVISION_PAYLOAD_DIGEST_CACHE_CAPACITY
            );
        }
        revision_payload_digests(
            &cache,
            &first.to_string(),
            &first,
            &revision_payload_sha256(&first),
        );
        assert_eq!(
            counts(&cache).0,
            REVISION_PAYLOAD_DIGEST_CACHE_CAPACITY + 10
        );
    }

    #[test]
    fn poisoned_memo_falls_back_to_full_checks_without_writes() {
        let cache = RevisionPayloadDigestCache::default();
        let _ = std::panic::catch_unwind(|| {
            let _guard = cache.memo.lock().unwrap();
            panic!("synthetic cache poison");
        });
        assert!(cache.memo.is_poisoned());
        let raw = r#"{"seconds":11.000991821289062}"#;
        let payload: Value = serde_json::from_str(raw).unwrap();
        let legacy = legacy_revision_payload_sha256(&payload);
        let connection = database(raw, &legacy);
        for _ in 0..2 {
            assert_eq!(read(&connection, &cache), expected(raw, &legacy));
        }
        assert_eq!(counts(&cache), (2, 2));
        connection
            .execute(
                "UPDATE sync_entity_revisions SET content_sha256='wrong-current-claim'",
                [],
            )
            .unwrap();
        assert_eq!(
            read(&connection, &cache),
            expected(raw, "wrong-current-claim")
        );
        assert_eq!(counts(&cache), (3, 3));
    }
}

#[cfg(test)]
#[test]
fn native_revision_hash_matches_shared_python_vectors() {
    let vectors: Vec<Value> = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../packages/shared-types/fixtures/result-revisions.json"
    )))
    .unwrap();
    for vector in vectors {
        assert_eq!(
            canonical_revision_payload(&vector["payload"]),
            vector["canonical"].as_str().unwrap()
        );
        assert_eq!(
            revision_payload_sha256(&vector["payload"]),
            vector["sha256"].as_str().unwrap()
        );
    }
}

#[cfg(test)]
#[test]
fn native_applied_result_tombstones_survive_reopen_export_and_legacy_repair() {
    for entity_type in ["analysis", "chords", "lyrics"] {
        for mode in ["sole", "historical", "current-with-history"] {
            let historical = mode == "historical";
            let root =
                std::env::temp_dir().join(format!("tuneforge-result-delete-{}", new_id("test")));
            fs::create_dir_all(&root).unwrap();
            let connection = db_at_root(&root).unwrap();
            let source_sha256 = hex_digest(&Sha256::digest(b"synthetic source"));
            let project_id = source_hash_to_project_id(&source_sha256).unwrap();
            let project_root = project_root_path(&root, &project_id).unwrap();
            let source = project_root.join("source/source.wav");
            fs::create_dir_all(source.parent().unwrap()).unwrap();
            fs::write(&source, b"synthetic source").unwrap();
            connection.execute("INSERT INTO projects (id, display_name, source_path, imported_path, source_sha256, created_at, updated_at) VALUES (?1, 'Synthetic', ?2, ?2, ?3, '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')", params![project_id, source.to_string_lossy(), source_sha256]).unwrap();
            connection.execute("INSERT INTO artifacts (id, project_id, type, format, path, size_bytes, content_sha256, generated_by, can_delete, can_regenerate, metadata_json, created_at) VALUES ('source', ?1, 'source_audio', 'wav', ?2, 16, ?3, 'import', 0, 0, '{}', '2025-01-01T00:00:00Z')", params![project_id, source.to_string_lossy(), source_sha256]).unwrap();
            let (table, insert) = match entity_type {
                "analysis" => ("analysis_results", "INSERT INTO analysis_results (project_id, estimated_key, analysis_version, created_at, updated_at) VALUES (?1, 'old', 'v3', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')"),
                "chords" => ("chord_timelines", "INSERT INTO chord_timelines (project_id, source_segments_json, timeline_json, backend, has_user_edits, created_at, updated_at) VALUES (?1, '[]', '[]', 'tuneforge-fast', 0, '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')"),
                _ => ("lyrics_transcripts", "INSERT INTO lyrics_transcripts (project_id, backend, source_kind, source_segments_json, segments_json, has_user_edits, created_at, updated_at) VALUES (?1, 'none', 'instrumental', '[]', '[]', 0, '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')"),
            };
            connection.execute(insert, params![project_id]).unwrap();
            record_result_revision(&connection, &project_id, entity_type, "generated").unwrap();
            let first = current_result_revision(&connection, &project_id, entity_type)
                .unwrap()
                .unwrap();
            let winner = if mode != "sole" {
                connection.execute(&format!("UPDATE {table} SET updated_at = '2026-01-01T00:00:00Z' WHERE project_id = ?1"), params![project_id]).unwrap();
                record_result_revision(&connection, &project_id, entity_type, "user_edit").unwrap();
                Some(
                    current_result_revision(&connection, &project_id, entity_type)
                        .unwrap()
                        .unwrap()
                        .revision_id,
                )
            } else {
                None
            };
            let target_id = if mode == "current-with-history" {
                winner.as_ref().unwrap().clone()
            } else {
                first.revision_id.clone()
            };
            let legacy = project_root.join("analysis/analysis.json");
            let legacy_bytes = serde_json::to_vec(
                &json!({"project_id": project_id, "estimated_key": "stale legacy"}),
            )
            .unwrap();
            if entity_type == "analysis" {
                fs::create_dir_all(legacy.parent().unwrap()).unwrap();
                fs::write(&legacy, &legacy_bytes).unwrap();
                connection.execute("INSERT INTO artifacts (id, project_id, type, format, path, size_bytes, generated_by, can_delete, can_regenerate, metadata_json, created_at) VALUES ('legacy', ?1, 'analysis_json', 'json', ?2, ?3, 'analysis', 1, 1, '{}', '2025-01-01T00:00:00Z')", params![project_id, legacy.to_string_lossy(), legacy_bytes.len() as i64]).unwrap();
            }
            let identity = local_identity(&connection).unwrap();
            let tombstone = SyncDeleteTombstoneSchema {
                tombstone_id: new_id("tomb"),
                sync_group_id: identity.sync_group_id,
                project_id: project_id.clone(),
                target_type: "entity_revision".to_string(),
                target_id: target_id.clone(),
                author_device_id: identity.device_id,
                deleted_at: "2030-01-01T00:00:00Z".to_string(),
                prior_metadata: json!({"entity_type": entity_type, "entity_id": project_id}),
                created_at: "2030-01-01T00:00:00Z".to_string(),
                updated_at: "2030-01-01T00:00:00Z".to_string(),
            };
            let transaction = connection.unchecked_transaction().unwrap();
            super::manifests::apply_delete_tombstone(&transaction, &tombstone).unwrap();
            assert_eq!(
                transaction
                    .query_row(
                        &format!("SELECT COUNT(*) FROM {table} WHERE project_id = ?1"),
                        params![project_id],
                        |row| row.get::<_, i64>(0)
                    )
                    .unwrap(),
                i64::from(historical)
            );
            transaction.commit().unwrap();
            drop(connection);
            let reopened = db_at_root(&root).unwrap();
            assert_eq!(
                reopened
                    .query_row(
                        &format!("SELECT COUNT(*) FROM {table} WHERE project_id = ?1"),
                        params![project_id],
                        |row| row.get::<_, i64>(0)
                    )
                    .unwrap(),
                i64::from(historical)
            );
            super::manifests::hydrate_canonical_result_read_models(&reopened, &project_id).unwrap();
            let manifest = get_project_manifest(&reopened, &root, &project_id).unwrap();
            let active = manifest
                .entity_revisions
                .iter()
                .filter(|revision| {
                    revision.entity_type == entity_type && revision.state == "active"
                })
                .map(|revision| revision.revision_id.clone())
                .collect::<Vec<_>>();
            assert_eq!(
                active,
                winner
                    .filter(|_| historical)
                    .into_iter()
                    .collect::<Vec<_>>()
            );
            if entity_type == "analysis" {
                assert_eq!(fs::read(&legacy).unwrap(), legacy_bytes);
                assert_eq!(
                    reopened
                        .query_row(
                            "SELECT COUNT(*) FROM artifacts WHERE id = 'legacy'",
                            [],
                            |row| row.get::<_, i64>(0)
                        )
                        .unwrap(),
                    1
                );
            }
            if !historical {
                reopened
                    .execute(
                        "DELETE FROM sync_entity_revisions WHERE id = ?1",
                        params![target_id],
                    )
                    .unwrap();
                reopened.execute(insert, params![project_id]).unwrap();
                materialize_pending_result_revisions(&reopened).unwrap();
                super::manifests::hydrate_canonical_result_read_models(&reopened, &project_id)
                    .unwrap();
                assert_eq!(
                    reopened
                        .query_row(
                            &format!("SELECT COUNT(*) FROM {table} WHERE project_id = ?1"),
                            params![project_id],
                            |row| row.get::<_, i64>(0)
                        )
                        .unwrap(),
                    0
                );
                assert!(!list_project_entity_revisions(&reopened, &project_id)
                    .unwrap()
                    .iter()
                    .any(|revision| revision.entity_type == entity_type
                        && revision.state == "active"));
            }
            drop(reopened);
            fs::remove_dir_all(root).unwrap();
        }
    }
}

#[cfg(test)]
#[test]
fn native_result_upgrade_is_atomic_idempotent_and_preserves_recorded_times() {
    for count in [25, 194] {
        let connection = Connection::open_in_memory().unwrap();
        migrate_mobile_db(&connection).unwrap();
        ensure_local_identity(&connection).unwrap();
        for index in 0..count {
            let project_id = format!("proj_sha256_{index:064x}");
            connection.execute("INSERT INTO projects (id, display_name, source_path, imported_path, created_at, updated_at) VALUES (?1, 'Synthetic', '', '', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')", params![project_id]).unwrap();
            connection.execute("INSERT INTO analysis_results (project_id, estimated_key, analysis_version, created_at) VALUES (?1, 'C', 'v3', '2025-01-01T00:00:00Z')", params![project_id]).unwrap();
            connection.execute("INSERT INTO chord_timelines (project_id, source_segments_json, timeline_json, backend, has_user_edits, created_at, updated_at) VALUES (?1, '[]', '[]', 'tuneforge-fast', 0, '2025-01-01T00:00:00Z', '2025-01-02T00:00:00Z')", params![project_id]).unwrap();
            connection.execute("INSERT INTO lyrics_transcripts (project_id, backend, source_kind, source_segments_json, segments_json, has_user_edits, created_at, updated_at) VALUES (?1, 'none', 'instrumental', '[]', '[]', 0, '2025-01-01T00:00:00Z', '2025-01-03T00:00:00Z')", params![project_id]).unwrap();
        }
        connection.execute_batch("CREATE TRIGGER interrupted_backfill BEFORE INSERT ON sync_entity_revisions WHEN NEW.entity_type = 'lyrics' BEGIN SELECT RAISE(ABORT, 'synthetic interruption'); END;").unwrap();
        assert!(materialize_result_revisions(&connection).is_err());
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM sync_result_materialization",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM sync_entity_revisions", [], |row| row
                    .get::<_, i64>(
                    0
                ))
                .unwrap(),
            0
        );
        connection
            .execute_batch("DROP TRIGGER interrupted_backfill")
            .unwrap();
        let started = std::time::Instant::now();
        materialize_result_revisions(&connection).unwrap();
        let initial = started.elapsed();
        let started = std::time::Instant::now();
        materialize_result_revisions(&connection).unwrap();
        let repeated = started.elapsed();
        let writes = connection.total_changes();
        let started = std::time::Instant::now();
        for _ in 0..10 {
            materialize_pending_result_revisions(&connection).unwrap();
        }
        let reads = started.elapsed();
        assert_eq!(
            connection.total_changes(),
            writes,
            "canonical reads must not write result rows"
        );
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM sync_entity_revisions", [], |row| row
                    .get::<_, i64>(
                    0
                ))
                .unwrap(),
            count * 3
        );
        assert_eq!(connection.query_row("SELECT COUNT(*) FROM sync_entity_revisions WHERE entity_type = 'analysis' AND updated_at = '2025-01-01T00:00:00Z' AND base_revision_id IS NULL", [], |row| row.get::<_, i64>(0)).unwrap(), count);
        println!("native upgrade projects={count} initial_ms={} repeated_ms={} ten_reads_ms={} writes_on_reads=0", initial.as_millis(), repeated.as_millis(), reads.as_millis());
        connection.execute("UPDATE analysis_results SET estimated_key = 'stale', updated_at = '2099-01-01T00:00:00Z'", []).unwrap();
        materialize_result_revisions(&connection).unwrap();
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM analysis_results WHERE estimated_key = 'C'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            count
        );
        connection
            .execute(
                "UPDATE sync_entity_revisions SET state = 'deleted' WHERE entity_type = 'analysis'",
                [],
            )
            .unwrap();
        materialize_result_revisions(&connection).unwrap();
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM analysis_results", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        let late_project_id = format!("proj_sha256_{count:064x}");
        connection.execute("INSERT INTO projects (id, display_name, source_path, imported_path, created_at, updated_at) VALUES (?1, 'Later legacy import', '', '', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')", params![late_project_id]).unwrap();
        connection.execute("INSERT INTO analysis_results (project_id, analysis_version, created_at) VALUES (?1, 'v3', '2025-01-01T00:00:00Z')", params![late_project_id]).unwrap();
        materialize_pending_result_revisions(&connection).unwrap();
        assert!(
            current_result_revision(&connection, &late_project_id, "analysis")
                .unwrap()
                .is_some()
        );
    }
}

#[cfg(test)]
#[test]
fn native_analysis_lww_hydration_uses_utc_author_and_id_and_rejects_stale_replay() {
    for reverse in [false, true] {
        let connection = Connection::open_in_memory().unwrap();
        migrate_mobile_db(&connection).unwrap();
        ensure_local_identity(&connection).unwrap();
        let project_id = format!("proj_sha256_{}", "a".repeat(64));
        connection.execute("INSERT INTO projects (id, display_name, source_path, imported_path, created_at, updated_at) VALUES (?1, 'Synthetic', '', '', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')", params![project_id]).unwrap();
        let mut candidates = vec![
            ("rev_a", "author_a", "2026-01-01T00:00:00Z", "A"),
            ("rev_z", "author_b", "2026-01-01T01:00:00+01:00", "B"),
            ("rev_y", "author_b", "2026-01-01T00:00:00Z", "C"),
            ("rev_old", "author_z", "2025-12-31T23:59:59Z", "old"),
        ];
        if reverse {
            candidates.reverse();
        }
        for (id, author, updated, key) in candidates {
            let payload = json!({"project_id": project_id, "estimated_key": key, "timing": null});
            connection.execute("INSERT INTO sync_entity_revisions (id, project_id, entity_type, entity_id, revision_type, author_device_id, content_sha256, state, metadata_json, payload_json, created_at, updated_at) VALUES (?1, ?2, 'analysis', ?2, 'generated', ?3, ?4, 'active', '{}', ?5, '2099-01-01T00:00:00Z', ?6)", params![id, project_id, author, revision_payload_sha256(&payload), payload.to_string(), updated]).unwrap();
        }
        super::manifests::hydrate_canonical_result_read_models(&connection, &project_id).unwrap();
        assert_eq!(
            current_result_revision(&connection, &project_id, "analysis")
                .unwrap()
                .unwrap()
                .revision_id,
            "rev_z"
        );
        connection
            .execute(
                "UPDATE sync_entity_revisions SET state = 'active' WHERE id = 'rev_old'",
                [],
            )
            .unwrap();
        super::manifests::hydrate_canonical_result_read_models(&connection, &project_id).unwrap();
        assert_eq!(
            connection
                .query_row(
                    "SELECT estimated_key FROM analysis_results WHERE project_id = ?1",
                    params![project_id],
                    |row| row.get::<_, String>(0)
                )
                .unwrap(),
            "B"
        );
    }
}

fn result_revision_payload(
    connection: &Connection,
    project_id: &str,
    entity_type: &str,
) -> Result<Option<(Value, Value, Option<String>, String, String)>, String> {
    let parse = |raw: String| serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null);
    let result = match entity_type {
        "analysis" => connection.query_row(
            "SELECT source_artifact_id, estimated_key, key_confidence, estimated_reference_hz, tuning_offset_cents, tempo_bpm, timing_json, analysis_version, created_at, coalesce(updated_at, created_at), metadata_json FROM analysis_results WHERE project_id = ?1",
            params![project_id], |row| {
                let source: Option<String> = row.get(0)?;
                let created: String = row.get(8)?;
                let updated: String = row.get(9)?;
                let timing: Option<String> = row.get(6)?;
                Ok((json!({"project_id": project_id, "source_artifact_id": source,
                    "estimated_key": row.get::<_, Option<String>>(1)?, "key_confidence": row.get::<_, Option<f64>>(2)?,
                    "estimated_reference_hz": row.get::<_, Option<f64>>(3)?, "tuning_offset_cents": row.get::<_, Option<f64>>(4)?,
                    "tempo_bpm": row.get::<_, Option<f64>>(5)?, "timing": timing.map(parse),
                    "analysis_version": row.get::<_, String>(7)?, "created_at": created, "updated_at": updated}),
                    parse(row.get(10)?), source, created, updated))
            }).optional(),
        "chords" => connection.query_row(
            "SELECT backend, source_artifact_id, source_kind, has_user_edits, source_segments_json, segments_json, timeline_json, metadata_json, created_at, coalesce(updated_at, created_at) FROM chord_timelines WHERE project_id = ?1",
            params![project_id], |row| {
                Ok((json!({"project_id": project_id, "backend": row.get::<_, Option<String>>(0)?,
                    "source_kind": row.get::<_, String>(2)?, "has_user_edits": row.get::<_, bool>(3)?,
                    "source_segments": parse(row.get(4)?), "segments": parse(row.get(5)?), "timeline": parse(row.get(6)?)}),
                    parse(row.get(7)?), row.get(1)?, row.get(8)?, row.get(9)?))
            }).optional(),
        "lyrics" => connection.query_row(
            "SELECT backend, source_artifact_id, source_kind, requested_device, device, model_name, language, language_override, has_user_edits, source_segments_json, segments_json, created_at, updated_at FROM lyrics_transcripts WHERE project_id = ?1",
            params![project_id], |row| {
                let created: String = row.get(11)?;
                let updated: String = row.get(12)?;
                Ok((json!({"project_id": project_id, "backend": row.get::<_, String>(0)?,
                    "source_kind": row.get::<_, String>(2)?, "requested_device": row.get::<_, Option<String>>(3)?,
                    "device": row.get::<_, Option<String>>(4)?, "model_name": row.get::<_, Option<String>>(5)?,
                    "language": row.get::<_, Option<String>>(6)?, "language_override": row.get::<_, Option<String>>(7)?,
                    "has_user_edits": row.get::<_, bool>(8)?, "source_segments": parse(row.get(9)?),
                    "segments": parse(row.get(10)?), "created_at": created, "updated_at": updated}),
                    json!({}), row.get(1)?, created, updated))
            }).optional(),
        _ => return Err("Unsupported result entity type.".to_string()),
    };
    result.map_err(|error| error.to_string())
}

pub(super) fn record_result_revision(
    connection: &Connection,
    project_id: &str,
    entity_type: &str,
    revision_type: &str,
) -> Result<(), String> {
    let Some((payload, metadata, source, created, updated)) =
        result_revision_payload(connection, project_id, entity_type)?
    else {
        return Ok(());
    };
    let current = current_result_revision(connection, project_id, entity_type)?;
    let base = if entity_type == "analysis" {
        None
    } else {
        current.map(|revision| revision.revision_id)
    };
    let author: String = connection
        .query_row(
            "SELECT device_id FROM sync_local_identities WHERE id = 'local'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let payload = sanitize_sync_manifest_value(&payload);
    let metadata = sanitize_sync_manifest_value(&metadata);
    connection.execute(
        "UPDATE sync_entity_revisions SET state = 'superseded' WHERE project_id = ?1 AND entity_type = ?2 AND entity_id = ?1 AND state IN ('active', 'current')",
        params![project_id, entity_type],
    ).map_err(|error| error.to_string())?;
    connection.execute(
        "INSERT INTO sync_entity_revisions (id, project_id, entity_type, entity_id, revision_type, base_revision_id, author_device_id, source_artifact_id, content_sha256, state, metadata_json, payload_json, created_at, updated_at) VALUES (?1, ?2, ?3, ?2, ?4, ?5, ?6, ?7, ?8, 'active', ?9, ?10, ?11, ?12)",
        params![new_id("rev"), project_id, entity_type, revision_type, base, author, source,
            revision_payload_sha256(&payload), metadata.to_string(), payload.to_string(), created, updated],
    ).map_err(|error| error.to_string())?;
    Ok(())
}

fn materialize_pending_result_revisions(connection: &Connection) -> Result<(), String> {
    let completed: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_result_materialization WHERE id = 1)",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if completed {
        let pending: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM analysis_results r WHERE NOT EXISTS(SELECT 1 FROM sync_entity_revisions v WHERE v.project_id = r.project_id AND v.entity_type = 'analysis')) OR EXISTS(SELECT 1 FROM chord_timelines r WHERE NOT EXISTS(SELECT 1 FROM sync_entity_revisions v WHERE v.project_id = r.project_id AND v.entity_type = 'chords')) OR EXISTS(SELECT 1 FROM lyrics_transcripts r WHERE NOT EXISTS(SELECT 1 FROM sync_entity_revisions v WHERE v.project_id = r.project_id AND v.entity_type = 'lyrics'))",
            [], |row| row.get(0),
        ).map_err(|error| error.to_string())?;
        if !pending {
            return Ok(());
        }
    }
    materialize_result_revisions(connection)
}

pub(super) fn materialize_result_revisions(connection: &Connection) -> Result<(), String> {
    let transaction = connection
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let projects = {
        let mut statement = transaction.prepare("SELECT id FROM projects WHERE sync_status != 'deleted' AND NOT EXISTS (SELECT 1 FROM sync_delete_tombstones WHERE target_type = 'project' AND target_id = projects.id AND deleted_at >= projects.updated_at)")
            .map_err(|error| error.to_string())?;
        let projects = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        projects
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    for project_id in projects {
        for entity_type in ["analysis", "chords", "lyrics"] {
            let count: i64 = transaction.query_row("SELECT COUNT(*) FROM sync_entity_revisions WHERE project_id = ?1 AND entity_type = ?2 AND entity_id = ?1", params![project_id, entity_type], |row| row.get(0))
                .map_err(|error| error.to_string())?;
            if count == 0 {
                let deleted: bool = transaction.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sync_delete_tombstones WHERE project_id = ?1 AND target_type = 'entity_revision' AND json_extract(prior_metadata_json, '$.entity_type') = ?2 AND json_extract(prior_metadata_json, '$.entity_id') = ?1)",
                    params![project_id, entity_type], |row| row.get(0),
                ).map_err(|error| error.to_string())?;
                if deleted {
                    let table = match entity_type {
                        "analysis" => "analysis_results",
                        "chords" => "chord_timelines",
                        _ => "lyrics_transcripts",
                    };
                    transaction
                        .execute(
                            &format!("DELETE FROM {table} WHERE project_id = ?1"),
                            params![project_id],
                        )
                        .map_err(|error| error.to_string())?;
                    continue;
                }
                if entity_type == "analysis" {
                    recover_legacy_analysis_metadata(&transaction, &project_id)?;
                }
                record_result_revision(&transaction, &project_id, entity_type, "backfill")?;
            }
        }
        super::manifests::hydrate_canonical_result_read_models(&transaction, &project_id)?;
    }
    transaction
        .execute(
            "INSERT OR REPLACE INTO sync_result_materialization (id, completed_at) VALUES (1, ?1)",
            params![now_iso()],
        )
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())
}

fn recover_legacy_analysis_metadata(
    connection: &Connection,
    project_id: &str,
) -> Result<(), String> {
    let artifact = connection.query_row(&format!("SELECT {ARTIFACT_COLUMNS} FROM artifacts WHERE project_id = ?1 AND type = 'analysis_json' ORDER BY updated_at DESC, id DESC LIMIT 1"), params![project_id], row_artifact)
        .optional().map_err(|error| error.to_string())?;
    let Some(artifact) = artifact else {
        return Ok(());
    };
    let payload = fs::read_to_string(&artifact.path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .unwrap_or(Value::Null);
    let mut metadata = artifact.metadata;
    if !metadata.is_object() {
        metadata = json!({});
    }
    for key in [
        "analysis_generated_at",
        "analysis_backend",
        "analysis_version",
        "source_artifact_id",
        "source_artifact_sha256",
        "source_stem_artifact_ids",
        "source_stem_content_sha256s",
        "preprocessing",
    ] {
        if metadata.get(key).is_none() {
            if let Some(value) = payload.get(key) {
                metadata[key] = value.clone();
            }
        }
    }
    let updated = metadata
        .get("analysis_generated_at")
        .and_then(Value::as_str)
        .and_then(|timestamp| normalize_sync_timestamp_utc(timestamp, "analysis_generated_at").ok())
        .unwrap_or(artifact.updated_at);
    connection
        .execute(
            "UPDATE analysis_results SET metadata_json = ?1, updated_at = ?2, source_artifact_id = coalesce(source_artifact_id, (SELECT id FROM artifacts WHERE id = ?4 AND project_id = ?3)) WHERE project_id = ?3",
            params![
                sanitize_sync_manifest_value(&metadata).to_string(),
                updated,
                project_id,
                metadata.get("source_artifact_id").and_then(Value::as_str)
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn list_project_delete_tombstones(
    connection: &Connection,
    project_id: &str,
) -> Result<Vec<SyncDeleteTombstoneSchema>, String> {
    let mut statement = connection
        .prepare(&format!(
            "SELECT {SYNC_DELETE_TOMBSTONE_COLUMNS} FROM sync_delete_tombstones WHERE project_id = ?1 ORDER BY target_type ASC, target_id ASC, deleted_at ASC, id ASC"
        ))
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![project_id], row_delete_tombstone)
        .map_err(|error| error.to_string())?;
    let mut tombstones = Vec::new();
    for row in rows {
        let mut tombstone = row.map_err(|error| error.to_string())?;
        tombstone.deleted_at =
            normalize_sync_timestamp_utc(&tombstone.deleted_at, "tombstone deleted_at")?;
        tombstone.created_at =
            normalize_sync_timestamp_utc(&tombstone.created_at, "tombstone created_at")?;
        tombstone.updated_at =
            normalize_sync_timestamp_utc(&tombstone.updated_at, "tombstone updated_at")?;
        if is_syncable_delete_tombstone(&tombstone)
            && !local_tombstone_superseded_by_live_target(connection, &tombstone)?
        {
            tombstones.push(tombstone);
        }
    }
    Ok(tombstones)
}

pub(super) fn sanitize_entity_revision_for_manifest(
    mut revision: SyncProjectManifestEntityRevisionSchema,
) -> SyncProjectManifestEntityRevisionSchema {
    revision.metadata = sanitize_sync_manifest_value(&revision.metadata);
    revision.payload = sanitize_sync_manifest_value(&revision.payload);
    revision
}

pub(super) fn get_project_manifest(
    connection: &Connection,
    root: &Path,
    project_id: &str,
) -> Result<SyncProjectManifestSchema, String> {
    let project = get_project_schema(connection, project_id)?;
    let source_sha256 = project_source_sha256(&project)?;
    let artifacts = list_project_artifacts(connection, project_id)?
        .into_iter()
        .filter(|artifact| is_syncable_artifact_type(&artifact.r#type))
        .map(|artifact| manifest_artifact_from_artifact(root, artifact))
        .collect::<Result<Vec<_>, _>>()?;
    source_audio_artifact_for_project(&artifacts, project_id)?;
    Ok(SyncProjectManifestSchema {
        schema_version: SYNC_PROJECT_MANIFEST_SCHEMA_VERSION.to_string(),
        exported_at: now_iso(),
        project: SyncProjectManifestProjectSchema {
            project_id: project.id,
            display_name: project.display_name,
            source_key_override: project.source_key_override,
            source_sha256,
            duration_seconds: project.duration_seconds,
            sample_rate: project.sample_rate,
            channels: project.channels,
            created_at: normalize_sync_timestamp_utc(&project.created_at, "project created_at")?,
            updated_at: normalize_sync_timestamp_utc(&project.updated_at, "project updated_at")?,
        },
        entity_revisions: list_project_entity_revisions(connection, project_id)?
            .into_iter()
            .map(sanitize_entity_revision_for_manifest)
            .collect(),
        artifacts,
        delete_tombstones: list_project_delete_tombstones(connection, project_id)?,
    })
}

pub(super) fn staged_artifact_path(root: &Path, relative_path: &str) -> Result<PathBuf, String> {
    let relative = safe_relative_path(relative_path)?;
    let staging_root = root.join("sync").join("staging");
    let resolved = staging_root.join(relative);
    if !resolved.starts_with(&staging_root) {
        return Err("Staged artifact path escapes the mobile app data root.".to_string());
    }
    Ok(resolved)
}

pub(super) fn verify_staged_artifact(
    root: &Path,
    staged: &SyncStagedArtifactSchema,
    expected_size_bytes: Option<i64>,
) -> Result<PathBuf, String> {
    if let Some(size_bytes) = expected_size_bytes {
        if size_bytes != staged.size_bytes {
            return Err("Staged artifact record size does not match requested size.".to_string());
        }
    }
    let path = staged_artifact_path(root, &staged.relative_path)?;
    let metadata = fs::metadata(&path)
        .map_err(|_| "Staged sync artifact file is missing or unreadable.".to_string())?;
    if metadata.len() as i64 != staged.size_bytes {
        return Err(
            "Staged sync artifact file size does not match its database record.".to_string(),
        );
    }
    let actual_sha256 = file_sha256(&path)?;
    if actual_sha256 != staged.content_sha256 {
        return Err(
            "Staged sync artifact file SHA-256 does not match its database record.".to_string(),
        );
    }
    Ok(path)
}

pub(super) fn get_staged_artifact(
    connection: &Connection,
    root: &Path,
    content_sha256: &str,
    expected_size_bytes: Option<i64>,
) -> Result<SyncStagedArtifactSchema, String> {
    let normalized = normalize_sha256(content_sha256, "content_sha256")?;
    let staged = connection
        .query_row(
            &format!(
                "SELECT {SYNC_STAGED_ARTIFACT_COLUMNS} FROM sync_staged_artifacts WHERE content_sha256 = ?1"
            ),
            params![normalized],
            row_staged_artifact,
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "Sync artifact has not been staged locally.".to_string())?;
    let staged = SyncStagedArtifactSchema {
        verified_at: normalize_sync_timestamp_utc(&staged.verified_at, "staged verified_at")?,
        created_at: normalize_sync_timestamp_utc(&staged.created_at, "staged created_at")?,
        updated_at: normalize_sync_timestamp_utc(&staged.updated_at, "staged updated_at")?,
        ..staged
    };
    let _ = verify_staged_artifact(root, &staged, expected_size_bytes)?;
    Ok(staged)
}

pub(super) fn stage_sync_artifact(
    connection: &Connection,
    root: &Path,
    payload: SyncArtifactStagingRequest,
) -> Result<SyncStagedArtifactSchema, String> {
    let _guard = staging_mutation_guard();
    if payload.size_bytes < 0 {
        return Err("Sync staged artifact size_bytes must be non-negative.".to_string());
    }
    let content_sha256 = normalize_sha256(&payload.content_sha256, "content_sha256")?;
    let source_path = PathBuf::from(&payload.source_path);
    let metadata = fs::metadata(&source_path)
        .map_err(|_| "Source artifact is missing or unreadable.".to_string())?;
    if metadata.len() as i64 != payload.size_bytes {
        return Err(
            "Source artifact size does not match the requested staged artifact size.".to_string(),
        );
    }
    let actual_sha256 = file_sha256(&source_path)?;
    if actual_sha256 != content_sha256 {
        return Err(
            "Source artifact SHA-256 does not match the requested staged artifact hash."
                .to_string(),
        );
    }
    let existing_metadata = connection
        .query_row(
            "SELECT metadata_json FROM sync_staged_artifacts WHERE content_sha256 = ?1",
            params![&content_sha256],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let merged_metadata = merge_staging_metadata(existing_metadata.as_deref(), payload.metadata)?;
    let (relative_path, destination_path) = prepare_staging_destination(root, &content_sha256)?;
    let installed_identity =
        if staging_file_matches(root, &destination_path, &content_sha256, payload.size_bytes) {
            None
        } else {
            Some(replace_staging_file(
                root,
                &source_path,
                &destination_path,
                &content_sha256,
                payload.size_bytes,
            )?)
        };
    let timestamp = now_iso();
    if let Err(error) = connection
        .execute(
            "INSERT INTO sync_staged_artifacts (content_sha256, size_bytes, relative_path, provider_device_id, metadata_json, verified_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?6)
             ON CONFLICT(content_sha256) DO UPDATE SET size_bytes = excluded.size_bytes, relative_path = excluded.relative_path, provider_device_id = excluded.provider_device_id, metadata_json = excluded.metadata_json, verified_at = excluded.verified_at, updated_at = excluded.updated_at",
            params![
                content_sha256,
                payload.size_bytes,
                relative_path,
                payload.provider_device_id,
                merged_metadata.to_string(),
                timestamp,
            ],
        )
    {
        if existing_metadata.is_none() {
            if let Some(identity) = installed_identity {
                let _ = remove_staging_file_if_unchanged(root, &destination_path, &identity);
            }
        }
        return Err(error.to_string());
    }
    get_staged_artifact(
        connection,
        root,
        &payload.content_sha256,
        Some(payload.size_bytes),
    )
}

pub fn mobile_stage_sync_artifact(
    app: AppHandle,
    payload: SyncArtifactStagingRequest,
) -> Result<SyncStagedArtifactSchema, String> {
    let connection = db(&app)?;
    let root = app_data_root(&app)?;
    stage_sync_artifact(&connection, &root, payload)
}

pub fn mobile_get_sync_staged_artifact(
    app: AppHandle,
    content_sha256: String,
) -> Result<SyncStagedArtifactSchema, String> {
    let connection = db(&app)?;
    let root = app_data_root(&app)?;
    get_staged_artifact(&connection, &root, &content_sha256, None)
}

pub fn mobile_register_sync_staged_reference(
    app: AppHandle,
    content_sha256: String,
    size_bytes: u64,
    project_id: String,
    artifact_id: String,
) -> Result<bool, String> {
    let connection = db(&app)?;
    let root = app_data_root(&app)?;
    let size_bytes = i64::try_from(size_bytes)
        .map_err(|_| "Sync staged artifact size exceeds mobile storage limits.".to_string())?;
    register_staged_reference(
        &connection,
        &root,
        &content_sha256,
        &project_id,
        &artifact_id,
        Some(size_bytes),
    )
}

#[cfg(any(target_os = "android", test))]
pub(super) fn can_upgrade_project_placeholder(
    project: &ProjectSchema,
    project_id: &str,
    source_sha256: &str,
) -> bool {
    project.id == project_id
        && project
            .source_sha256
            .as_deref()
            .map_or(true, |existing_hash| existing_hash == source_sha256)
        && is_sync_placeholder_state(
            &project.sync_status,
            &project.source_path,
            &project.imported_path,
        )
}

fn delete_source_results(connection: &Connection, project_id: &str) -> Result<(), String> {
    for sql in [
        "DELETE FROM analysis_results WHERE project_id = ?1",
        "DELETE FROM chord_timelines WHERE project_id = ?1",
    ] {
        connection.execute(sql, params![project_id]).map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub(super) fn delete_project_rows(connection: &Connection, project_id: &str) -> Result<(), String> {
    delete_source_results(connection, project_id)?;
    for sql in [
        "DELETE FROM jobs WHERE project_id = ?1",
        "DELETE FROM artifacts WHERE project_id = ?1",
        "DELETE FROM lyrics_transcripts WHERE project_id = ?1",
        "DELETE FROM sync_entity_revisions WHERE project_id = ?1",
        "DELETE FROM sync_delete_tombstones WHERE project_id = ?1",
        "DELETE FROM projects WHERE id = ?1",
    ] {
        connection
            .execute(sql, params![project_id])
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(any(target_os = "android", test))]
pub(super) fn discard_deleted_project_placeholders(
    connection: &Connection,
    root: &Path,
    project_id: &str,
    source_sha256: &str,
) -> Result<(), String> {
    connection
        .execute_batch("BEGIN IMMEDIATE")
        .map_err(|error| error.to_string())?;
    let delete_result = (|| -> Result<Vec<String>, String> {
        let mut statement = connection
            .prepare(
                "SELECT id FROM projects WHERE sync_status = 'deleted' AND (id = ?1 OR source_sha256 = ?2) ORDER BY created_at ASC, id ASC",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![project_id, source_sha256], |row| {
                row.get::<_, String>(0)
            })
            .map_err(|error| error.to_string())?;
        let mut placeholder_ids = Vec::new();
        for row in rows {
            placeholder_ids.push(row.map_err(|error| error.to_string())?);
        }
        drop(statement);
        for placeholder_id in &placeholder_ids {
            delete_project_rows(connection, placeholder_id)?;
        }
        Ok(placeholder_ids)
    })();
    let placeholder_ids = match delete_result {
        Ok(placeholder_ids) => placeholder_ids,
        Err(message) => {
            let _ = connection.execute_batch("ROLLBACK");
            return Err(message);
        }
    };
    if let Err(error) = connection.execute_batch("COMMIT") {
        let _ = connection.execute_batch("ROLLBACK");
        return Err(error.to_string());
    }
    for placeholder_id in &placeholder_ids {
        reconcile_project_storage_after_commit(connection, root, placeholder_id);
    }
    Ok(())
}

#[cfg(any(target_os = "android", test))]
pub(super) fn clear_project_delete_tombstones_for_reimport(
    connection: &Connection,
    project_id: &str,
) -> Result<(), String> {
    connection
        .execute(
            "DELETE FROM sync_delete_tombstones WHERE project_id = ?1",
            params![project_id],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}
#[cfg(target_os = "android")]
pub(super) fn is_android_file_uri(source_path: &str) -> bool {
    source_path.starts_with("content://") || source_path.starts_with("file://")
}

#[cfg(target_os = "android")]
pub(super) fn source_filename(app: &AppHandle, source_path: &str) -> String {
    if is_android_file_uri(source_path) {
        return app
            .path()
            .file_name(source_path)
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "imported-audio".to_string());
    }

    Path::new(source_path)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("imported-audio")
        .to_string()
}

#[cfg(any(target_os = "android", test))]
pub(super) fn source_stem(file_name: &str) -> String {
    Path::new(file_name)
        .file_stem()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("Imported Track")
        .to_string()
}

pub(super) fn source_format(path: &Path) -> String {
    path.extension()
        .and_then(|extension| extension.to_str())
        .filter(|extension| !extension.is_empty())
        .unwrap_or("audio")
        .to_ascii_lowercase()
}

pub(super) fn file_sha256(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(hex_digest(&hasher.finalize()))
}

pub(super) fn hex_digest(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 0x0f) as usize] as char);
    }
    output
}

#[cfg(target_os = "android")]
pub(super) fn copy_source_into_project(
    app: &AppHandle,
    source_path: &str,
    target: &Path,
) -> Result<(), String> {
    if is_android_file_uri(source_path) {
        let mut options = OpenOptions::new();
        options.read(true);
        let source = FilePath::from_str(source_path).map_err(|error| error.to_string())?;
        let mut input = app
            .fs()
            .open(source, options)
            .map_err(|error| error.to_string())?;
        let mut output = fs::File::create(target).map_err(|error| error.to_string())?;
        io::copy(&mut input, &mut output).map_err(|error| error.to_string())?;
        return Ok(());
    }

    fs::copy(source_path, target).map_err(|error| error.to_string())?;
    Ok(())
}
pub fn mobile_get_health(app: AppHandle) -> Result<HealthResponse, String> {
    let root = app_data_root(&app)?;
    let package_version = env!("CARGO_PKG_VERSION").to_string();
    let git_ref = option_env!("TUNEFORGE_GIT_REF")
        .unwrap_or("unknown")
        .to_string();
    let version_info = VersionInfo {
        package_version,
        git_ref: git_ref.clone(),
    };
    Ok(HealthResponse {
        name: "TuneForge Mobile".to_string(),
        version: git_ref,
        backend_version: version_info.clone(),
        frontend_version: version_info,
        status: "ok".to_string(),
        api_base_url: "mobile://embedded".to_string(),
        data_root: root.to_string_lossy().into_owned(),
        default_export_format: "m4a".to_string(),
        preview_format: "m4a".to_string(),
    })
}

pub fn mobile_list_projects(
    app: AppHandle,
    params: Option<ListProjectsParams>,
) -> Result<ProjectsResponse, String> {
    let params = params.unwrap_or_default();
    let limit = normalized_projects_limit(params.limit)?;
    let offset = normalized_projects_offset(params.offset)?;
    let connection = db(&app)?;
    let needle = params
        .search
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let limit = limit as i64;
    let offset = offset as i64;
    let (projects, total) = if needle.is_empty() {
        let total = connection
            .query_row(
                "SELECT COUNT(*) FROM projects WHERE sync_status != 'deleted'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|error| error.to_string())?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {PROJECT_COLUMNS} FROM projects WHERE sync_status != 'deleted' ORDER BY updated_at DESC, id DESC LIMIT ?1 OFFSET ?2"
            ))
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![limit, offset], row_project)
            .map_err(|error| error.to_string())?;
        let mut projects = Vec::new();
        for row in rows {
            projects.push(row.map_err(|error| error.to_string())?);
        }
        (projects, total as usize)
    } else {
        let like_term = format!("%{needle}%");
        let total = connection
            .query_row(
                "SELECT COUNT(*) FROM projects WHERE sync_status != 'deleted' AND (lower(display_name) LIKE ?1 OR lower(source_path) LIKE ?1 OR lower(imported_path) LIKE ?1)",
                params![&like_term],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|error| error.to_string())?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {PROJECT_COLUMNS} FROM projects WHERE sync_status != 'deleted' AND (lower(display_name) LIKE ?1 OR lower(source_path) LIKE ?1 OR lower(imported_path) LIKE ?1) ORDER BY updated_at DESC, id DESC LIMIT ?2 OFFSET ?3"
            ))
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![&like_term, limit, offset], row_project)
            .map_err(|error| error.to_string())?;
        let mut projects = Vec::new();
        for row in rows {
            projects.push(row.map_err(|error| error.to_string())?);
        }
        (projects, total as usize)
    };
    let limit = limit as usize;
    let offset = offset as usize;
    let has_more = offset.saturating_add(projects.len()) < total;
    Ok(ProjectsResponse {
        projects,
        total,
        limit,
        offset,
        has_more,
    })
}

#[cfg(any(target_os = "android", test))]
struct OwnedImportDirectory {
    path: PathBuf,
}

#[cfg(any(target_os = "android", test))]
impl OwnedImportDirectory {
    fn create(parent: &Path) -> Result<Self, String> {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        let path = parent.join(new_id("import"));
        fs::create_dir(&path).map_err(|error| error.to_string())?;
        Ok(Self { path })
    }
}

#[cfg(any(target_os = "android", test))]
impl Drop for OwnedImportDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[cfg(any(target_os = "android", test))]
fn check_existing_import(
    existing: &ProjectSchema,
    project_id: &str,
    source_sha256: &str,
) -> Result<(), MobileImportError> {
    if can_upgrade_project_placeholder(existing, project_id, source_sha256) {
        return Ok(());
    }
    let project_id = safe_legacy_project_id_component(&existing.id)?;
    let name = existing.display_name.trim();
    let project_name = if name.is_empty() || name.contains(['/', '\\']) {
        "Existing track"
    } else {
        name
    };
    Err(MobileImportError::DuplicateProjectSource {
        project_id,
        project_name: project_name.to_string(),
    })
}

#[cfg(target_os = "android")]
pub fn mobile_import_project(
    app: AppHandle,
    payload: ProjectImportRequest,
) -> Result<ProjectResponse, MobileImportError> {
    let connection = db(&app)?;
    let root = app_data_root(&app)?;
    AudioOutputFormat::parse(&payload.output_format).map_err(|_| MobileImportError::ImportConversionFailed)?;
    let source_is_uri = is_android_file_uri(&payload.source_path);
    let source = PathBuf::from(&payload.source_path);
    if !source_is_uri && !source.exists() {
        return Err(MobileImportError::ImportReadFailed);
    }

    let source_file_name = source_filename(&app, &payload.source_path);
    let temporary_import = OwnedImportDirectory::create(&root.join("sync").join("imports"))?;
    let temporary_import_path = temporary_import.path.join("source");
    copy_source_into_project(&app, &payload.source_path, &temporary_import_path)
        .map_err(|_| MobileImportError::ImportReadFailed)?;
    let source_sha256 = file_sha256(&temporary_import_path)?;
    let project_id = source_hash_to_project_id(&source_sha256)?;
    if let Some(existing) = find_existing_project_source(&connection, &project_id, &source_sha256)? {
        if existing.sync_status != "deleted" {
            check_existing_import(&existing, &project_id, &source_sha256)?;
        }
    }
    let staged = temporary_import.path.join(format!("converted.{}", payload.output_format));
    let rendered = convert_mobile_import(&temporary_import_path, &staged, &payload.output_format)
        .map_err(|_| MobileImportError::ImportConversionFailed)?;
    let staged = StagedImport {
        source_file_name, source_sha256, path: staged, rendered,
    };
    let stems_supported = payload.auto_process && super::stems::runtime_available();
    let (project, source, pending) = commit_staged_import(
        &connection, &root, payload, staged, stems_supported,
    )?;
    let project_root = project_root_path(&root, &project.id)?;
    spawn_playback_proxy_generation(
        root.clone(), project_root, PathBuf::from(&source.path), source.id.clone(),
    );
    let tasks = pending.into_iter().map(|(id, action)| {
        let root = root.clone();
        let project = project.clone();
        let source = source.clone();
        super::processing_queue::processing_task(root.clone(), id.clone(), move || match action {
            ImportAction::Analyze(beat) => super::audio::run_analysis_job(root, id, project, source, beat),
            ImportAction::Chords(chord) => super::audio::run_chord_job(root, id, project, source, chord, false),
            ImportAction::Stems(directory, hash) => {
                let format = source.format.clone();
                super::stems::run_stem_job(root, project.id, id, source, hash, "[]".into(), format, directory);
            }
            ImportAction::Lyrics => super::lyrics::run_lyrics_job(root, id, project, source, None, None),
        })
    }).collect();
    // Protection errors mark every affected job failed. The committed song remains playable.
    let _ = super::processing_queue::queue().submit_all(tasks);
    Ok(ProjectResponse { project })
}

#[cfg(any(target_os = "android", test))]
struct StagedImport {
    source_file_name: String,
    source_sha256: String,
    path: PathBuf,
    rendered: ImportAudioProperties,
}

#[cfg(any(target_os = "android", test))]
enum ImportAction {
    Analyze(String),
    Chords(String),
    Stems(PathBuf, String),
    Lyrics,
}

#[cfg(any(target_os = "android", test))]
type PendingImportJobs = Vec<(String, ImportAction)>;

#[cfg(any(target_os = "android", test))]
fn stage_import_jobs(
    connection: &Connection, root: &Path, payload: &ProjectImportRequest, source: &ArtifactSchema,
    stems_supported: bool,
) -> Result<PendingImportJobs, String> {
    let project_id = &source.project_id;
    let beat = match payload.beat_backend.as_deref() {
        Some("built-in") => "built-in",
        _ => super::audio::DEFAULT_BEAT_ENGINE,
    };
    let chord = super::audio::resolve_mobile_chord_backend(payload.chord_backend.as_deref())?;
    let create = |kind, body: Value| -> Result<String, String> {
        let job = if kind == "lyrics" {
            create_lyrics_running_job(connection, project_id, Some(source.id.clone()))?
        } else {
            create_pending_processing_job(connection, project_id, kind, Some(source.id.clone()))?
        };
        connection.execute("UPDATE jobs SET payload_json=?1 WHERE id=?2", params![body.to_string(), job.id])
            .map_err(|error| error.to_string())?;
        Ok(job.id)
    };
    // These revision snapshots are empty because only a brand-new project can enter this path.
    let mut jobs = vec![
        (create("analyze", json!({"beat_backend": beat, "force": false, "include_tempo": false,
            "result_revision": null}))?, ImportAction::Analyze(beat.to_owned())),
        (create("chords", json!({"backend": chord, "chord_backend": chord, "chord_source": "source",
            "force": false, "overwrite_user_edits": false, "result_revision": null}))?,
            ImportAction::Chords(chord.to_owned())),
    ];
    if stems_supported {
        let hash = source.content_sha256.clone().ok_or("Imported audio has no checksum.")?;
        let model = payload.stem_model.as_deref().unwrap_or(super::stems::MODEL);
        if model != super::stems::MODEL {
            return Err("Only six-stem Demucs is available on Android.".into());
        }
        let mut body = json!({"mode": "stems", "stem_model": model, "source_artifact_id": source.id,
            "output_format": source.format, "force": false, "chord_backend": chord});
        super::stems::set_stem_runtime_payload(&mut body, &hash, "[]");
        let (job, directory) = super::stems::stage_stem_job(
            connection, root, project_id, &source.id, body, &source.format,
        )?;
        jobs.push((job.id, ImportAction::Stems(directory, hash)));
    }
    jobs.push((create("lyrics", json!({"language_override": null, "lyrics_revision": null}))?, ImportAction::Lyrics));
    Ok(jobs)
}

#[cfg(any(target_os = "android", test))]
fn commit_staged_import(
    connection: &Connection, root: &Path, payload: ProjectImportRequest, staged: StagedImport, stems_supported: bool,
) -> Result<(ProjectSchema, ArtifactSchema, PendingImportJobs), MobileImportError> {
    let StagedImport { source_file_name, source_sha256, path, rendered } = staged;
    let project_id = source_hash_to_project_id(&source_sha256)?;
    let output_extension = payload.output_format.clone();
    let staged_metadata = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
    if !path.starts_with(root) || !staged_metadata.is_file() {
        return Err(MobileImportError::ImportFailed);
    }
    let size_bytes = staged_metadata.len() as i64;
    let imported_sha256 = file_sha256(&path)?;
    let _admission = super::audio::PROCESSING_ADMISSION.lock()
        .map_err(|_| "Processing admission lock was poisoned.".to_string())?;
    discard_deleted_project_placeholders(connection, root, &project_id, &source_sha256)?;
    let guard = super::storage_cleanup::project_storage_mutation_guard();
    let transaction = rusqlite::Transaction::new_unchecked(connection, rusqlite::TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let existing_project = find_existing_project_source(&connection, &project_id, &source_sha256)?;
    if let Some(existing) = &existing_project {
        check_existing_import(existing, &project_id, &source_sha256)?;
    }
    let upgrading_placeholder = existing_project.is_some();
    if !upgrading_placeholder {
        // Older deletions could leave read models referring to the previous artifact ID.
        delete_source_results(connection, &project_id)?;
    }
    clear_project_delete_tombstones_for_reimport(connection, &project_id)?;
    let project_root = project_root_path(&root, &project_id)?;
    let mut imported_path = project_root.join("source").join(format!("imported.{output_extension}"));
    super::storage_cleanup::prepare_owned_project_file(root, &project_root, &imported_path)?;
    // A killed import can leave its source behind after SQLite rolls back. Never replace it.
    let occupied = imported_path.try_exists().map_err(|error| error.to_string())?;
    if occupied {
        imported_path.set_file_name(format!("{}.{output_extension}", new_id("imported")));
        super::storage_cleanup::prepare_owned_project_file(root, &project_root, &imported_path)?;
    }
    let timestamp = now_iso();
    let display_name = payload
        .display_name.clone()
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| source_stem(&source_file_name));
    let project = ProjectSchema {
        id: project_id.clone(),
        display_name,
        source_key_override: None,
        source_sha256: Some(source_sha256.clone()),
        source_path: payload.source_path.clone(),
        imported_path: imported_path.to_string_lossy().into_owned(),
        duration_seconds: Some(rendered.duration_seconds),
        sample_rate: Some(i64::from(rendered.sample_rate)),
        channels: Some(i64::from(rendered.channels)),
        sync_status: DEFAULT_SYNC_STATUS.to_string(),
        sync_status_reason: None,
        sync_editable: true,
        sync_required_artifact_ids: Vec::new(),
        sync_provider_device_ids: Vec::new(),
        sync_conflict_count: 0,
        created_at: timestamp.clone(),
        updated_at: timestamp.clone(),
    };
    let source_artifact_id = new_artifact_id()?;
    let artifact_metadata = json!({ "source_path": payload.source_path });

    // Keep the staged file private until ownership and database writes have been checked.
    {
        if upgrading_placeholder {
            connection.execute(
                "UPDATE projects SET display_name = ?1, source_key_override = ?2, source_sha256 = ?3, source_path = ?4, imported_path = ?5, duration_seconds = ?6, sample_rate = ?7, channels = ?8, sync_status = 'local', sync_status_reason = NULL, sync_required_artifact_ids_json = ?9, sync_provider_device_ids_json = ?9, sync_conflict_count = 0, sync_status_updated_at = ?10, updated_at = ?10 WHERE id = ?11",
                params![
                    project.display_name,
                    project.source_key_override,
                    project.source_sha256,
                    project.source_path,
                    project.imported_path,
                    project.duration_seconds,
                    project.sample_rate,
                    project.channels,
                    DEFAULT_SYNC_LIST_JSON,
                    timestamp,
                    project.id,
                ],
            )
            .map_err(|error| error.to_string())?;
        } else {
            connection.execute(
                "INSERT INTO projects (id, display_name, source_key_override, source_sha256, source_path, imported_path, duration_seconds, sample_rate, channels, sync_status, sync_status_reason, sync_required_artifact_ids_json, sync_provider_device_ids_json, sync_conflict_count, sync_status_updated_at, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                params![
                    project.id,
                    project.display_name,
                    project.source_key_override,
                    project.source_sha256,
                    project.source_path,
                    project.imported_path,
                    project.duration_seconds,
                    project.sample_rate,
                    project.channels,
                    project.sync_status,
                    project.sync_status_reason,
                    DEFAULT_SYNC_LIST_JSON,
                    DEFAULT_SYNC_LIST_JSON,
                    project.sync_conflict_count,
                    timestamp,
                    project.created_at,
                    project.updated_at,
                ],
            )
            .map_err(|error| error.to_string())?;
        }

        connection.execute(
            "INSERT INTO artifacts (id, project_id, type, format, path, content_sha256, size_bytes, generated_by, can_delete, can_regenerate, metadata_json, cache_key, created_at)
             VALUES (?1, ?2, 'source_audio', ?3, ?4, ?5, ?6, 'import', 0, 0, ?7, NULL, ?8)",
            params![
                &source_artifact_id,
                &project_id,
                &output_extension,
                imported_path.to_string_lossy().into_owned(),
                imported_sha256,
                size_bytes,
                artifact_metadata.to_string(),
                timestamp,
            ],
        )
        .map_err(|error| error.to_string())?;
    }
    let source = get_source_artifact(connection, &project_id)?;
    let pending = if payload.auto_process && !upgrading_placeholder {
        stage_import_jobs(connection, root, &payload, &source, stems_supported)?
    } else {
        Vec::new()
    };
    // Android disallows hard links. Reserve the name exclusively under the storage guard,
    // then rename the staged audio on the same filesystem without copying it under the lock.
    let _reservation = fs::File::create_new(&imported_path).map_err(|error| error.to_string())?;
    let reserved = super::storage_cleanup::capture_owned_project_file(root, &project_root, &imported_path)?;
    if fs::rename(&path, &imported_path).is_err() {
        super::storage_cleanup::cleanup_owned_project_files(&[reserved]);
        return Err(MobileImportError::ImportFailed);
    }
    let published = super::storage_cleanup::capture_owned_project_file(root, &project_root, &imported_path)?;
    if transaction.commit().is_err() {
        super::storage_cleanup::cleanup_owned_project_files(&[published]);
        return Err(MobileImportError::ImportFailed);
    }
    drop(guard);
    if !occupied {
        reconcile_project_storage_after_commit(connection, root, &project_id);
    }
    Ok((project, source, pending))
}

#[cfg(any(target_os = "android", test))]
struct ImportAudioProperties {
    duration_seconds: f64,
    sample_rate: u32,
    channels: u32,
}

#[cfg(target_os = "android")]
fn convert_mobile_import(
    source: &Path,
    destination: &Path,
    format: &str,
) -> Result<ImportAudioProperties, String> {
    let output_format = AudioOutputFormat::parse(format)?;
    let rendered = render_audio(
        source,
        destination,
        output_format,
        0.0,
        &mut || false,
        &mut |_| {},
    )?;
    probe_mobile_durable_audio(destination, format).map(|()| ImportAudioProperties {
        duration_seconds: rendered.duration_seconds,
        sample_rate: rendered.sample_rate,
        channels: rendered.channels,
    })
}

#[cfg(all(test, not(target_os = "android")))]
fn convert_mobile_import(
    source: &Path,
    destination: &Path,
    format: &str,
) -> Result<ImportAudioProperties, String> {
    if format != "wav" {
        return Err("Owned Android FFmpeg conversion is unavailable in host tests.".to_string());
    }
    let decoded = read_mobile_audio(source)?;
    fs::copy(source, destination).map_err(|error| error.to_string())?;
    Ok(ImportAudioProperties {
        duration_seconds: decoded.samples.len() as f64 / decoded.sample_rate as f64,
        sample_rate: decoded.sample_rate,
        channels: decoded.channels,
    })
}

pub fn mobile_get_project(app: AppHandle, project_id: String) -> Result<ProjectResponse, String> {
    let connection = db(&app)?;
    Ok(ProjectResponse {
        project: get_project_schema(&connection, &project_id)?,
    })
}

pub fn mobile_update_project(
    app: AppHandle,
    project_id: String,
    payload: ProjectUpdateRequest,
) -> Result<ProjectResponse, String> {
    let connection = db(&app)?;
    let current = require_sync_editable_project(&connection, &project_id)?;
    let display_name = payload.display_name.unwrap_or(current.display_name);
    let source_key_override = payload.source_key_override.or(current.source_key_override);
    connection
        .execute(
            "UPDATE projects SET display_name = ?1, source_key_override = ?2, updated_at = ?3 WHERE id = ?4",
            params![display_name, source_key_override, now_iso(), project_id],
        )
        .map_err(|error| error.to_string())?;
    mobile_get_project(app, project_id)
}

pub fn mobile_delete_project(app: AppHandle, project_id: String) -> Result<DeleteResponse, String> {
    let connection = db(&app)?;
    let root = app_data_root(&app)?;
    connection
        .execute_batch("BEGIN IMMEDIATE")
        .map_err(|error| error.to_string())?;
    let delete_result = (|| -> Result<(), String> {
        let project = require_sync_editable_project(&connection, &project_id)?;
        let artifacts = list_project_artifacts(&connection, &project_id)?;
        let revisions = list_project_entity_revisions(&connection, &project_id)?;
        for artifact in &artifacts {
            record_local_delete_tombstone(
                &connection,
                &project_id,
                "artifact",
                &artifact.id,
                json!({
                    "project_id": artifact.project_id,
                    "type": artifact.r#type,
                    "content_sha256": artifact.content_sha256,
                    "size_bytes": artifact.size_bytes,
                }),
            )?;
        }
        for revision in &revisions {
            record_local_delete_tombstone(
                &connection,
                &project_id,
                "entity_revision",
                &revision.revision_id,
                json!({
                    "project_id": revision.project_id,
                    "entity_type": revision.entity_type,
                    "entity_id": revision.entity_id,
                    "content_sha256": revision.content_sha256,
                }),
            )?;
        }
        record_local_delete_tombstone(
            &connection,
            &project_id,
            "project",
            &project_id,
            json!({
                "project_id": project.id,
                "display_name": project.display_name,
                "source_sha256": project.source_sha256,
            }),
        )?;
        delete_source_results(&connection, &project_id)?;
        for sql in [
            "DELETE FROM jobs WHERE project_id = ?1",
            "DELETE FROM artifacts WHERE project_id = ?1",
            "DELETE FROM lyrics_transcripts WHERE project_id = ?1",
            "DELETE FROM sync_entity_revisions WHERE project_id = ?1",
            "DELETE FROM projects WHERE id = ?1",
        ] {
            connection
                .execute(sql, params![project_id])
                .map_err(|error| error.to_string())?;
        }
        Ok(())
    })();
    if let Err(message) = delete_result {
        let _ = connection.execute_batch("ROLLBACK");
        return Err(message);
    }
    if let Err(error) = connection.execute_batch("COMMIT") {
        let _ = connection.execute_batch("ROLLBACK");
        return Err(error.to_string());
    }
    reconcile_project_storage_after_commit(&connection, &root, &project_id);
    Ok(DeleteResponse { deleted: true })
}

pub(super) fn vocal_part(artifact_type: &str) -> Option<&'static str> {
    match artifact_type {
        "lead_vocal_substem" => Some("lead"),
        "backing_vocal_substem" => Some("backing"),
        _ => None,
    }
}

fn is_current_vocal_part(parent: &ArtifactSchema, child: &ArtifactSchema) -> bool {
    let Some(part) = vocal_part(&child.r#type) else {
        return false;
    };
    let group = &parent.metadata["vocal_substems"];
    let generation = group["generation_id"].as_str().filter(|id| !id.is_empty());
    parent.r#type == "vocal_stem"
        && parent.project_id == child.project_id
        && child.metadata["parent_artifact_id"].as_str() == Some(parent.id.as_str())
        && child.metadata["source_artifact_id"] == parent.metadata["source_artifact_id"]
        && child.metadata["vocal_part"].as_str() == Some(part)
        && generation.is_some()
        && generation == child.metadata["generation_id"].as_str()
        && group["child_artifact_ids"][part].as_str() == Some(child.id.as_str())
        && child.content_sha256.is_some()
        && group["child_sha256"][part].as_str() == child.content_sha256.as_deref()
        && group["format"].as_str() == Some(child.format.as_str())
}

fn owned_vocal_file_integrity(root: &Path, artifact: &ArtifactSchema) -> &'static str {
    let Ok(project_root) = project_root_path(root, &artifact.project_id) else {
        return "corrupt";
    };
    let path = Path::new(&artifact.path);
    if !path.is_file() {
        return "missing";
    }
    if super::storage_cleanup::capture_owned_project_file(root, &project_root, path).is_err() {
        return "corrupt";
    }
    if artifact.content_sha256.as_ref().is_some_and(|expected| {
        fs::metadata(path).is_ok_and(|stat| stat.len() as i64 == artifact.size_bytes)
            && file_sha256(path).is_ok_and(|digest| &digest == expected)
    }) {
        "verified"
    } else {
        "corrupt"
    }
}

fn vocal_file_integrity(
    root: &Path,
    artifact: &ArtifactSchema,
    rows: &[ArtifactSchema],
) -> Option<&'static str> {
    if artifact.r#type == "vocal_stem" && artifact.metadata.get("vocal_substems").is_some() {
        let group = &artifact.metadata["vocal_substems"];
        let source = rows.iter().find(|source| {
            artifact.metadata["source_artifact_id"].as_str() == Some(source.id.as_str())
                && matches!(source.r#type.as_str(), "source_audio" | "preview_mix")
        });
        if artifact.metadata["stem_model"] != "htdemucs_6s"
            || artifact.metadata["mode"] != "six_stems"
            || artifact.content_sha256.is_none()
            || group["parent_sha256"].as_str() != artifact.content_sha256.as_deref()
            || !source.is_some_and(|source| {
                source.content_sha256.is_some()
                    && group["source_artifact_id"].as_str() == Some(source.id.as_str())
                    && group["source_sha256"].as_str() == source.content_sha256.as_deref()
                    && owned_vocal_file_integrity(root, source) == "verified"
            })
        {
            return Some("corrupt");
        }
    } else if vocal_part(&artifact.r#type).is_some() {
        if !rows
            .iter()
            .any(|parent| is_current_vocal_part(parent, artifact))
        {
            return Some("corrupt");
        }
    } else {
        return None;
    }
    Some(owned_vocal_file_integrity(root, artifact))
}

#[cfg(any(target_os = "android", test))]
pub(super) fn validate_vocal_export(
    connection: &Connection,
    root: &Path,
    artifact: &ArtifactSchema,
) -> Result<(), String> {
    let rows = list_project_artifacts(connection, &artifact.project_id)?;
    let parent = rows
        .iter()
        .find(|parent| is_current_vocal_part(parent, artifact));
    let valid = parent.is_some_and(|parent| {
        let group = &parent.metadata["vocal_substems"];
        let excluded = group["excluded_parts"].as_array();
        let parts = ["lead", "backing"];
        group["expected_parts"] == json!(parts)
            && excluded.is_some_and(|excluded| {
                excluded
                    .iter()
                    .all(|part| part.as_str().is_some_and(|part| parts.contains(&part)))
                    && group["child_artifact_ids"]
                        .as_object()
                        .is_some_and(|ids| ids.len() + excluded.len() == 2)
                    && group["child_sha256"]
                        .as_object()
                        .is_some_and(|hashes| hashes.len() + excluded.len() == 2)
                    && !excluded.contains(&json!(vocal_part(&artifact.r#type)))
                    && parts.iter().all(|part| {
                        excluded.contains(&json!(part))
                            || rows.iter().any(|child| {
                                vocal_part(&child.r#type) == Some(*part)
                                    && is_current_vocal_part(parent, child)
                                    && owned_vocal_file_integrity(root, child) == "verified"
                            })
                    })
            })
            && vocal_file_integrity(root, parent, &rows) == Some("verified")
    });
    if valid {
        Ok(())
    } else {
        Err("Export requires a current vocal split.".to_string())
    }
}

pub fn mobile_list_artifacts(
    app: AppHandle,
    project_id: String,
) -> Result<ArtifactsResponse, String> {
    let connection = db(&app)?;
    let root = app_data_root(&app)?;
    let _ = get_project_schema(&connection, &project_id)?;
    ensure_source_playback_proxy_metadata(&connection, &root, &project_id)?;
    let mut statement = connection
        .prepare(&format!(
            "SELECT {ARTIFACT_COLUMNS} FROM artifacts WHERE project_id = ?1 ORDER BY created_at DESC"
        ))
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![project_id], row_artifact)
        .map_err(|error| error.to_string())?;
    let mut artifacts = Vec::new();
    for row in rows {
        artifacts.push(row.map_err(|error| error.to_string())?);
    }
    let integrity = artifacts
        .iter()
        .map(|artifact| vocal_file_integrity(&root, artifact, &artifacts))
        .collect::<Vec<_>>();
    for (artifact, status) in artifacts.iter_mut().zip(integrity) {
        artifact.file_integrity = status;
    }
    Ok(ArtifactsResponse { artifacts })
}

fn record_and_delete_artifact(
    connection: &Connection,
    artifact: &ArtifactSchema,
) -> Result<(), String> {
    record_local_delete_tombstone(
        connection,
        &artifact.project_id,
        "artifact",
        &artifact.id,
        json!({
            "project_id": artifact.project_id,
            "type": artifact.r#type,
            "content_sha256": artifact.content_sha256,
            "size_bytes": artifact.size_bytes,
        }),
    )?;
    connection
        .execute("DELETE FROM artifacts WHERE id = ?1", params![artifact.id])
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn delete_with_vocal_membership(
    connection: &Connection,
    artifact: &ArtifactSchema,
) -> Result<(), String> {
    if matches!(artifact.r#type.as_str(), "vocal_stem" | "preview_mix") {
        for child in list_project_artifacts(connection, &artifact.project_id)? {
            if vocal_part(&child.r#type).is_some()
                && (if artifact.r#type == "vocal_stem" {
                    child.metadata["parent_artifact_id"].as_str() == Some(artifact.id.as_str())
                } else {
                    child.metadata["source_artifact_id"].as_str() == Some(artifact.id.as_str())
                })
            {
                record_and_delete_artifact(connection, &child)?;
            }
        }
    } else if let Some(part) = vocal_part(&artifact.r#type) {
        let rows = list_project_artifacts(connection, &artifact.project_id)?;
        if let Some(parent) = rows
            .iter()
            .find(|parent| is_current_vocal_part(parent, artifact))
        {
            let mut metadata = parent.metadata.clone();
            let group = &mut metadata["vocal_substems"];
            if let Some(excluded) = group["excluded_parts"].as_array_mut() {
                if !excluded.contains(&json!(part)) {
                    excluded.push(json!(part));
                }
                group["child_artifact_ids"]
                    .as_object_mut()
                    .expect("validated member ids")
                    .remove(part);
                group["child_sha256"]
                    .as_object_mut()
                    .expect("validated member fingerprints")
                    .remove(part);
                connection.execute(
                    "UPDATE artifacts SET metadata_json=?1, updated_at=?2 WHERE id=?3 AND project_id=?4",
                    params![metadata.to_string(), now_iso(), parent.id, artifact.project_id],
                ).map_err(|error| error.to_string())?;
            }
        }
    }
    record_and_delete_artifact(connection, artifact)
}

pub fn mobile_delete_artifact(
    app: AppHandle,
    project_id: String,
    artifact_id: String,
) -> Result<DeleteResponse, String> {
    let connection = db(&app)?;
    let root = app_data_root(&app)?;
    connection
        .execute_batch("BEGIN IMMEDIATE")
        .map_err(|error| error.to_string())?;
    let delete_result = (|| -> Result<(), String> {
        let _ = require_sync_editable_project(&connection, &project_id)?;
        let artifact = connection
            .query_row(
                &format!(
                    "SELECT {ARTIFACT_COLUMNS} FROM artifacts WHERE id = ?1 AND project_id = ?2"
                ),
                params![artifact_id, project_id],
                row_artifact,
            )
            .optional()
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "Artifact does not belong to this project.".to_string())?;
        if !artifact.can_delete {
            return Err("This artifact cannot be deleted.".to_string());
        }
        delete_with_vocal_membership(&connection, &artifact)
    })();
    if let Err(message) = delete_result {
        let _ = connection.execute_batch("ROLLBACK");
        return Err(message);
    }
    if let Err(error) = connection.execute_batch("COMMIT") {
        let _ = connection.execute_batch("ROLLBACK");
        return Err(error.to_string());
    }
    reconcile_project_storage_after_commit(&connection, &root, &project_id);
    Ok(DeleteResponse { deleted: true })
}

pub fn mobile_list_jobs(
    app: AppHandle,
    params: Option<ListJobsParams>,
) -> Result<JobsResponse, String> {
    let params = params.unwrap_or_default();
    let limit = normalized_jobs_limit(params.limit)?;
    let offset = normalized_jobs_offset(params.offset)?;
    let connection = db(&app)?;
    let project_display_names = list_project_display_names(&connection)?;
    let mut statement = connection
        .prepare(&format!("SELECT {JOB_COLUMNS} FROM jobs"))
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], row_job)
        .map_err(|error| error.to_string())?;
    let mut jobs = Vec::new();
    for row in rows {
        jobs.push(row.map_err(|error| error.to_string())?);
    }
    mobile_jobs_response_for_params(jobs, &params, &project_display_names, limit, offset)
}

pub fn mobile_get_job(app: AppHandle, job_id: String) -> Result<JobResponse, String> {
    let connection = db(&app)?;
    let job = connection
        .query_row(
            &format!("SELECT {JOB_COLUMNS} FROM jobs WHERE id = ?1"),
            params![job_id],
            row_job,
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "Job not found.".to_string())?;
    Ok(JobResponse { job })
}

pub fn mobile_cancel_job(app: AppHandle, job_id: String) -> Result<JobResponse, String> {
    let connection = db(&app)?;
    let job_type = connection
        .query_row(
            "SELECT type FROM jobs WHERE id = ?1",
            params![job_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    #[cfg(any(target_os = "android", test))]
    if job_type.as_deref() == Some("export") {
        return Ok(JobResponse {
            job: super::export::cancel_export_job_by_id(&connection, &job_id)?,
        });
    }
    connection
        .execute(
            "UPDATE jobs SET status = ?1, cancel_requested = 1, updated_at = ?2 WHERE id = ?3 AND status IN ('pending', 'running')",
            params![MOBILE_CANCELLED_JOB_STATUS, now_iso(), job_id],
        )
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "android")]
    if matches!(job_type.as_deref(), Some("analyze" | "chords" | "stems")) {
        super::audio::request_audio_job_cancellation(&job_id);
    }
    #[cfg(target_os = "android")]
    if job_type.as_deref() == Some("stems") {
        super::stems::cancel_runtime(&job_id);
    }
    #[cfg(target_os = "android")]
    if job_type.as_deref() == Some("lyrics") {
        super::android::request_lyrics_job_cancellation(&job_id);
    }
    #[cfg(target_os = "android")]
    if job_type.as_deref() == Some("analyze") {
        crate::native_audio::beat_this::cancel_android_model(&job_id);
    }
    #[cfg(target_os = "android")]
    if job_type.as_deref() == Some("chords") {
        crate::native_audio::crema::cancel_android_model(&job_id);
    }
    #[cfg(not(target_os = "android"))]
    let _ = job_type;
    mobile_get_job(app, job_id)
}

pub fn mobile_sync_transport_artifact_file(
    app: AppHandle,
    artifact_id: &str,
) -> Result<MobileSyncTransportArtifactFile, String> {
    let connection = db(&app)?;
    let root = app_data_root(&app)?;
    mobile_sync_transport_artifact_file_at_root(&connection, &root, artifact_id)
}

fn mobile_sync_transport_artifact_file_at_root(
    connection: &Connection,
    root: &Path,
    artifact_id: &str,
) -> Result<MobileSyncTransportArtifactFile, String> {
    if artifact_id.trim().is_empty() || artifact_id != artifact_id.trim() {
        return Err("artifact_id must be canonical.".to_string());
    }
    let artifact = connection
        .query_row(
            &format!("SELECT {ARTIFACT_COLUMNS} FROM artifacts WHERE id = ?1"),
            params![artifact_id],
            row_artifact,
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "Artifact is unknown.".to_string())?;
    if get_project_schema(&connection, &artifact.project_id)?.sync_status == "deleted" {
        return Err("Artifact is unknown.".to_string());
    }
    if artifact.size_bytes < 0 {
        return Err("Artifact size_bytes must be non-negative.".to_string());
    }
    let relative_path = relative_artifact_path(root, &artifact)
        .ok_or_else(|| "Project artifact path is outside the mobile app data root.".to_string())?;
    safe_relative_path(&relative_path)?;
    let content_sha256 = artifact
        .content_sha256
        .as_deref()
        .ok_or_else(|| "Project artifact is missing content SHA-256 metadata.".to_string())
        .and_then(|value| normalize_sha256(value, "content_sha256"))?;
    let path = PathBuf::from(&artifact.path);
    let canonical_root = root.canonicalize().map_err(|error| error.to_string())?;
    let canonical_project = project_root_path(root, &artifact.project_id)?
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let path = path
        .canonicalize()
        .map_err(|_| "Project artifact file is missing or unreadable.".to_string())?;
    if !canonical_project.starts_with(canonical_root.join("projects"))
        || !path.starts_with(&canonical_project)
    {
        return Err("Project artifact path is outside the mobile app data root.".to_string());
    }
    let metadata = fs::metadata(&path)
        .map_err(|_| "Project artifact file is missing or unreadable.".to_string())?;
    if metadata.len() as i64 != artifact.size_bytes {
        return Err("Project artifact file size does not match its metadata.".to_string());
    }
    if file_sha256(&path)? != content_sha256 {
        return Err("Project artifact file SHA-256 does not match its metadata.".to_string());
    }
    let original = MobileMediaArtifactFile {
        path: path.clone(),
        size_bytes: artifact.size_bytes as u64,
        format: artifact.format.clone(),
    };
    let media = mobile_media_artifact_file_at_root(&artifact, &canonical_project, original);
    Ok(MobileSyncTransportArtifactFile {
        path,
        size_bytes: artifact.size_bytes as u64,
        media,
    })
}

fn mobile_media_artifact_file_at_root(
    artifact: &ArtifactSchema,
    canonical_project: &Path,
    original: MobileMediaArtifactFile,
) -> Result<MobileMediaArtifactFile, String> {
    if !matches!(
        artifact.format.to_ascii_lowercase().as_str(),
        "webm" | "mkv" | "mka"
    ) {
        return Ok(original);
    }
    let Some(playback_path) = artifact
        .metadata
        .get("playback_path")
        .and_then(Value::as_str)
    else {
        return Ok(original);
    };
    let playback_format = artifact
        .metadata
        .get("playback_format")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty() && *value == value.trim())
        .ok_or_else(|| "Project playback proxy metadata is invalid.".to_string())?;
    let path = Path::new(playback_path)
        .canonicalize()
        .map_err(|_| "Project playback proxy is missing or unreadable.".to_string())?;
    if !path.starts_with(canonical_project) || !path.is_file() {
        return Err("Project playback proxy is outside the mobile app data root.".to_string());
    }
    let size_bytes = fs::metadata(&path)
        .map_err(|_| "Project playback proxy is missing or unreadable.".to_string())?
        .len();
    Ok(MobileMediaArtifactFile {
        path,
        size_bytes,
        format: playback_format.to_ascii_lowercase(),
    })
}

#[cfg(test)]
mod mobile_media_tests {
    use super::*;

    const ARTIFACT_ID: &str = "art_0123456789ab";
    const MANIFEST_ARTIFACT_ID: &str = "manifest/source v1";

    #[test]
    fn export_recovery_retries_after_initial_failure_and_preserves_cancelled_status() {
        let root = std::env::temp_dir().join(new_id("export-recovery-retry"));
        fs::create_dir_all(&root).unwrap();
        let connection = Connection::open(root.join("mobile.sqlite3")).unwrap();
        migrate_mobile_db(&connection).unwrap();
        connection.execute("INSERT INTO jobs (id, project_id, type, status, progress, payload_json, result_artifact_ids_json, cancel_requested, created_at, updated_at) VALUES ('legacy', NULL, 'export', 'cancelled', 5, '{}', '[]', 1, ?1, ?1)", params![now_iso()]).unwrap();
        connection.execute_batch("CREATE TRIGGER reject_recovery BEFORE UPDATE ON jobs BEGIN SELECT RAISE(ABORT, 'synthetic recovery failure'); END").unwrap();
        assert!(mark_interrupted_jobs_on_first_open(&root, &connection).is_err());
        connection
            .execute_batch("DROP TRIGGER reject_recovery")
            .unwrap();
        mark_interrupted_jobs_on_first_open(&root, &connection).unwrap();
        let (status, payload): (String, String) = connection
            .query_row(
                "SELECT status, payload_json FROM jobs WHERE id = 'legacy'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, "cancelled");
        assert_eq!(
            serde_json::from_str::<Value>(&payload).unwrap()["export_result"],
            Value::Null
        );
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    fn synthetic_import(root: &Path, seed: &str, body: Value) -> Result<(ProjectSchema, ArtifactSchema, PendingImportJobs), MobileImportError> {
        let connection = db_at_root(root)?;
        let source = root.join(new_id("synthetic")).with_extension("wav");
        write_mono_pcm_wav(
            &source,
            &crate::native_audio::decode::DecodedAudio {
                samples: vec![0.05; 8000], sample_rate: 8000, channels: 1,
            },
        ).unwrap();
        let path = root.join(new_id("converted")).with_extension("wav");
        let rendered = convert_mobile_import(&source, &path, "wav")?;
        let staged = StagedImport {
            path: path.clone(), rendered, source_file_name: "synthetic.wav".into(), source_sha256: seed.repeat(64),
        };
        let imported = commit_staged_import(&connection, root, serde_json::from_value(body).unwrap(), staged, true)?;
        assert!(!path.exists(), "Publication must move the staged file on Android");
        Ok(imported)
    }

    #[test]
    fn import_failures_only_expose_their_actionable_category() {
        let failure = MobileImportError::from("I/O error at /private/song.wav".to_string());
        assert_eq!(json!(failure), json!({"code": "IMPORT_FAILED"}));
        assert_eq!(json!(MobileImportError::ImportReadFailed), json!({"code": "IMPORT_READ_FAILED"}));
        assert_eq!(json!(MobileImportError::ImportConversionFailed), json!({"code": "IMPORT_CONVERSION_FAILED"}));
    }

    #[test]
    fn import_commits_playable_audio_and_exactly_one_batch_per_new_song() {
        let root = std::env::temp_dir().join(new_id("automatic-import"));
        let connection = db_at_root(&root).unwrap();
        let default_request = json!({"source_path": "synthetic.wav"});
        let results = thread::scope(|scope| {
            let first = scope.spawn(|| synthetic_import(&root, "a", default_request.clone()));
            let second = scope.spawn(|| synthetic_import(&root, "a", default_request.clone()));
            [first.join().unwrap(), second.join().unwrap()]
        });
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        let conflict = results.iter().find_map(|result| result.as_ref().err()).unwrap();
        let expected = json!({
            "code": "DUPLICATE_PROJECT_SOURCE",
            "details": {
                "project_id": source_hash_to_project_id(&"a".repeat(64)).unwrap(),
                "project_name": "synthetic",
            },
        });
        assert_eq!(json!(conflict), expected);
        let (mut existing, source, jobs) = results.into_iter().find_map(Result::ok).unwrap();
        let precheck = check_existing_import(&existing, &existing.id, &"a".repeat(64)).unwrap_err();
        assert_eq!(json!(precheck), expected);
        existing.display_name = "content://picker/private/song.wav".into();
        let private = check_existing_import(&existing, &existing.id, &"a".repeat(64)).unwrap_err();
        assert_eq!(json!(private)["details"]["project_name"], "Existing track");
        assert!(matches!(&jobs[0].1, ImportAction::Analyze(id) if id == "beat-this"));
        assert!(matches!(&jobs[1].1, ImportAction::Chords(id) if id == "crema-advanced"));
        assert!(matches!(&jobs[2].1, ImportAction::Stems(_, _)));
        assert!(matches!(&jobs[3].1, ImportAction::Lyrics));
        assert!(read_mobile_audio(Path::new(&source.path)).is_ok());
        let (_, _, saved) = synthetic_import(&root, "b", json!({
            "source_path": "second.wav", "chord_backend": "tuneforge-fast", "beat_backend": "built-in",
        })).unwrap();
        assert!(matches!(&saved[0].1, ImportAction::Analyze(id) if id == "built-in"));
        assert!(matches!(&saved[1].1, ImportAction::Chords(id) if id == "tuneforge-fast"));
        let (_, manual, empty) = synthetic_import(&root, "c", json!({
            "source_path": "manual.wav", "auto_process": false,
        })).unwrap();
        assert!(empty.is_empty());
        assert!(read_mobile_audio(Path::new(&manual.path)).is_ok());
        let id = source_hash_to_project_id(&"d".repeat(64)).unwrap();
        connection.execute("INSERT INTO projects (id, display_name, source_path, imported_path, sync_status, created_at, updated_at) VALUES (?1, 'Sync', '', '', 'remote_available', ?2, ?2)", params![id, now_iso()]).unwrap();
        connection.execute(
            "INSERT INTO analysis_results (project_id, estimated_key, analysis_version, created_at)
             VALUES (?1, 'C', 'synced', ?2)", params![id, now_iso()],
        ).unwrap();
        assert!(synthetic_import(&root, "d", default_request).unwrap().2.is_empty());
        assert_eq!(connection.query_row(
            "SELECT estimated_key FROM analysis_results WHERE project_id = ?1", params![id],
            |row| row.get::<_, String>(0),
        ).unwrap(), "C");
        assert_eq!(connection.query_row("SELECT COUNT(*) FROM jobs WHERE status='pending' AND started_at IS NULL", [], |row| row.get::<_, i64>(0)).unwrap(), 8);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reimport_after_delete_does_not_hydrate_results_from_the_old_source() {
        let root = std::env::temp_dir().join(new_id("reimport-results"));
        let request = json!({"source_path": "test.wav", "auto_process": false});
        let (project, source, _) = synthetic_import(&root, "a", request.clone()).unwrap();
        let (other, _, _) = synthetic_import(&root, "b", request.clone()).unwrap();
        let connection = db_at_root(&root).unwrap();
        let timestamp = now_iso();
        connection.execute(
            "INSERT INTO analysis_results (project_id, source_artifact_id, estimated_key, analysis_version, created_at)
             VALUES (?1, ?2, 'A minor', 'synthetic', ?3)",
            params![project.id, source.id, timestamp],
        ).unwrap();
        connection.execute(
            "INSERT INTO chord_timelines (project_id, source_artifact_id, source_segments_json, timeline_json,
             backend, has_user_edits, created_at, updated_at) VALUES (?1, ?2, '[]', '[]', 'tuneforge-fast', 1, ?3, ?3)",
            params![project.id, source.id, timestamp],
        ).unwrap();
        materialize_pending_result_revisions(&connection).unwrap();
        assert!(synthetic_import(&root, "a", request.clone()).is_err());
        assert!(current_result_revision(&connection, &project.id, "chords").unwrap().is_some());
        delete_project_rows(&connection, &project.id).unwrap();
        assert_eq!(connection.query_row(
            "SELECT (SELECT COUNT(*) FROM analysis_results WHERE project_id = ?1)
             + (SELECT COUNT(*) FROM chord_timelines WHERE project_id = ?1)",
            params![project.id], |row| row.get::<_, i64>(0),
        ).unwrap(), 0);
        // Simulate an older installation that deleted the project but retained both rows.
        connection.execute(
            "INSERT INTO analysis_results (project_id, source_artifact_id, analysis_version, created_at)
             VALUES (?1, ?2, 'legacy', ?3)", params![project.id, source.id, timestamp],
        ).unwrap();
        connection.execute(
            "INSERT INTO chord_timelines (project_id, source_artifact_id, source_segments_json, timeline_json,
             backend, has_user_edits, created_at, updated_at) VALUES (?1, ?2, '[]', '[]', 'tuneforge-fast', 1, ?3, ?3)",
            params![project.id, source.id, timestamp],
        ).unwrap();
        reconcile_project_storage_after_commit(&connection, &root, &project.id);
        drop(connection);
        let (_, replacement, _) = synthetic_import(&root, "a", request).unwrap();
        assert_ne!(source.id, replacement.id);
        let reopened = db_at_root(&root).unwrap();
        assert!(get_source_artifact(&reopened, &other.id).is_ok());
        for result in ["analysis", "chords"] {
            assert!(current_result_revision(&reopened, &project.id, result).unwrap().is_none());
        }
        drop(reopened);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn retry_after_interrupted_source_publication_uses_a_fresh_owned_path() {
        let root = std::env::temp_dir().join(new_id("interrupted-import"));
        let connection = db_at_root(&root).unwrap();
        let id = source_hash_to_project_id(&"c".repeat(64)).unwrap();
        let directory = project_root_path(&root, &id).unwrap().join("source");
        fs::create_dir_all(&directory).unwrap();
        let occupied = directory.join("imported.wav");
        let unrelated = directory.join("sibling.wav");
        fs::write(&occupied, b"interrupted").unwrap();
        fs::write(&unrelated, b"unrelated").unwrap();
        let request = json!({"source_path": "retry.wav"});
        let (_, source, jobs) = synthetic_import(&root, "c", request.clone()).unwrap();
        assert_ne!(Path::new(&source.path), occupied);
        assert!(read_mobile_audio(Path::new(&source.path)).is_ok());
        assert_eq!(jobs.len(), 4);
        assert!(synthetic_import(&root, "c", request).is_err());
        assert_eq!(fs::read(occupied).unwrap(), b"interrupted");
        assert_eq!(fs::read(unrelated).unwrap(), b"unrelated");
        assert_eq!(get_source_artifact(&connection, &id).unwrap().id, source.id);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn mobile_import_conversion_reports_audio_duration() {
        let root = std::env::temp_dir().join(format!(
            "tuneforge-mobile-import-duration-{}",
            new_id("test")
        ));
        fs::create_dir_all(&root).unwrap();
        let source = root.join("source.wav");
        let destination = root.join("imported.wav");
        let sample_rate = 48_000;
        let duration_seconds = 24;
        write_mono_pcm_wav(
            &source,
            &crate::native_audio::decode::DecodedAudio {
                samples: vec![0.0; sample_rate as usize * duration_seconds],
                sample_rate,
                channels: 1,
            },
        )
        .unwrap();

        let properties = convert_mobile_import(&source, &destination, "wav").unwrap();

        assert_eq!(properties.duration_seconds, duration_seconds as f64);
        assert_eq!(properties.sample_rate, sample_rate);
        assert_eq!(properties.channels, 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn restart_recovery_fails_transform_jobs_and_reconciles_staging() {
        let root = std::env::temp_dir().join(format!(
            "tuneforge-mobile-transform-restart-{}",
            new_id("test")
        ));
        fs::create_dir_all(&root).unwrap();
        let connection = db_at_root(&root).unwrap();
        let project_id = source_hash_to_project_id(&"f".repeat(64)).unwrap();
        let project_root = project_root_path(&root, &project_id).unwrap();
        let source = project_root.join("source/source.wav");
        let staging = project_root.join("previews/.interrupted.wav");
        fs::create_dir_all(source.parent().unwrap()).unwrap();
        fs::create_dir_all(staging.parent().unwrap()).unwrap();
        fs::write(&source, b"source").unwrap();
        fs::write(&staging, b"partial").unwrap();
        let timestamp = now_iso();
        connection.execute(
            "INSERT INTO projects (id, display_name, source_path, imported_path, sync_status, created_at, updated_at) VALUES (?1, 'Restart', ?2, ?2, 'local', ?3, ?3)",
            params![project_id, source.to_string_lossy(), timestamp],
        ).unwrap();
        connection.execute(
            "INSERT INTO artifacts (id, project_id, type, format, path, size_bytes, generated_by, can_delete, can_regenerate, metadata_json, created_at) VALUES ('source-restart', ?1, 'source_audio', 'wav', ?2, 6, 'import', 0, 0, '{}', ?3)",
            params![project_id, source.to_string_lossy(), timestamp],
        ).unwrap();
        let job = create_running_job(
            &connection,
            &project_id,
            "preview",
            Some("source-restart".to_string()),
        )
        .unwrap();
        register_job_staging_path(&connection, &job.id, &staging).unwrap();
        reconcile_project_storage_after_commit(&connection, &root, &project_id);
        assert!(staging.exists());

        fail_interrupted_audio_transforms(&connection).unwrap();
        reconcile_project_storage_after_commit(&connection, &root, &project_id);
        let status: String = connection
            .query_row(
                "SELECT status FROM jobs WHERE id = ?1",
                params![job.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "failed");
        assert!(!staging.exists());
        assert!(source.exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn restart_recovery_fails_analysis_with_retryable_payload() {
        let root = std::env::temp_dir().join(format!(
            "tuneforge-mobile-analysis-restart-{}",
            new_id("test")
        ));
        fs::create_dir_all(&root).unwrap();
        let connection = db_at_root(&root).unwrap();
        let project_id = source_hash_to_project_id(&"e".repeat(64)).unwrap();
        let timestamp = now_iso();
        connection.execute(
            "INSERT INTO projects (id, display_name, source_path, imported_path, sync_status, created_at, updated_at) VALUES (?1, 'Restart', 'source.wav', 'source.wav', 'local', ?2, ?2)",
            params![project_id, timestamp],
        ).unwrap();
        let job =
            create_running_job(&connection, &project_id, "analyze", Some("source".into())).unwrap();
        connection
            .execute(
                "UPDATE jobs SET payload_json = ?1 WHERE id = ?2",
                params![json!({ "beat_backend": "beat-this" }).to_string(), job.id],
            )
            .unwrap();

        fail_interrupted_analyses(&connection).unwrap();

        let recovered: (String, i64, String, String) = connection
            .query_row(
                "SELECT status, progress, payload_json, error_message FROM jobs WHERE id = ?1",
                params![job.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(recovered.0, "failed");
        assert_eq!(recovered.1, 0);
        let payload: Value = serde_json::from_str(&recovered.2).unwrap();
        assert_eq!(payload["beat_backend"], "beat-this");
        assert_eq!(payload["stage"], "interrupted");
        assert_eq!(payload["stage_label"], "Analysis interrupted");
        assert_eq!(
            recovered.3,
            "TuneForge restarted before analysis finished. Retry analysis."
        );
        assert_eq!(
            create_running_job(&connection, &project_id, "analyze", Some("source".into()))
                .unwrap()
                .status,
            "running",
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn restart_recovery_fails_lyrics_job_without_replacing_saved_words() {
        let root = std::env::temp_dir().join(format!(
            "tuneforge-mobile-lyrics-restart-{}",
            new_id("test")
        ));
        fs::create_dir_all(&root).unwrap();
        let connection = db_at_root(&root).unwrap();
        let project_id = source_hash_to_project_id(&"c".repeat(64)).unwrap();
        let timestamp = now_iso();
        connection.execute(
            "INSERT INTO projects (id, display_name, source_path, imported_path, sync_status, created_at, updated_at) VALUES (?1, 'Restart', 'source.wav', 'source.wav', 'local', ?2, ?2)",
            params![project_id, timestamp],
        ).unwrap();
        let saved_segments = json!([{
            "start_seconds": 0.0,
            "end_seconds": 0.5,
            "text": "saved",
            "words": [{
                "text": "saved",
                "start_seconds": 0.0,
                "end_seconds": 0.5,
                "confidence": 0.9,
            }],
        }])
        .to_string();
        connection.execute(
            "INSERT INTO lyrics_transcripts (project_id, backend, source_kind, requested_device, device, model_name, source_segments_json, segments_json, has_user_edits, created_at, updated_at) VALUES (?1, 'whisper.cpp', 'generated', 'auto', 'cpu', 'large-v3-turbo', ?2, ?2, 0, ?3, ?3)",
            params![project_id, saved_segments, timestamp],
        ).unwrap();
        let job =
            create_running_job(&connection, &project_id, "lyrics", Some("source".into())).unwrap();
        connection
            .execute(
                "UPDATE jobs SET payload_json = ?1 WHERE id = ?2",
                params![json!({ "stage": "downloading" }).to_string(), job.id],
            )
            .unwrap();
        let interrupted_audio = root
            .join("projects")
            .join(&project_id)
            .join("analysis")
            .join(format!(".lyrics-{}.wav", job.id));
        fs::create_dir_all(interrupted_audio.parent().unwrap()).unwrap();
        register_job_staging_path(&connection, &job.id, &interrupted_audio).unwrap();
        fs::write(&interrupted_audio, b"partial").unwrap();

        reconcile_project_storage_after_commit(&connection, &root, &project_id);
        assert!(interrupted_audio.exists());

        fail_interrupted_lyrics(&connection).unwrap();
        reconcile_project_storage_after_commit(&connection, &root, &project_id);

        let recovered: (String, String, String) = connection
            .query_row(
                "SELECT status, payload_json, error_message FROM jobs WHERE id = ?1",
                params![job.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(recovered.0, "failed");
        let payload: Value = serde_json::from_str(&recovered.1).unwrap();
        assert_eq!(payload["stage"], "interrupted");
        assert!(recovered.2.contains("full model from the beginning"));
        let persisted: String = connection
            .query_row(
                "SELECT segments_json FROM lyrics_transcripts WHERE project_id = ?1",
                params![project_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(persisted, saved_segments);
        assert!(!interrupted_audio.exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn lyrics_jobs_preserve_unknown_runtime_device_in_responses_and_storage() {
        let root = std::env::temp_dir().join(format!(
            "tuneforge-mobile-lyrics-runtime-device-{}",
            new_id("test")
        ));
        fs::create_dir_all(&root).unwrap();
        let connection = db_at_root(&root).unwrap();
        let project_id = source_hash_to_project_id(&"b".repeat(64)).unwrap();
        let timestamp = now_iso();
        connection.execute(
            "INSERT INTO projects (id, display_name, source_path, imported_path, sync_status, created_at, updated_at) VALUES (?1, 'Runtime', 'source.wav', 'source.wav', 'local', ?2, ?2)",
            params![project_id, timestamp],
        ).unwrap();

        let failed =
            create_lyrics_running_job(&connection, &project_id, Some("source".into())).unwrap();
        assert_eq!(failed.runtime_device, None);
        fail_running_job(&connection, &failed.id, "failed", 1.0).unwrap();

        let cancelled =
            create_lyrics_running_job(&connection, &project_id, Some("source".into())).unwrap();
        connection
            .execute(
                "UPDATE jobs SET status = 'cancelled', cancel_requested = 1 WHERE id = ?1",
                params![cancelled.id],
            )
            .unwrap();

        let completed =
            create_lyrics_completed_job(&connection, &project_id, Some("source".into())).unwrap();
        assert_eq!(completed.runtime_device, None);

        drop(connection);
        let reopened = db_at_root(&root).unwrap();
        for job_id in [&failed.id, &cancelled.id, &completed.id] {
            let persisted: Option<String> = reopened
                .query_row(
                    "SELECT runtime_device FROM jobs WHERE id = ?1",
                    params![job_id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(persisted, None);
        }
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn lyrics_revision_changes_when_saved_edits_change_at_same_timestamp() {
        let root = std::env::temp_dir().join(format!(
            "tuneforge-mobile-lyrics-revision-{}",
            new_id("test")
        ));
        fs::create_dir_all(&root).unwrap();
        let connection = db_at_root(&root).unwrap();
        let project_id = source_hash_to_project_id(&"b".repeat(64)).unwrap();
        let timestamp = now_iso();
        connection.execute(
            "INSERT INTO projects (id, display_name, source_path, imported_path, sync_status, created_at, updated_at) VALUES (?1, 'Revision', 'source.wav', 'source.wav', 'local', ?2, ?2)",
            params![project_id, timestamp],
        ).unwrap();
        connection.execute(
            r#"INSERT INTO lyrics_transcripts (project_id, backend, source_kind, source_segments_json, segments_json, has_user_edits, created_at, updated_at) VALUES (?1, 'whisper.cpp', 'generated', '[{"text":"source"}]', '[{"text":"first"}]', 0, ?2, ?2)"#,
            params![project_id, timestamp],
        ).unwrap();
        let before = lyrics_transcript_revision(&connection, &project_id).unwrap();
        connection.execute(
            r#"UPDATE lyrics_transcripts SET segments_json = '[{"text":"newer edit"}]', has_user_edits = 1 WHERE project_id = ?1"#,
            params![project_id],
        ).unwrap();
        let after = lyrics_transcript_revision(&connection, &project_id).unwrap();

        assert_ne!(before, after);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn restart_recovery_fails_chords_without_replacing_the_saved_timeline() {
        let root = std::env::temp_dir().join(format!(
            "tuneforge-mobile-chords-restart-{}",
            new_id("test")
        ));
        fs::create_dir_all(&root).unwrap();
        let connection = db_at_root(&root).unwrap();
        let project_id = source_hash_to_project_id(&"d".repeat(64)).unwrap();
        let timestamp = now_iso();
        connection.execute(
            "INSERT INTO projects (id, display_name, source_path, imported_path, sync_status, created_at, updated_at) VALUES (?1, 'Restart', 'source.wav', 'source.wav', 'local', ?2, ?2)",
            params![project_id, timestamp],
        ).unwrap();
        connection.execute(
            "INSERT INTO chord_timelines (project_id, source_segments_json, segments_json, timeline_json, backend, source_kind, metadata_json, has_user_edits, created_at, updated_at) VALUES (?1, '[{\"label\":\"Am\"}]', '[{\"label\":\"Am\"}]', '[{\"label\":\"Am\"}]', 'tuneforge-fast', 'generated', '{}', 0, ?2, ?2)",
            params![project_id, timestamp],
        ).unwrap();
        let job =
            create_running_job(&connection, &project_id, "chords", Some("source".into())).unwrap();
        connection
            .execute(
                "UPDATE jobs SET payload_json = ?1 WHERE id = ?2",
                params![
                    json!({ "chord_backend": "crema-advanced", "stage": "analyzing" }).to_string(),
                    job.id
                ],
            )
            .unwrap();

        fail_interrupted_chords(&connection).unwrap();

        let recovered: (String, String, String) = connection
            .query_row(
                "SELECT status, payload_json, error_message FROM jobs WHERE id = ?1",
                params![job.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(recovered.0, "failed");
        let payload: Value = serde_json::from_str(&recovered.1).unwrap();
        assert_eq!(payload["chord_backend"], "crema-advanced");
        assert_eq!(payload["stage"], "interrupted");
        assert_eq!(payload["stage_label"], "Chord generation interrupted");
        assert_eq!(
            recovered.2,
            "TuneForge restarted before chord generation finished. Retry chord generation."
        );
        let timeline: String = connection
            .query_row(
                "SELECT segments_json FROM chord_timelines WHERE project_id = ?1",
                params![project_id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(timeline.contains("Am"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn media_resolution_rejects_invalid_stale_unauthorized_and_changed_artifacts() {
        let root = std::env::temp_dir().join(format!(
            "tuneforge-mobile-media-storage-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let connection = db_at_root(&root).unwrap();
        let bytes = b"synthetic media fixture";
        let hash = {
            let mut hasher = Sha256::new();
            hasher.update(bytes);
            hex_digest(&hasher.finalize())
        };
        let project_id = source_hash_to_project_id(&hash).unwrap();
        let project_root = project_root_path(&root, &project_id).unwrap();
        let path = project_root.join("source/fixture.wav");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        let now = "2026-07-22T17:00:00.000Z";
        connection
            .execute(
                "INSERT INTO projects (id, display_name, source_sha256, source_path, imported_path, sync_status, created_at, updated_at)
                 VALUES (?1, 'Fixture', ?2, ?3, ?3, 'local', ?4, ?4)",
                params![project_id, hash, path.to_string_lossy(), now],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO artifacts (id, project_id, type, format, path, content_sha256, size_bytes, generated_by, can_delete, can_regenerate, metadata_json, created_at)
                 VALUES (?1, ?2, 'source_audio', 'wav', ?3, ?4, ?5, 'sync', 0, 0, '{}', ?6)",
                params![
                    ARTIFACT_ID,
                    project_id,
                    path.to_string_lossy(),
                    hash,
                    bytes.len() as i64,
                    now
                ],
            )
            .unwrap();

        let resolved =
            mobile_sync_transport_artifact_file_at_root(&connection, &root, ARTIFACT_ID).unwrap();
        assert_eq!(resolved.size_bytes, bytes.len() as u64);
        assert_eq!(resolved.media.unwrap().path, path.canonicalize().unwrap());
        connection
            .execute(
                "INSERT INTO artifacts (id, project_id, type, format, path, content_sha256, size_bytes, generated_by, can_delete, can_regenerate, metadata_json, created_at)
                 SELECT ?1, project_id, type, format, path, content_sha256, size_bytes, generated_by, can_delete, can_regenerate, metadata_json, created_at FROM artifacts WHERE id = ?2",
                params![MANIFEST_ARTIFACT_ID, ARTIFACT_ID],
            )
            .unwrap();
        assert!(mobile_sync_transport_artifact_file_at_root(
            &connection,
            &root,
            MANIFEST_ARTIFACT_ID
        )
        .is_ok());
        assert!(mobile_sync_transport_artifact_file_at_root(&connection, &root, " bad").is_err());
        assert!(mobile_sync_transport_artifact_file_at_root(
            &connection,
            &root,
            "art_ffffffffffffffffffffffffffff"
        )
        .is_err());

        let proxy = project_root.join("playback/source-playback.wav");
        fs::create_dir_all(proxy.parent().unwrap()).unwrap();
        fs::write(&proxy, b"synthetic playback proxy").unwrap();
        connection
            .execute(
                "UPDATE artifacts SET format = 'webm', metadata_json = ?1 WHERE id = ?2",
                params![
                    json!({"playback_path": proxy, "playback_format": "wav"}).to_string(),
                    ARTIFACT_ID
                ],
            )
            .unwrap();
        let resolved =
            mobile_sync_transport_artifact_file_at_root(&connection, &root, ARTIFACT_ID).unwrap();
        assert_eq!(resolved.path, path.canonicalize().unwrap());
        assert_eq!(resolved.size_bytes, bytes.len() as u64);
        let media = resolved.media.unwrap();
        assert_eq!(media.path, proxy.canonicalize().unwrap());
        assert_eq!(media.size_bytes, b"synthetic playback proxy".len() as u64);
        assert_eq!(media.format, "wav");

        let outside_proxy = root.join("outside-proxy.wav");
        fs::write(&outside_proxy, b"outside").unwrap();
        connection
            .execute(
                "UPDATE artifacts SET metadata_json = ?1 WHERE id = ?2",
                params![
                    json!({"playback_path": outside_proxy, "playback_format": "wav"}).to_string(),
                    ARTIFACT_ID
                ],
            )
            .unwrap();
        assert!(
            mobile_sync_transport_artifact_file_at_root(&connection, &root, ARTIFACT_ID)
                .unwrap()
                .media
                .is_err()
        );
        connection
            .execute(
                "UPDATE artifacts SET metadata_json = ?1 WHERE id = ?2",
                params![
                    json!({"playback_path": project_root.join("missing.wav"), "playback_format": "wav"}).to_string(),
                    ARTIFACT_ID
                ],
            )
            .unwrap();
        assert!(
            mobile_sync_transport_artifact_file_at_root(&connection, &root, ARTIFACT_ID)
                .unwrap()
                .media
                .is_err()
        );
        connection
            .execute(
                "UPDATE artifacts SET format = 'wav', metadata_json = '{}' WHERE id = ?1",
                params![ARTIFACT_ID],
            )
            .unwrap();

        connection
            .execute(
                "UPDATE artifacts SET size_bytes = size_bytes + 1 WHERE id = ?1",
                params![ARTIFACT_ID],
            )
            .unwrap();
        assert!(
            mobile_sync_transport_artifact_file_at_root(&connection, &root, ARTIFACT_ID).is_err()
        );
        connection
            .execute(
                "UPDATE artifacts SET size_bytes = ?1, content_sha256 = ?2 WHERE id = ?3",
                params![bytes.len() as i64, "0".repeat(64), ARTIFACT_ID],
            )
            .unwrap();
        assert!(
            mobile_sync_transport_artifact_file_at_root(&connection, &root, ARTIFACT_ID).is_err()
        );

        let outside = root.join("outside.wav");
        fs::write(&outside, bytes).unwrap();
        connection
            .execute(
                "UPDATE artifacts SET path = ?1, content_sha256 = ?2 WHERE id = ?3",
                params![outside.to_string_lossy(), hash, ARTIFACT_ID],
            )
            .unwrap();
        assert!(
            mobile_sync_transport_artifact_file_at_root(&connection, &root, ARTIFACT_ID).is_err()
        );
        connection
            .execute(
                "UPDATE artifacts SET path = ?1 WHERE id = ?2",
                params![path.to_string_lossy(), ARTIFACT_ID],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE projects SET sync_status = 'deleted' WHERE id = ?1",
                params![project_id],
            )
            .unwrap();
        assert!(
            mobile_sync_transport_artifact_file_at_root(&connection, &root, ARTIFACT_ID).is_err()
        );

        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
#[test]
fn owned_import_directory_cleans_only_its_generated_directory_on_error() {
    let root = std::env::temp_dir().join(new_id("owned-import-test"));
    let sentinel = root.join("sentinel");
    fs::create_dir_all(&root).unwrap();
    fs::write(&sentinel, b"preserve").unwrap();
    let mut path = PathBuf::new();
    let result = (|| -> Result<(), String> {
        let staging = OwnedImportDirectory::create(&root)?;
        path = staging.path.clone();
        fs::write(staging.path.join("source"), b"synthetic").unwrap();
        Err("simulated copy/hash/conversion/duplicate failure".to_string())
    })();
    assert!(result.is_err());
    assert!(!path.exists());
    assert_eq!(fs::read(&sentinel).unwrap(), b"preserve");
    fs::remove_dir_all(root).unwrap();
}

#[cfg(test)]
#[test]
fn auth_database_requires_initialized_identity_and_does_not_run_startup_work() {
    let root = std::env::temp_dir().join(new_id("auth-db-initialization"));
    fs::create_dir_all(&root).unwrap();
    assert!(auth_db_at_root(&root).is_err());
    assert!(!root.join("mobile.sqlite3").exists());
    let empty = Connection::open(root.join("mobile.sqlite3")).unwrap();
    assert!(auth_db_at_root(&root).is_err());
    assert_eq!(empty.query_row("SELECT COUNT(*) FROM sqlite_master", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
    drop(empty);
    drop(db_at_root(&root).unwrap());
    let auth = auth_db_at_root(&root).unwrap();
    assert_eq!(auth.total_changes(), 0);
    assert!(local_identity(&auth).is_ok());
    assert_eq!(auth.total_changes(), 0);
    drop(auth);
    fs::remove_dir_all(root).unwrap();
}

#[cfg(test)]
#[test]
fn pending_processing_jobs_start_only_at_dequeue_and_cancel_without_starting() {
    let root = std::env::temp_dir().join(new_id("processing-persistence"));
    let connection = db_at_root(&root).unwrap();
    for kind in ["analyze", "chords", "lyrics"] {
        let job = create_pending_processing_job(&connection, "synthetic-project", kind, None).unwrap();
        assert_eq!(job.status, "pending"); assert_eq!(job.started_at, None);
        assert!(dequeue_processing_job(&connection, &job.id).unwrap());
        assert!(!dequeue_processing_job(&connection, &job.id).unwrap());
        let started: Option<String> = connection.query_row("SELECT started_at FROM jobs WHERE id = ?1", params![job.id], |row| row.get(0)).unwrap();
        assert!(started.is_some());
        let cancelled = create_pending_processing_job(&connection, "synthetic-project", kind, None).unwrap();
        connection.execute("UPDATE jobs SET status = 'cancelled', cancel_requested = 1 WHERE id = ?1", params![cancelled.id]).unwrap();
        assert!(!dequeue_processing_job(&connection, &cancelled.id).unwrap());
        let started: Option<String> = connection.query_row("SELECT started_at FROM jobs WHERE id = ?1", params![cancelled.id], |row| row.get(0)).unwrap();
        assert_eq!(started, None);
    }
    drop(connection); fs::remove_dir_all(root).unwrap();
}

#[cfg(test)]
#[test]
fn database_initialization_retries_failure_and_keeps_live_revision_repair() {
    let root = std::env::temp_dir().join(new_id("initialization-retry"));
    fs::create_dir_all(&root).unwrap(); fs::write(root.join("mobile.sqlite3"), b"synthetic invalid database").unwrap();
    assert!(db_at_root(&root).is_err()); fs::remove_file(root.join("mobile.sqlite3")).unwrap();
    let connection = db_at_root(&root).unwrap();
    let project_id = source_hash_to_project_id(&"b".repeat(64)).unwrap(); let timestamp = now_iso();
    connection.execute("INSERT INTO projects (id, display_name, source_path, imported_path, created_at, updated_at) VALUES (?1, 'Synthetic', 'source.wav', 'source.wav', ?2, ?2)", params![project_id, timestamp]).unwrap();
    connection.execute("INSERT INTO analysis_results (project_id, analysis_version, estimated_key, created_at, updated_at) VALUES (?1, 'synthetic', 'C', ?2, ?2)", params![project_id, timestamp]).unwrap();
    // Resetting only the marker makes repeated initialization observable without weakening the schema.
    connection.pragma_update(None, "user_version", 0).unwrap();
    drop(connection);
    let reopened = db_at_root(&root).unwrap();
    assert_eq!(reopened.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0)).unwrap(), 0);
    assert_eq!(reopened.query_row("SELECT COUNT(*) FROM sync_entity_revisions WHERE project_id = ?1 AND entity_type = 'analysis'", params![project_id], |row| row.get::<_, i64>(0)).unwrap(), 1);
    drop(reopened); let again = db_at_root(&root).unwrap();
    assert_eq!(again.total_changes(), 0);
    drop(again); fs::remove_dir_all(root).unwrap();
}

#[cfg(test)]
#[test]
fn stage_updates_suppress_duplicates_throttle_progress_and_publish_stage_changes() {
    let root = std::env::temp_dir().join(new_id("processing-progress")); let connection = db_at_root(&root).unwrap();
    let job = create_running_job(&connection, "synthetic-project", "analyze", None).unwrap();
    update_job_stage(&connection, &job.id, 10, "decoding", "Preparing audio").unwrap();
    let changes = connection.total_changes();
    for progress in [10, 10, 11, 12, 13] { update_job_stage(&connection, &job.id, progress, "decoding", "Preparing audio").unwrap(); }
    assert_eq!(connection.total_changes(), changes);
    update_job_stage(&connection, &job.id, 30, "inference", "Analyzing").unwrap();
    assert_eq!(connection.total_changes(), changes + 1);
    std::thread::sleep(std::time::Duration::from_millis(260));
    update_job_stage(&connection, &job.id, 31, "inference", "Analyzing").unwrap();
    assert_eq!(connection.total_changes(), changes + 2);
    drop(connection); fs::remove_dir_all(root).unwrap();
}

#[cfg(test)]
#[test]
fn queued_result_snapshot_preserves_newer_chord_edits_at_same_timestamp() {
    let root = std::env::temp_dir().join(new_id("processing-revision")); let connection = db_at_root(&root).unwrap();
    let project = "synthetic-project"; let timestamp = now_iso();
    connection.execute("INSERT INTO chord_timelines (project_id, source_segments_json, segments_json, timeline_json, backend, has_user_edits, source_kind, metadata_json, created_at, updated_at) VALUES (?1, '[]', '[]', '[]', 'tuneforge-fast', 0, 'generated', '{}', ?2, ?2)", params![project, timestamp]).unwrap();
    let job = create_pending_processing_job(&connection, project, "chords", None).unwrap();
    let revision = processing_result_revision(&connection, project, "chords").unwrap();
    connection.execute("UPDATE jobs SET payload_json = ?1 WHERE id = ?2", params![json!({"result_revision": revision}).to_string(), job.id]).unwrap();
    validate_processing_revision(&connection, project, "chords", &job.id).unwrap();
    connection.execute("UPDATE chord_timelines SET segments_json = '[{\"label\":\"G\"}]', has_user_edits = 1 WHERE project_id = ?1", params![project]).unwrap();
    assert!(validate_processing_revision(&connection, project, "chords", &job.id).unwrap_err().contains("preserved"));
    drop(connection); fs::remove_dir_all(root).unwrap();
}
