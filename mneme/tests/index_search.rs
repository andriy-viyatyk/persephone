//! US-655 index-layer tests — `search_text` metadata filters + `tag_counts` / `docs_with_tag`.
//! Synchronous (no MCP transport, no runtime); hermetic under `CARGO_TARGET_TMPDIR`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use persephone_mneme::config::{ModelConfig, RootConfig};
use persephone_mneme::embed::{EmbedWorker, Embedder};
use persephone_mneme::index::schema::EMBED_DIM;
use persephone_mneme::index::{content_hash, IndexDb, SearchFilter};
use persephone_mneme::indexer::ReconcileStats;
use persephone_mneme::markdown::parse_document;
use persephone_mneme::roots::{Roots, RootsMode, RootsOptions, Timing};

fn tmp_root(name: &str) -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_file(root: &Path, rel: &str, content: &str) {
    let p = root.join(rel);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(p, content).unwrap();
}

fn cfg(name: &str, folder: &Path) -> RootConfig {
    RootConfig {
        name: name.to_string(),
        folder: folder.to_path_buf(),
        include: vec!["*.md".to_string()],
        ignore: Vec::new(),
    }
}

/// One pass over the folder through the service's registry (no watcher, no startup pass).
fn reconcile(cfg: &RootConfig, embedder: Option<Arc<dyn Embedder>>) -> ReconcileStats {
    let roots = Roots::open(RootsOptions {
        config_path: None,
        roots: vec![cfg.clone()],
        model: ModelConfig::default(),
        mode: RootsMode::Index,
        timing: Timing::default(),
        embed: EmbedWorker::start_with(embedder),
        notifier: None,
    });
    roots.reindex(&cfg.name, Default::default(), |_| {}).unwrap()
}

fn populated(name: &str) -> (PathBuf, IndexDb, RootConfig) {
    // Unique dir per test — tests run in parallel and each per-root DB is single-writer.
    let root = tmp_root(name);
    write_file(&root, "a.md", "---\ntags: [x, work]\ncreated: 2026-01-01\n---\n# Alpha\nfooterm here");
    write_file(&root, "b.md", "---\ntags: [y]\ncreated: 2026-05-01\n---\n# Beta\nfooterm there");
    write_file(&root, "log/2026/2026-06-13.md", "---\ntags: [log, work]\n---\n# Day\nfooterm logged");
    let c = cfg("wiki", &root);
    reconcile(&c, None);
    let db = IndexDb::open_or_create("wiki", &root, &ModelConfig::default()).unwrap();
    (root, db, c)
}

#[test]
fn search_text_returns_title_tags_and_one_row_per_doc() {
    let (_root, db, _c) = populated("idxsearch_rows");
    let hits = db.search_text("footerm", &SearchFilter::default(), 10).unwrap();
    assert_eq!(hits.len(), 3, "all three docs match");
    let a = hits.iter().find(|h| h.address == "wiki/a.md").expect("a.md present");
    assert_eq!(a.title, "Alpha");
    assert!(a.tags.contains(&"work".to_string()));
    assert!(!a.snippet.is_empty());
}

#[test]
fn search_text_tag_include_and_exclude() {
    let (_root, db, _c) = populated("idxsearch_tags");
    let only_x = db
        .search_text(
            "footerm",
            &SearchFilter {
                tags: vec!["x".to_string()],
                ..Default::default()
            },
            10,
        )
        .unwrap();
    assert_eq!(only_x.len(), 1);
    assert_eq!(only_x[0].address, "wiki/a.md");

    let not_work = db
        .search_text(
            "footerm",
            &SearchFilter {
                exclude_tags: vec!["work".to_string()],
                ..Default::default()
            },
            10,
        )
        .unwrap();
    let addrs: Vec<&str> = not_work.iter().map(|h| h.address.as_str()).collect();
    assert_eq!(addrs, vec!["wiki/b.md"], "a.md and the log doc carry 'work'");
}

