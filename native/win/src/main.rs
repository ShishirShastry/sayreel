//! Records the picture of a screen or window without the pointer. See ../PROTOCOL.md.
mod encode;
mod gpu;
mod list;
mod timeline;

use std::io::{BufRead, Write};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use encode::Encoder;
use gpu::Gpu;
use timeline::Timeline;
use windows::core::{h, w, IInspectable, Interface, Result as WinResult};
use windows::Foundation::{Metadata::ApiInformation, TypedEventHandler};
use windows::Graphics::Capture::*;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus;
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::Graphics::Direct3D11::ID3D11Texture2D;
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, HMONITOR, MONITORINFO, MONITOR_DEFAULTTONULL};
use windows::Win32::Media::MediaFoundation::{MFShutdown, MFStartup, MFSTARTUP_FULL, MF_VERSION};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::Threading::{GetCurrentProcess, SetPriorityClass, ABOVE_NORMAL_PRIORITY_CLASS};
use windows::Win32::System::WinRT::Direct3D11::IDirect3DDxgiInterfaceAccess;
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use windows::Win32::UI::WindowsAndMessaging::{IsIconic, IsWindow};

pub struct Fail(pub &'static str, pub String);
pub type Res<T> = Result<T, Fail>;
/// Gives a Windows error one of our codes
pub trait Code<T> {
    fn code(self, code: &'static str, what: &str) -> Res<T>;
}
impl<T> Code<T> for WinResult<T> {
    fn code(self, code: &'static str, what: &str) -> Res<T> {
        self.map_err(|e| Fail(code, format!("{what}: {} (0x{:08X})", e.message(), e.code().0 as u32)))
    }
}

pub fn quote(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 32 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}
/// The app may be gone. The file still has to be finished then, so a closed pipe is no error.
pub fn say(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

/// Seconds of the clock that captured frames are stamped with
fn now() -> f64 {
    let (mut count, mut frequency) = (0i64, 0i64);
    unsafe {
        let _ = QueryPerformanceCounter(&mut count);
        let _ = QueryPerformanceFrequency(&mut frequency);
    }
    count as f64 / frequency.max(1) as f64
}
/// Milliseconds since 1970, like Date.now()
fn wall() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

enum Event {
    Frame,
    Closed,
    Command(String, Option<f64>),
    InputClosed,
}

enum Target {
    Point(i32, i32),
    Monitor(isize),
    Window(isize),
}
struct Options {
    target: Target,
    fps: u32,
    output: String,
    wait: bool,
}

fn options(args: &[String]) -> Res<Options> {
    let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let bad = |text: &str| Fail("arguments", text.to_string());
    let number = |s: &str| s.trim().parse::<isize>().map_err(|_| bad("The screen or window must be a number"));
    let target = match (value("--window"), value("--display")) {
        (Some(id), None) => Target::Window(number(&id)?),
        (None, Some(id)) => match id.split_once(',') {
            Some((x, y)) => Target::Point(number(x)? as i32, number(y)? as i32),
            None => Target::Monitor(number(&id)?),
        },
        _ => return Err(bad("Give one of --display and --window")),
    };
    let fps = value("--fps").map_or(Ok(60), |v| v.parse()).map_err(|_| bad("--fps must be a number"))?;
    if !(1..=120).contains(&fps) {
        return Err(bad("--fps must be 1 to 120"));
    }
    Ok(Options { target, fps, output: value("--output").ok_or_else(|| bad("--output is missing"))?, wait: args.iter().any(|a| a == "--wait") })
}

fn find(target: &Target) -> Res<GraphicsCaptureItem> {
    let interop: IGraphicsCaptureItemInterop = windows::core::factory::<GraphicsCaptureItem, _>().code("unsupported", "Screen capture is missing")?;
    unsafe {
        match *target {
            Target::Window(id) => {
                let window = HWND(id as _);
                if !IsWindow(Some(window)).as_bool() {
                    return Err(Fail("not-found", "The window is not open any more".into()));
                }
                if IsIconic(window).as_bool() {
                    return Err(Fail("no-picture", "The window is minimized".into()));
                }
                interop.CreateForWindow(window).code("not-found", "The window can't be captured")
            }
            Target::Monitor(_) | Target::Point(..) => {
                let monitor = match *target {
                    Target::Point(x, y) => MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONULL),
                    Target::Monitor(id) | Target::Window(id) => HMONITOR(id as _),
                };
                let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
                if !GetMonitorInfoW(monitor, &mut info).as_bool() {
                    return Err(Fail("not-found", "The screen was not found".into()));
                }
                interop.CreateForMonitor(monitor).code("not-found", "The screen can't be captured")
            }
        }
    }
}

fn read_commands(to: Sender<Event>) {
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            let mut words = line.split_whitespace();
            if let Some(name) = words.next() {
                let moment = words.next().and_then(|m| m.parse().ok());
                if to.send(Event::Command(name.to_string(), moment)).is_err() {
                    return;
                }
            }
        }
        let _ = to.send(Event::InputClosed);
    });
}

