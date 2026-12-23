//! Everything the logic asks of the system, by name. The names and their arguments are used in src/tauri/electron.ts.
use crate::{windows, Shell};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::HashMap;
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use tauri::http;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

/// Lives as long as the app
#[derive(Default)]
pub struct Kept {
    clipboard: Mutex<Option<arboard::Clipboard>>,
    shortcuts: Mutex<HashMap<u32, String>>,
    awake: Mutex<HashMap<u64, keepawake::KeepAwake>>,
    folders: Mutex<HashMap<String, PathBuf>>,
}

type Outcome = Result<(Value, Vec<u8>), String>;
type Answer = Box<dyn FnOnce(Outcome) + Send>;

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn only(v: Value) -> Outcome {
    Ok((v, vec![]))
}

pub fn run(app: &AppHandle, shell: &Arc<Shell>, op: &str, a: Value, body: Vec<u8>, answer: Answer) {
    let (area, name) = op.split_once('.').unwrap_or((op, ""));
    let (app, shell, name) = (app.clone(), shell.clone(), name.to_string());
    match area {
        // These may take long or wait for the person, so each gets a thread.
        "image" => drop(std::thread::spawn(move || answer(picture(&name, &a, body)))),
        "clipboard" => drop(std::thread::spawn(move || answer(clipboard(&shell, &name, &a, body)))),
        "notify" => drop(std::thread::spawn(move || answer(notify(&shell, &a)))),
        "trash" => drop(std::thread::spawn(move || answer(trash::delete(a["path"].as_str().unwrap_or("")).map_err(text).and_then(|_| only(Value::Null))))),
        "dialog" => dialog(&app, &name, &a, answer),
        "cursor" => answer(cursor(&app)),
        // Windows and menus belong to the main thread.
        _ => {
            let area = area.to_string();
            let own = app.clone();
            _ = app.run_on_main_thread(move || {
                let app = own;
                match area.as_str() {
                    "window" if name == "create" => answer(windows::create(&app, &shell, &a).and_then(|_| only(Value::Null))),
                    "window" if name == "eval" => eval(&app, &a, answer),
                    "window" => answer(windows::act(&app, &name, &a).and_then(only)),
                    "displays" => answer(displays(&app)),
                    "menu" => answer(set_menu(&app, &a).and_then(|_| only(Value::Null))),
                    "tray" => answer(tray(&app, &shell, &name, &a, body).and_then(|_| only(Value::Null))),
                    "shortcut" => answer(shortcut(&app, &shell, &name, &a).and_then(only)),
                    "theme" => answer(theme(&app, &a).and_then(only)),
                    "awake" => answer(awake(&shell, &a).and_then(|_| only(Value::Null))),
                    "permission" => permission(&name, &a, answer),
                    "media" => {
                        let folders = a.as_object().into_iter().flatten().filter_map(|(k, v)| Some((k.clone(), PathBuf::from(v.as_str()?))));
                        shell.native.folders.lock().unwrap().extend(folders);
                        answer(only(Value::Null))
                    }
                    "exit" => {
                        shell.ending.store(true, Ordering::SeqCst);
                        app.exit(a["code"].as_i64().unwrap_or(0) as i32)
                    }
                    _ => answer(Err(format!("Unknown: {area}"))),
                }
            });
        }
    }
}

// ---------- Screens and the pointer ----------
fn displays(app: &AppHandle) -> Outcome {
    let primary = app.primary_monitor().map_err(text)?.map(|m| *m.position());
    let list = app.available_monitors().map_err(text)?.iter().map(|m| {
        let (s, at, size, area) = (m.scale_factor(), m.position(), m.size(), m.work_area());
        let points = |x: i32, y: i32, w: u32, h: u32| json!({ "x": (x as f64 / s).round(), "y": (y as f64 / s).round(), "width": (w as f64 / s).round(), "height": (h as f64 / s).round() });
        json!({
            "label": m.name(), "scaleFactor": s, "primary": primary == Some(*at), "physical": { "x": at.x, "y": at.y, "width": size.width, "height": size.height },
            "bounds": points(at.x, at.y, size.width, size.height),
            "workArea": points(area.position.x, area.position.y, area.size.width, area.size.height)
        })
    }).collect::<Vec<_>>();
    only(json!(list))
}

