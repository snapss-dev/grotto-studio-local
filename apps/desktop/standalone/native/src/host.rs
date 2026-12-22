//! The program behind the window: Node running host.cjs, started on its own
//! thread so the window is on screen from the first moment.

use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use url::Url;

/// After an install or an update, a virus scanner can hold a new program for half a minute.
const PATIENCE: Duration = Duration::from_secs(120);
/// What a closing host gets to stop a build and save its projects.
const GOODBYE: Duration = Duration::from_secs(6);

pub enum News {
    /// The address of the app's page.
    Ready(Url),
    /// It did not start, or it ended while the window was open. Says what is known about why.
    Stopped(String),
}

#[derive(Default)]
struct Running {
    child: Option<Child>,
    /// Which start this is. What an earlier one still has to say no longer counts.
    start: u64,
}

pub struct Host {
    resources: PathBuf,
    data: PathBuf,
    running: Arc<Mutex<Running>>,
}

impl Host {
    pub fn new(resources: PathBuf, data: PathBuf) -> Self {
        Self {
            resources,
            data,
            running: Arc::default(),
        }
    }

    fn log(&self) -> PathBuf {
        self.data.join("startup.log")
    }

    fn spawn(&self, entry: &str) -> std::io::Result<Child> {
        let mut command = Command::new(self.resources.join(if cfg!(windows) { "node.exe" } else { "node" }));
        command
            .arg(self.resources.join("host.cjs"))
            .current_dir(&self.resources)
            .env("GROTTO_CLIENT_DATA", &self.data)
            .env("GROTTO_CLIENT_ENTRY", entry)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("ELECTRON_RUN_AS_NODE")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(File::create(self.log())?);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const NO_CONSOLE: u32 = 0x0800_0000;
            command.creation_flags(NO_CONSOLE);
        }
        command.spawn()
    }

    /// Starts the host and reports back from another thread: once when its page can be opened, once if it stops.
    pub fn start(&self, entry: &str, tell: impl Fn(News) + Send + 'static) {
        self.stop();
        let mut running = self.running.lock().unwrap();
        running.start += 1;
        let start = running.start;
        let stdout = match self.spawn(entry) {
            Ok(mut child) => {
                let stdout = child.stdout.take();
                running.child = Some(child);
                stdout
            }
            Err(error) => {
                let program = self.resources.display();
                return tell(News::Stopped(format!("Studio's own program in {program} did not start: {error}")));
            }
        };
        drop(running);

        let shared = self.running.clone();
        let current = move || {
            let running = shared.lock().unwrap();
            running.start == start && running.child.is_some()
        };
        let (opened, waiting) = std::sync::mpsc::channel::<()>();
        let shared = self.running.clone();
        std::thread::spawn(move || {
            if waiting.recv_timeout(PATIENCE) == Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
                let mut running = shared.lock().unwrap();
                if running.start == start
                    && let Some(child) = &mut running.child
                {
                    let _ = child.kill();
                }
            }
        });
        let log = self.log();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout.expect("the host was started with an output"));
            let mut line = String::new();
            let mut wrong = String::new();
            if reader.by_ref().take(2048).read_line(&mut line).is_ok_and(|bytes| bytes > 0) {
                match page_address(&line) {
                    Some(url) if current() => tell(News::Ready(url)),
                    Some(_) => {}
                    None => wrong = "Studio's own program gave no address for its page.\n".into(),
                }
            }
            drop(opened);
            if wrong.is_empty() {
                // Its output ends when it does.
                let _ = std::io::copy(&mut reader, &mut std::io::sink());
            }
            if current() {
                tell(News::Stopped(wrong + &last_lines(&log)));
            }
        });
    }

    /// Ends the host. Closing its input lets it stop a running build and close its projects first.
    pub fn stop(&self) {
        let Some(mut child) = self.running.lock().unwrap().child.take() else {
            return;
        };
        drop(child.stdin.take());
        let deadline = Instant::now() + GOODBYE;
        while matches!(child.try_wait(), Ok(None)) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        if matches!(child.try_wait(), Ok(None)) {
            let _ = child.kill();
        }
        let _ = child.wait();
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        self.stop();
    }
}

fn page_address(line: &str) -> Option<Url> {
    let info: serde_json::Value = serde_json::from_str(line).ok()?;
    let url = Url::parse(info["url"].as_str()?).ok()?;
    let local = url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port().is_some();
    local.then_some(url)
}

/// The end of the host's own error output, which says why it stopped.
fn last_lines(log: &std::path::Path) -> String {
    let text = fs::read(log).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default();
    let lines: Vec<&str> = text.trim_end().lines().collect();
    let shown = lines[lines.len().saturating_sub(40)..].join("\n");
    if shown.is_empty() { "It stopped without saying why.".into() } else { shown }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_page_on_this_computer_is_opened() {
        let open = |url: &str| page_address(&format!("{{\"url\":\"{url}\"}}\n")).is_some();
        assert!(open("http://127.0.0.1:50123/studio/abc/"));
        for other in ["https://127.0.0.1:50123/", "http://127.0.0.1/", "http://localhost:50123/", "http://evil.example:80/", "file:///c:/"] {
            assert!(!open(other), "{other}");
        }
        assert!(page_address("not json").is_none());
    }

    #[test]
    fn the_details_are_the_end_of_the_log() {
        let folder = std::env::temp_dir().join(format!("studio-log-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let log = folder.join("startup.log");
        assert_eq!(last_lines(&log), "It stopped without saying why.");
        fs::write(&log, (0..100).map(|line| format!("line {line}\n")).collect::<String>()).unwrap();
        let shown = last_lines(&log);
        assert!(shown.starts_with("line 60\n") && shown.ends_with("line 99"));
        fs::remove_dir_all(folder).unwrap();
    }
}
