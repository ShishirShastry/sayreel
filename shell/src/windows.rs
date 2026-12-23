use crate::Shell;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

pub fn get(app: &AppHandle, a: &Value) -> Result<WebviewWindow, String> {
    app.get_webview_window(a["w"].as_str().unwrap_or("")).ok_or_else(|| "The window is gone".into())
}

/// What the logic keeps about a window, in the points Electron would use.
pub fn state(w: &WebviewWindow) -> Value {
    let scale = w.scale_factor().unwrap_or(1.0);
    let at = w.outer_position().unwrap_or_default().to_logical::<f64>(scale);
    let size = w.inner_size().unwrap_or_default().to_logical::<f64>(scale);
    json!({
        "bounds": { "x": at.x.round(), "y": at.y.round(), "width": size.width.round(), "height": size.height.round() },
        "visible": w.is_visible().unwrap_or(false), "minimized": w.is_minimized().unwrap_or(false), "maximized": w.is_maximized().unwrap_or(false),
        "fullscreen": w.is_fullscreen().unwrap_or(false), "focused": w.is_focused().unwrap_or(false)
    })
}

fn color(text: &str) -> Option<tauri::window::Color> {
    let n = u32::from_str_radix(text.trim_start_matches('#'), 16).ok()?;
    let (r, g, b) = if text.len() == 4 { (((n >> 8) & 15) * 17, ((n >> 4) & 15) * 17, (n & 15) * 17) } else { ((n >> 16) & 255, (n >> 8) & 255, n & 255) };
    Some(tauri::window::Color(r as u8, g as u8, b as u8, 255))
}

pub fn create(app: &AppHandle, shell: &Arc<Shell>, a: &Value) -> Result<(), String> {
    let label = a["w"].as_str().ok_or("No name")?.to_string();
    let o = &a["options"];
    let yes = |key: &str, otherwise: bool| o[key].as_bool().unwrap_or(otherwise);
    let url = match a["url"].as_str().unwrap_or("") {
        data if data.starts_with("data:") => WebviewUrl::External(Url::parse(data).map_err(|e| e.to_string())?),
        page => WebviewUrl::App(page.into()),
    };
    let (told, name) = (shell.clone(), label.clone());
    let mut b = WebviewWindowBuilder::new(app, &label, url)
        .title(o["title"].as_str().unwrap_or("Sayreel"))
        .visible(false)
        .focused(false)
        .decorations(yes("frame", true))
        .transparent(yes("transparent", false))
        .shadow(yes("hasShadow", true))
        .resizable(yes("resizable", true))
        .minimizable(yes("minimizable", true))
        .maximizable(yes("maximizable", true))
        .closable(yes("closable", true))
        .skip_taskbar(yes("skipTaskbar", false))
        .always_on_top(yes("alwaysOnTop", false))
        .focusable(yes("focusable", true))
        .accept_first_mouse(yes("acceptFirstMouse", false))
        .inner_size(o["width"].as_f64().unwrap_or(800.0), o["height"].as_f64().unwrap_or(600.0))
        .initialization_script(format!("window.sayreelMedia={}", a["media"]))
        .initialization_script(include_str!("../../out/page/page.js"))
        .disable_drag_drop_handler() // the pages take dropped files themselves
        .on_navigation(|to| matches!(to.scheme(), "tauri" | "data" | "about" | "blob") || to.host_str() == Some("tauri.localhost"))
        .on_page_load(move |_, load| {
            if matches!(load.event(), PageLoadEvent::Finished) {
                told.tell("window", json!({ "w": name, "event": "loaded" }));
            }
        });
    // A test keeps what pages remember in its own folder, away from the person's app. On a Mac it is forgotten instead.
    if let Some(data) = std::env::var_os("SAYREEL_DATA") {
        b = if cfg!(target_os = "macos") { b.incognito(true) } else { b.data_directory(std::path::Path::new(&data).join("web")) };
    }
    #[cfg(not(target_os = "linux"))]
    if !o["webPreferences"]["backgroundThrottling"].as_bool().unwrap_or(true) {
        b = b.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    }
    if let (Some(x), Some(y)) = (o["x"].as_f64(), o["y"].as_f64()) {
        b = b.position(x, y);
    } else {
        b = b.center();
    }
    if let (Some(x), Some(y)) = (o["minWidth"].as_f64(), o["minHeight"].as_f64()) {
        b = b.min_inner_size(x, y);
    }
    if let Some(c) = o["backgroundColor"].as_str().and_then(color) {
        b = b.background_color(c);
    }
    #[cfg(target_os = "macos")]
    if o["titleBarStyle"] == "hiddenInset" {
        b = b.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).traffic_light_position(LogicalPosition::new(16.0, 18.0));
    }
    let w = b.build().map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    {
        allow_microphone(&w);
        let (told, name) = (shell.clone(), label.clone());
        _ = w.with_webview(move |view| {
            use webkit2gtk::WebViewExt;
            view.inner().connect_web_process_terminated(move |_, _| told.tell("window", json!({ "w": name, "event": "crashed" })));
        });
    }
    if a["unseen"] == true {
        unseen(&w)?;
    }
    let (told, own) = (shell.clone(), w.clone());
    w.on_window_event(move |event| {
        let name = match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close(); // The logic decides.
                "close"
            }
            WindowEvent::Destroyed => {
                told.page_gone(own.label());
                return told.tell("window", json!({ "w": own.label(), "event": "closed" }));
            }
            WindowEvent::Moved(_) => "move",
            WindowEvent::Resized(_) => "resize",
            WindowEvent::Focused(true) => "focus",
            WindowEvent::Focused(false) => "blur",
            WindowEvent::ThemeChanged(theme) => return told.tell("theme", json!({ "dark": *theme == tauri::Theme::Dark })),
            _ => return,
        };
        told.tell("window", json!({ "w": own.label(), "event": name, "state": state(&own) }));
    });
    Ok(())
}

