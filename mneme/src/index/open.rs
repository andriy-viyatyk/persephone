//! Opening the index database: create it, verify it, or move a damaged one aside.
//!
//! The index is derived from the files, so a damaged database is renamed to `*.bad` and built
//! again. Only damage does that: a database that is busy, locked or unreadable is left alone and
//! the error is returned. An intact database is not written to.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{params, Connection, ErrorCode};

use crate::config::ModelConfig;
use crate::error::{MnemeError, Result};

use super::path;
use super::schema::{self, EMBED_DIM, SCHEMA_VERSION};

const REQUIRED_TABLES: [&str; 6] =
    ["documents", "doc_tags", "chunks", "chunks_fts", "chunks_vec", "meta"];

/// Databases this process has moved aside. One that is damaged again is not moved a second time,
/// so a disk that corrupts every new file cannot produce a loop of rebuilds.
static MOVED: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

enum OpenFailure {
    Damaged(String),
    Other(MnemeError),
}

impl From<rusqlite::Error> for OpenFailure {
    fn from(e: rusqlite::Error) -> Self {
        match e.sqlite_error_code() {
            Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) => Self::Damaged(e.to_string()),
            _ => Self::Other(MnemeError::Sqlite(e)),
        }
    }
}

/// Open the writer connection of a root's index, creating the database when there is none.
pub(super) fn open_database(root_folder: &Path, model: &ModelConfig) -> Result<(Connection, PathBuf)> {
    schema::register_sqlite_vec();
    let db_path = path::index_db_path(root_folder, &path::model_id(model));
    path::ensure_mneme_dir(root_folder)?;
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let reason = match try_open(&db_path, model) {
        Ok(conn) => return Ok((conn, db_path)),
        Err(OpenFailure::Other(e)) => return Err(e),
        Err(OpenFailure::Damaged(reason)) => reason,
    };
    let first_time = MOVED
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .get_or_insert_with(HashSet::new)
        .insert(db_path.clone());
    if !first_time {
        return Err(still_damaged(&db_path, &reason));
    }
    tracing::warn!(db = %db_path.display(), "damaged index ({reason}); moving it aside and building a new one");
    if let Err(e) = move_aside(&db_path) {
        // Nothing was moved, so a later attempt may try again.
        if let Some(moved) = MOVED.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
            moved.remove(&db_path);
        }
        return Err(e);
    }
    match try_open(&db_path, model) {
        Ok(conn) => Ok((conn, db_path)),
        Err(OpenFailure::Other(e)) => Err(e),
        Err(OpenFailure::Damaged(reason)) => Err(still_damaged(&db_path, &reason)),
    }
}

fn still_damaged(db_path: &Path, reason: &str) -> MnemeError {
    MnemeError::Schema(format!("damaged index at {}: {reason}", db_path.display()))
}

fn try_open(path: &Path, model: &ModelConfig) -> std::result::Result<Connection, OpenFailure> {
    let conn = Connection::open(path)?;
    // WAL lets the read-only pool read while this connection writes; NORMAL is the WAL
    // durability point; busy_timeout absorbs checkpoint contention.
    conn.execute_batch(
        "PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; \
         PRAGMA synchronous=NORMAL;",
    )?;
    if table_count(&conn)? == 0 {
        create(&conn, model)?;
    } else {
        verify(&conn)?;
    }
    Ok(conn)
}

fn table_count(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("SELECT count(*) FROM sqlite_master WHERE type='table'", [], |r| r.get(0))
}

