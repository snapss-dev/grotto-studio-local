#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]
//! The Studio window. It opens at once, starts the program behind it
//! (host.cjs) and shows that program's page. What the page may ask of the
//! window is listed in `Ask`.

mod host;
mod instance;
mod place;

use host::{Host, News};
use instance::Instance;
use place::Place;
use std::cell::RefCell;
use std::path::PathBuf;
use std::process::Command;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop, EventLoopBuilder, EventLoopProxy};
use tao::window::{Fullscreen, Theme, UserAttentionType, Window, WindowBuilder};
use url::Url;
use wry::http::{Response, header};
use wry::{NewWindowResponse, WebContext, WebView, WebViewBuilder};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

const TITLE: &str = "Grotto Studio Local";
const DARK: (u8, u8, u8, u8) = (10, 10, 9, 255);
/// The page this program shows by itself, until Studio's own page can be opened.
const OPENING: &str = "opening";
const OPENING_PAGE: &str = include_str!("opening.html");
#[cfg(windows)]
/// How long the page may take to save on the way out.
const SAVING: std::time::Duration = std::time::Duration::from_secs(3);
const WEBVIEW2: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

/// What a page in this window can ask for. Each request comes with a key only that page knows.
enum Ask {
    /// The page hears the window now.
    Listening,
    Fullscreen(bool),
    /// A build is running, so closing the window is worth a question.
    Busy(bool),
    /// The answer to that question was no.
    Stay,
    Folder,
    /// Something finished while another window was in front.
    Attention,
    Retry,
    Quit,
}

impl Ask {
    fn parse(word: &str) -> Option<Self> {
        Some(match word {
            "ready" => Self::Listening,
            "fullscreen-on" => Self::Fullscreen(true),
            "fullscreen-off" => Self::Fullscreen(false),
            "busy-on" => Self::Busy(true),
            "busy-off" => Self::Busy(false),
            "stay" => Self::Stay,
            "folder" => Self::Folder,
            "attention" => Self::Attention,
            "retry" => Self::Retry,
            "quit" => Self::Quit,
            _ => return None,
        })
    }
}

enum Message {
    Host(News),
    Page(Ask),
    Title(String),
    Link(String),
    /// Studio was started again while it was open.
    Again { worlds: bool },
}

struct Studio {
    window: Window,
    view: WebView,
    host: Host,
    tell: EventLoopProxy<Message>,
    /// The address of Studio's own page while it can be opened.
    page: Rc<RefCell<Option<Url>>>,
    /// Why there is no such page.
    trouble: Arc<Mutex<String>>,
    listening: bool,
    /// Worlds was asked for before the page could hear it.
    worlds: bool,
    busy: bool,
    asked_to_close: bool,
    /// The window is gone, and the page saves what was moved by hand in the last moment.
    leaving: bool,
    place: Option<Place>,
    place_file: PathBuf,
    _context: WebContext,
    instance: Instance,
}

impl Studio {
    fn start(&mut self) {
        let tell = self.tell.clone();
        // The page starts in Worlds by itself when it is told so here.
        let entry = if std::mem::take(&mut self.worlds) { "worlds" } else { "resume" };
        self.host.start(entry, move |news| {
            let _ = tell.send_event(Message::Host(news));
        });
    }

    fn show_opening(&mut self, state: &str) {
        *self.page.borrow_mut() = None;
        self.listening = false;
        self.busy = false;
        self.asked_to_close = false;
        let _ = self.view.load_url(&opening_address(state));
    }

    /// Sends the page an event. Its detail is JSON.
    fn announce(&self, name: &str, detail: &str) {
        if self.listening {
            let _ = self
                .view
                .evaluate_script(&format!("window.dispatchEvent(new CustomEvent('studio-{name}',{{detail:{detail}}}))"));
        }
    }

    fn announce_fullscreen(&self) {
        self.announce("fullscreen", &format!("{{fullscreen:{}}}", self.window.fullscreen().is_some()));
    }

    fn set_fullscreen(&self, on: bool) {
        self.window
            .set_fullscreen(on.then(|| Fullscreen::Borderless(self.window.current_monitor())));
        self.announce_fullscreen();
    }

    fn enter_worlds(&mut self) {
        self.announce("open-worlds", "null");
        self.worlds = !self.listening;
    }

    fn choose_folder(&self) {
        let chosen = rfd::FileDialog::new()
            .set_title("Open a game folder")
            .set_parent(&self.window)
            .pick_folder();
        if let Some(folder) = chosen
            && let Ok(folder) = serde_json::to_string(&folder)
        {
            self.announce("folder", &folder);
        }
    }

