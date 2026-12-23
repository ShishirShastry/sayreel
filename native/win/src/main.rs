//! Records the picture of a screen or window without the pointer. See ../PROTOCOL.md.
mod encode;
mod filler;
mod gpu;
mod list;
mod picture;
mod sound;
mod timeline;

use std::io::{BufRead, Write};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use encode::Encoder;
use gpu::Gpu;
use picture::{Camera, PNG};
use timeline::Timeline;
use windows::core::{h, w, IInspectable, Interface, Result as WinResult, HSTRING};
use windows::Foundation::{Metadata::ApiInformation, TypedEventHandler};
use windows::Graphics::Capture::*;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus;
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::Graphics::Direct3D11::ID3D11Texture2D;
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, HMONITOR, MONITORINFO, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL};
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
pub fn now() -> f64 {
    let (mut count, mut frequency) = (0i64, 0i64);
    unsafe {
        let _ = QueryPerformanceCounter(&mut count);
        let _ = QueryPerformanceFrequency(&mut frequency);
    }
    count as f64 / frequency.max(1) as f64
}
/// Milliseconds since 1970, like Date.now()
pub fn wall() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

pub enum Event {
    Frame,
    Closed,
    Command(String, Option<f64>),
    InputClosed,
}

pub enum Target {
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

fn has(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}
fn value(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}
fn bad(text: &str) -> Fail {
    Fail("arguments", text.to_string())
}

/// <width>x<height>
fn size(args: &[String], name: &str) -> Res<Option<(u32, u32)>> {
    if !has(args, name) {
        return Ok(None);
    }
    let given = value(args, name).and_then(|v| v.split_once('x').and_then(|(w, h)| Some((w.parse().ok()?, h.parse().ok()?))));
    given.filter(|(w, h)| *w > 0 && *h > 0).map(Some).ok_or_else(|| bad(&format!("{name} must be <width>x<height>")))
}
fn exclude(args: &[String]) -> Option<u32> {
    value(args, "--exclude-pid").and_then(|v| v.parse().ok())
}

fn target(args: &[String]) -> Res<Target> {
    let number = |s: &str| s.trim().parse::<isize>().map_err(|_| bad("The screen or window must be a number"));
    Ok(match (value(args, "--window"), value(args, "--display")) {
        (Some(id), None) => Target::Window(number(&id)?),
        (None, Some(id)) => match id.split_once(',') {
            Some((x, y)) => Target::Point(number(x)? as i32, number(y)? as i32),
            None => Target::Monitor(number(&id)?),
        },
        _ => return Err(bad("Give one of --display and --window")),
    })
}

fn options(args: &[String]) -> Res<Options> {
    let target = target(args)?;
    let fps = value(args, "--fps").map_or(Ok(60), |v| v.parse()).map_err(|_| bad("--fps must be a number"))?;
    if !(1..=120).contains(&fps) {
        return Err(bad("--fps must be 1 to 120"));
    }
    Ok(Options { target, fps, output: value(args, "--output").ok_or_else(|| bad("--output is missing"))?, wait: has(args, "--wait") })
}

/// The screen itself, or the one that shows most of the window
fn monitor(target: &Target) -> HMONITOR {
    match *target {
        Target::Point(x, y) => unsafe { MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONULL) },
        Target::Monitor(id) => HMONITOR(id as _),
        Target::Window(id) => unsafe { MonitorFromWindow(HWND(id as _), MONITOR_DEFAULTTONEAREST) },
    }
}

pub fn find(target: &Target) -> Res<GraphicsCaptureItem> {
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
                let monitor = monitor(target);
                let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
                if !GetMonitorInfoW(monitor, &mut info).as_bool() {
                    return Err(Fail("not-found", "The screen was not found".into()));
                }
                interop.CreateForMonitor(monitor).code("not-found", "The screen can't be captured")
            }
        }
    }
}

