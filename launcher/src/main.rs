// persephone-launcher: Fast entry point for file/URL opening.
//
// It only finds Persephone: what an argument means is decided by the app (parseLaunchArguments).
//
// Protocol on the profile's named pipe:
//   SHOW\nEND\n                                  — bring the window to front (no arguments)
//   ARGS {"cwd":"…","args":["…"]}\nEND\n          — the arguments as typed, pure ASCII JSON
// The app answers OK\n to ARGS when it has taken the line. No answer (an older app closes the connection) or no
// pipe: persephone.exe is started with the same arguments, and hands them to a running instance by itself.

#![windows_subsystem = "windows"]

use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

const DETACHED_PROCESS: u32 = 0x00000008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
const ASFW_ANY: u32 = 0xFFFFFFFF;
/// How long the app has to answer. After it the app is busy and has the message.
const ANSWER_LIMIT: Duration = Duration::from_secs(5);

#[link(name = "user32")]
extern "system" {
    fn AllowSetForegroundWindow(process_id: u32) -> i32;
}

/// Grant any process permission to steal foreground focus.
/// The launcher is the foreground app (just launched by Explorer),
/// so Windows allows it to pass this right to persephone.
fn allow_foreground() {
    unsafe {
        AllowSetForegroundWindow(ASFW_ANY);
    }
}

fn get_pipe_path(profile: Option<&str>) -> String {
    let username = env::var("USERNAME").unwrap_or_else(|_| "unknown".to_string());
    format!(
        r"\\.\pipe\persephone-{}{}",
        username,
        profile.map(|name| format!("-{}", name)).unwrap_or_default()
    )
}

#[derive(Default)]
struct Launch {
    profile: Option<String>,
    profile_dir: Option<String>,
    /// Everything but the profile options, safe to put on a command line.
    args: Vec<OsString>,
}

/// An argument that starts like a switch and is no known option is a file name: Chromium must not read it as a switch.
/// `-name` becomes `.\-name`; the rooted `/name` becomes `\name`, the same path.
fn file_argument(arg: &OsStr) -> OsString {
    let text = arg.to_string_lossy();
    if text.starts_with('-')
        && text != "--board"
        && !(text.starts_with("--board=") && text.len() > "--board=".len())
    {
        let mut name = OsString::from(r".\");
        name.push(arg);
        name
    } else if text.starts_with('/') {
        let mut units: Vec<u16> = arg.encode_wide().collect();
        units[0] = u16::from(b'\\');
        std::os::windows::ffi::OsStringExt::from_wide(&units)
    } else {
        arg.to_os_string()
    }
}

/// `None`: a bad profile option. The original arguments go to persephone.exe, which shows the error.
fn parse_options(args: &[OsString]) -> Option<Launch> {
    let mut launch = Launch::default();
    let mut rest = Vec::new();
    let mut remaining = args.iter();
    while let Some(arg) = remaining.next() {
        let text = arg.to_string_lossy();
        if text == "--profile" || text.starts_with("--profile=") {
            let value = match text.strip_prefix("--profile=") {
                Some(value) => value.to_ascii_lowercase(),
                None => remaining.next()?.to_string_lossy().to_ascii_lowercase(),
            };
            let valid = !value.is_empty()
                && value.len() <= 32
                && value != "default"
                && value
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-');
            if launch.profile.is_some() || !valid {
                return None;
            }
            launch.profile = Some(value);
        } else if text == "--profile-dir" || text.starts_with("--profile-dir=") {
            let value = match text.strip_prefix("--profile-dir=") {
                Some(value) => value.to_string(),
                None => remaining.next()?.to_string_lossy().to_string(),
            };
            if launch.profile_dir.is_some() || value.is_empty() || value.starts_with("--") {
                return None;
            }
            launch.profile_dir = Some(
                std::path::absolute(value)
                    .ok()?
                    .to_string_lossy()
                    .to_string(),
            );
        } else {
            rest.push(arg);
        }
    }
    if launch.profile_dir.is_some() && launch.profile.is_none() {
        return None;
    }

    // `--board x` is attached: Chromium moves switches ahead of values in the command line a running instance
    // receives, which would separate an option from its value.
    let mut rest = rest.into_iter().peekable();
    while let Some(arg) = rest.next() {
        if arg == "--board" && rest.peek().is_some() {
            let mut attached = OsString::from("--board=");
            attached.push(rest.next()?);
            launch.args.push(attached);
        } else {
            launch.args.push(file_argument(arg));
        }
    }
    Some(launch)
}

/// Pure ASCII, so no file name can break the line. UTF-16 units are written as they are, lone surrogates too.
fn push_json_string(out: &mut String, value: &OsStr) {
    out.push('"');
    for unit in value.encode_wide() {
        match unit {
            0x22 | 0x5c => {
                out.push('\\');
                out.push(char::from(unit as u8));
            }
            0x20..=0x7e => out.push(char::from(unit as u8)),
            _ => out.push_str(&format!("\\u{unit:04x}")),
        }
    }
    out.push('"');
}

fn args_message(cwd: &OsStr, args: &[OsString]) -> String {
    let mut message = String::from("ARGS {\"cwd\":");
    push_json_string(&mut message, cwd);
    message.push_str(",\"args\":[");
    for (index, arg) in args.iter().enumerate() {
        if index > 0 {
            message.push(',');
        }
        push_json_string(&mut message, arg);
    }
    message.push_str("]}\nEND\n");
    message
}

fn send_show(pipe_path: &str) -> io::Result<()> {
    fs::OpenOptions::new()
        .write(true)
        .open(pipe_path)?
        .write_all(b"SHOW\nEND\n")
}

/// True when the app has the message: it answered, or it is too busy to answer within the limit.
/// False (no pipe, a failed write, closed without an answer) means that nothing was opened.
fn send_args(pipe_path: &str, message: String) -> bool {
    let Ok(mut pipe) = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(pipe_path)
    else {
        return false;
    };
    // A read of a pipe handle cannot time out, so a thread does the exchange; the process exit ends it.
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut answer = [0u8; 3];
        let taken = pipe.write_all(message.as_bytes()).is_ok()
            && pipe.read_exact(&mut answer).is_ok()
            && &answer == b"OK\n";
        let _ = sender.send(taken);
    });
    receiver.recv_timeout(ANSWER_LIMIT).unwrap_or(true)
}

