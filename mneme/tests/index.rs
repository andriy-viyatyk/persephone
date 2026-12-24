//! US-653 integration tests — markdown layer (frontmatter + chunker) and the per-root SQLite
//! index (schema, sqlite-vec load, upsert→FTS, delete, reconcile read helpers).
//!
//! Hermetic: every fixture is built under `CARGO_TARGET_TMPDIR` (nothing committed), mirroring
//! US-652's `document_store.rs`.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use persephone_mneme::config::ModelConfig;
use persephone_mneme::index::schema::{register_sqlite_vec, SCHEMA_SQL, SCHEMA_VERSION};
use persephone_mneme::index::{content_hash, IndexDb, SearchFilter};
use persephone_mneme::markdown::{chunker, parse_document};

fn tmp_root(name: &str) -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

// 1970-01-01 / a later date, for deterministic created-fallback assertions.
fn epoch() -> SystemTime {
    UNIX_EPOCH
}
fn day(secs: u64) -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(secs)
}

// ---------------------------------------------------------------------------------------------
// Frontmatter + fallbacks
// ---------------------------------------------------------------------------------------------

#[test]
fn frontmatter_full_block_parses() {
    let content = "---\ntitle: My Doc\ntags: [work, postgres]\ncreated: 2026-01-15\nverified: 2026-06-13\n---\n# Heading\nBody.";
    let d = parse_document("file", content, Some(epoch()), epoch());
    assert_eq!(d.meta.title, "My Doc");
    assert_eq!(d.meta.tags, vec!["work", "postgres"]);
    assert_eq!(d.meta.created.as_deref(), Some("2026-01-15"));
    assert_eq!(d.meta.verified.as_deref(), Some("2026-06-13"));
}

#[test]
fn title_falls_back_to_h1_then_filename() {
    let from_h1 = parse_document("the-file", "# Real Title\n\ntext", None, epoch());
    assert_eq!(from_h1.meta.title, "Real Title");

    let from_name = parse_document("the-file", "no heading here", None, epoch());
    assert_eq!(from_name.meta.title, "the-file");
}

#[test]
fn created_falls_back_birthtime_then_mtime() {
    // birthtime present → use it (UTC). 1970-01-01.
    let with_birth = parse_document("f", "x", Some(epoch()), day(1_000_000_000));
    assert_eq!(with_birth.meta.created.as_deref(), Some("1970-01-01"));

    // no birthtime → mtime. 1_700_000_000s = 2023-11-14 UTC.
    let with_mtime = parse_document("f", "x", None, day(1_700_000_000));
    assert_eq!(with_mtime.meta.created.as_deref(), Some("2023-11-14"));
}

#[test]
fn tags_default_empty_and_verified_optional() {
    let d = parse_document("f", "# T\nbody", None, epoch());
    assert!(d.meta.tags.is_empty());
    assert_eq!(d.meta.verified, None);
}

#[test]
fn malformed_frontmatter_degrades_to_none() {
    // Invalid YAML inside the block → treated as no frontmatter, fallbacks apply.
    let content = "---\ntitle: [unterminated\n  : : :\n---\n# Fallback Title\nbody";
    let d = parse_document("fname", content, None, epoch());
    assert_eq!(d.meta.title, "Fallback Title"); // from H1, not the broken block
    assert!(d.meta.tags.is_empty());
}

#[test]
fn invalid_date_string_falls_back() {
    let content = "---\ncreated: not-a-date\n---\nbody";
    let d = parse_document("f", content, Some(epoch()), epoch());
    assert_eq!(d.meta.created.as_deref(), Some("1970-01-01")); // birthtime fallback
}

// ---------------------------------------------------------------------------------------------
// Chunker
// ---------------------------------------------------------------------------------------------

#[test]
fn chunks_split_by_heading_with_preamble() {
    let body = "intro paragraph\n\n# First\nalpha text\n\n## Second\nbeta text";
    let chunks = chunker::chunk_markdown(body);
    assert_eq!(chunks.len(), 3);
    assert_eq!(chunks[0].heading, None); // preamble
    assert!(chunks[0].text.contains("intro"));
    assert_eq!(chunks[1].heading.as_deref(), Some("First"));
    assert!(chunks[1].text.contains("alpha"));
    assert_eq!(chunks[2].heading.as_deref(), Some("Second"));
    // Ordinals are contiguous + document-ordered.
    assert_eq!(chunks.iter().map(|c| c.ordinal).collect::<Vec<_>>(), vec![0, 1, 2]);
}