/// In physical pixels
fn cursor(app: &AppHandle) -> Outcome {
    let p = app.cursor_position().map_err(text)?;
    only(json!({ "x": p.x, "y": p.y }))
}

fn eval(app: &AppHandle, a: &Value, answer: Answer) {
    let window = match windows::get(app, a) {
        Ok(w) => w,
        Err(e) => return answer(Err(e)),
    };
    let answer = Mutex::new(Some(answer));
    _ = window.eval_with_callback(a["code"].as_str().unwrap_or(""), move |result| {
        if let Some(answer) = answer.lock().unwrap().take() {
            answer(only(serde_json::from_str(&result).unwrap_or(Value::Null)));
        }
    });
}

// ---------- Pictures: BGRA in the logic, as Electron has them ----------
fn swap(pixels: &mut [u8]) {
    pixels.chunks_exact_mut(4).for_each(|p| p.swap(0, 2));
}

fn picture(name: &str, a: &Value, mut body: Vec<u8>) -> Outcome {
    let n = |key: &str| a[key].as_u64().unwrap_or(0) as u32;
    if name == "decode" {
        let mut p = image::load_from_memory(&body).map_err(text)?.into_rgba8();
        swap(&mut p);
        return Ok((json!({ "width": p.width(), "height": p.height() }), p.into_raw()));
    }
    if name == "webp" {
        let p = image::load_from_memory(&body).map_err(text)?.into_rgba8();
        let quality = a["quality"].as_f64().unwrap_or(0.8) as f32 * 100.0;
        return Ok((Value::Null, webp::Encoder::from_rgba(&p, p.width(), p.height()).encode(quality).to_vec()));
    }
    swap(&mut body);
    let p = image::RgbaImage::from_raw(n("width"), n("height"), body).ok_or("The picture has the wrong size")?;
    let mut out = Vec::new();
    match name {
        "png" => {
            let encoder = image::codecs::png::PngEncoder::new_with_quality(&mut out, image::codecs::png::CompressionType::Fast, image::codecs::png::FilterType::Adaptive);
            p.write_with_encoder(encoder).map_err(text)?
        }
        "jpeg" => {
            let quality = n("quality").clamp(1, 100) as u8;
            let flat = image::DynamicImage::ImageRgba8(p).into_rgb8();
            flat.write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality)).map_err(text)?
        }
        "resize" => {
            let mut to = image::DynamicImage::new_rgba8(n("toWidth").max(1), n("toHeight").max(1));
            fast_image_resize::Resizer::new().resize(&image::DynamicImage::ImageRgba8(p), &mut to, None).map_err(text)?;
            out = to.into_bytes();
            swap(&mut out);
        }
        _ => return Err("Unknown picture request".into()),
    }
    Ok((Value::Null, out))
}

// ---------- Clipboard ----------
fn clipboard(shell: &Shell, name: &str, a: &Value, body: Vec<u8>) -> Outcome {
    let mut kept = shell.native.clipboard.lock().unwrap();
    if kept.is_none() {
        *kept = Some(arboard::Clipboard::new().map_err(text)?);
    }
    let board = kept.as_mut().unwrap();
    match name {
        "readText" => only(json!(board.get_text().unwrap_or_default())),
        // What can be kept and put back
        "read" => {
            let picture = board.get_image().ok().and_then(|i| {
                let mut out = Vec::new();
                let p = image::RgbaImage::from_raw(i.width as u32, i.height as u32, i.bytes.into_owned())?;
                p.write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png).ok()?;
                Some(out)
            });
            let files: Option<Vec<_>> = board.get().file_list().ok();
            Ok((json!({ "text": board.get_text().ok(), "html": board.get().html().ok(), "files": files, "picture": picture.is_some() }), picture.unwrap_or_default()))
        }
        "write" => {
            let brief = a["brief"].as_bool().unwrap_or(false);
            let mut set = board.set();
            #[cfg(target_os = "linux")]
            {
                use arboard::{LinuxClipboardKind, SetExtLinux};
                if a["selection"].as_bool().unwrap_or(false) {
                    set = set.clipboard(LinuxClipboardKind::Primary);
                }
                if brief {
                    set = set.exclude_from_history();
                }
            }
            #[cfg(target_os = "macos")]
            if brief {
                set = arboard::SetExtApple::exclude_from_history(set);
            }
            #[cfg(windows)]
            if brief {
                set = arboard::SetExtWindows::exclude_from_history(set);
            }
            if !body.is_empty() {
                let p = image::load_from_memory(&body).map_err(text)?.into_rgba8();
                set.image(arboard::ImageData { width: p.width() as usize, height: p.height() as usize, bytes: Cow::Owned(p.into_raw()) })
            } else if let Some(files) = a["files"].as_array() {
                set.file_list(&files.iter().filter_map(Value::as_str).map(PathBuf::from).collect::<Vec<_>>())
            } else if let Some(html) = a["html"].as_str() {
                set.html(html, a["text"].as_str())
            } else {
                set.text(a["text"].as_str().unwrap_or(""))
            }
            .map_err(text)?;
            only(Value::Null)
        }
        "clear" => board.clear().map_err(text).and_then(|_| only(Value::Null)),
        _ => Err("Unknown clipboard request".into()),
    }
}