#[test]
fn search_text_date_range_and_subtree() {
    let (_root, db, _c) = populated("idxsearch_dates");
    let recent = db
        .search_text(
            "footerm",
            &SearchFilter {
                created_from: Some("2026-04-01".to_string()),
                ..Default::default()
            },
            10,
        )
        .unwrap();
    let addrs: Vec<String> = recent.iter().map(|h| h.address.clone()).collect();
    // a.md (created 2026-01-01) is excluded; b.md (2026-05-01) is kept. (The log doc has no
    // frontmatter `created`, so it falls back to file birthtime ≈ today and also passes — that's
    // correct fallback behavior, so we only assert the explicit-date boundary here.)
    assert!(!addrs.contains(&"wiki/a.md".to_string()), "a.md is before the lower bound");
    assert!(addrs.contains(&"wiki/b.md".to_string()), "b.md is within range");

    let in_log = db
        .search_text(
            "footerm",
            &SearchFilter {
                subtree: Some("log".to_string()),
                ..Default::default()
            },
            10,
        )
        .unwrap();
    assert_eq!(in_log.len(), 1);
    assert!(in_log[0].address.starts_with("wiki/log/"));
}

#[test]
fn tag_counts_and_docs_with_tag() {
    let (_root, db, _c) = populated("idxsearch_tagcounts");
    let counts = db.tag_counts(None).unwrap();
    let get = |t: &str| counts.iter().find(|(tag, _)| tag == t).map(|(_, c)| *c);
    assert_eq!(get("work"), Some(2)); // a.md + log doc
    assert_eq!(get("x"), Some(1));
    assert_eq!(get("log"), Some(1));

    let logs = db.docs_with_tag("log", None).unwrap();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].path, "log/2026/2026-06-13.md");
    assert!(logs[0].tags.contains(&"work".to_string()));
}

#[test]
fn docs_matching_filters_by_tag_date_and_subtree() {
    // `docs_matching` powers wiki_grep's tags/dateRange pre-filter — returns rel-paths.
    let (_root, db, _c) = populated("idxsearch_docsmatching");

    // No filter → every indexed document.
    let all = db.docs_matching(&SearchFilter::default()).unwrap();
    assert_eq!(all.len(), 3);

    // Tag include (AND).
    let work = db
        .docs_matching(&SearchFilter { tags: vec!["work".to_string()], ..Default::default() })
        .unwrap();
    let mut work = work;
    work.sort();
    assert_eq!(work, vec!["a.md".to_string(), "log/2026/2026-06-13.md".to_string()]);

    // Date lower bound excludes a.md (created 2026-01-01); b.md (2026-05-01) stays.
    let recent = db
        .docs_matching(&SearchFilter {
            created_from: Some("2026-04-01".to_string()),
            ..Default::default()
        })
        .unwrap();
    assert!(!recent.contains(&"a.md".to_string()));
    assert!(recent.contains(&"b.md".to_string()));

    // Subtree prefix scopes to the daily log.
    let in_log = db
        .docs_matching(&SearchFilter { subtree: Some("log".to_string()), ..Default::default() })
        .unwrap();
    assert_eq!(in_log, vec!["log/2026/2026-06-13.md".to_string()]);
}

/// A unit vector along one axis; two axes are orthogonal.
fn axis(i: usize) -> Vec<f32> {
    let mut v = vec![0.0; EMBED_DIM as usize];
    v[i] = 1.0;
    v
}

/// A row without a file: the path, one optional tag, one chunk.
fn put(db: &IndexDb, rel: &str, tag: Option<&str>) {
    let tags = tag
        .map(|t| format!("---\ntags: [{t}]\n---\n"))
        .unwrap_or_default();
    let text = format!("{tags}# Doc\nfooterm");
    let now = std::time::SystemTime::now();
    let doc = parse_document("doc", &text, None, now);
    db.upsert_document(rel, &doc, &content_hash(text.as_bytes()), 0, 0)
        .unwrap();
}