#[test]
fn hash_inside_code_fence_is_not_a_heading() {
    let body = "# Real\ntext\n\n```\n# not a heading\nmore code\n```\nafter";
    let chunks = chunker::chunk_markdown(body);
    let headings: Vec<_> = chunks.iter().filter_map(|c| c.heading.as_deref()).collect();
    assert!(headings.contains(&"Real"));
    assert!(!headings.contains(&"not a heading"));
    // The code-fence content stays within the "Real" section — a single chunk, not split.
    assert_eq!(chunks.len(), 1);
}

#[test]
fn oversized_section_is_split_keeping_heading() {
    let big = "x".repeat(chunker::MAX_CHUNK_CHARS * 2 + 100);
    let body = format!("# Big\n{big}");
    let chunks = chunker::chunk_markdown(&body);
    assert!(chunks.len() >= 2, "expected the section to be split");
    assert!(chunks.iter().all(|c| c.heading.as_deref() == Some("Big")));
    assert!(chunks.iter().all(|c| c.text.chars().count() <= chunker::MAX_CHUNK_CHARS));
}

// ---------------------------------------------------------------------------------------------
// Index — schema, meta, sqlite-vec
// ---------------------------------------------------------------------------------------------

fn open(root: &std::path::Path) -> IndexDb {
    IndexDb::open_or_create("personal", root, &ModelConfig::default()).unwrap()
}

#[test]
fn open_creates_versioned_db_and_gitignore() {
    let root = tmp_root("idx_create");
    let _db = open(&root);

    let db_path = root
        .join(".mneme")
        .join("gte-multilingual-base-int8")
        .join(format!("index-v{}.db", persephone_mneme::index::schema::SCHEMA_VERSION));
    assert!(db_path.exists(), "versioned DB not created at {db_path:?}");

    let gi = root.join(".mneme").join(".gitignore");
    assert_eq!(std::fs::read_to_string(gi).unwrap(), "*\n");
}

#[test]
fn meta_reports_model_and_schema() {
    let root = tmp_root("idx_meta");
    let m = open(&root).meta().unwrap();
    assert_eq!(m.model, "gte-multilingual-base");
    assert_eq!(m.precision, "int8");
    assert_eq!(m.dims, 768);
    assert_eq!(m.schema_version, persephone_mneme::index::schema::SCHEMA_VERSION);
}

#[test]
fn reopen_reuses_existing_db() {
    let root = tmp_root("idx_reopen");
    {
        let db = open(&root);
        let parsed = parse_document("a", "# A\nhello world", None, epoch());
        db.upsert_document("a.md", &parsed, &content_hash(b"x"), 1, 1).unwrap();
    }
    // Second open must not wipe the data.
    let db = open(&root);
    assert_eq!(db.all_doc_paths().unwrap(), vec!["a.md"]);
}

#[test]
fn sqlite_vec_extension_loads() {
    // open_or_create creates `chunks_vec USING vec0(...)` — succeeding proves the auto-extension
    // is registered and sqlite-vec links into the binary. Also check vec_version() directly.
    let root = tmp_root("idx_vec");
    persephone_mneme::index::schema::register_sqlite_vec();
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    let v: String = conn.query_row("SELECT vec_version()", [], |r| r.get(0)).unwrap();
    assert!(v.starts_with('v'), "unexpected vec_version: {v}");
    let _db = open(&root); // creates the vec0 table without error
}

// ---------------------------------------------------------------------------------------------
// Opening — damaged, new and intact databases
// ---------------------------------------------------------------------------------------------

fn db_dir(root: &Path) -> PathBuf {
    root.join(".mneme").join("gte-multilingual-base-int8")
}

fn db_path(root: &Path) -> PathBuf {
    db_dir(root).join(format!("index-v{SCHEMA_VERSION}.db"))
}