/// Puts pictures on the recorded timeline.
struct Recorder {
    encoder: Encoder,
    timeline: Timeline,
    step: f64,
    last: f64,
    /// A newer picture than the last written one is waiting
    fresh: bool,
}

impl Recorder {
    /// Writes the newest picture at recorded time t
    fn write(&mut self, gpu: &mut Gpu, t: f64, always: bool) -> Res<()> {
        if t <= self.last {
            return Ok(());
        }
        // Screens faster than the chosen rate. The picture is not lost: it is written a moment later if no other comes.
        if !always && t - self.last < self.step * 0.6 {
            self.fresh = true;
            return Ok(());
        }
        if self.encoder.picture(gpu, t)? {
            self.last = t;
            self.fresh = false;
        } else {
            self.fresh = true;
        }
        Ok(())
    }
}

fn record(o: Options) -> Res<()> {
    let property = |class, name| ApiInformation::IsPropertyPresent(class, name).unwrap_or(false);
    let session_class = h!("Windows.Graphics.Capture.GraphicsCaptureSession");
    if !GraphicsCaptureSession::IsSupported().unwrap_or(false) || !property(session_class, h!("IsCursorCaptureEnabled")) {
        return Err(Fail("unsupported", "Leaving out the pointer needs Windows 10 version 2004 or newer".into()));
    }
    unsafe {
        let _ = SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS);
        MFStartup(MF_VERSION, MFSTARTUP_FULL).code("encoder", "Media Foundation did not start")?;
    }
    let item = find(&o.target)?;
    let mut gpu = Gpu::new().code("encoder", "The graphics card can't be used")?;
    let (to, events) = channel();
    read_commands(to.clone());

    let mut size = item.Size().code("capture", "The size is unknown")?;
    let format = DirectXPixelFormat::B8G8R8A8UIntNormalized;
    let at_least_one = |s: SizeInt32| SizeInt32 { Width: s.Width.max(1), Height: s.Height.max(1) };
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&gpu.winrt, format, 3, at_least_one(size)).code("capture", "Capture could not be prepared")?;
    let send = to.clone();
    pool.FrameArrived(&TypedEventHandler::<Direct3D11CaptureFramePool, IInspectable>::new(move |_, _| {
        let _ = send.send(Event::Frame);
        Ok(())
    }))
    .code("capture", "Capture could not be prepared")?;
    let send = to.clone();
    item.Closed(&TypedEventHandler::<GraphicsCaptureItem, IInspectable>::new(move |_, _| {
        let _ = send.send(Event::Closed);
        Ok(())
    }))
    .code("capture", "Capture could not be prepared")?;
    let session = pool.CreateCaptureSession(&item).code("capture", "Capture could not be prepared")?;
    session.SetIsCursorCaptureEnabled(false).code("unsupported", "The pointer can't be left out")?;
    // Without the yellow frame where Windows allows it. It is around the picture, not in the way, so a refusal is fine.
    if property(session_class, h!("IsBorderRequired")) {
        let allowed = GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless).and_then(|a| a.join());
        if allowed == Ok(AppCapabilityAccessStatus::Allowed) {
            let _ = session.SetIsBorderRequired(false);
        }
    }
    session.StartCapture().code("capture", "Capture did not start")?;

    let mut recorder: Option<Recorder> = None;
    let started_waiting = now();
    let mut told = false;
    let mut begin = |r: &mut Recorder, gpu: &mut Gpu, moment: f64| -> Res<()> {
        r.timeline.resume(moment);
        // A still screen sends nothing, so start with the picture that is there.
        r.write(gpu, r.timeline.elapsed(moment), true)?;
        if !told {
            told = true;
            let at = wall() - (now() - moment) * 1000.0;
            say(&format!(r#"{{"type":"started","startedAt":{at:.1},"width":{},"height":{}}}"#, r.encoder.width, r.encoder.height));
        }
        Ok(())
    };

    let (end, reason) = loop {
        // Nothing may arrive for a long time, so wake up when the next picture is due.
        let wake = match &recorder {
            None => 0.25,
            Some(r) if !r.timeline.running() => 0.5,
            Some(r) => {
                let since = r.timeline.elapsed(now()) - r.last;
                ((if r.fresh { r.step } else { 0.9 }) - since).clamp(0.001, 0.9)
            }
        };
        match events.recv_timeout(Duration::from_secs_f64(wake)) {
            Ok(Event::Frame) => {
                // Only the newest one counts when several are waiting.
                let mut newest = None;
                while let Ok(frame) = pool.TryGetNextFrame() {
                    newest = Some(frame);
                }
                let Some(frame) = newest else { continue };
                let content = frame.ContentSize().code("capture", "A picture could not be read")?;
                let moment = frame.SystemRelativeTime().map(|t| t.Duration as f64 / 1e7).unwrap_or_else(|_| now());
                if content.Width > 0 && content.Height > 0 {
                    let access: IDirect3DDxgiInterfaceAccess = frame.Surface().and_then(|s| s.cast()).code("capture", "A picture could not be read")?;
                    let texture: ID3D11Texture2D = unsafe { access.GetInterface() }.code("capture", "A picture could not be read")?;
                    gpu.keep(&texture, content.Width as u32, content.Height as u32).code("capture", "A picture could not be copied")?;
                }
                let _ = frame.Close();
                if content != size && content.Width > 0 && content.Height > 0 {
                    size = content;
                    pool.Recreate(&gpu.winrt, format, 3, size).code("capture", "The new size could not be used")?;
                }
                match &mut recorder {
                    Some(r) => {
                        if let Some(t) = r.timeline.at(moment) {
                            r.write(&mut gpu, t, false)?;
                        } else {
                            r.fresh = true;
                        }
                    }
                    None if gpu.has_picture() => {
                        let encoder = Encoder::open(&mut gpu, &o.output, o.fps)?;
                        say(&format!(r#"{{"type":"ready","width":{},"height":{},"codec":"{}"}}"#, encoder.width, encoder.height, encoder.codec));
                        let mut r = Recorder { encoder, timeline: Timeline::default(), step: 1.0 / o.fps as f64, last: -1.0, fresh: false };
                        if !o.wait {
                            begin(&mut r, &mut gpu, now())?;
                        }
                        recorder = Some(r);
                    }
                    None => {}
                }
            }
            Ok(Event::Command(name, moment)) => {
                let at = moment.map_or_else(now, |m| now() - (wall() - m) / 1000.0);
                match (name.as_str(), &mut recorder) {
                    ("stop", _) => break (at, "command"),
                    ("pause", Some(r)) => r.timeline.pause(at),
                    ("resume", Some(r)) if !r.timeline.running() => begin(r, &mut gpu, at)?,
                    _ => {}
                }
            }
            Ok(Event::Closed) => break (now(), "closed"),
            Ok(Event::InputClosed) | Err(RecvTimeoutError::Disconnected) => break (now(), "input-closed"),
            Err(RecvTimeoutError::Timeout) => match &mut recorder {
                None if now() - started_waiting > 5.0 => return Err(Fail("no-picture", "No picture arrived".into())),
                Some(r) => {
                    if let Some(t) = r.timeline.at(now()) {
                        if t - r.last > 0.85 || (r.fresh && t - r.last >= r.step * 0.9) {
                            r.write(&mut gpu, t, true)?;
                        }
                    }
                }
                None => {}
            },
        }
    };

    let _ = session.Close();
    let _ = pool.Close();
    let mut duration = 0.0;
    if let Some(mut r) = recorder {
        r.timeline.pause(end);
        if r.timeline.started() {
            // The last picture lasts until the end.
            duration = r.timeline.elapsed(end).max(r.last + 0.001);
            let t = (duration - r.step).max(r.last + 0.0005);
            if t < duration {
                r.write(&mut gpu, t, true)?;
            }
        }
        r.encoder.finish(duration)?;
    }
    say(&format!(r#"{{"type":"stopped","duration":{duration:.4},"reason":"{reason}"}}"#));
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    unsafe {
        // Without this, sizes on scaled screens are not the real ones.
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
        let _ = windows::Win32::System::Threading::SetThreadDescription(windows::Win32::System::Threading::GetCurrentThread(), w!("screen-capture"));
    }
    let result = if args.iter().any(|a| a == "--list") {
        let without = args.iter().position(|a| a == "--exclude-pid").and_then(|i| args.get(i + 1)).and_then(|v| v.parse().ok());
        list::print(without);
        Ok(())
    } else {
        options(&args).and_then(record)
    };
    let code = match result {
        Ok(()) => 0,
        Err(Fail(code, message)) => {
            say(&format!(r#"{{"type":"error","code":"{code}","message":{}}}"#, quote(&message)));
            1
        }
    };
    unsafe {
        if code == 0 {
            let _ = MFShutdown();
        }
    }
    // The thread that reads commands may still be waiting for input.
    std::process::exit(code);
}