pub fn read_commands(to: Sender<Event>) {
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

pub const PIXELS: DirectXPixelFormat = DirectXPixelFormat::B8G8R8A8UIntNormalized;

pub fn at_least_one(s: SizeInt32) -> SizeInt32 {
    SizeInt32 { Width: s.Width.max(1), Height: s.Height.max(1) }
}

fn has_property(name: &HSTRING) -> bool {
    ApiInformation::IsPropertyPresent(h!("Windows.Graphics.Capture.GraphicsCaptureSession"), name).unwrap_or(false)
}
fn supported() -> Res<()> {
    if !GraphicsCaptureSession::IsSupported().unwrap_or(false) || !has_property(h!("IsCursorCaptureEnabled")) {
        return Err(Fail("unsupported", "Leaving out the pointer needs Windows 10 version 2004 or newer".into()));
    }
    Ok(())
}

/// Leaves out the pointer, and the yellow frame where Windows allows it. That one is around the picture, not in the way, so a refusal is fine.
pub fn prepare(session: &GraphicsCaptureSession) -> Res<()> {
    static FRAMELESS: OnceLock<bool> = OnceLock::new();
    session.SetIsCursorCaptureEnabled(false).code("unsupported", "The pointer can't be left out")?;
    let allowed = FRAMELESS.get_or_init(|| {
        has_property(h!("IsBorderRequired"))
            && GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless).and_then(|a| a.join()) == Ok(AppCapabilityAccessStatus::Allowed)
    });
    if *allowed {
        let _ = session.SetIsBorderRequired(false);
    }
    Ok(())
}

fn still(args: &[String]) -> Res<()> {
    let target = target(args)?;
    let max = size(args, "--max")?;
    let output = value(args, "--output").ok_or_else(|| bad("--output is missing"))?;
    supported()?;
    let camera = Camera::new().code("capture", "The graphics card can't be used")?;
    let picture = camera.take(&target, Duration::from_secs(5))?;
    let (file, width, height) = camera.encode(&picture, max, &PNG).code("encoder", "The picture could not be saved")?;
    std::fs::write(&output, file).map_err(|e| Fail("write", format!("The picture could not be written: {e}")))?;
    say(&format!(r#"{{"type":"still","width":{width},"height":{height},"scale":{}}}"#, list::scale(monitor(&target))));
    Ok(())
}

fn record(o: Options) -> Res<()> {
    supported()?;
    unsafe {
        let _ = SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS);
        MFStartup(MF_VERSION, MFSTARTUP_FULL).code("encoder", "Media Foundation did not start")?;
    }
    let item = find(&o.target)?;
    let mut gpu = Gpu::new().code("encoder", "The graphics card can't be used")?;
    let (to, events) = channel();
    read_commands(to.clone());

    let mut size = item.Size().code("capture", "The size is unknown")?;
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&gpu.winrt, PIXELS, 3, at_least_one(size)).code("capture", "Capture could not be prepared")?;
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
    prepare(&session)?;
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
                    pool.Recreate(&gpu.winrt, PIXELS, 3, size).code("capture", "The new size could not be used")?;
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
    let sound = has(&args, "--sound");
    let result = if has(&args, "--list") {
        size(&args, "--thumbnails").map(|thumbnails| list::print(exclude(&args), thumbnails))
    } else if has(&args, "--still") {
        still(&args)
    } else if sound {
        sound::record(exclude(&args))
    } else {
        options(&args).and_then(record)
    };
    let code = match result {
        Ok(()) => 0,
        Err(Fail(code, message)) => {
            let line = format!(r#"{{"type":"error","code":"{code}","message":{}}}"#, quote(&message));
            if sound {
                eprintln!("{line}");
            } else {
                say(&line);
            }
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_sizes() {
        let read = |text: &str| size(&["--max".to_string(), text.to_string()], "--max").ok();
        assert_eq!(read("480x300"), Some(Some((480, 300))));
        assert_eq!((read("480"), read("0x300"), read("ax3")), (None, None, None));
        assert_eq!(size(&["--max".to_string()], "--max").ok(), None);
        assert_eq!(size(&[], "--max").ok(), Some(None));
    }
}