/// WebKit gives a page that nobody sees no microphone, and slows it down. Windows that only record are never shown,
/// so there the page gets a place where it counts as seen.
fn unseen(w: &WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        // Outside of the screen on X11, where the window manager leaves it alone. Wayland knows no places, so there it is see-through.
        use gtk::prelude::{GtkWindowExt, WidgetExt};
        let window = w.gtk_window().map_err(|e| e.to_string())?;
        window.set_accept_focus(false);
        window.set_focus_on_map(false);
        window.set_opacity(0.0);
        window.realize();
        if let Some(gdk) = window.window() {
            gdk.set_override_redirect(true);
        }
        window.move_(-4000, -4000);
        window.show_all();
    }
    #[cfg(target_os = "macos")]
    {
        // Behind other windows a page counts as unseen too, unless WebKit is told not to look. The switch is not public.
        w.with_webview(|view| unsafe {
            let page = &*(view.inner() as *const objc2::runtime::AnyObject);
            let switch = objc2::sel!(_setWindowOcclusionDetectionEnabled:);
            let known: bool = objc2::msg_send![page, respondsToSelector: switch];
            if known {
                let _: () = objc2::msg_send![page, _setWindowOcclusionDetectionEnabled: false];
            } else {
                eprintln!("WebKit has no switch for covered windows any more. Recording may stop in the background.");
            }
            let ns = &*(view.ns_window() as *const objc2_app_kit::NSWindow);
            ns.setCanHide(false);
            ns.setAlphaValue(0.0);
            ns.setIgnoresMouseEvents(true);
            ns.orderBack(None);
        })
        .map_err(|e| e.to_string())?;
    }
    _ = w;
    Ok(())
}

/// WebKitGTK asks nobody and refuses, unless told that our own pages may use the microphone and camera.
#[cfg(target_os = "linux")]
fn allow_microphone(w: &WebviewWindow) {
    use webkit2gtk::{glib::prelude::*, PermissionRequestExt, SettingsExt, UserMediaPermissionRequest, WebViewExt};
    _ = w.with_webview(|view| {
        let view = view.inner();
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_media_stream(true);
            settings.set_enable_webrtc(true);
            settings.set_media_playback_requires_user_gesture(false);
        }
        view.connect_permission_request(|_, request| {
            if request.is::<UserMediaPermissionRequest>() || request.type_().name().contains("DeviceInfo") {
                request.allow();
            } else {
                request.deny();
            }
            true
        });
    });
}