/// Names of the `.bad` files beside the database, sorted.
fn bad_files(root: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(db_dir(root))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".bad"))
        .collect();
    names.sort();
    names
}

/// A new index was built, and the damaged file was kept as one `.bad` database.
fn assert_rebuilt(root: &Path) {
    let db = open(root);
    assert_eq!(db.meta().unwrap().schema_version, SCHEMA_VERSION);
    assert!(db.all_doc_paths().unwrap().is_empty());
    let prefix = format!("index-v{SCHEMA_VERSION}.db.");
    let kept = bad_files(root).iter().filter(|n| n.starts_with(&prefix)).count();
    assert_eq!(kept, 1, "{:?}", bad_files(root));
}

fn plant(root: &Path, bytes: &[u8]) {
    std::fs::create_dir_all(db_dir(root)).unwrap();
    std::fs::write(db_path(root), bytes).unwrap();
}

#[test]
fn intact_database_of_today_keeps_its_rows() {
    let root = tmp_root("idx_today");
    std::fs::create_dir_all(db_dir(&root)).unwrap();
    {
        register_sqlite_vec();
        let conn = rusqlite::Connection::open(db_path(&root)).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL;").unwrap();
        conn.execute_batch(SCHEMA_SQL).unwrap();
        conn.execute_batch("CREATE VIRTUAL TABLE chunks_vec USING vec0(embedding float[768]);")
            .unwrap();
        conn.execute_batch(
            "INSERT INTO meta VALUES ('schema_version','2'), ('model','gte-multilingual-base'),
                                     ('precision','int8'), ('dims','768');
             INSERT INTO documents (path, title, content_hash, mtime, size)
                                     VALUES ('kept.md', 'Kept', 'h', 1, 1);",
        )
        .unwrap();
    }
    let before = std::fs::read(db_path(&root)).unwrap();
    {
        let db = open(&root);
        assert_eq!(db.all_doc_paths().unwrap(), vec!["kept.md"]);
    }
    assert!(bad_files(&root).is_empty());
    assert_eq!(std::fs::read(db_path(&root)).unwrap(), before, "opening must not write");
}

#[test]
fn garbage_database_is_moved_aside_and_rebuilt() {
    let root = tmp_root("idx_garbage");
    plant(&root, &[b'x'; 4096]);
    assert_rebuilt(&root);
    assert_eq!(bad_files(&root).len(), 1);
}

#[test]
fn cut_creation_is_moved_aside_and_rebuilt() {
    let root = tmp_root("idx_cut");
    std::fs::create_dir_all(db_dir(&root)).unwrap();
    {
        let conn = rusqlite::Connection::open(db_path(&root)).unwrap();
        conn.execute_batch(SCHEMA_SQL).unwrap();
    }
    assert_rebuilt(&root);
}

#[test]
fn wrong_schema_version_is_moved_aside_and_rebuilt() {
    let root = tmp_root("idx_mismatch");
    open(&root); // create the current-version DB
    {
        let conn = rusqlite::Connection::open(db_path(&root)).unwrap();
        conn.execute("UPDATE meta SET value='999' WHERE key='schema_version'", [])
            .unwrap();
    }
    assert_rebuilt(&root);
}

#[test]
fn zero_byte_database_is_new() {
    let root = tmp_root("idx_zero");
    plant(&root, b"");
    assert_eq!(open(&root).meta().unwrap().schema_version, SCHEMA_VERSION);
    assert!(bad_files(&root).is_empty());
}

#[test]
fn only_one_older_bad_set_is_kept() {
    let root = tmp_root("idx_badlimit");
    plant(&root, &[b'x'; 4096]);
    let name = format!("index-v{SCHEMA_VERSION}.db");
    for stamp in ["20200101T000000Z", "20210101T000000Z"] {
        for file in ["", "-wal"] {
            std::fs::write(db_dir(&root).join(format!("{name}{file}.{stamp}.bad")), stamp).unwrap();
        }
    }
    drop(open(&root));
    let left = bad_files(&root);
    assert!(!left.iter().any(|n| n.contains("2020")), "{left:?}");
    assert_eq!(left.iter().filter(|n| n.contains("2021")).count(), 2, "{left:?}");
    assert_eq!(left.len(), 3, "the new set and one older: {left:?}");
}