    /// Whether to close now. While a build runs, the page asks first. Closing again does not wait for the answer.
    /// Otherwise the window goes, and the page has a moment to save what was just moved by hand.
    fn may_close(&mut self) -> bool {
        if self.leaving {
            return false;
        }
        if !self.listening || self.asked_to_close {
            return true;
        }
        if !self.busy {
            self.leaving = true;
            self.window.set_visible(false);
            self.instance.leave();
            self.announce("saving", "null");
            let tell = self.tell.clone();
            std::thread::spawn(move || {
                std::thread::sleep(SAVING);
                let _ = tell.send_event(Message::Page(Ask::Quit));
            });
            return false;
        }
        self.asked_to_close = true;
        self.window.set_minimized(false);
        self.window.set_focus();
        self.announce("closing", "null");
        false
    }

    /// Answers one message. True when the window should close.
    fn answer(&mut self, message: Message) -> bool {
        match message {
            Message::Host(News::Ready(url)) => {
                let _ = self.view.load_url(url.as_str());
                *self.page.borrow_mut() = Some(url);
            }
            Message::Host(News::Stopped(why)) => {
                let opened = self.page.borrow().is_some();
                let system = std::env::consts::OS;
                *self.trouble.lock().unwrap() = format!("{TITLE} {} on {system}\n{why}", env!("CARGO_PKG_VERSION"));
                self.set_fullscreen(false);
                self.show_opening(if opened { "stopped" } else { "failed" });
            }
            Message::Title(title) => self.window.set_title(if title.is_empty() { TITLE } else { &title }),
            Message::Link(address) => open_link(&address),
            Message::Again { worlds } => {
                self.window.set_minimized(false);
                self.window.set_focus();
                if worlds {
                    self.enter_worlds();
                }
            }
            Message::Page(ask) => match ask {
                Ask::Listening => {
                    self.listening = true;
                    self.announce_fullscreen();
                    if self.worlds {
                        self.enter_worlds();
                    }
                }
                Ask::Fullscreen(on) => self.set_fullscreen(on),
                Ask::Busy(busy) => self.busy = busy,
                Ask::Stay => self.asked_to_close = false,
                Ask::Folder => self.choose_folder(),
                Ask::Attention if !self.window.is_focused() => {
                    self.window.request_user_attention(Some(UserAttentionType::Informational));
                }
                Ask::Attention => {}
                Ask::Retry => {
                    self.show_opening("opening");
                    self.start();
                }
                Ask::Quit => return true,
            },
        }
        false
    }

    fn close(&mut self) {
        // The window goes at once. A build that has to stop takes a moment longer.
        self.window.set_visible(false);
        // From here on, a new start waits for this one to end and then opens Studio again.
        self.instance.leave();
        place::save(self.place, &self.place_file);
        self.host.stop();
    }
}

fn opening_address(state: &str) -> String {
    // WebView2 gives such a page a web address. The other two use the page's own scheme.
    if cfg!(windows) { format!("http://{OPENING}.localhost/{state}") } else { format!("{OPENING}://localhost/{state}") }
}

/// Serves the opening page and the two files it uses.
fn opening_page(path: &str, key: &str, why: &str, viewport: &std::path::Path) -> Response<Vec<u8>> {
    let (kind, body) = match path {
        "/mark.png" => ("image/png", std::fs::read(viewport.join("grotto.png")).unwrap_or_default()),
        "/font.woff" => ("font/woff", std::fs::read(viewport.join("GeistVF.woff")).unwrap_or_default()),
        _ => {
            let state = if matches!(path, "/failed" | "/stopped") { &path[1..] } else { "opening" };
            let details = why.replace('&', "&amp;").replace('<', "&lt;");
            let page = OPENING_PAGE.replace("{{state}}", state).replace("{{key}}", key).replace("{{details}}", &details);
            ("text/html; charset=utf-8", page.into_bytes())
        }
    };
    Response::builder()
        .header(header::CONTENT_TYPE, kind)
        .header(header::CACHE_CONTROL, "no-store")
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
        )
        .body(body)
        .expect("a page made of fixed parts")
}

/// Whether the window may go to an address. On Windows only the window itself asks. Elsewhere its frames ask too.
fn may_open(address: &str, page: Option<&Url>) -> bool {
    let Ok(mut url) = Url::parse(address) else { return false };
    url.set_fragment(None);
    let game = || url.scheme() == "http" && url.host_str().is_some_and(|host| host.ends_with(".localhost")) || url.scheme() == "about";
    page.is_some_and(|page| *page == url) || url.as_str().starts_with(&opening_address("")) || (cfg!(not(windows)) && game())
}

/// Opens a link in the browser. Only a web page can be opened this way.
fn open_link(address: &str) {
    let Some(url) = Url::parse(address).ok().filter(|url| url.scheme() == "https") else { return };
    let mut command;
    if cfg!(windows) {
        let system = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from("C:\\Windows"), PathBuf::from);
        command = Command::new(system.join("System32/rundll32.exe"));
        command.arg("url.dll,FileProtocolHandler");
    } else {
        command = Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" });
    }
    let _ = command.arg(url.as_str()).spawn();
}

