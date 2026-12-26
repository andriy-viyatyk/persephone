//! `mneme serve` as its own process: how it ends with the program that started it, and which
//! addresses it listens on. Every run has its own config file, an empty model folder, no roots and
//! a port that was free a moment before.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const LIMIT: Duration = Duration::from_secs(10);

struct Mneme {
    child: Child,
    ready: Receiver<String>,
    stderr: Option<JoinHandle<String>>,
}

impl Drop for Mneme {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Mneme {
    /// The port of the readiness line.
    fn port(&mut self) -> u16 {
        match self.ready.recv_timeout(LIMIT) {
            Ok(line) => {
                assert!(line.starts_with("listening on "), "{line}");
                line.rsplit(':')
                    .next()
                    .unwrap()
                    .trim()
                    .parse()
                    .expect(&line)
            }
            Err(_) => {
                let _ = self.child.kill();
                panic!("no readiness line; stderr:\n{}", self.stderr_text());
            }
        }
    }

    fn exit(&mut self) -> ExitStatus {
        let end = Instant::now() + LIMIT;
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status;
            }
            assert!(Instant::now() < end, "mneme did not exit");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// All of stderr; only after the process ended.
    fn stderr_text(&mut self) -> String {
        self.stderr.take().unwrap().join().unwrap()
    }

    /// Stop the process and return what it wrote to stderr.
    fn kill(&mut self) -> String {
        let _ = self.child.kill();
        let _ = self.child.wait();
        self.stderr_text()
    }
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

/// `mneme serve` with `transport` as the body of `[transport]`.
fn start(name: &str, transport: &str, args: &[&str], stdin: Stdio, env: &[(&str, &str)]) -> Mneme {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
        .join("serve_process")
        .join(name);
    let models = dir.join("models");
    std::fs::create_dir_all(&models).unwrap();
    let config = dir.join("mneme.toml");
    let text = format!(
        "[model]\npath = '{}'\n\n[transport]\n{transport}\n",
        models.display()
    );
    std::fs::write(&config, text).unwrap();

    let mut command = Command::new(env!("CARGO_BIN_EXE_mneme"));
    for key in [
        "MNEME_TRANSPORT",
        "MNEME_ROOTS",
        "MNEME_MODEL",
        "MNEME_CONFIG",
        "RUST_LOG",
    ] {
        command.env_remove(key);
    }
    let mut child = command
        .args(["serve", "--port", &free_port().to_string(), "--config"])
        .arg(&config)
        .args(args)
        .envs(env.iter().copied())
        .stdin(stdin)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();

    let stdout = child.stdout.take().unwrap();
    let (send, ready) = channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let _ = send.send(line);
        }
    });
    let mut pipe = child.stderr.take().unwrap();
    let stderr = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = pipe.read_to_string(&mut text);
        text
    });
    Mneme {
        child,
        ready,
        stderr: Some(stderr),
    }
}

/// The status line of the answer to `initialize`.
fn initialize(host: &str, port: u16) -> String {
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}"#;
    let authority = if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    let mut stream = TcpStream::connect((host, port)).unwrap();
    stream.set_read_timeout(Some(LIMIT)).unwrap();
    let request = format!(
        "POST /mcp HTTP/1.1\r\nHost: {authority}:{port}\r\nAccept: application/json, text/event-stream\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len(),
    );
    stream.write_all(request.as_bytes()).unwrap();
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).unwrap();
    line.trim().to_string()
}

#[test]
fn exit_with_parent_ends_at_the_end_of_input() {
    let mut mneme = start("flag", "", &["--exit-with-parent"], Stdio::piped(), &[]);
    mneme.port();
    drop(mneme.child.stdin.take());
    let status = mneme.exit();
    assert_eq!(status.code(), Some(0), "{}", mneme.stderr_text());
}

#[test]
fn exit_with_parent_ends_by_itself_without_a_parent_pipe() {
    let mut mneme = start("flag-null", "", &["--exit-with-parent"], Stdio::null(), &[]);
    let status = mneme.exit();
    assert_eq!(status.code(), Some(0), "{}", mneme.stderr_text());
}

