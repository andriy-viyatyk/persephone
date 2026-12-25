//! Document Store integration tests.
//!
//! The fixture wiki is built programmatically under `CARGO_TARGET_TMPDIR` (rather than
//! committed) so a nested `.gitignore` + `secret.md` + `node_modules/` can be exercised
//! without those files affecting the Persephone repo's own git tracking.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use persephone_mneme::config::{ModelConfig, RootConfig};
use persephone_mneme::embed::EmbedWorker;
use persephone_mneme::error::MnemeError;
use persephone_mneme::store::address::{DocAddress, ScopeAddress};
use persephone_mneme::store::grep::{GrepOptions, GrepResult, OutputMode};
use persephone_mneme::roots::{Roots, RootsMode, RootsOptions, Timing};
use persephone_mneme::store::{walk_root, DocumentStore};

fn base_dir(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name)
}

fn doc(address: &str) -> DocAddress {
    DocAddress::parse(address).unwrap()
}

fn write(store: &DocumentStore, address: &str, content: &str) {
    store.write(&doc(address), content.as_bytes()).unwrap();
}

fn read(store: &DocumentStore, address: &str) -> String {
    String::from_utf8_lossy(&store.read_bytes(&doc(address)).unwrap()).into_owned()
}

/// A Windows junction; its target is inside the test's own folder.
fn junction(link: &Path, target: &Path) {
    let status = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "mklink failed for {}", link.display());
}

fn names(dir: &Path) -> Vec<String> {
    let mut out: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    out.sort();
    out
}

/// Build a two-root wiki and return (store, base_dir).
fn setup(name: &str) -> (DocumentStore, PathBuf) {
    let base = base_dir(name);
    let _ = fs::remove_dir_all(&base);
    let personal = base.join("personal");
    let work = base.join("work");
    fs::create_dir_all(personal.join("notes")).unwrap();
    fs::create_dir_all(work.join("sub")).unwrap();
    fs::create_dir_all(work.join("node_modules")).unwrap();
    fs::create_dir_all(work.join(".mneme")).unwrap();

    fs::write(personal.join("index.md"), "# Personal\n\nhello world\n").unwrap();
    fs::write(personal.join("notes/day.md"), "# Day\n\nthe quick brown fox\n").unwrap();
    fs::write(personal.join("ignore-me.txt"), "not markdown\n").unwrap();

    fs::write(
        work.join("readme.md"),
        "# Work\n\npostgres tips\nThe quick fox jumps\n",
    )
    .unwrap();
    fs::write(work.join("sub/deep.md"), "# Deep\n\nnested content\n").unwrap();
    fs::write(work.join("node_modules/junk.md"), "# Junk\n").unwrap();
    fs::write(work.join(".gitignore"), "secret.md\n").unwrap();
    fs::write(work.join("secret.md"), "# Secret\n").unwrap();
    // Realistic PNG header (8-byte signature + IHDR chunk) — contains NUL bytes, so grep treats it
    // as binary and skips it.
    fs::write(
        work.join("logo.png"),
        [
            0x89u8, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, b'I', b'H',
            b'D', b'R',
        ],
    )
    .unwrap();
    // Mneme's own derived index — must stay hidden from the file tools.
    fs::write(work.join(".mneme/index.db"), [0x00u8, 0x01, 0x02]).unwrap();

    let store = DocumentStore::from_roots(vec![
        RootConfig {
            name: "personal".into(),
            folder: personal,
            include: vec!["*.md".into()],
            ignore: vec![],
        },
        RootConfig {
            name: "work".into(),
            folder: work,
            include: vec!["*.md".into()],
            ignore: vec![],
        },
    ])
    .unwrap();
    (store, base)
}

#[test]
fn list_shows_all_files_like_a_filesystem() {
    let (store, _b) = setup("listall");
    // The file tools present the whole root — markdown AND non-markdown — not the index allowlist.
    let personal = store.list(Some("personal")).unwrap();
    assert_eq!(
        personal,
        vec!["personal/ignore-me.txt", "personal/index.md", "personal/notes/day.md"]
    );
}