fn vector_all(db: &IndexDb, rel: &str, v: &[f32]) {
    let items: Vec<(i64, String, Vec<f32>)> = db
        .chunks_without_vectors(rel, 100)
        .unwrap()
        .into_iter()
        .map(|(id, text)| (id, text, v.to_vec()))
        .collect();
    assert!(!items.is_empty(), "{rel} has no chunk to vector");
    db.write_chunk_vectors(&items).unwrap();
}

fn tagged(tag: &str) -> SearchFilter {
    SearchFilter {
        tags: vec![tag.to_string()],
        ..Default::default()
    }
}

#[test]
fn search_takes_a_limit_above_the_vector_cap() {
    let (_root, db, _c) = populated("idxsearch_limit");
    for rel in db.all_doc_paths().unwrap() {
        vector_all(&db, &rel, &axis(0));
    }
    let all = SearchFilter::default();
    assert_eq!(db.search_vector(&axis(0), &all, 600).unwrap().len(), 3);
    assert_eq!(
        db.search_hybrid("footerm", &axis(0), &all, usize::MAX)
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        db.search_text("footerm", &all, usize::MAX).unwrap().len(),
        3
    );
}

#[test]
fn a_filter_that_matches_one_chunk_finds_it() {
    let db = IndexDb::open_or_create("wiki", &tmp_root("idxsearch_one"), &ModelConfig::default())
        .unwrap();
    for i in 0..9 {
        let rel = format!("near{i}.md");
        put(&db, &rel, None);
        vector_all(&db, &rel, &axis(0));
    }
    put(&db, "far.md", Some("only"));
    vector_all(&db, "far.md", &axis(1));

    let hits = db.search_vector(&axis(0), &tagged("only"), 1).unwrap();
    let addresses: Vec<&str> = hits.iter().map(|h| h.address.as_str()).collect();
    assert_eq!(addresses, vec!["wiki/far.md"]);
    assert!(db
        .search_vector(&axis(0), &tagged("none"), 1)
        .unwrap()
        .is_empty());
}

#[test]
fn a_filter_over_more_chunks_than_sqlite_has_parameters() {
    let db = IndexDb::open_or_create("wiki", &tmp_root("idxsearch_many"), &ModelConfig::default())
        .unwrap();
    put(&db, "big.md", Some("big"));
    vector_all(&db, "big.md", &axis(0));
    // Only the candidates are many: rows without vectors, as vectors take long to write.
    let raw = rusqlite::Connection::open(db.db_path()).unwrap();
    let added = raw
        .execute(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 33000)
             INSERT INTO chunks (doc_id, ordinal, heading, text)
             SELECT (SELECT id FROM documents WHERE path = 'big.md'), i, NULL, 'filler' FROM n",
            [],
        )
        .unwrap();
    assert_eq!(added, 33_000);

    assert_eq!(
        db.search_vector(&axis(0), &tagged("big"), 5).unwrap().len(),
        1
    );
}

#[test]
fn scope_names_are_literal() {
    let db = IndexDb::open_or_create(
        "wiki",
        &tmp_root("idxsearch_literal"),
        &ModelConfig::default(),
    )
    .unwrap();
    put(&db, "my_notes/a.md", Some("log"));
    put(&db, "myXnotes/b.md", Some("log"));
    put(&db, "My_Notes/c.md", Some("log"));
    let scope = |s: &str| SearchFilter {
        subtree: Some(s.to_string()),
        ..Default::default()
    };

    assert_eq!(
        db.tag_counts(Some("my_notes")).unwrap(),
        vec![("log".to_string(), 1)]
    );
    let logs = db.docs_with_tag("log", Some("my_notes")).unwrap();
    assert_eq!(
        logs.iter().map(|d| d.path.as_str()).collect::<Vec<_>>(),
        vec!["my_notes/a.md"]
    );
    assert_eq!(
        db.docs_matching(&scope("my_notes")).unwrap(),
        vec!["my_notes/a.md"]
    );
    assert_eq!(
        db.docs_matching(&scope("my_notes/a.md")).unwrap(),
        vec!["my_notes/a.md"]
    );
    assert!(db.docs_matching(&scope("my%")).unwrap().is_empty());
}
