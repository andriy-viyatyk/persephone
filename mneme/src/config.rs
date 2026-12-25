//! Service configuration.
//!
//! The full config the service will eventually use is defined here; US-652 only acts on
//! `roots` (+ their `include`/`ignore` globs). Later tasks read the fields they own:
//! `model` (US-656/657), `transport` (US-655).
//!
//! Sources, in increasing precedence: built-in defaults → TOML file → `MNEME_`-prefixed
//! env vars → CLI flags (applied by the caller). Config-path precedence is resolved in
//! `main.rs`: `--config` flag → `$MNEME_CONFIG` → `dirs::config_dir()/persephone-mneme/mneme.toml`.
//! The `persephone-mneme` app-data base is intentionally specific (avoids clashing with any
//! third-party `mneme`); US-656's model-cache dir should use the same base.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use toml_edit::ImDocument;

use crate::error::{MnemeError, Result};
use crate::store::replace::replace_file;

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct Config {
    #[serde(default)]
    pub roots: Vec<RootConfig>,
    #[serde(default)]
    pub model: ModelConfig,
    #[serde(default)]
    pub transport: TransportConfig,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RootConfig {
    /// Root id used in `mneme://{name}/…` URIs (unique, normalized).
    pub name: String,
    /// Absolute OS path; must exist.
    pub folder: PathBuf,
    /// Include allowlist (default `["*.md"]`) — default-deny document selection.
    #[serde(default = "default_include")]
    pub include: Vec<String>,
    /// Extra gitignore-style ignore patterns (on top of the built-in defaults).
    #[serde(default)]
    pub ignore: Vec<String>,
}

pub fn default_include() -> Vec<String> {
    vec!["*.md".to_string()]
}

/// Embedding-model config — read by US-656/657, inert in US-652.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct ModelConfig {
    pub name: Option<String>,
    pub path: Option<PathBuf>,
    pub precision: Option<String>,
}

/// Transport config — single Streamable HTTP channel. The server listens on this computer only
/// (see [`listen_host`]) and has no authentication.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TransportConfig {
    #[serde(default = "default_bind")]
    pub bind: String,
    #[serde(default = "default_port")]
    pub port: u16,
    /// Accepted and without effect: there is no access token. The value is not kept.
    #[serde(default, skip_serializing)]
    pub token: Option<IgnoredAny>,
    /// Keys that Mneme does not know, for the warning at start.
    #[serde(flatten, skip_serializing)]
    pub unknown: BTreeMap<String, IgnoredAny>,
}

fn default_bind() -> String {
    "127.0.0.1".to_string()
}

fn default_port() -> u16 {
    7700
}

impl Default for TransportConfig {
    fn default() -> Self {
        Self {
            bind: default_bind(),
            port: default_port(),
            token: None,
            unknown: BTreeMap::new(),
        }
    }
}

/// Load config, merging an optional TOML file with `MNEME_`-prefixed env vars.
/// A missing file is not an error (defaults + env apply).
pub fn load(path: &Path) -> Result<Config> {
    use figment::providers::{Env, Format, Toml};

    let mut figment = figment::Figment::new();
    if path.exists() {
        // A syntax error is reported here, without the quote of the line (it can hold a secret).
        read_toml(path)?;
        figment = figment.merge(Toml::file(path));
    }
    figment = figment.merge(Env::prefixed("MNEME_"));
    figment
        .extract()
        .map_err(|e| MnemeError::Config(e.to_string()))
}

/// The parsed config file. The error of a syntax error is one line that names the file and the line.
fn read_toml(path: &Path) -> Result<ImDocument<String>> {
    let text = std::fs::read_to_string(path)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    ImDocument::parse(text.to_string()).map_err(|e| {
        let line = e
            .span()
            .map(|span| format!("line {}: ", line_of(text, span.start)))
            .unwrap_or_default();
        let reason = e.message().lines().collect::<Vec<_>>().join("; ");
        MnemeError::Config(format!("{}: {line}{reason}", path.display()))
    })
}

/// The number of the line that holds the byte at `offset`.
fn line_of(text: &str, offset: usize) -> usize {
    text.as_bytes()[..offset.min(text.len())]
        .iter()
        .filter(|&&byte| byte == b'\n')
        .count()
        + 1
}

/// The host to listen on when `bind` names this computer only: `localhost`, 127.0.0.0/8 or `::1`,
/// each also in brackets. Without the brackets.
pub fn loopback_host(bind: &str) -> Option<String> {
    let bare = bind
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(bind);
    if bare.eq_ignore_ascii_case("localhost") {
        return Some("localhost".to_string());
    }
    bare.parse::<std::net::IpAddr>()
        .ok()
        .filter(|ip| ip.is_loopback())
        .map(|ip| ip.to_string())
}

/// [`loopback_host`], or why Mneme does not start: `path` is the config file that may hold `bind`.
pub fn listen_host(path: &Path, bind: &str) -> Result<String> {
    if let Some(host) = loopback_host(bind) {
        return Ok(host);
    }
    let place = match bind_line(path, bind) {
        Some(line) => format!("Line {line} of {}", path.display()),
        None => "MNEME_TRANSPORT".to_string(),
    };
    Err(MnemeError::Config(format!(
        "Mneme listens only on this computer. {place} sets bind = \"{bind}\". \
         Set it to \"127.0.0.1\" or remove it."
    )))
}

/// The line of `[transport] bind` in the file, when the file is where `bind` came from.
fn bind_line(path: &Path, bind: &str) -> Option<usize> {
    let document = read_toml(path).ok()?;
    let item = document.get("transport")?.get("bind")?;
    (item.as_str() == Some(bind))
        .then(|| line_of(document.raw(), item.span().map_or(0, |s| s.start)))
}

/// Replace the text of the config file. The only writer is [`crate::roots`].
pub(crate) fn write_file(path: &Path, text: &str) -> Result<()> {
    replace_file(path, text.as_bytes())?;
    Ok(())
}

/// Standalone default config path: `<os-config-dir>/persephone-mneme/mneme.toml`.
pub fn default_config_path() -> PathBuf {
    dirs::config_dir()
        .map(|d| d.join("persephone-mneme").join("mneme.toml"))
        .unwrap_or_else(|| PathBuf::from("mneme.toml"))
}