#[test]
fn list_includes_ignored_and_nonmarkdown_but_not_mneme() {
    let (store, _b) = setup("listwork");
    let work = store.list(Some("work")).unwrap();
    // `.gitignore`'d secret.md, node_modules, dotfiles, and binary logo.png are ALL listed —
    // only `.mneme/` (the derived index) is hidden.
    assert_eq!(
        work,
        vec![
            "work/.gitignore",
            "work/logo.png",
            "work/node_modules/junk.md",
            "work/readme.md",
            "work/secret.md",
            "work/sub/deep.md",
        ]
    );
    assert!(!work.iter().any(|a| a.contains(".mneme")));
}

#[test]
fn glob_matches_addresses() {
    let (store, _b) = setup("glob");
    // Glob now spans every file in the root, so node_modules/secret markdown surface too
    // (the index still ignores them — that's `walk_root`, not the file tools).
    let all = store.glob("**/*.md", None).unwrap().found;
    assert_eq!(
        all,
        vec![
            "personal/index.md",
            "personal/notes/day.md",
            "work/node_modules/junk.md",
            "work/readme.md",
            "work/secret.md",
            "work/sub/deep.md",
        ]
    );
    let personal = store.glob("personal/**/*.md", None).unwrap().found;
    assert_eq!(personal, vec!["personal/index.md", "personal/notes/day.md"]);
    // literal_separator: `*` does not cross `/`, so only the top-level work docs match.
    let work_top = store.glob("work/*.md", Some("work")).unwrap().found;
    assert_eq!(work_top, vec!["work/readme.md", "work/secret.md"]);
}

#[test]
fn grep_files_with_matches() {
    let (store, _b) = setup("grep_files");
    let opts = GrepOptions {
        output_mode: OutputMode::FilesWithMatches,
        ..Default::default()
    };
    match store.grep("postgres", None, &opts).unwrap().found {
        GrepResult::Files(f) => assert_eq!(f, vec!["work/readme.md"]),
        other => panic!("expected Files, got {other:?}"),
    }
    match store.grep("fox", None, &opts).unwrap().found {
        GrepResult::Files(f) => {
            assert_eq!(f, vec!["personal/notes/day.md", "work/readme.md"]);
        }
        other => panic!("expected Files, got {other:?}"),
    }
}

#[test]
fn grep_count_and_ignore_case() {
    let (store, _b) = setup("grep_count");
    let count_opts = GrepOptions {
        output_mode: OutputMode::Count,
        ..Default::default()
    };
    match store.grep("fox", None, &count_opts).unwrap().found {
        GrepResult::Counts(c) => assert_eq!(
            c,
            vec![("personal/notes/day.md".to_string(), 1), ("work/readme.md".to_string(), 1)]
        ),
        other => panic!("expected Counts, got {other:?}"),
    }
    // Case-sensitive: uppercase FOX matches nothing.
    let cs = GrepOptions {
        output_mode: OutputMode::FilesWithMatches,
        ..Default::default()
    };
    match store.grep("FOX", None, &cs).unwrap().found {
        GrepResult::Files(f) => assert!(f.is_empty()),
        other => panic!("expected Files, got {other:?}"),
    }
    // Case-insensitive: FOX matches both.
    let ci = GrepOptions {
        ignore_case: true,
        output_mode: OutputMode::FilesWithMatches,
        ..Default::default()
    };
    match store.grep("FOX", None, &ci).unwrap().found {
        GrepResult::Files(f) => assert_eq!(f.len(), 2),
        other => panic!("expected Files, got {other:?}"),
    }
}

#[test]
fn grep_content_with_context() {
    let (store, _b) = setup("grep_content");
    let opts = GrepOptions {
        context: 1,
        output_mode: OutputMode::Content,
        ..Default::default()
    };
    match store.grep("postgres", None, &opts).unwrap().found {
        GrepResult::Content(c) => {
            assert_eq!(c.len(), 1);
            let (addr, lines) = &c[0];
            assert_eq!(addr, "work/readme.md");
            // readme.md lines: 1 "# Work", 2 "", 3 "postgres tips", 4 "The quick fox jumps"
            let nums: Vec<usize> = lines.iter().map(|l| l.line_number).collect();
            assert_eq!(nums, vec![2, 3, 4]);
            assert!(lines.iter().find(|l| l.line_number == 3).unwrap().is_match);
            assert!(!lines.iter().find(|l| l.line_number == 2).unwrap().is_match);
        }
        other => panic!("expected Content, got {other:?}"),
    }
}