// ---------- Questions and messages ----------
fn dialog(app: &AppHandle, name: &str, a: &Value, answer: Answer) {
    let words = |key: &str| a[key].as_str().unwrap_or("").to_string();
    let parent = windows::get(app, a).ok();
    if name == "message" {
        let buttons: Vec<String> = a["buttons"].as_array().into_iter().flatten().filter_map(Value::as_str).map(Into::into).collect();
        let mut d = rfd::AsyncMessageDialog::new().set_title(words("title")).set_description(format!("{}\n\n{}", words("message"), words("detail")).trim()).set_level(rfd::MessageLevel::Warning);
        d = d.set_buttons(match buttons.as_slice() {
            [a, b, c] => rfd::MessageButtons::YesNoCancelCustom(a.clone(), b.clone(), c.clone()),
            [a, b] => rfd::MessageButtons::OkCancelCustom(a.clone(), b.clone()),
            [a] => rfd::MessageButtons::OkCustom(a.clone()),
            _ => rfd::MessageButtons::Ok,
        });
        if let Some(p) = &parent {
            d = d.set_parent(p);
        }
        let last = buttons.len().saturating_sub(1);
        tauri::async_runtime::spawn(async move {
            let index = match d.show().await {
                rfd::MessageDialogResult::Custom(pressed) => buttons.iter().position(|b| *b == pressed).unwrap_or(last),
                rfd::MessageDialogResult::Yes | rfd::MessageDialogResult::Ok => 0,
                rfd::MessageDialogResult::No if last > 1 => 1,
                _ => last,
            };
            answer(only(json!(index)));
        });
        return;
    }
    let mut d = rfd::AsyncFileDialog::new().set_title(words("title"));
    if let Some(p) = &parent {
        d = d.set_parent(p);
    }
    for f in a["filters"].as_array().into_iter().flatten() {
        let ends: Vec<&str> = f["extensions"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        d = d.add_filter(f["name"].as_str().unwrap_or(""), &ends);
    }
    if let Some(path) = a["defaultPath"].as_str().map(Path::new) {
        if path.is_dir() {
            d = d.set_directory(path);
        } else {
            if let Some(folder) = path.parent().filter(|f| f.is_dir()) {
                d = d.set_directory(folder);
            }
            d = d.set_file_name(path.file_name().unwrap_or_default().to_string_lossy());
        }
    }
    let has = |what: &str| a["properties"].as_array().is_some_and(|l| l.iter().any(|p| p == what));
    let (name, folder, many) = (name.to_string(), has("openDirectory"), has("multiSelections"));
    tauri::async_runtime::spawn(async move {
        let files = match name.as_str() {
            "save" => d.save_file().await.into_iter().collect(),
            _ if folder => d.pick_folder().await.into_iter().collect(),
            _ if many => d.pick_files().await.unwrap_or_default(),
            _ => d.pick_file().await.into_iter().collect::<Vec<_>>(),
        };
        answer(only(json!(files.iter().map(|f| f.path().to_string_lossy()).collect::<Vec<_>>())));
    });
}

fn notify(shell: &Shell, a: &Value) -> Outcome {
    let mut note = notify_rust::Notification::new();
    note.appname("Sayreel").summary(a["title"].as_str().unwrap_or("")).body(a["body"].as_str().unwrap_or(""));
    #[cfg(target_os = "linux")]
    {
        note.icon("sayreel").action("default", "Open");
        if let Some(label) = a["action"].as_str() {
            note.action("action", label);
        }
        let id = a["id"].clone();
        note.show().map_err(text)?.wait_for_action(|what| {
            let event = match what {
                "default" => "click",
                "action" => "action",
                _ => "close",
            };
            shell.tell("notification", json!({ "id": id, "event": event }));
        });
    }
    #[cfg(not(target_os = "linux"))]
    {
        _ = shell;
        note.show().map_err(text)?;
    }
    only(Value::Null)
}

// ---------- Menus and the tray ----------
fn items(app: &AppHandle, list: &Value) -> Result<Vec<Box<dyn IsMenuItem<Wry>>>, String> {
    let mut out: Vec<Box<dyn IsMenuItem<Wry>>> = vec![];
    for i in list.as_array().into_iter().flatten() {
        let label = i["label"].as_str().unwrap_or("");
        let keys = i["accelerator"].as_str();
        let on = i["enabled"].as_bool().unwrap_or(true);
        out.push(if i["type"] == "separator" {
            Box::new(PredefinedMenuItem::separator(app).map_err(text)?)
        } else if let Some(role) = i["role"].as_str() {
            let made = match role {
                "undo" => PredefinedMenuItem::undo(app, None),
                "redo" => PredefinedMenuItem::redo(app, None),
                "cut" => PredefinedMenuItem::cut(app, None),
                "copy" => PredefinedMenuItem::copy(app, None),
                "paste" => PredefinedMenuItem::paste(app, None),
                "selectAll" => PredefinedMenuItem::select_all(app, None),
                "services" => PredefinedMenuItem::services(app, None),
                "hide" => PredefinedMenuItem::hide(app, None),
                "hideOthers" => PredefinedMenuItem::hide_others(app, None),
                "unhide" => PredefinedMenuItem::show_all(app, None),
                "minimize" => PredefinedMenuItem::minimize(app, None),
                "zoom" => PredefinedMenuItem::maximize(app, None),
                "togglefullscreen" => PredefinedMenuItem::fullscreen(app, None),
                "close" => PredefinedMenuItem::close_window(app, None),
                _ => continue,
            };
            Box::new(made.map_err(text)?)
        } else if i["submenu"].is_array() {
            let inside = items(app, &i["submenu"])?;
            Box::new(Submenu::with_items(app, label, on, &inside.iter().map(|b| b.as_ref()).collect::<Vec<_>>()).map_err(text)?)
        } else if i["type"] == "checkbox" {
            Box::new(CheckMenuItem::with_id(app, i["id"].as_str().unwrap_or(""), label, on, i["checked"].as_bool().unwrap_or(false), keys).map_err(text)?)
        } else {
            Box::new(MenuItem::with_id(app, i["id"].as_str().unwrap_or(""), label, on, keys).map_err(text)?)
        });
    }
    Ok(out)
}

fn menu_of(app: &AppHandle, list: &Value) -> Result<Menu<Wry>, String> {
    let made = items(app, list)?;
    Menu::with_items(app, &made.iter().map(|b| b.as_ref()).collect::<Vec<_>>()).map_err(text)
}

fn set_menu(app: &AppHandle, a: &Value) -> Result<(), String> {
    // Only a Mac has a menu bar of its own. Elsewhere the page handles the few shortcuts.
    if cfg!(target_os = "macos") {
        app.set_menu(menu_of(app, &a["items"])?).map_err(text)?;
    }
    Ok(())
}

fn tray(app: &AppHandle, shell: &Arc<Shell>, name: &str, a: &Value, body: Vec<u8>) -> Result<(), String> {
    let id = a["id"].as_str().unwrap_or("tray");
    if name == "remove" {
        app.remove_tray_by_id(id);
        return Ok(());
    }
    let icon = if body.is_empty() { None } else { Some(Image::from_bytes(&body).map_err(text)?) };
    let template = a["template"].as_bool().unwrap_or(false);
    let Some(tray) = app.tray_by_id(id) else {
        let (told, own) = (shell.clone(), id.to_string());
        let mut b = TrayIconBuilder::with_id(id).show_menu_on_left_click(cfg!(not(windows))).on_tray_icon_event(move |_, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                told.tell("tray", json!({ "id": own }));
            }
        });
        if let Some(icon) = icon {
            b = if template { b.icon_templated(icon) } else { b.icon(icon) };
        }
        if a["items"].is_array() {
            b = b.menu(&menu_of(app, &a["items"])?);
        }
        return b.build(app).map(|_| ()).map_err(text);
    };
    if let Some(icon) = icon {
        if template { tray.set_icon_templated(Some(icon)) } else { tray.set_icon(Some(icon)) }.map_err(text)?;
    }
    if let Some(tip) = a["tooltip"].as_str() {
        _ = tray.set_tooltip(Some(tip));
    }
    if let Some(title) = a["title"].as_str() {
        _ = tray.set_title(Some(title));
    }
    if a["items"].is_array() {
        tray.set_menu(Some(menu_of(app, &a["items"])?)).map_err(text)?;
    }
    Ok(())
}

