//! Screens and windows of X11. ximagesrc is no use here: it leaves out covered parts of a window, and ends the program
//! when the window closes.
use memmap2::MmapMut;
use x11rb::connection::Connection;
use x11rb::errors::ReplyError;
use x11rb::protocol::composite::{ConnectionExt as _, Redirect};
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::shm::ConnectionExt as _;
use x11rb::protocol::xproto::*;
use x11rb::protocol::ErrorKind;
use x11rb::rust_connection::RustConnection;

use crate::picture::Picture;
use crate::{Code, Fail, Look, Res, Source, Target};

x11rb::atom_manager! {
    Atoms: AtomsCookie {
        _GTK_FRAME_EXTENTS,
        _NET_CLIENT_LIST,
        _NET_CLIENT_LIST_STACKING,
        _NET_FRAME_EXTENTS,
        _NET_WM_NAME,
        _NET_WM_PID,
        _NET_WM_STATE,
        _NET_WM_STATE_SKIP_TASKBAR,
        _NET_WM_WINDOW_TYPE,
        _NET_WM_WINDOW_TYPE_DESKTOP,
        _NET_WM_WINDOW_TYPE_DOCK,
    }
}

#[derive(Clone, Copy)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

pub struct Display {
    pub id: u32,
    pub name: String,
    pub bounds: Rect,
    pub primary: bool,
}

/// What one round trip to the X server can say about a window
enum State {
    Gone,
    Hidden,
    /// The window directly on the screen that holds it, its corner, and the part of the screen it covers
    Seen { top: Window, corner: (i32, i32), bounds: Rect },
}

pub struct Screen {
    c: RustConnection,
    root: Window,
    atoms: Atoms,
    /// Memory shared with the X server, as large as the largest picture so far
    shared: Option<(u32, MmapMut)>,
    can_share: bool,
    pub scale: f64,
}

type Reply<T> = Result<T, ReplyError>;

impl Screen {
    pub fn open() -> Res<Screen> {
        let (c, number) = x11rb::connect(None).code("unsupported", "There is no X11 screen")?;
        let setup = &c.setup().roots[number];
        let root = setup.root;
        if !matches!(setup.root_depth, 24 | 32) || c.setup().image_byte_order != ImageOrder::LSB_FIRST {
            return Err(Fail("unsupported", format!("Screens with {} bits of colour can't be recorded", setup.root_depth)));
        }
        let prepare = || -> Reply<_> {
            c.randr_query_version(1, 5)?.reply()?;
            Ok((Atoms::new(&c)?.reply()?, c.shm_query_version()?.reply().is_ok_and(|v| (v.major_version, v.minor_version) >= (1, 2))))
        };
        let (atoms, can_share) = prepare().code("unsupported", "The X11 screen lacks RandR 1.5")?;
        let _ = c.composite_query_version(0, 4).map(|v| v.reply());
        let dpi = x11rb::resource_manager::new_from_default(&c).ok().and_then(|r| r.get_value::<f64>("Xft.dpi", "").ok().flatten());
        Ok(Screen { root, atoms, shared: None, can_share, scale: dpi.map_or(1.0, |d| (d / 96.0).clamp(0.5, 5.0)), c })
    }

    pub fn displays(&self) -> Res<Vec<Display>> {
        let read = || -> Reply<_> {
            let mut found = vec![];
            for m in self.c.randr_get_monitors(self.root, true)?.reply()?.monitors {
                let name = String::from_utf8_lossy(&self.c.get_atom_name(m.name)?.reply()?.name).into_owned();
                let bounds = Rect { x: m.x.into(), y: m.y.into(), width: m.width.into(), height: m.height.into() };
                found.push(Display { id: m.name, name, bounds, primary: m.primary });
            }
            if !found.iter().any(|d| d.primary) {
                found.iter_mut().take(1).for_each(|d| d.primary = true);
            }
            Ok(found)
        };
        read().code("capture", "The screens could not be listed")
    }

    fn numbers(&self, window: Window, name: Atom) -> Vec<u32> {
        let reply = self.c.get_property(false, window, name, AtomEnum::ANY, 0, 65536).ok().and_then(|p| p.reply().ok());
        reply.and_then(|p| p.value32().map(|v| v.collect())).unwrap_or_default()
    }
    fn text(&self, window: Window, name: Atom) -> Vec<u8> {
        self.c.get_property(false, window, name, AtomEnum::ANY, 0, 4096).ok().and_then(|p| p.reply().ok()).map(|p| p.value).unwrap_or_default()
    }