#[test]
fn read_write_delete_roundtrip() {
    let (store, _b) = setup("rwd");
    write(&store, "personal/new.md", "# New\n\nfresh\n");
    assert_eq!(read(&store, "personal/new.md"), "# New\n\nfresh\n");
    assert!(store.list(Some("personal")).unwrap().contains(&"personal/new.md".to_string()));
    let (gone, result) = store.delete(&doc("personal/new.md")).unwrap();
    result.unwrap();
    assert!(!gone.was_dir);
    assert!(store.read_bytes(&doc("personal/new.md")).is_err());
}

#[test]
fn read_bytes_serves_binary_attachment() {
    let (store, _b) = setup("bytes");
    // logo.png is now listed by the file tools and reachable by address.
    let bytes = store.read_bytes(&doc("work/logo.png")).unwrap();
    assert_eq!(&bytes[..4], &[0x89, 0x50, 0x4e, 0x47]);
}

#[test]
fn read_returns_nonmarkdown_text() {
    let (store, _b) = setup("readtext");
    assert_eq!(read(&store, "personal/ignore-me.txt"), "not markdown\n");
}

#[test]
fn mneme_dir_hidden_and_address_rejected() {
    let (store, _b) = setup("mnemeguard");
    // Never listed/globbed…
    assert!(!store.list(Some("work")).unwrap().iter().any(|a| a.contains(".mneme")));
    assert!(!store.glob("**/*", None).unwrap().found.iter().any(|a| a.contains(".mneme")));
    // …and not addressable directly (every file tool parses its address).
    assert!(DocAddress::parse("work/.mneme/index.db").is_err());
}

#[test]
fn grep_skips_binary_files() {
    let (store, _b) = setup("grepbin");
    // logo.png contains the literal "IHDR" but is binary (NUL bytes) → skipped, no match.
    let opts = GrepOptions {
        output_mode: OutputMode::FilesWithMatches,
        ..Default::default()
    };
    match store.grep("IHDR", None, &opts).unwrap().found {
        GrepResult::Files(f) => assert!(f.is_empty(), "binary file should be skipped, got {f:?}"),
        other => panic!("expected Files, got {other:?}"),
    }
}

#[test]
fn edit_uniqueness_and_replace_all() {
    let (store, _b) = setup("edit");
    write(&store, "personal/e.md", "aaa bbb aaa\n");
    let edit = |old: &str, new: &str, all| store.edit(&doc("personal/e.md"), old, new, all);
    // unique replace
    edit("bbb", "ccc", false).unwrap();
    assert_eq!(read(&store, "personal/e.md"), "aaa ccc aaa\n");
    // missing string
    assert!(matches!(edit("zzz", "x", false), Err(MnemeError::EditNotFound)));
    // non-unique without replace_all
    assert!(matches!(edit("aaa", "x", false), Err(MnemeError::EditNotUnique(2))));
    // replace_all succeeds
    edit("aaa", "x", true).unwrap();
    assert_eq!(read(&store, "personal/e.md"), "x ccc x\n");
}

#[test]
fn address_parsing_rejects_traversal() {
    assert!(DocAddress::parse("work/notes/x.md").is_ok());
    assert!(DocAddress::parse("work/../../secret").is_err());
    assert!(DocAddress::parse("/etc/passwd").is_err());
    assert!(ScopeAddress::parse("").is_err());
    let a = ScopeAddress::parse("work").unwrap();
    assert_eq!((a.root.as_str(), a.rel.as_str()), ("work", ""));
    assert_eq!(DocAddress::parse("work//a///b.md").unwrap().rel, "a/b.md");
}

#[test]
fn address_refusals() {
    for bare in ["work", "work/", "work//"] {
        let err = DocAddress::parse(bare).unwrap_err().to_string();
        assert!(err.contains("remove_root"), "{bare}: {err}");
        assert!(ScopeAddress::parse(bare).is_ok());
    }
    let mut refused = vec![
        "work/.",
        "work/a/../b",
        "work/.MNEME/x",
        "work/a/.mneme",
        "work/.mneme-tmp-1-a-1.tmp",
        "work/.MNEME-TMP-x.TMP",
        "work/a\0b",
        "   ",
    ];
    if cfg!(windows) {
        refused.extend([
            "work/C:/x.md",
            "work/x.md:stream",
            "work/a./b",
            "work/a.md.",
            "work/a.md ",
            "work/NUL",
            "work\\.mneme\\x",
        ]);
    }
    for address in refused {
        assert!(DocAddress::parse(address).is_err(), "{address:?} must be refused");
        assert!(ScopeAddress::parse(address).is_err(), "{address:?} must be refused as a scope");
    }
}