/// Shows a window. Without `active` the app in front keeps the keyboard.
fn show(w: &WebviewWindow, active: bool) -> tauri::Result<()> {
    if active {
        // Windows are made without the keys, and get them back only after they were drawn once. That is too late here.
        // Window managers also ignore a wish for the keys that carries no time, or comes before they know the window.
        #[cfg(target_os = "linux")]
        {
            use gtk::prelude::{GtkWindowExt, ObjectExt, ObjectType, WidgetExt};
            let window = w.gtk_window()?;
            let shown = window.is_mapped();
            window.set_accept_focus(true);
            window.set_focus_on_map(true);
            w.show()?;
            let take = move |window: &gtk::ApplicationWindow| {
                if let Some(gdk) = window.window().filter(|g| g.type_().name() == "GdkX11Window") {
                    window.present_with_time(unsafe { gdk_x11_sys::gdk_x11_get_server_time(gdk.as_ptr() as *mut _) });
                } else {
                    window.present();
                }
            };
            if shown {
                take(&window);
            } else {
                gtk::glib::timeout_add_local_once(std::time::Duration::from_millis(40), move || {
                    if window.is_visible() {
                        take(&window);
                    }
                });
            }
            return Ok(());
        }
        #[cfg(not(target_os = "linux"))]
        w.show()?;
        #[cfg(not(target_os = "linux"))]
        return w.set_focus();
    }
    #[cfg(target_os = "macos")]
    {
        let ns = w.ns_window()? as *const objc2_app_kit::NSWindow;
        unsafe { (*ns).orderFrontRegardless() };
        return Ok(());
    }
    #[cfg(windows)]
    {
        extern "system" {
            fn ShowWindow(window: *mut core::ffi::c_void, how: i32) -> i32;
        }
        unsafe { ShowWindow(w.hwnd()?.0, 4) }; // SW_SHOWNOACTIVATE
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::GtkWindowExt;
        let window = w.gtk_window()?;
        window.set_focus_on_map(false);
        w.show()?;
        window.set_focus_on_map(true);
        Ok(())
    }
}

pub fn act(app: &AppHandle, op: &str, a: &Value) -> Result<Value, String> {
    let w = get(app, a)?;
    let on = a["on"].as_bool().unwrap_or(true);
    let n = |key: &str| a[key].as_f64().unwrap_or(0.0);
    match op {
        "show" => show(&w, on),
        "hide" => w.hide(),
        "focus" => w.set_focus(),
        "destroy" => w.destroy(),
        "minimize" => w.minimize(),
        "restore" => w.unminimize(),
        "maximize" => w.maximize(),
        "fullscreen" => w.set_fullscreen(on),
        "top" => w.set_always_on_top(on).and_then(|_| {
            // Above the Dock and the menu bar
            #[cfg(target_os = "macos")]
            if on && a["level"] == "screen-saver" {
                let ns = w.ns_window()? as *const objc2_app_kit::NSWindow;
                unsafe { (*ns).setLevel(objc2_app_kit::NSScreenSaverWindowLevel) };
            }
            Ok(())
        }),
        "everywhere" => w.set_visible_on_all_workspaces(on).and_then(|_| {
            #[cfg(target_os = "macos")]
            if on && a["full"] == true {
                let ns = unsafe { &*(w.ns_window()? as *const objc2_app_kit::NSWindow) };
                ns.setCollectionBehavior(ns.collectionBehavior() | objc2_app_kit::NSWindowCollectionBehavior::FullScreenAuxiliary);
            }
            Ok(())
        }),
        "protect" => w.set_content_protected(on),
        "raise" => {
            #[cfg(target_os = "linux")]
            if let (Ok(window), false) = (w.gtk_window(), w.is_focused().unwrap_or(false)) {
                use gtk::prelude::WidgetExt;
                if let Some(gdk) = window.window() {
                    gdk.raise();
                }
            }
            w.is_always_on_top().and_then(|was| if was { Ok(()) } else { w.set_always_on_top(true).and_then(|_| w.set_always_on_top(false)) })
        }
        "color" => w.set_background_color(a["color"].as_str().and_then(color)),
        "place" => {
            let resizable = w.is_resizable().unwrap_or(true);
            if a["width"].is_number() {
                // Some window managers keep a fixed size until it may change.
                if !resizable && cfg!(target_os = "linux") {
                    _ = w.set_min_size(None::<LogicalSize<f64>>);
                }
                w.set_size(LogicalSize::new(n("width"), n("height"))).map_err(|e| e.to_string())?;
            }
            w.set_position(LogicalPosition::new(n("x"), n("y")))
        }
        "state" => return Ok(state(&w)),
        _ => return Err(format!("Unknown: window.{op}")),
    }
    .map_err(|e| e.to_string())?;
    Ok(state(&w))
}
