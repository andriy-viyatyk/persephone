//! `{root}/{path}` address parsing and the one check of a path segment.
//!
//! Every document address is `{root}/{path-within-root}`, matching the resource URI
//! `mneme://{root}/{path}`. Parsing only refuses what no file may be called; where a path really
//! leads is decided by [`super::resolve`].

use std::fmt;

use crate::error::{MnemeError, Result};

use super::replace::is_temp_name;

/// A place to look in: a whole root (`rel` empty) or a path inside one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeAddress {
    pub root: String,
    /// `/`-joined, without empty segments.
    pub rel: String,
}

/// A file or folder inside a root: `rel` is never empty, so no tool takes a whole root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocAddress {
    pub root: String,
    pub rel: String,
}

impl ScopeAddress {
    pub fn parse(s: &str) -> Result<Self> {
        let invalid = |reason| MnemeError::InvalidAddress(s.to_string(), reason);
        // Not trimmed: a trailing space is part of a name and must be seen.
        if s.trim().is_empty() {
            return Err(invalid("empty"));
        }
        // On Linux `\` is a legal name character.
        let norm = if cfg!(windows) { s.replace('\\', "/") } else { s.to_string() };
        let (root, rest) = norm.split_once('/').unwrap_or((&norm, ""));
        if root.is_empty() {
            return Err(invalid("empty root"));
        }
        let mut segments = Vec::new();
        for segment in rest.split('/').filter(|s| !s.is_empty()) {
            check_segment(segment).map_err(invalid)?;
            segments.push(segment);
        }
        Ok(Self { root: root.to_string(), rel: segments.join("/") })
    }
}

impl DocAddress {
    pub fn parse(s: &str) -> Result<Self> {
        let ScopeAddress { root, rel } = ScopeAddress::parse(s)?;
        if rel.is_empty() {
            return Err(MnemeError::InvalidAddress(
                s.to_string(),
                "names a whole root: give a path inside it; remove_root stops indexing a root and keeps its files",
            ));
        }
        Ok(Self { root, rel })
    }
}

fn show(f: &mut fmt::Formatter<'_>, root: &str, rel: &str) -> fmt::Result {
    match rel {
        "" => f.write_str(root),
        _ => write!(f, "{root}/{rel}"),
    }
}

impl fmt::Display for ScopeAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        show(f, &self.root, &self.rel)
    }
}

impl fmt::Display for DocAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        show(f, &self.root, &self.rel)
    }
}

/// Why `segment` cannot be the name of a file or folder that Mneme addresses.
pub fn check_segment(segment: &str) -> std::result::Result<(), &'static str> {
    if segment == "." || segment == ".." {
        return Err("path traversal not allowed");
    }
    if segment.contains('\0') {
        return Err("a NUL character is not allowed");
    }
    if segment.eq_ignore_ascii_case(".mneme") {
        return Err(".mneme is reserved for the index");
    }
    if is_temp_name(segment) {
        return Err("this name is reserved for temporary files");
    }
    if cfg!(windows) {
        if segment.contains(':') {
            return Err("':' is not allowed in a name");
        }
        if segment.ends_with('.') || segment.ends_with(' ') {
            return Err("a name cannot end with a dot or a space");
        }
        // The OS decides which names are devices; the list differs between Windows versions.
        let probe = std::path::Path::new("C:\\").join(segment);
        if std::path::absolute(&probe).map_or(true, |real| real != probe) {
            return Err("this is a device name");
        }
    }
    Ok(())
}
