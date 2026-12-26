//! Changes to the `[[roots]]` entries of `mneme.toml`.
//!
//! Each change edits one entry and leaves the rest of the file as it is: comments, unknown keys,
//! other sections, other entries (bad ones too), line endings and the byte order mark. Values
//! that came from the command line or the environment never get into the file.

use std::path::{Path, PathBuf};

use toml_edit::{Array, ArrayOfTables, DocumentMut, InlineTable, Item, TableLike, Value};

use crate::config::{self, RootConfig};
use crate::error::{MnemeError, Result};

const BOM: char = '\u{feff}';

pub(super) struct ConfigFile {
    path: PathBuf,
}

impl ConfigFile {
    pub(super) fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub(super) fn add(&self, root: &RootConfig) -> Result<()> {
        self.edit(|doc| add_entry(doc, root))
    }

    /// An entry that is not in the file (it came from `MNEME_ROOTS`) is logged and left alone.
    pub(super) fn remove(&self, name: &str) -> Result<()> {
        self.edit(|doc| {
            if !remove_entry(doc, name) {
                tracing::warn!(root = %name, "root is not in the config file; nothing to remove there");
            }
            Ok(())
        })
    }

    pub(super) fn set_filters(&self, name: &str, include: &[String], ignore: &[String]) -> Result<()> {
        self.edit(|doc| {
            match find_entry(doc, name) {
                Some(entry) => {
                    set_list(entry, "include", include);
                    set_list(entry, "ignore", ignore);
                }
                None => {
                    tracing::warn!(root = %name, "root is not in the config file; filters not saved")
                }
            }
            Ok(())
        })
    }

    fn edit(&self, change: impl FnOnce(&mut DocumentMut) -> Result<()>) -> Result<()> {
        let original = read(&self.path)?;
        let bom = original.starts_with(BOM);
        let text = original.strip_prefix(BOM).unwrap_or(&original);
        let crlf = text.contains("\r\n");

        let mut doc: DocumentMut = text
            .replace("\r\n", "\n")
            .parse()
            .map_err(|e| MnemeError::Config(format!("{}: {e}", self.path.display())))?;
        let before = doc.to_string();
        change(&mut doc)?;
        let mut out = doc.to_string();
        if out == before {
            return Ok(());
        }
        if crlf {
            out = out.replace("\r\n", "\n").replace('\n', "\r\n");
        }
        if bom {
            out.insert(0, BOM);
        }
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        config::write_file(&self.path, &out)
    }
}

fn read(path: &Path) -> Result<String> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.into()),
    }
}

fn is_named(entry: &dyn TableLike, name: &str) -> bool {
    entry.get("name").and_then(Item::as_str).is_some_and(|n| n.trim() == name)
}

fn find_entry<'a>(doc: &'a mut DocumentMut, name: &str) -> Option<&'a mut dyn TableLike> {
    match doc.get_mut("roots")? {
        Item::ArrayOfTables(tables) => tables
            .iter_mut()
            .find(|t| is_named(&**t, name))
            .map(|t| t as &mut dyn TableLike),
        Item::Value(Value::Array(array)) => array
            .iter_mut()
            .filter_map(Value::as_inline_table_mut)
            .find(|t| is_named(&**t, name))
            .map(|t| t as &mut dyn TableLike),
        _ => None,
    }
}

fn string_array(list: &[String]) -> Value {
    Value::Array(list.iter().map(String::as_str).collect::<Array>())
}

/// Replace one filter list. A list that did not change keeps its spelling.
fn set_list(entry: &mut dyn TableLike, key: &str, list: &[String]) {
    match entry.get_mut(key) {
        Some(Item::Value(old)) => {
            let same = old.as_array().is_some_and(|a| {
                a.len() == list.len() && a.iter().zip(list).all(|(v, s)| v.as_str() == Some(s))
            });
            if !same {
                let decor = old.decor().clone();
                *old = string_array(list);
                *old.decor_mut() = decor;
            }
        }
        _ => {
            entry.insert(key, Item::Value(string_array(list)));
        }
    }
}

fn add_entry(doc: &mut DocumentMut, root: &RootConfig) -> Result<()> {
    let folder = root.folder.to_string_lossy();
    let fields = [
        ("name", Value::from(root.name.as_str())),
        ("folder", Value::from(folder.as_ref())),
        ("include", string_array(&root.include)),
        ("ignore", string_array(&root.ignore)),
    ];

    // `roots = []` (no roots left) becomes `[[roots]]`; a comment above the key moves along.
    let empty_array = doc.get("roots").and_then(Item::as_array).is_some_and(Array::is_empty);
    let mut comment = String::new();
    if empty_array {
        if let Some((key, _)) = doc.as_table().get_key_value("roots") {
            comment = key.leaf_decor().prefix().and_then(|p| p.as_str()).unwrap_or("").to_string();
        }
        doc.remove("roots");
    }

    match doc.entry("roots").or_insert_with(|| Item::ArrayOfTables(ArrayOfTables::new())) {
        Item::ArrayOfTables(tables) => {
            let mut table = toml_edit::Table::new();
            for (key, value) in fields {
                table.insert(key, Item::Value(value));
            }
            if !comment.is_empty() {
                table.decor_mut().set_prefix(comment);
            }
            tables.push(table);
        }
        Item::Value(Value::Array(array)) => {
            let mut table = InlineTable::new();
            for (key, value) in fields {
                table.insert(key, value);
            }
            array.push(table);
        }
        _ => return Err(MnemeError::Config("`roots` is not a list".to_string())),
    }
    Ok(())
}

fn remove_entry(doc: &mut DocumentMut, name: &str) -> bool {
    let detached = match doc.get_mut("roots") {
        Some(Item::ArrayOfTables(tables)) => {
            let Some(index) = tables.iter().position(|t| is_named(t, name)) else {
                return false;
            };
            let prefix = tables.get(index).map(table_prefix).unwrap_or_default();
            let detached = detached_comments(&prefix);
            tables.remove(index);
            match tables.get_mut(index) {
                Some(next) if !detached.is_empty() => {
                    let rest = table_prefix(next);
                    let joined = format!("{detached}{}", rest.trim_start_matches('\n'));
                    next.decor_mut().set_prefix(joined);
                    return true;
                }
                Some(_) => return true,
                None => detached,
            }
        }
        Some(Item::Value(Value::Array(array))) => {
            let Some(index) = array
                .iter()
                .position(|v| v.as_inline_table().is_some_and(|t| is_named(t, name)))
            else {
                return false;
            };
            array.remove(index);
            return true;
        }
        _ => return false,
    };
    if !detached.is_empty() {
        let trailing = doc.trailing().as_str().unwrap_or("").to_string();
        doc.set_trailing(format!("{detached}{trailing}"));
    }
    true
}

fn table_prefix(table: &toml_edit::Table) -> String {
    table.decor().prefix().and_then(|p| p.as_str()).unwrap_or("").to_string()
}

/// The part of the text above an entry that a blank line separates from it, when it holds a
/// comment (for example the file header). Comments directly above the entry belong to it.
fn detached_comments(prefix: &str) -> String {
    let mut end = 0;
    let mut offset = 0;
    for line in prefix.split_inclusive('\n') {
        offset += line.len();
        if line.ends_with('\n') && line.trim().is_empty() {
            end = offset;
        }
    }
    let detached = &prefix[..end];
    if detached.contains('#') {
        detached.to_string()
    } else {
        String::new()
    }
}