// ---------- Keys, theme, sleep ----------
fn shortcut(app: &AppHandle, shell: &Shell, name: &str, a: &Value) -> Result<Value, String> {
    let keys = a["keys"].as_str().unwrap_or("");
    let shortcut: Shortcut = keys.parse().map_err(text)?;
    let mut known = shell.native.shortcuts.lock().unwrap();
    if name == "off" {
        known.remove(&shortcut.id());
        return Ok(json!(app.global_shortcut().unregister(shortcut).is_ok()));
    }
    let ok = app.global_shortcut().register(shortcut).is_ok();
    if ok {
        known.insert(shortcut.id(), keys.into());
    }
    Ok(json!(ok))
}

pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state() == ShortcutState::Pressed {
        let shell = app.state::<Arc<Shell>>();
        let keys = shell.native.shortcuts.lock().unwrap().get(&shortcut.id()).cloned();
        shell.tell("shortcut", json!({ "keys": keys }));
    }
}

fn theme(app: &AppHandle, a: &Value) -> Result<Value, String> {
    if let Some(source) = a["source"].as_str() {
        app.set_theme(match source {
            "dark" => Some(tauri::Theme::Dark),
            "light" => Some(tauri::Theme::Light),
            _ => None,
        });
    }
    Ok(json!(app.webview_windows().values().next().and_then(|w| w.theme().ok()).map(|t| t == tauri::Theme::Dark)))
}