#[test]
fn resolved_path_uses_disk_spelling() {
    if !cfg!(windows) {
        return;
    }
    let (store, base) = setup("spelling");
    let changed = store.write(&doc("personal/NOTES/DAY.MD"), b"# Day\n").unwrap();
    assert_eq!(changed.rel, "notes/day.md");
    let changed = store.write(&doc("personal/Notes/New.md"), b"# New\n").unwrap();
    assert_eq!(changed.rel, "notes/New.md");
    assert_eq!(store.scope(&ScopeAddress::parse("personal/NOTES").unwrap()).unwrap().1, "notes");
    assert_eq!(store.list(Some("personal/NOTES")).unwrap().len(), 2);

    // The short name of `.mneme`, where the volume makes short names.
    if base.join("work/MNEME~1").exists() {
        assert!(store.write(&doc("work/MNEME~1/x.md"), b"x").is_err());
        assert!(store.read_bytes(&doc("work/MNEME~1/index.db")).is_err());
        assert!(!base.join("work/.mneme/x.md").exists());
    } else {
        eprintln!("no short names on this volume: MNEME~1 not checked");
    }
}

#[test]
fn links_stay_inside_the_root() {
    if !cfg!(windows) {
        return;
    }
    let (store, base) = setup("links");
    let root = base.join("personal");
    let outside = base.join("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("secret.md"), "secret\n").unwrap();
    junction(&root.join("in"), &root.join("notes"));
    junction(&root.join("out"), &outside);
    fs::create_dir_all(base.join("gone")).unwrap();
    junction(&root.join("broken"), &base.join("gone"));
    fs::remove_dir(base.join("gone")).unwrap();

    let changed = store.write(&doc("personal/in/through.md"), b"through\n").unwrap();
    assert_eq!(changed.rel, "notes/through.md");
    assert!(root.join("notes/through.md").is_file());
    assert!(fs::symlink_metadata(root.join("in")).unwrap().file_type().is_symlink());

    for bad in ["personal/out/secret.md", "personal/out/new.md", "personal/broken/new.md", "personal/broken"] {
        assert!(store.write(&doc(bad), b"x").is_err(), "write {bad}");
        assert!(store.read_bytes(&doc(bad)).is_err(), "read {bad}");
        assert!(store.edit(&doc(bad), "secret", "x", false).is_err(), "edit {bad}");
    }
    assert!(store.mkdir(&doc("personal/out/dir")).is_err());
    assert!(store.mkdir(&doc("personal/broken/dir")).is_err());
    assert!(store.rename(&doc("personal/index.md"), &doc("personal/out/index.md")).is_err());
    assert!(store.rename(&doc("personal/out/secret.md"), &doc("personal/stolen.md")).is_err());
    assert!(store.delete(&doc("personal/out/secret.md")).is_err());
    assert_eq!(names(&outside), ["secret.md"]);
    assert_eq!(fs::read_to_string(outside.join("secret.md")).unwrap(), "secret\n");
    assert!(!base.join("gone").exists());

    // Delete and rename act on the link itself, never on its target.
    store.rename(&doc("personal/out"), &doc("personal/notes/moved")).unwrap();
    for link in ["personal/notes/moved", "personal/broken", "personal/in"] {
        store.delete(&doc(link)).unwrap().1.unwrap();
    }
    assert!(!root.join("notes/moved").exists() && !root.join("in").exists());
    assert!(fs::symlink_metadata(root.join("broken")).is_err());
    assert_eq!(names(&outside), ["secret.md"]);
    assert!(root.join("notes/through.md").is_file());
}

#[test]
fn edit_keeps_line_endings_and_bom() {
    let (store, base) = setup("endings");
    let file = base.join("personal/e.md");
    let edit = |before: &str, old: &str, new: &str, all: bool| {
        fs::write(&file, before).unwrap();
        store.edit(&doc("personal/e.md"), old, new, all).map(|_| fs::read_to_string(&file).unwrap())
    };
    // CRLF, several lines; LF and CRLF in the arguments are alike.
    let out = edit("a\r\nb\r\nc\r\n", "a\nb", "A\r\nB\nB2", false).unwrap();
    assert_eq!(out, "A\r\nB\r\nB2\r\nc\r\n");
    // A match that starts or ends at a line break takes or leaves the whole CRLF.
    assert_eq!(edit("a\r\nb\r\n", "\nb", "", false).unwrap(), "a\r\n");
    assert_eq!(edit("a\r\nb\r\n", "a", "x", false).unwrap(), "x\r\nb\r\n");
    // Mixed: replaced places keep their endings, the rest stays byte for byte.
    let out = edit("a\r\nb\nc\nd\r\n", "b\nc", "B\nC", false).unwrap();
    assert_eq!(out, "a\r\nB\nC\nd\r\n");
    // No break in the replaced text: the file's main ending.
    assert_eq!(edit("a\r\nb\r\nc\n", "b", "1\n2", false).unwrap(), "a\r\n1\r\n2\r\nc\n");
    // A byte order mark stays, also when the arguments carry one.
    let out = edit("\u{feff}title\r\ntext\r\n", "\u{feff}title", "\u{feff}Title", false).unwrap();
    assert_eq!(out, "\u{feff}Title\r\ntext\r\n");
    // replace_all and uniqueness count across endings.
    let twice = "x\r\ny\r\nx\ny\n";
    assert!(matches!(edit(twice, "x\ny", "z", false), Err(MnemeError::EditNotUnique(2))));
    assert_eq!(fs::read_to_string(&file).unwrap(), twice);
    assert_eq!(edit(twice, "x\ny", "p\nq", true).unwrap(), "p\r\nq\r\np\nq\n");
}

#[test]
fn replace_keeps_creation_time_and_refuses_read_only() {
    let (store, base) = setup("details");
    let file = base.join("personal/index.md");

    #[cfg(windows)]
    {
        use std::os::windows::fs::{FileTimesExt, MetadataExt};
        let past = std::time::SystemTime::now() - std::time::Duration::from_secs(86_400);
        let handle = fs::OpenOptions::new().write(true).open(&file).unwrap();
        handle.set_times(fs::FileTimes::new().set_created(past)).unwrap();
        drop(handle);
        assert!(std::process::Command::new("cmd")
            .args(["/C", "attrib", "+h"])
            .arg(&file)
            .status()
            .unwrap()
            .success());
        let created = fs::metadata(&file).unwrap().created().unwrap();
        write(&store, "personal/index.md", "replaced\n");
        let after = fs::metadata(&file).unwrap();
        assert_eq!(after.created().unwrap(), created);
        assert_ne!(after.file_attributes() & 0x2, 0, "still hidden");
    }

    let before = fs::read(&file).unwrap();
    let mut permissions = fs::metadata(&file).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&file, permissions.clone()).unwrap();
    let written = store.write(&doc("personal/index.md"), b"x").map(|_| ());
    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(false);
    fs::set_permissions(&file, permissions).unwrap();
    assert!(written.unwrap_err().to_string().contains("read-only"));
    assert_eq!(fs::read(&file).unwrap(), before);
}