/// persephone.exe is in the same directory as the launcher. The child inherits the current folder.
fn spawn_persephone(args: &[OsString]) {
    let launcher_path = env::current_exe().unwrap_or_default();
    let launcher_dir = launcher_path.parent().unwrap_or_else(|| Path::new("."));
    // We don't care if spawn fails — nothing we can do about it
    let _ = Command::new(launcher_dir.join("persephone.exe"))
        .args(args)
        .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
        .spawn();
}

fn main() {
    let original: Vec<OsString> = env::args_os().skip(1).collect();
    let Some(mut launch) = parse_options(&original) else {
        spawn_persephone(&original);
        return;
    };
    let pipe_path = get_pipe_path(launch.profile.as_deref());
    allow_foreground();
    let taken = if launch.args.is_empty() {
        send_show(&pipe_path).is_ok()
    } else {
        let cwd = env::current_dir().unwrap_or_default();
        send_args(&pipe_path, args_message(cwd.as_os_str(), &launch.args))
    };
    if !taken {
        if let Some(name) = &launch.profile {
            launch.args.push(format!("--profile={name}").into());
        }
        if let Some(dir) = &launch.profile_dir {
            launch.args.push(format!("--profile-dir={dir}").into());
        }
        spawn_persephone(&launch.args);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn os(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    #[test]
    fn options_are_split_and_switch_like_names_are_protected() {
        let launch = parse_options(&os(&[
            "--board",
            "--profile",
            "Dev",
            "x",
            "-a.txt",
            "/b",
            "--board=y",
        ]))
        .unwrap();
        assert_eq!(launch.profile.as_deref(), Some("dev"));
        assert_eq!(
            launch.args,
            os(&["--board=x", r".\-a.txt", r"\b", "--board=y"])
        );
        assert_eq!(
            parse_options(&os(&["--board"])).unwrap().args,
            os(&["--board"])
        );
        assert_eq!(
            parse_options(&os(&["//s/h/x"])).unwrap().args,
            os(&[r"\/s/h/x"])
        );
        assert!(parse_options(&os(&["--profile", "default"])).is_none());
        assert!(parse_options(&os(&["--profile-dir", "d"])).is_none());
    }

    #[test]
    fn the_message_is_ascii_json() {
        assert_eq!(
            args_message(OsStr::new(r"C:\a"), &os(&["q\"\n\u{0456}\u{1F642}"])),
            "ARGS {\"cwd\":\"C:\\\\a\",\"args\":[\"q\\\"\\u000a\\u0456\\ud83d\\ude42\"]}\nEND\n"
        );
    }
}