// ---------------------------------------------------------------------------------------------
// Index — upsert, FTS, tags, delete, reconcile helpers
// ---------------------------------------------------------------------------------------------

#[test]
fn upsert_then_fts_finds_document() {
    let root = tmp_root("idx_fts");
    let db = open(&root);
    let parsed = parse_document(
        "notes",
        "---\ntags: [postgres]\n---\n# Notes\nThe quick brown fox jumps.",
        None,
        epoch(),
    );
    db.upsert_document("notes.md", &parsed, &content_hash(b"v1"), 10, 20).unwrap();

    let hits = db.search_fts("brown", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].address, "personal/notes.md");
    assert!(hits[0].snippet.contains("brown"));
}

#[test]
fn fts_query_with_special_chars_is_sanitized_not_errored() {
    // Regression (US-679): a free-form query containing FTS5 metacharacters used to be
    // injected raw into MATCH, so `My-App EDW` failed with `no such column: App`.
    let root = tmp_root("idx_fts_special");
    let db = open(&root);
    let parsed = parse_document(
        "edw",
        "# EDW\nMy-App syncs with the EDW warehouse nightly.",
        None,
        epoch(),
    );
    db.upsert_document("edw.md", &parsed, &content_hash(b"v1"), 10, 20).unwrap();

    // The hyphenated query now matches instead of erroring — via both the raw FTS helper
    // and the ranked `wiki_search` text path (text_lane).
    let hits = db.search_fts("My-App EDW", 10).unwrap();
    assert_eq!(hits.len(), 1, "hyphenated query should match, not error");
    assert_eq!(hits[0].address, "personal/edw.md");

    let filter = SearchFilter::default();
    let text_hits = db.search_text("My-App EDW", &filter, 10).unwrap();
    assert_eq!(text_hits.len(), 1, "wiki_search text mode should match the hyphenated query");
    assert_eq!(text_hits[0].address, "personal/edw.md");

    // Every other FTS5 operator must be neutralized rather than raising a SQLite error.
    for q in ["AND", "foo:bar", "wild*", "(paren)", "a OR b", "NEAR/2", "\"unbalanced"] {
        assert!(db.search_fts(q, 10).is_ok(), "query {q:?} should not error");
        assert!(db.search_text(q, &filter, 10).is_ok(), "text mode {q:?} should not error");
    }

    // Operator-only / blank queries produce no hits and no error.
    assert!(db.search_fts("   ", 10).unwrap().is_empty());
    assert!(db.search_fts("-", 10).unwrap().is_empty());
    assert!(db.search_text("", &filter, 10).unwrap().is_empty());
}

#[test]
fn reupsert_replaces_chunks_without_duplication() {
    let root = tmp_root("idx_reupsert");
    let db = open(&root);

    let v1 = parse_document("d", "# D\napple banana", None, epoch());
    db.upsert_document("d.md", &v1, &content_hash(b"v1"), 1, 1).unwrap();

    let v2 = parse_document("d", "# D\ncherry date", None, epoch());
    db.upsert_document("d.md", &v2, &content_hash(b"v2"), 2, 2).unwrap();

    // Old terms gone, new terms present, exactly one document.
    assert!(db.search_fts("apple", 10).unwrap().is_empty());
    assert_eq!(db.search_fts("cherry", 10).unwrap().len(), 1);
    assert_eq!(db.all_doc_paths().unwrap(), vec!["d.md"]);
    assert_eq!(db.doc_state("d.md").unwrap().unwrap().content_hash, content_hash(b"v2"));
}

#[test]
fn tags_are_stored() {
    let root = tmp_root("idx_tags");
    let db = open(&root);
    let parsed = parse_document("t", "---\ntags: [alpha, beta]\n---\n# T\nbody", None, epoch());
    db.upsert_document("t.md", &parsed, &content_hash(b"x"), 1, 1).unwrap();

    // doc_tags is internal; assert via a fresh sqlite read (dev-dep rusqlite).
    let db_path = root
        .join(".mneme")
        .join("gte-multilingual-base-int8")
        .join(format!("index-v{}.db", persephone_mneme::index::schema::SCHEMA_VERSION));
    let conn = rusqlite::Connection::open(&db_path).unwrap();
    let mut stmt = conn.prepare("SELECT tag FROM doc_tags ORDER BY tag").unwrap();
    let tags: Vec<String> = stmt
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(tags, vec!["alpha", "beta"]);
}

