//! The window system of Sayreel. It opens windows, menus and dialogs when the app's logic (src/main, in Node) asks for them,
//! and passes messages between the pages and that logic without looking inside.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod link;
mod native;
mod windows;

use link::Link;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::BufReader;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response};
use tauri::{AppHandle, Manager, RunEvent, State, WebviewWindow};

type Answer = Result<Vec<u8>, String>;

/// How a page gets events. They wait until the page listens.
enum Ear {
    Waiting(Vec<Vec<u8>>),
    Open(Channel<InvokeResponseBody>),
}

pub struct Shell {
    pub link: Link,
    next: AtomicU64,
    asked: Mutex<HashMap<u64, tauri::async_runtime::Sender<Answer>>>,
    ears: Mutex<HashMap<String, Ear>>,
    pub ending: AtomicBool,
    pub native: native::Kept,
}

impl Shell {
    pub fn tell(&self, name: &str, mut more: Value) {
        more["t"] = json!("event");
        more["name"] = json!(name);
        self.link.send(more, &[]);
    }
    fn to_page(&self, label: &str, body: Vec<u8>) {
        let mut ears = self.ears.lock().unwrap();
        match ears.entry(label.into()).or_insert_with(|| Ear::Waiting(vec![])) {
            Ear::Waiting(list) => list.push(body),
            Ear::Open(channel) => _ = channel.send(InvokeResponseBody::Raw(body)),
        }
    }
    pub fn page_gone(&self, label: &str) {
        self.ears.lock().unwrap().remove(label);
    }
}

/// A page asks the app's logic for something.
#[tauri::command]
async fn page_call(window: WebviewWindow, shell: State<'_, Arc<Shell>>, request: Request<'_>) -> Result<Response, String> {
    let InvokeBody::Raw(body) = request.body() else { return Err("Not a message".into()) };
    let n = shell.next.fetch_add(1, Ordering::Relaxed);
    let (send, mut answer) = tauri::async_runtime::channel(1);
    shell.asked.lock().unwrap().insert(n, send);
    shell.link.send(json!({ "t": "request", "n": n, "w": window.label() }), body);
    match answer.recv().await {
        Some(Ok(bytes)) => Ok(Response::new(bytes)),
        Some(Err(text)) => Err(text),
        None => Err("The app is closing.".into()),
    }
}

/// A page starts to listen. A page that was loaded again takes over from the old one.
#[tauri::command]
fn page_listen(window: WebviewWindow, shell: State<'_, Arc<Shell>>, channel: Channel<InvokeResponseBody>) {
    let old = shell.ears.lock().unwrap().insert(window.label().into(), Ear::Open(channel.clone()));
    if let Some(Ear::Waiting(list)) = old {
        for body in list {
            _ = channel.send(InvokeResponseBody::Raw(body));
        }
    }
}

/// The bare parts of a window become its title bar.
#[tauri::command]
fn page_drag(window: WebviewWindow) {
    _ = window.start_dragging();
}

fn handle(app: &AppHandle, shell: &Arc<Shell>, head: Value, body: Vec<u8>) {
    match head["t"].as_str() {
        Some("call") => {
            let id = head["id"].clone();
            let (app, shell) = (app.clone(), shell.clone());
            let answer = {
                let shell = shell.clone();
                move |result: Result<(Value, Vec<u8>), String>| match result {
                    Ok((v, body)) => shell.link.send(json!({ "t": "result", "id": id, "v": v }), &body),
                    Err(e) => shell.link.send(json!({ "t": "result", "id": id, "e": e }), &[]),
                }
            };
            let op = head["op"].as_str().unwrap_or("").to_string();
            native::run(&app, &shell, &op, head["a"].clone(), body, Box::new(answer));
        }
        Some("reply") => {
            let asked = shell.asked.lock().unwrap().remove(&head["n"].as_u64().unwrap_or(0));
            if let Some(send) = asked {
                _ = send.try_send(head["e"].as_str().map_or(Ok(body), |e| Err(e.into())));
            }
        }
        Some("event") => {
            for w in head["w"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                shell.to_page(w, body.clone());
            }
        }
        _ => {}
    }
}

fn context() -> tauri::Context {
    tauri::generate_context!()
}

/// The browser extension starts the program this way (src/main/extension/install.ts), because an AppImage has no lasting path to Node.
fn as_node() -> ! {
    let own = std::env::current_exe().ok().and_then(|p| tauri::utils::platform::resource_dir(context().package_info(), &tauri::Env::default()).ok().or(p.parent().map(Into::into)));
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    let node = own.map(|r| r.join("node").join(name)).filter(|p| p.exists()).unwrap_or(name.into());
    let node = std::env::var_os("SAYREEL_NODE").map(Into::into).unwrap_or(node);
    let status = Command::new(node).args(std::env::args_os().skip(1)).env_remove("ELECTRON_RUN_AS_NODE").status();
    std::process::exit(status.ok().and_then(|s| s.code()).unwrap_or(1))
}

