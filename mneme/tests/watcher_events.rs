//! Classification of watcher batches without a file id cache: the events are those measured on
//! Windows, where the two halves of a rename arrive apart. The files are as they are afterwards.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::time::Instant;

use notify_debouncer_full::notify::event::{CreateKind, ModifyKind, RemoveKind, RenameMode};
use notify_debouncer_full::notify::{Event, EventKind};
use notify_debouncer_full::DebouncedEvent;
use persephone_mneme::store::replace::ReplacedPaths;
use persephone_mneme::watcher::classify_batch;

const CREATE: EventKind = EventKind::Create(CreateKind::Any);
const MODIFY: EventKind = EventKind::Modify(ModifyKind::Any);
const REMOVE: EventKind = EventKind::Remove(RemoveKind::Any);
const FROM: EventKind = EventKind::Modify(ModifyKind::Name(RenameMode::From));
const TO: EventKind = EventKind::Modify(ModifyKind::Name(RenameMode::To));
const BOTH: EventKind = EventKind::Modify(ModifyKind::Name(RenameMode::Both));

struct Folder(PathBuf);

impl Folder {
    fn new(name: &str, files: &[&str]) -> Self {
        let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for rel in files {
            let p = dir.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "x").unwrap();
        }
        Self(dir)
    }

    fn classify(&self, events: &[(EventKind, &[&str])]) -> (BTreeSet<String>, bool) {
        let events: Vec<DebouncedEvent> = events
            .iter()
            .map(|(kind, rels)| {
                let mut event = Event::new(*kind);
                for rel in *rels {
                    event = event.add_path(self.0.join(rel));
                }
                DebouncedEvent::new(event, Instant::now())
            })
            .collect();
        classify_batch(&self.0, &events, &ReplacedPaths::default())
    }
}

fn set(rels: &[&str]) -> BTreeSet<String> {
    rels.iter().map(|r| r.to_string()).collect()
}

#[test]
fn unpaired_save_is_no_list_change() {
    let dir = Folder::new("events_save", &["doc.md"]);
    let temp = ".mneme-tmp-1-a-1.tmp";
    let found = dir.classify(&[
        (CREATE, &[temp]),
        (MODIFY, &[temp]),
        (FROM, &[temp]),
        (REMOVE, &["doc.md"]),
        (TO, &["doc.md"]),
    ]);
    assert_eq!(found, (set(&["doc.md"]), false));
}

#[test]
fn backup_save_is_no_list_change() {
    let dir = Folder::new("events_backup", &["doc.md"]);
    let found = dir.classify(&[
        (FROM, &["doc.md"]),
        (CREATE, &["w.tmp"]),
        (MODIFY, &["w.tmp"]),
        (FROM, &["w.tmp"]),
        (TO, &["doc.md"]),
        (MODIFY, &["doc.md"]),
    ]);
    assert!(found.0.contains("doc.md"));
    assert!(!found.1, "a save must not refresh the lists");
}

#[test]
fn temporary_file_of_another_program_is_dropped() {
    let dir = Folder::new("events_transient", &["doc.md"]);
    let found = dir.classify(&[
        (CREATE, &["doc.md.swp"]),
        (FROM, &["doc.md.swp"]),
        (REMOVE, &["doc.md"]),
        (TO, &["doc.md"]),
    ]);
    assert_eq!(found, (set(&["doc.md"]), false));
}

#[test]
fn folder_modify_is_not_an_update() {
    let dir = Folder::new("events_folder", &["sub/doc.md"]);
    let found = dir.classify(&[(MODIFY, &["sub"]), (MODIFY, &["sub/doc.md"])]);
    assert_eq!(found, (set(&["sub/doc.md"]), false));
}

#[test]
fn rename_case_change_and_move_are_list_changes() {
    let dir = Folder::new("events_rename", &["new.md", "Case.md", "sub/moved.md"]);
    let (changed, structural) = dir.classify(&[(FROM, &["old.md"]), (TO, &["new.md"])]);
    assert_eq!((changed, structural), (set(&["new.md", "old.md"]), true));
    // A change of letter case only. The check of the new spelling finds the file for both.
    assert!(dir.classify(&[(REMOVE, &["case.md"]), (FROM, &["case.md"]), (TO, &["Case.md"])]).1);
    assert!(dir.classify(&[(REMOVE, &["moved.md"]), (CREATE, &["sub/moved.md"]), (MODIFY, &["sub"])]).1);
}

#[test]
fn paired_rename_from_temp_is_no_list_change() {
    let dir = Folder::new("events_paired", &["doc.md"]);
    let temp = ".mneme-tmp-1-a-1.tmp";
    let found = dir.classify(&[(CREATE, &[temp]), (REMOVE, &["doc.md"]), (BOTH, &[temp, "doc.md"])]);
    assert_eq!(found, (set(&["doc.md"]), false));
}
