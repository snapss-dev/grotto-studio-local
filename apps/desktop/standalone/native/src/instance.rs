//! One Studio at a time. A second start asks the first one for its window and ends.

use std::fs::{self, File};
use std::hash::{BuildHasher, RandomState};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Longer than Studio takes to close, so a start right after closing opens it again.
const PATIENCE: Duration = Duration::from_secs(12);

/// Held by the Studio that is open. Windows and Unix let go of the lock when the program ends, however it ends.
pub struct Instance {
    _lock: File,
    address: PathBuf,
}

/// A name nobody can guess, from the random keys the standard library gets from the system.
pub fn secret() -> String {
    let random = RandomState::new();
    format!("{:016x}{:016x}", random.hash_one(1), random.hash_one(2))
}

/// Takes the lock, or hands this start to the Studio that has it (`None`).
pub fn claim(data: &Path, worlds: bool) -> std::io::Result<Option<Instance>> {
    let lock = File::options().create(true).truncate(false).write(true).open(data.join("client.lock"))?;
    let address = data.join("window.json");
    let deadline = Instant::now() + PATIENCE;
    loop {
        match fs2::FileExt::try_lock_exclusive(&lock) {
            Ok(()) => return Ok(Some(Instance { _lock: lock, address })),
            Err(error) if error.kind() == fs2::lock_contended_error().kind() || error.raw_os_error() == fs2::lock_contended_error().raw_os_error() => {}
            Err(error) => return Err(error),
        }
        if hand_over(&address, worlds).is_some() {
            return Ok(None);
        }
        if Instant::now() > deadline {
            return Err(std::io::Error::other("Studio is already open, but its window did not answer. Close it and try again."));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn hand_over(address: &Path, worlds: bool) -> Option<()> {
    let (port, key): (u16, String) = serde_json::from_slice(&fs::read(address).ok()?).ok()?;
    let mut stream = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), Duration::from_millis(500)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(1))).ok()?;
    writeln!(stream, "{} {key}", if worlds { "worlds" } else { "focus" }).ok()?;
    // The answer tells this program that a Studio took the request, not something else on a reused port.
    let mut answer = String::new();
    BufReader::new(stream.take(16)).read_line(&mut answer).ok()?;
    (answer.trim() == "ok").then_some(())
}

impl Instance {
    /// Listens for later starts. `tell` hears whether one asked for Worlds.
    pub fn listen(&self, tell: impl Fn(bool) + Send + 'static) -> std::io::Result<()> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let key = secret();
        let mut options = File::options();
        options.create(true).truncate(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        serde_json::to_writer(options.open(&self.address)?, &(listener.local_addr()?.port(), &key))?;
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
                let mut line = String::new();
                let read = BufReader::new((&stream).take(256)).read_line(&mut line);
                if read.is_ok()
                    && let Some((action, given)) = line.trim().split_once(' ')
                    && given == key
                    && matches!(action, "worlds" | "focus")
                {
                    let _ = writeln!(&stream, "ok");
                    tell(action == "worlds");
                }
            }
        });
        Ok(())
    }

    /// Takes no more later starts. They wait until this Studio has ended.
    pub fn leave(&self) {
        let _ = fs::remove_file(&self.address);
    }
}

impl Drop for Instance {
    fn drop(&mut self) {
        self.leave();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_start_is_handed_to_the_first() {
        let data = std::env::temp_dir().join(format!("studio-instance-{}", std::process::id()));
        fs::create_dir_all(&data).unwrap();
        let first = claim(&data, false).unwrap().expect("nothing else is open");
        let (send, heard) = std::sync::mpsc::channel();
        first.listen(move |worlds| send.send(worlds).unwrap()).unwrap();
        assert!(claim(&data, true).unwrap().is_none());
        assert!(claim(&data, false).unwrap().is_none());
        assert_eq!((heard.recv().unwrap(), heard.recv().unwrap()), (true, false));

        // Someone else who finds the port does not know the key.
        let (port, _): (u16, String) = serde_json::from_slice(&fs::read(&first.address).unwrap()).unwrap();
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        writeln!(stream, "focus {}", secret()).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        assert_eq!(answer, "");
        assert!(heard.recv_timeout(Duration::from_millis(100)).is_err());

        // A start while the first is closing waits for it, then opens Studio again.
        first.leave();
        let folder = data.clone();
        let next = std::thread::spawn(move || claim(&folder, false).unwrap().is_some());
        std::thread::sleep(Duration::from_millis(250));
        assert!(!next.is_finished());
        drop(first);
        assert!(next.join().unwrap());
        assert_ne!(secret(), secret());
        fs::remove_dir_all(data).unwrap();
    }
}