/// Node and the app's logic: beside the program when installed, or where the tests say.
fn start_node(app: &AppHandle) -> std::io::Result<std::process::Child> {
    let resources = app.path().resource_dir().unwrap_or_default();
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    let own = resources.join("node").join(name);
    let packaged = own.exists();
    let node = std::env::var_os("SAYREEL_NODE").map(Into::into).unwrap_or(if packaged { own } else { name.into() });
    let logic = std::env::var_os("SAYREEL_LOGIC").map(Into::into).unwrap_or(resources.join("app/out/core/start.js"));
    let mut command = Command::new(node);
    command.arg("--no-warnings").arg(logic).args(std::env::args().skip(1));
    command.env("SAYREEL_SHELL", json!({ "packaged": packaged, "resources": resources, "program": std::env::current_exe().ok(), "pid": std::process::id() }).to_string());
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    command.spawn()
}

/// The Dock, logging out and other programs ask macOS to end the app. The logic ends it instead, once recordings are safe.
#[cfg(target_os = "macos")]
fn ask_before_quitting(shell: Arc<Shell>) {
    use objc2::runtime::{AnyObject, Imp, Sel};
    static SHELL: std::sync::OnceLock<Arc<Shell>> = std::sync::OnceLock::new();
    extern "C-unwind" fn asked(_: *mut AnyObject, _: Sel, _: *mut AnyObject) -> usize {
        match SHELL.get() {
            Some(shell) if !shell.ending.load(Ordering::SeqCst) => {
                shell.tell("quit", json!({}));
                0 // NSTerminateCancel
            }
            _ => 1, // NSTerminateNow
        }
    }
    _ = SHELL.set(shell);
    let Some(main) = objc2::MainThreadMarker::new() else { return };
    let app = objc2_app_kit::NSApplication::sharedApplication(main);
    let Some(delegate) = app.delegate() else { return };
    unsafe {
        let object = &*(objc2::rc::Retained::as_ptr(&delegate) as *const AnyObject);
        let answer: extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize = asked;
        let answer = std::mem::transmute::<_, Imp>(answer);
        _ = objc2::ffi::class_addMethod(object.class() as *const _ as *mut _, objc2::sel!(applicationShouldTerminate:), answer, c"Q@:@".as_ptr());
    }
    // It looks at what its delegate can do only when it gets one.
    app.setDelegate(None);
    app.setDelegate(Some(&delegate));
}

fn main() {
    if std::env::var_os("ELECTRON_RUN_AS_NODE").is_some() {
        as_node();
    }
    // WebKitGTK takes whatever delay the sound server likes, up to two seconds. The first words would be lost.
    #[cfg(target_os = "linux")]
    if std::env::var_os("PULSE_LATENCY_MSEC").is_none() {
        std::env::set_var("PULSE_LATENCY_MSEC", "40");
    }
    let mut builder = tauri::Builder::default().plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(native::on_shortcut).build());
    // Tests run beside an installed app
    if std::env::var_os("SAYREEL_DATA").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| app.state::<Arc<Shell>>().tell("second-instance", json!({}))));
    }
    let app = builder
        .invoke_handler(tauri::generate_handler![page_call, page_listen, page_drag])
        .register_asynchronous_uri_scheme_protocol("sayreel-media", |ctx, request, answer| {
            let app = ctx.app_handle().clone();
            std::thread::spawn(move || answer.respond(native::media(&app, &request)));
        })
        .on_menu_event(|app, event| app.state::<Arc<Shell>>().tell("menu", json!({ "id": event.id().as_ref() })))
        .setup(|app| {
            let mut node = start_node(app.handle())?;
            let output = node.stdout.take().unwrap();
            let shell = Arc::new(Shell {
                link: Link::new(node.stdin.take().unwrap()),
                next: AtomicU64::new(1),
                asked: Default::default(),
                ears: Default::default(),
                ending: AtomicBool::new(false),
                native: Default::default(),
            });
            app.manage(shell.clone());
            let app = app.handle().clone();
            std::thread::spawn(move || {
                let mut output = BufReader::with_capacity(1 << 16, output);
                while let Ok((head, body)) = link::read(&mut output) {
                    handle(&app, &shell, head, body);
                }
                let code = node.wait().ok().and_then(|s| s.code()).unwrap_or(1);
                if !shell.ending.swap(true, Ordering::SeqCst) {
                    if code != 0 {
                        rfd::MessageDialog::new().set_title("Sayreel").set_description("Sayreel stopped unexpectedly. Start it again; recordings are kept.").show();
                    }
                    app.exit(code);
                }
            });
            Ok(())
        })
        .build(context())
        .expect("Sayreel could not start");
    app.run(|app, event| match event {
        RunEvent::ExitRequested { api, .. } if !app.state::<Arc<Shell>>().ending.load(Ordering::SeqCst) => {
            api.prevent_exit(); // The app stays in the tray. Only its logic ends it.
        }
        #[cfg(target_os = "macos")]
        RunEvent::Ready => ask_before_quitting(app.state::<Arc<Shell>>().inner().clone()),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => app.state::<Arc<Shell>>().tell("activate", json!({})),
        _ => {}
    });
}
