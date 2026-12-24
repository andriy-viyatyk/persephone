//! `edit` — exact string replacement (≈ Edit).
//!
//! CRLF and LF match each other. Only the replaced places change: their line breaks keep the
//! endings they had, and every other byte of the file stays.

use crate::error::{MnemeError, Result};

const BOM: char = '\u{feff}';

/// A text with CRLF turned into LF, and where that happened.
struct Normalized {
    text: String,
    /// Positions in `text` of the `\n` that lost a `\r`, ascending.
    removed: Vec<usize>,
}

impl Normalized {
    fn of(source: &str) -> Self {
        let mut text = String::with_capacity(source.len());
        let mut removed = Vec::new();
        for (i, part) in source.split("\r\n").enumerate() {
            if i > 0 {
                removed.push(text.len());
                text.push('\n');
            }
            text.push_str(part);
        }
        Self { text, removed }
    }

    /// The position in the source of a position in `text`.
    fn original(&self, at: usize) -> usize {
        at + self.removed.partition_point(|&r| r < at)
    }
}

/// The line endings of `span`, in order.
fn endings(span: &str) -> Vec<&'static str> {
    span.split_inclusive('\n')
        .filter(|line| line.ends_with('\n'))
        .map(|line| if line.ends_with("\r\n") { "\r\n" } else { "\n" })
        .collect()
}

/// The more frequent ending of the file; a tie goes to the first one.
fn main_ending(body: &str) -> &'static str {
    let all = endings(body);
    let crlf = all.iter().filter(|e| **e == "\r\n").count();
    match (crlf * 2).cmp(&all.len()) {
        std::cmp::Ordering::Greater => "\r\n",
        std::cmp::Ordering::Less => "\n",
        std::cmp::Ordering::Equal => all.first().copied().unwrap_or("\n"),
    }
}

/// Replace `old` with `new`. Errors if `old` is empty/absent, or — unless `replace_all` —
/// if `old` occurs more than once.
pub fn apply_edit(content: &str, old: &str, new: &str, replace_all: bool) -> Result<String> {
    let body = content.strip_prefix(BOM).unwrap_or(content);
    let old = Normalized::of(old.strip_prefix(BOM).unwrap_or(old)).text;
    let new = Normalized::of(new.strip_prefix(BOM).unwrap_or(new)).text;
    if old.is_empty() {
        return Err(MnemeError::EditNotFound);
    }
    let norm = Normalized::of(body);
    let found: Vec<usize> = norm.text.match_indices(&old).map(|(at, _)| at).collect();
    match found.len() {
        0 => return Err(MnemeError::EditNotFound),
        n if n > 1 && !replace_all => return Err(MnemeError::EditNotUnique(n)),
        _ => {}
    }

    let fallback = main_ending(body);
    let mut out = String::with_capacity(content.len());
    out.push_str(&content[..content.len() - body.len()]);
    let mut copied = 0;
    for at in found {
        let (start, end) = (norm.original(at), norm.original(at + old.len()));
        out.push_str(&body[copied..start]);
        let span = endings(&body[start..end]);
        for (i, line) in new.split('\n').enumerate() {
            if i > 0 {
                out.push_str(span.get(i - 1).or(span.last()).copied().unwrap_or(fallback));
            }
            out.push_str(line);
        }
        copied = end;
    }
    out.push_str(&body[copied..]);
    Ok(out)
}
