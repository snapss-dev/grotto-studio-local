#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::{Fullscreen, WindowBuilder};
use url::Url;
use wry::{WebContext, WebViewBuilder};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct Harness(Child);
impl Drop for Harness {
    fn drop(&mut self) {
        // Closing stdin lets the harness cancel its active turns and close its stores.
        drop(self.0.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(5);
        while matches!(self.0.try_wait(), Ok(None)) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(40));
        }
        if matches!(self.0.try_wait(), Ok(None)) {
            let _ = self.0.kill();
        }
        let _ = self.0.wait();
    }
}

fn resources() -> Result<PathBuf> {
    let here = std::env::current_exe()?;
    let directory = here.parent().ok_or("Cannot locate Studio")?;
    #[cfg(target_os = "macos")]
    let directory = directory.join("../Resources");
    Ok(directory.join("resources"))
}

fn start_harness(data: &std::path::Path, worlds: bool) -> Result<(Harness, Url)> {
    let resources = resources()?;
    let mut command = Command::new(resources.join(if cfg!(windows) { "node.exe" } else { "node" }));
    command
        .arg(resources.join("host.cjs"))
        .current_dir(&resources)
        .env("GROTTO_CLIENT_DATA", data)
        .env(
            "GROTTO_CLIENT_ENTRY",
            if worlds { "worlds" } else { "resume" },
        )
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::from(File::create(data.join("startup.log"))?));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut harness = Harness(command.spawn()?);
    let stdout = harness
        .0
        .stdout
        .take()
        .ok_or("Cannot connect to the local harness")?;
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let mut reader = BufReader::new(stdout);
        let _ = send.send(
            reader
                .by_ref()
                .take(2048)
                .read_line(&mut line)
                .map(|_| line),
        );
        let _ = std::io::copy(&mut reader, &mut std::io::sink());
    });
    let line = receive.recv_timeout(Duration::from_secs(35))??;
    let info: serde_json::Value = serde_json::from_str(&line)?;
    let url = Url::parse(
        info["url"]
            .as_str()
            .ok_or("Studio did not return a window address")?,
    )?;
    if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port().is_none() {
        return Err("Invalid local Studio address".into());
    }
    Ok((harness, url))
}

