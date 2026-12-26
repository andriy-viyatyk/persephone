//! US-670 integration test — the watcher half of MCP resource subscriptions.
//!
//! Verifies the new, bug-prone wiring: a filesystem change is debounced, mapped to its
//! `mneme://{root}/{path}` resource URI, and emitted on the fan-out channel — with a
//! `list_changed` signal on structural (create/remove/rename) changes. The peer-delivery half
//! (`notify_resource_updated` over a live `Peer`) is exercised by the US-661 client + manual
//! testing, since constructing a `Peer` requires a live MCP transport.
//!
//! Hermetic: fixtures live under `CARGO_TARGET_TMPDIR`; the live watcher is polled with a bounded
//! timeout (no fixed sleeps).

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use persephone_mneme::config::{ModelConfig, RootConfig};
use persephone_mneme::embed::EmbedWorker;
use persephone_mneme::mcp::subscriptions::{WatchEvent, WatchNotifier};
use persephone_mneme::roots::{Roots, RootsMode, RootsOptions, Timing};
use persephone_mneme::store::address::DocAddress;
use persephone_mneme::store::DocumentStore;
use tokio::sync::mpsc::UnboundedReceiver;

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

fn root_config(name: &str, folder: &Path) -> RootConfig {
    RootConfig {
        name: name.to_string(),
        folder: folder.to_path_buf(),
        include: vec!["*.md".to_string()],
        ignore: Vec::new(),
    }
}