#[cfg(windows)]
#[test]
fn write_blocked_by_another_handle_keeps_old_content() {
    use std::os::windows::fs::OpenOptionsExt;
    let (store, base) = setup("blocked");
    let folder = base.join("personal");
    let before = names(&folder);
    // Share read and write, not delete: the file cannot be replaced.
    let held = fs::OpenOptions::new().read(true).share_mode(3).open(folder.join("index.md")).unwrap();
    let err = store.write(&doc("personal/index.md"), b"new").map(|_| ()).unwrap_err().to_string();
    assert!(err.contains("another program has it open"), "{err}");
    assert!(store.edit(&doc("personal/index.md"), "hello", "bye", false).is_err());
    drop(held);
    assert_eq!(fs::read_to_string(folder.join("index.md")).unwrap(), "# Personal\n\nhello world\n");
    assert_eq!(names(&folder), before, "no temporary file stays");
}

#[test]
fn rename_checks_source_and_target() {
    let (store, base) = setup("renames");
    let root = base.join("personal");
    let rename = |from: &str, to: &str| store.rename(&doc(from), &doc(to));

    assert!(rename("personal/nope.md", "personal/made/x.md").is_err());
    assert!(!root.join("made").exists(), "no folder for a missing source");
    assert!(rename("personal/index.md", "personal/notes/day.md").is_err());
    assert!(rename("personal/index.md", "personal/index.md").is_err());
    assert!(rename("personal/notes", "personal/notes/sub/inner").is_err());
    assert!(!root.join("notes/sub").exists());
    assert!(rename("personal/index.md", "personal/ignore-me.txt/x.md").is_err());

    if cfg!(windows) {
        fs::create_dir_all(base.join("gone")).unwrap();
        junction(&root.join("broken"), &base.join("gone"));
        fs::remove_dir(base.join("gone")).unwrap();
        assert!(rename("personal/index.md", "personal/broken").is_err());
        assert!(root.join("index.md").is_file());

        let (from, to) = rename("personal/index.md", "personal/Index.MD").ok().unwrap();
        assert_eq!((from.rel.as_str(), to.rel.as_str()), ("index.md", "Index.MD"));
        rename("personal/notes", "personal/Notes").unwrap();
        let listed = names(&root);
        assert!(listed.contains(&"Index.MD".to_string()), "{listed:?}");
        assert!(listed.contains(&"Notes".to_string()), "{listed:?}");
    }

    // Between two roots, with new parent folders.
    let (_, to) = rename("personal/ignore-me.txt", "work/new/place.txt").ok().unwrap();
    assert_eq!(to.rel, "new/place.txt");
    assert!(base.join("work/new/place.txt").is_file());
}