fn resources() -> Result<PathBuf> {
    let program = std::env::current_exe()?;
    let folder = program.parent().ok_or("Studio cannot find its own files.")?;
    Ok(folder.join(if cfg!(target_os = "macos") { "../Resources/resources" } else { "resources" }))
}

fn open_window(events: &EventLoop<Message>) -> Result<Window> {
    let builder = WindowBuilder::new()
        .with_title(TITLE)
        .with_theme(Some(Theme::Dark))
        .with_background_color(DARK)
        .with_min_inner_size(tao::dpi::LogicalSize::new(place::SMALLEST.0, place::SMALLEST.1))
        .with_visible(false);
    #[cfg(windows)]
    let builder = {
        use tao::platform::windows::{IconExtWindows, WindowBuilderExtWindows};
        use tao::window::Icon;
        let icon = |size| Icon::from_resource(1, Some(tao::dpi::PhysicalSize::new(size, size))).ok();
        // The installer finds an open Studio by this name.
        builder
            .with_window_classname("GrottoStudioLocal")
            .with_window_icon(icon(32))
            .with_taskbar_icon(icon(256))
    };
    Ok(builder.build(events)?)
}

/// Copy, paste and quit work through the menu bar on a Mac, so there has to be one.
#[cfg(target_os = "macos")]
fn menu_bar() -> Result<muda::Menu> {
    use muda::{Menu, PredefinedMenuItem, Submenu};
    let app = Submenu::with_items(TITLE, true, &[&PredefinedMenuItem::hide(None), &PredefinedMenuItem::separator(), &PredefinedMenuItem::quit(None)])?;
    let edit = Submenu::with_items(
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(None),
            &PredefinedMenuItem::redo(None),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::cut(None),
            &PredefinedMenuItem::copy(None),
            &PredefinedMenuItem::paste(None),
            &PredefinedMenuItem::select_all(None),
        ],
    )?;
    let menu = Menu::with_items(&[&app, &edit])?;
    menu.init_for_nsapp();
    Ok(menu)
}

