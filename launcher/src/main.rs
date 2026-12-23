// persephone-launcher: Fast entry point for file/URL opening.
//
// When persephone is running, sends arguments via Named Pipe and exits instantly.
// When not running, spawns persephone.exe with the arguments.
//
// Protocol:
//   SHOW\n                          — bring existing window to front
//   OPEN <absolute-path-or-url>\n   — open a file or URL
//   DIFF <absolute-path1>\t<absolute-path2>\n — open diff comparison
//   END\n                           — signal end of messages
//
// Usage:
//   persephone-launcher.exe                   (no args: show or launch)
//   persephone-launcher.exe <file-or-url> ...
//   persephone-launcher.exe diff <file1> <file2>

#![windows_subsystem = "windows"]

use std::env;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::os::windows::process::CommandExt;

const DETACHED_PROCESS: u32 = 0x00000008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
const ASFW_ANY: u32 = 0xFFFFFFFF;

#[link(name = "user32")]
extern "system" {
    fn AllowSetForegroundWindow(process_id: u32) -> i32;
}

/// Grant any process permission to steal foreground focus.
/// The launcher is the foreground app (just launched by Explorer),
/// so Windows allows it to pass this right to persephone.
fn allow_foreground() {
    unsafe { AllowSetForegroundWindow(ASFW_ANY); }
}

fn get_pipe_path(profile: Option<&str>) -> String {
    let username = env::var("USERNAME").unwrap_or_else(|_| "unknown".to_string());
    format!(r"\\.\pipe\persephone-{}{}", username, profile.map(|name| format!("-{}", name)).unwrap_or_default())
}

fn is_url(arg: &str) -> bool {
    arg.starts_with("http://") || arg.starts_with("https://")
}

fn resolve_path(arg: &str) -> String {
    if is_url(arg) {
        return arg.to_string();
    }

    let path = Path::new(arg);
    if path.is_absolute() {
        return arg.to_string();
    }

    // Resolve relative path against current working directory
    match env::current_dir() {
        Ok(cwd) => {
            let resolved = cwd.join(path);
            // Use canonicalize to resolve . and .. components
            match fs::canonicalize(&resolved) {
                Ok(canonical) => canonical.to_string_lossy().to_string(),
                // If canonicalize fails (file doesn't exist yet), use the joined path
                Err(_) => resolved.to_string_lossy().to_string(),
            }
        }
        Err(_) => arg.to_string(),
    }
}

/// Strip the \\?\ prefix that canonicalize adds on Windows
fn clean_path(path: String) -> String {
    if let Some(stripped) = path.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        path
    }
}

fn resolve_arg(arg: &str) -> String {
    clean_path(resolve_path(arg))
}

fn try_send_via_pipe(pipe_path: &str, messages: &str) -> io::Result<()> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .open(pipe_path)?;

    file.write_all(messages.as_bytes())?;
    file.flush()?;

    Ok(())
}

fn get_exe_path() -> PathBuf {
    // persephone.exe is in the same directory as the launcher
    let launcher_path = env::current_exe().unwrap_or_default();
    let launcher_dir = launcher_path.parent().unwrap_or_else(|| Path::new("."));
    launcher_dir.join("persephone.exe")
}