fn awake(shell: &Shell, a: &Value) -> Result<(), String> {
    let id = a["id"].as_u64().unwrap_or(0);
    let mut kept = shell.native.awake.lock().unwrap();
    if a["on"].as_bool() == Some(false) {
        kept.remove(&id);
    } else {
        let made = keepawake::Builder::default().display(a["display"].as_bool().unwrap_or(false)).idle(true).reason("Recording").app_name("Sayreel").app_reverse_domain("app.sayreel.desktop").create();
        kept.insert(id, made.map_err(text)?);
    }
    Ok(())
}

// ---------- Permissions ----------
#[cfg(not(target_os = "macos"))]
fn permission(_: &str, _: &Value, answer: Answer) {
    answer(only(json!("granted")))
}

#[cfg(target_os = "macos")]
fn permission(name: &str, a: &Value, answer: Answer) {
    use objc2_av_foundation::{AVAuthorizationStatus, AVCaptureDevice, AVMediaTypeAudio, AVMediaTypeVideo};
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: *const core::ffi::c_void) -> bool;
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }
    let what = a["what"].as_str().unwrap_or("");
    let kind = unsafe { if what == "camera" { AVMediaTypeVideo } else { AVMediaTypeAudio } };
    let ask = name == "ask";
    match what {
        "accessibility" => {
            let trusted = unsafe {
                if ask {
                    use objc2_foundation::{ns_string, NSDictionary, NSNumber};
                    let options = NSDictionary::from_slices(&[ns_string!("AXTrustedCheckOptionPrompt")], &[&*NSNumber::new_bool(true)]);
                    AXIsProcessTrustedWithOptions((&*options as *const NSDictionary<_, _>).cast())
                } else {
                    AXIsProcessTrusted()
                }
            };
            answer(only(json!(if trusted { "granted" } else { "not-determined" })))
        }
        "screen" => {
            let ok = unsafe { CGPreflightScreenCaptureAccess() || (ask && CGRequestScreenCaptureAccess()) };
            answer(only(json!(if ok { "granted" } else { "denied" })))
        }
        _ => {
            let Some(kind) = kind else { return answer(only(json!("unknown"))) };
            if !ask {
                let status = unsafe { AVCaptureDevice::authorizationStatusForMediaType(kind) };
                return answer(only(json!(match status {
                    AVAuthorizationStatus::Authorized => "granted",
                    AVAuthorizationStatus::NotDetermined => "not-determined",
                    AVAuthorizationStatus::Restricted => "restricted",
                    _ => "denied",
                })));
            }
            let answer = Mutex::new(Some(answer));
            let done = block2::RcBlock::new(move |ok: objc2::runtime::Bool| {
                if let Some(answer) = answer.lock().unwrap().take() {
                    answer(only(json!(if ok.as_bool() { "granted" } else { "denied" })));
                }
            });
            unsafe { AVCaptureDevice::requestAccessForMediaType_completionHandler(kind, &done) };
        }
    }
}

