//! Where the window was and how big, so it opens there again.

use serde::{Deserialize, Serialize};
use std::path::Path;
use tao::dpi::{PhysicalPosition, PhysicalSize};
use tao::monitor::MonitorHandle;
use tao::window::Window;

pub const SMALLEST: (f64, f64) = (800.0, 560.0);
const USUAL: (f64, f64) = (1280.0, 820.0);
/// How much of the title bar has to be on a screen for someone to be able to grab it.
const GRIP: i32 = 120;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

/// One screen, in its own pixels.
#[derive(Clone, Copy)]
struct Screen {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
}

impl From<MonitorHandle> for Screen {
    fn from(monitor: MonitorHandle) -> Self {
        let (at, size) = (monitor.position(), monitor.size());
        Self { x: at.x, y: at.y, width: size.width, height: size.height, scale: monitor.scale_factor() }
    }
}

/// The usual size in the middle of the screen, or as much of it as fits.
fn first(screen: Screen) -> Place {
    let fit = |wanted: f64, smallest: f64, available: u32, share: f64| {
        (wanted * screen.scale).min(f64::from(available) * share).max((smallest * screen.scale).min(f64::from(available))) as u32
    };
    // The taskbar and the title bar need room too.
    let width = fit(USUAL.0, SMALLEST.0, screen.width, 0.94);
    let height = fit(USUAL.1, SMALLEST.1, screen.height, 0.86);
    Place {
        x: screen.x + (screen.width - width) as i32 / 2,
        y: screen.y + ((screen.height - height) as i32 * 2) / 5,
        width,
        height,
        maximized: false,
    }
}

/// A remembered place, when a screen still shows it. A screen may have been unplugged since.
fn still_visible(place: Place, screens: &[Screen]) -> bool {
    screens.iter().any(|screen| {
        let across = (place.x + place.width as i32).min(screen.x + screen.width as i32) - place.x.max(screen.x);
        let below = place.y - screen.y;
        across >= GRIP && below >= -16 && below < screen.height as i32 - 48
    })
}

/// Puts the window where it was, or in the middle of the main screen. Answers with that place.
pub fn restore(window: &Window, file: &Path) -> Option<Place> {
    let saved = std::fs::read(file).ok().and_then(|bytes| serde_json::from_slice::<Place>(&bytes).ok());
    let screens: Vec<Screen> = window.available_monitors().map(Screen::from).collect();
    let main = window.primary_monitor().map(Screen::from).or(screens.first().copied());
    let place = saved.filter(|place| still_visible(*place, &screens)).or(main.map(first))?;
    // The position comes first: a size is measured in the pixels of the screen the window is on.
    window.set_outer_position(PhysicalPosition::new(place.x, place.y));
    window.set_inner_size(PhysicalSize::new(place.width, place.height));
    window.set_maximized(place.maximized);
    Some(place)
}

/// The place to remember after a move, a resize or a maximize. `last` keeps the size to go back to.
pub fn now(window: &Window, last: Option<Place>) -> Option<Place> {
    if window.is_minimized() || window.fullscreen().is_some() {
        return last;
    }
    if window.is_maximized() {
        return last.map(|place| Place { maximized: true, ..place });
    }
    let (at, size) = (window.outer_position().ok()?, window.inner_size());
    Some(Place { x: at.x, y: at.y, width: size.width, height: size.height, maximized: false })
}

pub fn save(place: Option<Place>, file: &Path) {
    if let Some(place) = place
        && let Ok(bytes) = serde_json::to_vec(&place)
    {
        let _ = std::fs::write(file, bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Screen = Screen { x: 0, y: 0, width: 1366, height: 768, scale: 1.0 };
    const DESK: Screen = Screen { x: 1366, y: -200, width: 3840, height: 2160, scale: 1.5 };

    #[test]
    fn the_first_window_fits_the_screen() {
        let small = first(LAPTOP);
        assert_eq!((small.width, small.height), (1280, 660));
        assert!(small.x >= 0 && small.y >= 0 && small.y as u32 + small.height < 768 - 48);
        let large = first(DESK);
        assert_eq!((large.width, large.height), (1920, 1230));
        assert!(still_visible(large, &[DESK]));
        let tiny = first(Screen { width: 1024, height: 600, ..LAPTOP });
        assert_eq!((tiny.width, tiny.height), (962, 560));
    }

    #[test]
    fn a_window_on_an_unplugged_screen_comes_back() {
        let place = first(DESK);
        assert!(still_visible(place, &[LAPTOP, DESK]));
        assert!(!still_visible(place, &[LAPTOP]));
        let edge = Place { x: 1366 - GRIP + 1, ..first(LAPTOP) };
        assert!(!still_visible(edge, &[LAPTOP]), "too little left to grab");
        let below = Place { y: 760, ..first(LAPTOP) };
        assert!(!still_visible(below, &[LAPTOP]));
    }
}