    /// The open windows, the one in front first
    pub fn windows(&self) -> Vec<Window> {
        let mut all = self.numbers(self.root, self.atoms._NET_CLIENT_LIST_STACKING);
        if all.is_empty() {
            all = self.numbers(self.root, self.atoms._NET_CLIENT_LIST);
        }
        all.reverse();
        let kinds = [self.atoms._NET_WM_WINDOW_TYPE_DESKTOP, self.atoms._NET_WM_WINDOW_TYPE_DOCK];
        all.retain(|&w| {
            !self.numbers(w, self.atoms._NET_WM_WINDOW_TYPE).iter().any(|k| kinds.contains(k))
                && !self.numbers(w, self.atoms._NET_WM_STATE).contains(&self.atoms._NET_WM_STATE_SKIP_TASKBAR)
        });
        all
    }
    pub fn title(&self, window: Window) -> String {
        let mut title = self.text(window, self.atoms._NET_WM_NAME);
        if title.is_empty() {
            title = self.text(window, AtomEnum::WM_NAME.into());
        }
        String::from_utf8_lossy(&title).into_owned()
    }
    pub fn pid(&self, window: Window) -> u32 {
        self.numbers(window, self.atoms._NET_WM_PID).first().copied().unwrap_or(0)
    }
    pub fn app(&self, window: Window) -> String {
        let class = self.text(window, AtomEnum::WM_CLASS.into());
        let name = class.split(|b| *b == 0).nth(1).filter(|n| !n.is_empty()).map(|n| String::from_utf8_lossy(n).into_owned());
        name.unwrap_or_else(|| std::fs::read_to_string(format!("/proc/{}/comm", self.pid(window))).unwrap_or_default().trim().to_string())
    }
    /// The visible part with its title bar, or None for a hidden window
    pub fn bounds(&self, window: Window) -> Option<Rect> {
        match self.state(window) {
            Ok(State::Seen { bounds, .. }) => Some(bounds),
            _ => None,
        }
    }

    fn state(&self, window: Window) -> Reply<State> {
        let read = || -> Reply<State> {
            let inside = self.c.get_geometry(window)?.reply()?;
            let mut top = window;
            loop {
                let tree = self.c.query_tree(top)?.reply()?;
                if tree.parent == tree.root || tree.parent == x11rb::NONE {
                    break;
                }
                top = tree.parent;
            }
            if self.c.get_window_attributes(window)?.reply()?.map_state != MapState::VIEWABLE {
                return Ok(State::Hidden);
            }
            let place = self.c.translate_coordinates(window, self.root, 0, 0)?.reply()?;
            let outside = self.c.get_geometry(top)?.reply()?;
            // The title bar belongs to the picture, the shadow some programs draw themselves doesn't.
            let sides = |name, sign: i32| match self.numbers(window, name)[..] {
                [l, r, t, b] => [l, r, t, b].map(|n| (n as i32).clamp(0, 1000) * sign),
                _ => [0; 4],
            };
            let shadow = sides(self.atoms._GTK_FRAME_EXTENTS, -1);
            let [left, right, above, below] = if shadow != [0; 4] { shadow } else { sides(self.atoms._NET_FRAME_EXTENTS, 1) };
            let corner = (outside.x as i32, outside.y as i32);
            let border = 2 * outside.border_width as i32;
            let (x, y) = (place.dst_x as i32, place.dst_y as i32);
            let (x1, y1) = ((x - left).max(corner.0), (y - above).max(corner.1));
            let x2 = (x + inside.width as i32 + right).min(corner.0 + outside.width as i32 + border);
            let y2 = (y + inside.height as i32 + below).min(corner.1 + outside.height as i32 + border);
            if x2 <= x1 || y2 <= y1 {
                return Ok(State::Hidden);
            }
            Ok(State::Seen { top, corner, bounds: Rect { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } })
        };
        match read() {
            Err(ReplyError::X11Error(e)) if matches!(e.error_kind, ErrorKind::Window | ErrorKind::Drawable) => Ok(State::Gone),
            other => other,
        }
    }

