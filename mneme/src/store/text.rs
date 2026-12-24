//! The one answer to "is this text?".

#[derive(Debug, PartialEq, Eq)]
pub enum Decoded<'a> {
    /// The only text that `read` shows and `edit` changes.
    Utf8(&'a str),
    /// No NUL, but not UTF-8: a text in another encoding.
    OtherEncoding,
    /// Has a NUL: binary files, and UTF-16.
    Binary,
}

pub fn decode_text(bytes: &[u8]) -> Decoded<'_> {
    if bytes.contains(&0) {
        return Decoded::Binary;
    }
    std::str::from_utf8(bytes).map_or(Decoded::OtherEncoding, Decoded::Utf8)
}