#[test]
fn delete_removes_document_and_fts() {
    let root = tmp_root("idx_delete");
    let db = open(&root);
    let parsed = parse_document("g", "# G\nuniquetoken here", None, epoch());
    db.upsert_document("g.md", &parsed, &content_hash(b"x"), 1, 1).unwrap();
    assert_eq!(db.search_fts("uniquetoken", 10).unwrap().len(), 1);

    db.delete_document("g.md").unwrap();
    assert!(db.search_fts("uniquetoken", 10).unwrap().is_empty());
    assert!(db.all_doc_paths().unwrap().is_empty());
    assert!(db.doc_state("g.md").unwrap().is_none());
}

#[test]
fn doc_state_and_all_paths_round_trip() {
    let root = tmp_root("idx_state");
    let db = open(&root);
    for (p, body) in [("a.md", "# A\na"), ("b.md", "# B\nb")] {
        let parsed = parse_document(p, body, None, epoch());
        db.upsert_document(p, &parsed, &content_hash(body.as_bytes()), 42, 99).unwrap();
    }
    assert_eq!(db.all_doc_paths().unwrap(), vec!["a.md", "b.md"]);
    let st = db.doc_state("a.md").unwrap().unwrap();
    assert_eq!(st.mtime, 42);
    assert_eq!(st.size, 99);
    assert_eq!(st.content_hash, content_hash(b"# A\na"));
}

// ---------------------------------------------------------------------------------------------
// Writes: vectors and a locked database
// ---------------------------------------------------------------------------------------------

fn database(root: &Path) -> PathBuf {
    root.join(".mneme")
        .join("gte-multilingual-base-int8")
        .join(format!("index-v{SCHEMA_VERSION}.db"))
}

fn put(db: &IndexDb, path: &str, body: &str) {
    let parsed = parse_document(path, body, None, epoch());
    db.upsert_document(path, &parsed, &content_hash(body.as_bytes()), 1, 1).unwrap();
}

#[test]
fn upsert_removes_a_vector_left_under_a_reused_id() {
    let root = tmp_root("idx_reused_id");
    let db = open(&root);
    // The chunk of the first document gets id 1: leave a vector there before it exists.
    register_sqlite_vec();
    let other = rusqlite::Connection::open(database(&root)).unwrap();
    other
        .execute(
            "INSERT INTO chunks_vec (rowid, embedding) VALUES (1, ?1)",
            [vec![0u8; 768 * 4]],
        )
        .unwrap();

    put(&db, "a.md", "# A\nbody");
    assert!(!db.doc_has_vectors("a.md").unwrap());
}

#[test]
fn vector_is_written_only_for_the_embedded_text() {
    let root = tmp_root("idx_old_vector");
    let db = open(&root);
    put(&db, "a.md", "# A\nold text");
    let (id, old) = db.chunks_without_vectors("a.md", 8).unwrap().remove(0);
    put(&db, "a.md", "# A\nnew text");

    db.write_chunk_vectors(&[(id, old, vec![0.0; 768])]).unwrap();
    assert!(!db.doc_has_vectors("a.md").unwrap(), "the vector of an old text");

    let (id, new) = db.chunks_without_vectors("a.md", 8).unwrap().remove(0);
    db.write_chunk_vectors(&[(id, new, vec![0.0; 768])]).unwrap();
    assert!(db.doc_has_vectors("a.md").unwrap());
    assert!(db.docs_without_vectors().unwrap().is_empty());
}

#[test]
fn write_waits_for_a_locked_index() {
    let root = tmp_root("idx_locked");
    let db = open(&root);
    let other = rusqlite::Connection::open(database(&root)).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();
    let release = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        other.execute_batch("COMMIT").unwrap();
    });

    put(&db, "a.md", "# A\nbody");
    release.join().unwrap();
    assert_eq!(db.all_doc_paths().unwrap(), vec!["a.md"]);
}