fn launch() -> Result<()> {
    #[derive(Clone, Copy)]
    enum WindowRequest {
        Fullscreen(bool),
        ToggleFullscreen,
        Minimize,
        Quit,
        Activate(bool),
        ChooseFolder,
    }
    let worlds = std::env::args()
        .skip(1)
        .any(|arg| arg == "--worlds" || arg == "grotto-studio-local://worlds");
    let data = match std::env::var_os("GROTTO_CLIENT_DATA") {
        Some(directory) => PathBuf::from(directory),
        None => dirs::data_local_dir()
            .ok_or("Cannot find your app data folder")?
            .join("Grotto Studio Native"),
    };
    fs::create_dir_all(&data)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join("client.lock"))?;
    let endpoint = data.join("window.json");
    if let Err(error) = fs2::FileExt::try_lock_exclusive(&lock) {
        if error.kind() != std::io::ErrorKind::WouldBlock && error.raw_os_error() != Some(33) {
            return Err(error.into());
        }
        for _ in 0..50 {
            if let Ok(bytes) = fs::read(&endpoint)
                && let Ok((port, key)) = serde_json::from_slice::<(u16, String)>(&bytes)
                && let Ok(mut stream) = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
                && writeln!(
                    stream,
                    "{} {}",
                    if worlds { "worlds" } else { "focus" },
                    key
                )
                .is_ok()
            {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        return Err("Studio is opening. Switch to its window when it is ready.".into());
    }
    let (harness, url) = start_harness(&data, worlds)?;
    let events = EventLoopBuilder::<WindowRequest>::with_user_event().build();
    let proxy = events.create_proxy();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let activation_key = url.path().to_owned();
    let mut options = File::options();
    options.create(true).truncate(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    serde_json::to_writer(
        options.open(&endpoint)?,
        &(listener.local_addr()?.port(), &activation_key),
    )?;
    let activation = proxy.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
            let mut line = String::new();
            if BufReader::new(stream.take(256))
                .read_line(&mut line)
                .is_ok()
                && let Some((action, key)) = line.trim().split_once(' ')
                && key == activation_key
                && matches!(action, "worlds" | "focus")
            {
                let _ = activation.send_event(WindowRequest::Activate(action == "worlds"));
            }
        }
    });
    let window = WindowBuilder::new()
        .with_title("Grotto Studio Local")
        .with_inner_size(tao::dpi::LogicalSize::new(1280.0, 820.0))
        .with_min_inner_size(tao::dpi::LogicalSize::new(650.0, 510.0))
        .build(&events)?;
    let mut context = WebContext::new(Some(data.join("WebView")));
    let address = url.to_string();
    let window_key = url.path().to_owned();
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_url(url.as_str())
        .with_ipc_handler(move |request| {
            // Only the trusted document has the launch capability. A game's frame
            // has its own origin and never receives the address of this window.
            if let Some((mode, key)) = request.body().split_once(' ')
                && key == window_key
            {
                match mode {
                    "fullscreen-on" => {
                        let _ = proxy.send_event(WindowRequest::Fullscreen(true));
                    }
                    "fullscreen-off" => {
                        let _ = proxy.send_event(WindowRequest::Fullscreen(false));
                    }
                    "fullscreen-toggle" => {
                        let _ = proxy.send_event(WindowRequest::ToggleFullscreen);
                    }
                    "minimize" => {
                        let _ = proxy.send_event(WindowRequest::Minimize);
                    }
                    "quit" => {
                        let _ = proxy.send_event(WindowRequest::Quit);
                    }
                    "folder" => {
                        let _ = proxy.send_event(WindowRequest::ChooseFolder);
                    }
                    "world" | "studio" => {
                        // World mode fills the window without trapping the user in fullscreen.
                    }
                    _ => {}
                }
            }
        })
        .with_navigation_handler(move |candidate| candidate == address)
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny);
    #[cfg(not(target_os = "linux"))]
    let view = builder.build(&window)?;
    #[cfg(target_os = "linux")]
    let view = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder.build_gtk(
            window
                .default_vbox()
                .ok_or("Cannot initialize the Studio window")?,
        )?
    };
    let mut runtime = Some(harness);
    let mut last_fullscreen = false;
    events.run(move |event, _, control| {
        let _keep_alive = (&window, &view, &lock, &context);
        *control = ControlFlow::Wait;
        let emit_fullscreen = |active: bool| {
            let _ = view.evaluate_script(&format!(
                "window.dispatchEvent(new CustomEvent('studio-fullscreen',{{detail:{{fullscreen:{active}}}}}))"
            ));
        };
        if let Event::UserEvent(WindowRequest::ChooseFolder) = event
            && let Some(folder) = rfd::FileDialog::new()
                .set_title("Open a game folder")
                .pick_folder()
            && let Ok(value) = serde_json::to_string(&folder)
        {
            let _ = view.evaluate_script(&format!(
                "window.dispatchEvent(new CustomEvent('studio-folder',{{detail:{value}}}))"
            ));
        }
        if let Event::UserEvent(WindowRequest::Fullscreen(active)) = event {
            window.set_fullscreen(active.then(|| Fullscreen::Borderless(window.current_monitor())));
            let current = window.fullscreen().is_some();
            last_fullscreen = current;
            emit_fullscreen(current);
        }
        if let Event::UserEvent(WindowRequest::ToggleFullscreen) = event {
            let next = window.fullscreen().is_none();
            window.set_fullscreen(next.then(|| Fullscreen::Borderless(window.current_monitor())));
            let current = window.fullscreen().is_some();
            last_fullscreen = current;
            emit_fullscreen(current);
        }
        if let Event::UserEvent(WindowRequest::Minimize) = event {
            if window.fullscreen().is_some() {
                window.set_fullscreen(None);
                last_fullscreen = false;
                emit_fullscreen(false);
            }
            window.set_minimized(true);
        }
        if let Event::UserEvent(WindowRequest::Activate(worlds)) = event {
            window.set_minimized(false);
            window.set_focus();
            if worlds {
                let _ =
                    view.evaluate_script("window.dispatchEvent(new Event('studio-open-worlds'))");
            }
        }
        if let Event::WindowEvent {
            event: WindowEvent::Resized(_),
            ..
        } = event
        {
            let current = window.fullscreen().is_some();
            if current != last_fullscreen {
                last_fullscreen = current;
                emit_fullscreen(current);
            }
        }
        if matches!(
            event,
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } | Event::UserEvent(WindowRequest::Quit)
        ) {
            let _ = fs::remove_file(&endpoint);
            drop(runtime.take());
            *control = ControlFlow::Exit;
        }
    })
}

fn main() {
    if let Err(error) = launch() {
        rfd::MessageDialog::new()
            .set_title("Grotto Studio Local")
            .set_level(rfd::MessageLevel::Error)
            .set_description(format!("Could not open Studio. {error}"))
            .show();
    }
}