fn launch() -> Result<()> {
    let worlds = std::env::args().skip(1).any(|argument| argument == "--worlds" || argument.starts_with("grotto-studio-local://worlds"));
    let data = match std::env::var_os("GROTTO_CLIENT_DATA") {
        Some(folder) => PathBuf::from(folder),
        // The folder keeps its first name, so settings and conversations survive an update.
        None => dirs::data_local_dir().ok_or("Studio cannot find the folder for its settings.")?.join("Grotto Studio Native"),
    };
    std::fs::create_dir_all(&data)?;
    let Some(instance) = instance::claim(&data, worlds)? else { return Ok(()) };
    #[cfg(windows)]
    if wry::webview_version().is_err() {
        let answer = rfd::MessageDialog::new()
            .set_title(TITLE)
            .set_level(rfd::MessageLevel::Info)
            .set_description("Studio needs Microsoft Edge WebView2, a free part of Windows that is missing on this computer.\n\nGet it from Microsoft now? Open Studio again once it is installed.")
            .set_buttons(rfd::MessageButtons::OkCancel)
            .show();
        if answer == rfd::MessageDialogResult::Ok {
            open_link(WEBVIEW2);
        }
        return Ok(());
    }

    let events = EventLoopBuilder::<Message>::with_user_event().build();
    let tell = events.create_proxy();
    let again = tell.clone();
    instance.listen(move |worlds| {
        let _ = again.send_event(Message::Again { worlds });
    })?;
    #[cfg(target_os = "macos")]
    let menu = menu_bar()?;

    let window = open_window(&events)?;
    let place_file = data.join("window-state.json");
    let place = place::restore(&window, &place_file);
    window.set_visible(true);

    let resources = resources()?;
    let viewport = resources.join("runtime/viewport");
    let key = instance::secret();
    let page: Rc<RefCell<Option<Url>>> = Rc::default();
    let trouble: Arc<Mutex<String>> = Arc::default();
    let mut context = WebContext::new(Some(data.join("WebView")));
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_background_color(DARK)
        .with_custom_protocol(OPENING.into(), {
            let (key, trouble) = (key.clone(), trouble.clone());
            move |_, request| opening_page(request.uri().path(), &key, &trouble.lock().unwrap(), &viewport).map(Into::into)
        })
        .with_url(opening_address(""))
        .with_ipc_handler({
            let (page, tell) = (page.clone(), tell.clone());
            // A game's frame has its own origin and never learns either key.
            move |request| {
                if let Some((word, given)) = request.body().split_once(' ')
                    && (given == key || page.borrow().as_ref().is_some_and(|page| page.path() == given))
                    && let Some(ask) = Ask::parse(word)
                {
                    let _ = tell.send_event(Message::Page(ask));
                }
            }
        })
        .with_navigation_handler({
            let page = page.clone();
            move |address| may_open(&address, page.borrow().as_ref())
        })
        .with_new_window_req_handler({
            let tell = tell.clone();
            move |address, _| {
                let _ = tell.send_event(Message::Link(address));
                NewWindowResponse::Deny
            }
        })
        .with_document_title_changed_handler({
            let tell = tell.clone();
            move |title| {
                let _ = tell.send_event(Message::Title(title));
            }
        });
    #[cfg(windows)]
    let builder = {
        use wry::WebViewBuilderExtWindows;
        // Reload, print and find belong to a browser. The page has its own keys.
        builder.with_browser_accelerator_keys(false).with_theme(wry::Theme::Dark)
    };
    #[cfg(not(target_os = "linux"))]
    let view = builder.build(&window)?;
    #[cfg(target_os = "linux")]
    let view = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder.build_gtk(window.default_vbox().ok_or("Studio could not open its window.")?)?
    };

    let mut studio = Studio {
        host: Host::new(resources, data),
        window,
        view,
        tell,
        page,
        trouble,
        listening: false,
        worlds,
        busy: false,
        asked_to_close: false,
        leaving: false,
        place,
        place_file,
        _context: context,
        instance,
    };
    studio.start();
    let mut moved = false;
    let mut fullscreen = false;
    events.run(move |event, _, control| {
        #[cfg(target_os = "macos")]
        let _ = &menu;
        *control = ControlFlow::Wait;
        let close = match event {
            Event::UserEvent(message) => studio.answer(message),
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => studio.may_close(),
            Event::WindowEvent { event: WindowEvent::Resized(_) | WindowEvent::Moved(_), .. } => {
                moved = true;
                false
            }
            // Maximizing arrives as a move first. Only after the last of these events does the window know what it is.
            Event::MainEventsCleared if moved => {
                moved = false;
                studio.place = place::now(&studio.window, studio.place);
                if fullscreen != studio.window.fullscreen().is_some() {
                    fullscreen = !fullscreen;
                    studio.announce_fullscreen();
                }
                false
            }
            Event::Opened { urls } => {
                let worlds = urls.iter().any(|url| url.as_str().starts_with("grotto-studio-local://worlds"));
                studio.answer(Message::Again { worlds })
            }
            _ => false,
        };
        if close {
            studio.close();
            *control = ControlFlow::Exit;
        }
    })
}

fn main() {
    if let Err(error) = launch() {
        rfd::MessageDialog::new()
            .set_title(TITLE)
            .set_level(rfd::MessageLevel::Error)
            .set_description(format!("Studio could not open.\n\n{error}"))
            .show();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_goes_only_to_its_own_pages() {
        let page = Url::parse("http://127.0.0.1:50123/studio/abc/").unwrap();
        assert!(may_open("http://127.0.0.1:50123/studio/abc/", Some(&page)));
        assert!(may_open("http://127.0.0.1:50123/studio/abc/#settings", Some(&page)));
        assert!(may_open(&opening_address("failed"), None));
        for other in ["https://evil.example/", "http://127.0.0.1:50123/other/", "file:///c:/windows/", "javascript:alert(1)", "http://opening.evil.example/", "nonsense"] {
            assert!(!may_open(other, Some(&page)), "{other}");
        }
        assert!(!may_open(page.as_str(), None), "not before that page is Studio's own");
        // A game's frame asks here everywhere but on Windows.
        assert_eq!(may_open("http://lp1.localhost:50124/", Some(&page)), cfg!(not(windows)));
    }

    #[test]
    fn the_opening_page_shows_what_went_wrong_as_text() {
        let none = std::path::Path::new("nowhere");
        let shown = |path: &str, why: &str| String::from_utf8(opening_page(path, "k-1", why, none).into_body()).unwrap();
        assert!(shown("/", "").contains("data-state=\"opening\""));
        let failed = shown("/failed", "Error: <script>x</script> & more");
        assert!(failed.contains("data-state=\"failed\"") && failed.contains("&lt;script>x&lt;/script> &amp; more"));
        assert!(failed.contains("action + \" k-1\"") && !failed.contains("{{"));
        assert!(shown("/stopped", "").contains("data-state=\"stopped\""));
    }

    #[test]
    fn a_page_can_ask_only_for_what_is_listed() {
        for word in ["ready", "fullscreen-on", "fullscreen-off", "busy-on", "busy-off", "stay", "folder", "attention", "retry", "quit"] {
            assert!(Ask::parse(word).is_some(), "{word}");
        }
        assert!(Ask::parse("open").is_none());
    }
}
