use crate::picture::Picture;
use crate::x11::{Rect, Screen};
use crate::{on_wayland, quote, say, Res};

fn bounds(r: Rect) -> String {
    format!(r#"{{"x":{},"y":{},"width":{},"height":{}}}"#, r.x, r.y, r.width, r.height)
}

pub fn print(without: Option<u32>, thumbnails: Option<(u32, u32)>) -> Res<()> {
    // Wayland tells nobody what is open. There the system asks the person, see portal.rs.
    if on_wayland() {
        say(r#"{"type":"list","displays":[],"windows":[]}"#);
        return Ok(());
    }
    let mut screen = Screen::open()?;
    let thumbnail = |picture: Picture| thumbnails.map_or(String::new(), |limit| format!(r#","thumbnail":"{}""#, picture.thumbnail(limit)));
    let (mut displays, mut windows) = (vec![], vec![]);
    for d in screen.displays()? {
        let mut picture = Picture::default();
        if thumbnails.is_some() {
            let _ = screen.read_display(d.bounds, &mut picture);
        }
        displays.push(format!(
            r#"{{"id":{},"name":{},"bounds":{},"scale":{},"primary":{}{}}}"#,
            d.id, quote(&d.name), bounds(d.bounds), screen.scale, d.primary, thumbnail(picture)
        ));
    }
    for w in screen.windows() {
        let (title, pid) = (screen.title(w), screen.pid(w));
        let Some(place) = screen.bounds(w) else { continue };
        if title.is_empty() || without == Some(pid) {
            continue;
        }
        let mut picture = Picture::default();
        if thumbnails.is_some() && screen.keep_whole(w).is_ok() {
            let _ = screen.read_window(w, &mut picture);
        }
        windows.push(format!(
            r#"{{"id":{w},"title":{},"app":{},"pid":{pid},"bounds":{}{}}}"#,
            quote(&title), quote(&screen.app(w)), bounds(place), thumbnail(picture)
        ));
    }
    say(&format!(r#"{{"type":"list","displays":[{}],"windows":[{}]}}"#, displays.join(","), windows.join(",")));
    Ok(())
}