/// Drain the channel until an event satisfying `pred` arrives, or the timeout elapses.
fn wait_for(
    rx: &mut UnboundedReceiver<WatchEvent>,
    timeout: Duration,
    mut pred: impl FnMut(&WatchEvent) -> bool,
) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        while let Ok(ev) = rx.try_recv() {
            if pred(&ev) {
                return true;
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}

#[test]
fn watcher_emits_resource_updated_and_list_changed() {
    let root = tmp_root("subs_watch");
    write_file(&root, "seed.md", "# Seed\nseed");
    let cfg = root_config("wiki", &root);

    let (notifier, mut rx) = WatchNotifier::new();
    let roots = Roots::open(RootsOptions {
        config_path: None,
        roots: vec![cfg],
        model: ModelConfig::default(),
        mode: RootsMode::Serve,
        timing: Timing { startup_pass_delay: Duration::ZERO, ..Timing::default() },
        embed: EmbedWorker::start_with(None),
        notifier: Some(notifier),
    });
    // The watcher starts after the root is ready; the startup pass follows it.
    let wiki = roots.get("wiki").unwrap();
    let started = Instant::now();
    while wiki.progress().is_none() && started.elapsed() < Duration::from_secs(8) {
        std::thread::sleep(Duration::from_millis(20));
    }

    let timeout = Duration::from_secs(8);

    // Creating a doc → resources/updated for its URI + a structural resources/list_changed.
    write_file(&root, "added.md", "# Added\nadded");
    assert!(
        wait_for(&mut rx, timeout, |ev| matches!(
            ev,
            WatchEvent::Updated(u) if u == "mneme://wiki/added.md"
        )),
        "watcher did not emit resources/updated for the added doc"
    );
    assert!(
        wait_for(&mut rx, timeout, |ev| matches!(ev, WatchEvent::ListChanged)),
        "watcher did not emit resources/list_changed on create"
    );

    // Editing an existing doc → resources/updated for its URI.
    write_file(&root, "added.md", "# Added\nedited");
    assert!(
        wait_for(&mut rx, timeout, |ev| matches!(
            ev,
            WatchEvent::Updated(u) if u == "mneme://wiki/added.md"
        )),
        "watcher did not emit resources/updated for the edit"
    );

    roots.shutdown();
}

#[test]
fn replacing_a_document_sends_no_list_changed() {
    let root = tmp_root("subs_replace");
    write_file(&root, "doc.md", "# Doc\none");
    let (notifier, mut rx) = WatchNotifier::new();
    let roots = Roots::open(RootsOptions {
        config_path: None,
        roots: vec![root_config("wiki", &root)],
        model: ModelConfig::default(),
        mode: RootsMode::Serve,
        timing: Timing { startup_pass_delay: Duration::ZERO, ..Timing::default() },
        embed: EmbedWorker::start_with(None),
        notifier: Some(notifier),
    });
    let wiki = roots.get("wiki").unwrap();
    let started = Instant::now();
    while wiki.progress().is_none() && started.elapsed() < Duration::from_secs(8) {
        std::thread::sleep(Duration::from_millis(20));
    }
    // The fixture file is new: its own creation must be reported before the save under test.
    std::thread::sleep(Duration::from_millis(2500));
    while rx.try_recv().is_ok() {}

    // A save through a temporary file and a rename, as Mneme writes.
    let temp = root.join(".mneme-tmp-1-a-1.tmp");
    std::fs::write(&temp, "# Doc\ntwo").unwrap();
    std::fs::rename(&temp, root.join("doc.md")).unwrap();

    let mut events = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        while let Ok(ev) = rx.try_recv() {
            events.push(ev);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let updated = events
        .iter()
        .filter(|e| matches!(e, WatchEvent::Updated(u) if u == "mneme://wiki/doc.md"))
        .count();
    assert_eq!(updated, 1, "one resources/updated per save");
    assert!(
        !events.iter().any(|e| matches!(e, WatchEvent::ListChanged)),
        "a save must not refresh the lists"
    );
    assert!(
        !events.iter().any(|e| matches!(e, WatchEvent::Updated(u) if u.contains(".mneme-tmp-"))),
        "temporary files are not reported"
    );

    // The same through the store, and a new file is still both updated and a changed list.
    let store = DocumentStore::new(Arc::clone(&roots));
    std::thread::sleep(Duration::from_millis(2500));
    store.write(&DocAddress::parse("wiki/doc.md").unwrap(), b"# Doc\nthree").unwrap();
    assert!(wait_for(&mut rx, Duration::from_secs(8), |ev| matches!(
        ev,
        WatchEvent::Updated(u) if u == "mneme://wiki/doc.md"
    )));
    assert!(
        !wait_for(&mut rx, Duration::from_secs(2), |ev| matches!(ev, WatchEvent::ListChanged)),
        "a save must not refresh the lists"
    );
    store.write(&DocAddress::parse("wiki/new.md").unwrap(), b"# New").unwrap();
    let (mut updated, mut listed) = (false, false);
    assert!(
        wait_for(&mut rx, Duration::from_secs(8), |ev| {
            updated |= matches!(ev, WatchEvent::Updated(u) if u == "mneme://wiki/new.md");
            listed |= matches!(ev, WatchEvent::ListChanged);
            updated && listed
        }),
        "a new file: updated {updated}, list_changed {listed}"
    );

    roots.shutdown();
}

/// A save the way an editor with a backup file makes it: nothing is left but the new content.
#[test]
fn another_programs_save_sends_no_list_changed() {
    let root = tmp_root("subs_backup_save");
    write_file(&root, "doc.md", "# Doc\none");
    let (notifier, mut rx) = WatchNotifier::new();
    let roots = Roots::open(RootsOptions {
        config_path: None,
        roots: vec![root_config("wiki", &root)],
        model: ModelConfig::default(),
        mode: RootsMode::Serve,
        timing: Timing { startup_pass_delay: Duration::ZERO, ..Timing::default() },
        embed: EmbedWorker::start_with(None),
        notifier: Some(notifier),
    });
    let wiki = roots.get("wiki").unwrap();
    let started = Instant::now();
    while wiki.progress().is_none() && started.elapsed() < Duration::from_secs(8) {
        std::thread::sleep(Duration::from_millis(20));
    }
    // The fixture file is new: its own creation must be reported before the save under test.
    std::thread::sleep(Duration::from_millis(2500));
    while rx.try_recv().is_ok() {}

    let (doc, temp, backup) = (root.join("doc.md"), root.join("w.tmp"), root.join("doc.md~"));
    std::fs::write(&temp, "# Doc\ntwo").unwrap();
    std::fs::rename(&doc, &backup).unwrap();
    std::fs::rename(&temp, &doc).unwrap();
    std::fs::remove_file(&backup).unwrap();

    let mut events = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        while let Ok(ev) = rx.try_recv() {
            events.push(ev);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        events.iter().any(|e| matches!(e, WatchEvent::Updated(u) if u == "mneme://wiki/doc.md")),
        "the saved document is updated"
    );
    assert!(
        !events.iter().any(|e| matches!(e, WatchEvent::ListChanged)),
        "a save must not refresh the lists"
    );

    roots.shutdown();
}