/// Schema, vector table and `meta` in one transaction: a stop at any point leaves a file
/// without tables, which counts as new.
fn create(conn: &Connection, model: &ModelConfig) -> rusqlite::Result<()> {
    conn.execute_batch("BEGIN IMMEDIATE")?;
    let result = (|| {
        // Another process may have created it while this one waited for the write lock.
        if table_count(conn)? != 0 {
            return Ok(());
        }
        conn.execute_batch(schema::SCHEMA_SQL)?;
        conn.execute_batch(&format!(
            "CREATE VIRTUAL TABLE chunks_vec USING vec0(embedding float[{EMBED_DIM}]);"
        ))?;
        for (k, v) in [
            ("schema_version", SCHEMA_VERSION.to_string()),
            ("model", model.name.as_deref().unwrap_or("gte-multilingual-base").to_string()),
            ("precision", model.precision.as_deref().unwrap_or("int8").to_string()),
            ("dims", EMBED_DIM.to_string()),
        ] {
            conn.execute("INSERT INTO meta (key, value) VALUES (?1, ?2)", params![k, v])?;
        }
        Ok(())
    })();
    match result.and_then(|()| conn.execute_batch("COMMIT")) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

fn verify(conn: &Connection) -> std::result::Result<(), OpenFailure> {
    for table in REQUIRED_TABLES {
        let found: i64 = conn.query_row(
            "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?1",
            [table],
            |r| r.get(0),
        )?;
        if found == 0 {
            return Err(OpenFailure::Damaged(format!("missing table '{table}'")));
        }
    }
    for key in ["model", "precision", "dims", "schema_version"] {
        let value: String = conn
            .query_row("SELECT value FROM meta WHERE key=?1", [key], |r| r.get(0))
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows | rusqlite::Error::InvalidColumnType(..) => {
                    OpenFailure::Damaged(format!("missing meta key '{key}'"))
                }
                other => other.into(),
            })?;
        if key == "schema_version" && value.parse() != Ok(SCHEMA_VERSION) {
            return Err(OpenFailure::Damaged(format!(
                "schema version {value}, expected {SCHEMA_VERSION}"
            )));
        }
    }
    Ok(())
}

/// Rename the database and its `-wal` / `-shm` files to `<name>.<UTC time>.bad`, keeping the new
/// set and one older one. The database goes first: when another process holds it the rename
/// fails and nothing has changed.
fn move_aside(db: &Path) -> Result<()> {
    let name = db.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let names = ["", "-wal", "-shm"].map(|ext| format!("{name}{ext}"));
    let bad = |file: &str, stamp: &str| db.with_file_name(format!("{file}.{stamp}.bad"));

    let base = chrono::Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let mut stamp = base.clone();
    let mut n = 1;
    while names.iter().any(|f| bad(f, &stamp).exists()) {
        n += 1;
        stamp = format!("{base}-{n}");
    }

    std::fs::rename(db, bad(&names[0], &stamp))?;
    for file in &names[1..] {
        let from = db.with_file_name(file);
        if from.exists() {
            std::fs::rename(&from, bad(file, &stamp))?;
        }
    }
    remove_old_sets(db, &names, &stamp);
    Ok(())
}

fn remove_old_sets(db: &Path, names: &[String; 3], newest: &str) {
    let Some(Ok(entries)) = db.parent().map(std::fs::read_dir) else {
        return;
    };
    // (time, number within that second) orders the sets.
    let order = |stamp: &str| -> (String, u32) {
        match stamp.split_once('-') {
            Some((time, n)) => (time.to_string(), n.parse().unwrap_or(0)),
            None => (stamp.to_string(), 1),
        }
    };
    let older: Vec<(PathBuf, (String, u32))> = entries
        .flatten()
        .filter_map(|entry| {
            let file = entry.file_name().to_string_lossy().into_owned();
            let stem = file.strip_suffix(".bad")?;
            let (of, stamp) = stem.rsplit_once('.')?;
            (names.iter().any(|n| n == of) && stamp != newest)
                .then(|| (entry.path(), order(stamp)))
        })
        .collect();
    let Some(keep) = older.iter().map(|(_, o)| o.clone()).max() else {
        return;
    };
    for (file, o) in older {
        if o != keep {
            match std::fs::remove_file(&file) {
                Ok(()) => tracing::info!(file = %file.display(), "removed an older damaged index file"),
                Err(e) => tracing::warn!(file = %file.display(), "cannot remove old index file: {e}"),
            }
        }
    }
}