fn spawn_electron(args: &[String]) {
    let exe_path = get_exe_path();

    let mut cmd = Command::new(&exe_path);
    cmd.args(args);

    // Set CWD so Electron's second-instance handler can resolve relative paths
    if let Ok(cwd) = env::current_dir() {
        cmd.current_dir(cwd);
    }

    // Detach the child process so the launcher can exit immediately
    cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);

    // We don't care if spawn fails — nothing we can do about it
    let _ = cmd.spawn();
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut raw_args = Vec::new();
    let mut profile: Option<String> = None;
    let mut profile_dir: Option<String> = None;
    let mut index = 0;
    while index < args.len() {
        let arg = &args[index];
        if arg == "--profile" || arg.starts_with("--profile=") {
            let value = if arg == "--profile" { index += 1; args.get(index).map(String::as_str) } else { Some(&arg[10..]) };
            let normalized = value.unwrap_or("").to_ascii_lowercase();
            if profile.is_some() || normalized.is_empty() || normalized.len() > 32 || normalized == "default" || !normalized.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-') {
                spawn_electron(&args);
                return;
            }
            profile = Some(normalized);
        } else if arg == "--profile-dir" || arg.starts_with("--profile-dir=") {
            let value = if arg == "--profile-dir" { index += 1; args.get(index).map(String::as_str) } else { Some(&arg["--profile-dir=".len()..]) };
            if profile_dir.is_some() || value.is_none() || value == Some("") || value.is_some_and(|value| value.starts_with("--")) {
                spawn_electron(&args);
                return;
            }
            let absolute = match std::path::absolute(value.unwrap()) {
                Ok(path) => path.to_string_lossy().to_string(),
                Err(_) => {
                    spawn_electron(&args);
                    return;
                }
            };
            profile_dir = Some(absolute);
        } else if arg.len() > "--board=".len() && arg.starts_with("--board=") {
            raw_args.push("--board".to_string());
            raw_args.push(arg["--board=".len()..].to_string());
        } else { raw_args.push(arg.clone()); }
        index += 1;
    }
    if profile_dir.is_some() && profile.is_none() {
        spawn_electron(&args);
        return;
    }
    // Only attached values: Chromium moves switches ahead of values in the command line a running
    // instance receives, which would separate an option from its value.
    let spawn = |operands: &[String]| {
        let mut args = operands.to_vec();
        if let Some(name) = &profile { args.push(format!("--profile={name}")); }
        if let Some(dir) = &profile_dir { args.push(format!("--profile-dir={dir}")); }
        spawn_electron(&args);
    };

    if raw_args.is_empty() {
        // No arguments — try to bring existing instance to front via pipe
        let pipe_path = get_pipe_path(profile.as_deref());
        allow_foreground();
        if try_send_via_pipe(&pipe_path, "SHOW\nEND\n").is_ok() {
            return; // Existing instance activated
        }
        // No running instance — launch the app
        spawn(&[]);
        return;
    }

    // Preserve operand order and resolve paths against the caller's directory.
    let mut message = String::new();
    let mut index = 0;
    while index < raw_args.len() {
        let arg = &raw_args[index];
        if arg == "--board" && index + 1 < raw_args.len() {
            message.push_str(&format!("BOARD {}\n", resolve_arg(&raw_args[index + 1])));
            index += 2;
        } else if index == 0 && arg.eq_ignore_ascii_case("diff") && index + 2 < raw_args.len() {
            message.push_str(&format!("DIFF {}\t{}\n", resolve_arg(&raw_args[index + 1]), resolve_arg(&raw_args[index + 2])));
            index += 3;
        } else {
            message.push_str(&format!("OPEN {}\n", resolve_arg(arg)));
            index += 1;
        }
    }
    message.push_str("END\n");
    let pipe_path = get_pipe_path(profile.as_deref());
    allow_foreground();
    if try_send_via_pipe(&pipe_path, &message).is_err() {
        // Cold start: resolve operands against the caller's directory, keeping the keywords.
        let mut resolved = Vec::new();
        let mut i = 0;
        while i < raw_args.len() {
            let arg = &raw_args[i];
            if arg == "--board" && i + 1 < raw_args.len() {
                resolved.push(format!("--board={}", resolve_arg(&raw_args[i + 1])));
                i += 2;
                continue;
            }
            let keyword = arg == "--board" || (i == 0 && arg.eq_ignore_ascii_case("diff"));
            resolved.push(if keyword { arg.clone() } else { resolve_arg(arg) });
            i += 1;
        }
        spawn(&resolved);
    }
}