    /// Reads a part of a screen or of the picture of a window
    fn read(&mut self, from: Drawable, part: Rect, picture: &mut Picture) -> Reply<bool> {
        let (x, y, width, height) = (part.x as i16, part.y as i16, part.width as u16, part.height as u16);
        let bytes = width as usize * height as usize * 4;
        if self.can_share && self.shared.as_ref().is_none_or(|s| s.1.len() < bytes) {
            if let Some((old, _)) = self.shared.take() {
                self.c.shm_detach(old)?;
            }
            let id = self.c.generate_id().map_err(|_| ReplyError::ConnectionError(x11rb::errors::ConnectionError::UnknownError))?;
            let made = self.c.shm_create_segment(id, bytes as u32, false)?.reply();
            self.shared = made.ok().and_then(|r| unsafe { MmapMut::map_mut(&std::fs::File::from(r.shm_fd)) }.ok()).map(|m| (id, m));
            self.can_share = self.shared.is_some();
        }
        if let Some((id, memory)) = &self.shared {
            self.c.shm_get_image(from, x, y, width, height, !0, ImageFormat::Z_PIXMAP.into(), *id, 0)?.reply()?;
            return Ok(picture.update(width.into(), height.into(), &memory[..bytes]));
        }
        let image = self.c.get_image(ImageFormat::Z_PIXMAP, from, x, y, width, height, !0)?.reply()?;
        Ok(image.data.len() >= bytes && picture.update(width.into(), height.into(), &image.data[..bytes]))
    }

    pub fn read_display(&mut self, bounds: Rect, picture: &mut Picture) -> Reply<bool> {
        self.read(self.root, bounds, picture)
    }

    pub fn read_window(&mut self, window: Window, picture: &mut Picture) -> Reply<Look> {
        let State::Seen { top, corner, bounds } = (match self.state(window)? {
            State::Gone => return Ok(Look::Gone),
            state => state,
        }) else {
            return Ok(Look::Same);
        };
        // Its own picture, also where other windows cover it. A changed size makes a new one, so ask each time.
        let pixmap = self.c.generate_id().map_err(|_| ReplyError::ConnectionError(x11rb::errors::ConnectionError::UnknownError))?;
        self.c.composite_name_window_pixmap(top, pixmap)?.check()?;
        let part = Rect { x: bounds.x - corner.0, y: bounds.y - corner.1, ..bounds };
        let read = self.read(pixmap, part, picture);
        self.c.free_pixmap(pixmap)?;
        Ok(if read? { Look::New } else { Look::Same })
    }

    /// Asks the X server to keep a picture of the whole window. It ends with this program.
    pub fn keep_whole(&self, window: Window) -> Res<()> {
        match self.state(window).code("capture", "The window could not be read")? {
            State::Gone => Err(Fail("not-found", "The window is not open any more".into())),
            State::Hidden => Err(Fail("no-picture", "The window is minimized".into())),
            State::Seen { top, .. } => {
                let ask = || -> Reply<()> { self.c.composite_redirect_window(top, Redirect::AUTOMATIC)?.check() };
                ask().code("unsupported", "Windows can't be captured on this screen")
            }
        }
    }
}

pub struct X11 {
    screen: Screen,
    target: Target,
}

impl X11 {
    pub fn open(target: Target) -> Res<X11> {
        let screen = Screen::open()?;
        if let Target::Window(id) = target {
            screen.keep_whole(id)?;
        }
        let source = X11 { screen, target };
        if !matches!(target, Target::Window(_)) && source.display()?.is_none() {
            return Err(Fail("not-found", "The screen was not found".into()));
        }
        Ok(source)
    }
    fn display(&self) -> Res<Option<Display>> {
        Ok(self.screen.displays()?.into_iter().find(|d| match self.target {
            Target::Point(x, y) => (d.bounds.x..d.bounds.x + d.bounds.width).contains(&x) && (d.bounds.y..d.bounds.y + d.bounds.height).contains(&y),
            Target::Display(id) => d.id == id,
            _ => false,
        }))
    }
}

impl Source for X11 {
    fn look(&mut self, picture: &mut Picture) -> Res<Look> {
        let read = if let Target::Window(id) = self.target {
            self.screen.read_window(id, picture)
        } else {
            let Some(display) = self.display()? else { return Ok(Look::Gone) };
            self.screen.read_display(display.bounds, picture).map(|new| if new { Look::New } else { Look::Same })
        };
        match read {
            // It changed its size or went away just now. The next look will tell.
            Err(ReplyError::X11Error(_)) => Ok(Look::Same),
            other => other.code("capture", "The screen could not be read"),
        }
    }
    fn scale(&self) -> f64 {
        self.screen.scale
    }
}