#[test]
fn temporary_files_are_hidden() {
    let (store, base) = setup("temps");
    let name = ".mneme-tmp-1-a-1.tmp";
    fs::write(base.join("work").join(name), "needle\n").unwrap();
    assert!(!store.list(Some("work")).unwrap().iter().any(|a| a.contains(name)));
    assert!(store.glob("**/*.tmp", None).unwrap().found.is_empty());
    match store.grep("needle", None, &GrepOptions::default()).unwrap().found {
        GrepResult::Files(f) => assert!(f.is_empty(), "{f:?}"),
        other => panic!("expected Files, got {other:?}"),
    }
    let everything = RootConfig {
        name: "work".into(),
        folder: base.join("work"),
        include: vec!["*".into()],
        ignore: vec![],
    };
    let walked = walk_root(&everything).unwrap();
    assert!(!walked.is_empty() && !walked.iter().any(|f| f.rel == name));
}

#[test]
fn unknown_root_is_an_error() {
    let (store, _b) = setup("unknown");
    assert!(matches!(
        store.read_bytes(&doc("nope/x.md")),
        Err(MnemeError::UnknownRoot(_))
    ));
}

/// An empty registry: indexes are opened, nothing is written to a config file.
fn empty_registry() -> Arc<Roots> {
    Roots::open(RootsOptions {
        config_path: None,
        roots: Vec::new(),
        model: ModelConfig::default(),
        mode: RootsMode::Index,
        timing: Timing::default(),
        embed: EmbedWorker::start_with(None),
        notifier: None,
    })
}

#[test]
fn root_add_invariants() {
    let base = base_dir("roots");
    let _ = fs::remove_dir_all(&base);
    let r1 = base.join("r1");
    let r1_sub = r1.join("sub");
    let r2 = base.join("r2");
    fs::create_dir_all(&r1_sub).unwrap();
    fs::create_dir_all(&r2).unwrap();

    let reg = empty_registry();
    reg.add(r1.clone(), Some("r1".into())).unwrap();

    // duplicate name
    assert!(matches!(
        reg.add(r2.clone(), Some("r1".into())),
        Err(MnemeError::DuplicateRoot(_))
    ));
    // missing folder
    assert!(matches!(
        reg.add(base.join("does-not-exist"), Some("x".into())),
        Err(MnemeError::FolderMissing(_))
    ));
    // overlapping (sub-folder of an existing root)
    assert!(matches!(
        reg.add(r1_sub.clone(), Some("y".into())),
        Err(MnemeError::OverlappingRoot(_))
    ));
    // a non-overlapping sibling is fine; name defaults to the basename
    let added = reg.add(r2.clone(), None).unwrap();
    assert_eq!(added.name(), "r2");
}

#[test]
fn invalid_root_name_rejected() {
    let base = base_dir("badname");
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(&base).unwrap();
    let reg = empty_registry();
    assert!(matches!(
        reg.add(base.clone(), Some("has space".into())),
        Err(MnemeError::InvalidRootName(_, _))
    ));
    assert!(matches!(
        reg.add(base.clone(), Some("has/slash".into())),
        Err(MnemeError::InvalidRootName(_, _))
    ));
}