// ---------- Recordings for the pages ----------
/// Answers sayreel-media://<area>/<id>/<file>, in parts, so that long recordings can be played and searched.
pub fn media(app: &AppHandle, request: &http::Request<Vec<u8>>) -> http::Response<Vec<u8>> {
    let plain = |code: u16| http::Response::builder().status(code).header("Access-Control-Allow-Origin", "*").body(vec![]).unwrap();
    let shell = app.state::<Arc<Shell>>();
    let parts: Vec<String> = request.uri().path().split('/').filter(|p| !p.is_empty()).map(decode).collect();
    // Windows gives http://sayreel-media.localhost/<area>/…
    let host = request.uri().host().unwrap_or("");
    let (area, rest) = if host.contains("localhost") { (parts.first().cloned().unwrap_or_default(), parts.get(1..).unwrap_or(&[])) } else { (host.to_string(), &parts[..]) };
    let Some(mut path) = shell.native.folders.lock().unwrap().get(&area).cloned() else { return plain(404) };
    for part in rest {
        if !matches!(Path::new(part).components().collect::<Vec<_>>()[..], [Component::Normal(_)]) {
            return plain(403);
        }
        path.push(part);
    }
    let Ok(mut file) = std::fs::File::open(&path) else { return plain(404) };
    let size = match file.metadata() {
        Ok(m) if m.is_file() => m.len(),
        _ => return plain(404),
    };
    let wanted = request.headers().get("range").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("bytes=")).and_then(|v| v.split_once('-'));
    let (start, end) = match wanted {
        Some(("", last)) => (size.saturating_sub(last.parse().unwrap_or(0)), size),
        Some((first, last)) => {
            let first: u64 = first.parse().unwrap_or(0);
            // An open end gets a part; the player asks for the next one.
            (first, last.parse::<u64>().map_or(first.saturating_add(4 << 20), |l| l + 1).min(size))
        }
        None => (0, size),
    };
    if start >= end && size > 0 {
        return plain(416);
    }
    let mut body = Vec::with_capacity((end - start) as usize);
    if file.seek(SeekFrom::Start(start)).and_then(|_| file.take(end - start).read_to_end(&mut body)).is_err() {
        return plain(500);
    }
    let kind = match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "json" => "application/json",
        _ => "application/octet-stream",
    };
    let mut answer = http::Response::builder().status(if wanted.is_some() { 206 } else { 200 }).header("Content-Type", kind).header("Accept-Ranges", "bytes");
    answer = answer.header("Access-Control-Allow-Origin", "*").header("Access-Control-Expose-Headers", "Content-Range, Content-Length").header("Content-Length", body.len());
    if wanted.is_some() {
        answer = answer.header("Content-Range", format!("bytes {start}-{}/{size}", end.saturating_sub(1)));
    }
    answer.body(body).unwrap()
}

fn decode(part: &str) -> String {
    let mut out = vec![];
    let mut bytes = part.bytes();
    while let Some(b) = bytes.next() {
        let code = if b == b'%' { bytes.clone().take(2).try_fold(0u8, |n, c| Some(n * 16 + (c as char).to_digit(16)? as u8)) } else { None };
        if code.is_some() {
            bytes.nth(1);
        }
        out.push(code.unwrap_or(b));
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    #[test]
    fn names_with_signs() {
        assert_eq!(super::decode("a%20b%C3%A9%2F..%zz"), "a bé/..%zz");
    }
}