#[test]
fn without_the_flag_the_end_of_input_changes_nothing() {
    let mut mneme = start("no-flag", "", &[], Stdio::piped(), &[]);
    let port = mneme.port();
    drop(mneme.child.stdin.take());
    std::thread::sleep(Duration::from_secs(3));
    assert!(mneme.child.try_wait().unwrap().is_none(), "mneme ended");
    assert_eq!(initialize("127.0.0.1", port), "HTTP/1.1 200 OK");
}

/// The last line of stderr of a start that must fail.
fn refusal(mut mneme: Mneme) -> String {
    let status = mneme.exit();
    let text = mneme.stderr_text();
    assert!(!status.success(), "{text}");
    text.lines().last().unwrap_or_default().to_string()
}

#[test]
fn a_network_address_in_the_file_is_refused_with_the_line() {
    // A documentation address: nothing can listen on it.
    let line = refusal(start(
        "refused",
        "bind = \"192.0.2.1\"",
        &[],
        Stdio::null(),
        &[],
    ));
    assert!(line.starts_with("error: "), "{line}");
    assert!(line.contains("listens only on this computer"), "{line}");
    assert!(line.contains("Line 5 of "), "{line}");
    assert!(line.contains("mneme.toml"), "{line}");
}

#[test]
fn a_network_address_in_the_environment_is_refused() {
    let env = [("MNEME_TRANSPORT", "{bind=\"192.0.2.1\"}")];
    let line = refusal(start("refused-env", "", &[], Stdio::null(), &env));
    assert!(
        line.contains("MNEME_TRANSPORT sets bind = \"192.0.2.1\""),
        "{line}"
    );
}

#[test]
fn a_syntax_error_does_not_quote_the_file() {
    let line = refusal(start(
        "syntax",
        "token = \"not-to-be-shown",
        &[],
        Stdio::null(),
        &[],
    ));
    assert!(line.starts_with("error: "), "{line}");
    assert!(line.contains("line 5"), "{line}");
    assert!(!line.contains("not-to-be-shown"), "{line}");
}

fn answers_on(name: &str, bind: &str, host: &str) {
    let mut mneme = start(name, &format!("bind = \"{bind}\""), &[], Stdio::null(), &[]);
    let port = mneme.port();
    assert_eq!(initialize(host, port), "HTTP/1.1 200 OK");
}

#[test]
fn ipv6_loopback_in_brackets_answers() {
    if TcpListener::bind("[::1]:0").is_err() {
        eprintln!("skipped: no IPv6 loopback on this machine");
        return;
    }
    answers_on("ipv6", "[::1]", "::1");
}

#[cfg(any(windows, target_os = "linux"))]
#[test]
fn another_loopback_address_answers() {
    answers_on("other-loopback", "127.0.0.2", "127.0.0.2");
}

#[test]
fn a_token_and_an_unknown_key_start_with_warnings() {
    let mut mneme = start("token", "token = 5\nbnd = \"x\"", &[], Stdio::null(), &[]);
    mneme.port();
    let text = mneme.kill();
    assert!(text.contains("has no effect"), "{text}");
    assert!(text.contains("unknown key `[transport] bnd`"), "{text}");
}

#[test]
fn only_addresses_of_this_computer_are_loopback_hosts() {
    use persephone_mneme::config::loopback_host;

    for bind in [
        "0.0.0.0",
        "::",
        "10.0.0.1",
        "example.com",
        "::ffff:127.0.0.1",
        "127.1",
        "",
    ] {
        assert_eq!(loopback_host(bind), None, "{bind}");
    }
    for (bind, host) in [
        ("127.0.0.1", "127.0.0.1"),
        ("127.255.0.1", "127.255.0.1"),
        ("LOCALHOST", "localhost"),
        ("[::1]", "::1"),
        ("0:0:0:0:0:0:0:1", "::1"),
    ] {
        assert_eq!(loopback_host(bind).as_deref(), Some(host), "{bind}");
    }
}
