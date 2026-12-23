//! Records the picture of a screen or window without the pointer, and the computer's sound. See ../PROTOCOL.md.
mod encode;
mod list;
mod picture;
mod portal;
mod sound;
mod timeline;
mod x11;

use std::io::{BufRead, Write};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use encode::Encoder;
use picture::Picture;
use timeline::Timeline;

pub struct Fail(pub &'static str, pub String);
pub type Res<T> = Result<T, Fail>;
/// Gives an error one of our codes
pub trait Code<T> {
    fn code(self, code: &'static str, what: &str) -> Res<T>;
}
impl<T, E: std::fmt::Display> Code<T> for Result<T, E> {
    fn code(self, code: &'static str, what: &str) -> Res<T> {
        self.map_err(|e| Fail(code, format!("{what}: {e}")))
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

/// Seconds of a clock that nobody sets
pub fn now() -> f64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_secs_f64()
}
/// Milliseconds since 1970, like Date.now()
pub fn wall() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}
pub fn on_wayland() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty())
}

pub enum Event {
    Command(String, Option<f64>),
    InputClosed,
}

#[derive(Clone, Copy)]
pub enum Target {
    Point(i32, i32),
    Display(u32),
    Window(u32),
    /// The system's own picker, for a window or a screen
    Ask { window: bool },
}

/// Whether there is a newer picture
pub enum Look {
    New,
    Same,
    Gone,
}
pub trait Source {
    fn look(&mut self, picture: &mut Picture) -> Res<Look>;
    fn scale(&self) -> f64;
}

struct Args(Vec<String>);

impl Args {
    fn has(&self, name: &str) -> bool {
        self.0.iter().any(|a| a == name)
    }
    fn value(&self, name: &str) -> Option<&str> {
        self.0.iter().position(|a| a == name).and_then(|i| self.0.get(i + 1)).map(|v| v.as_str())
    }
    fn output(&self) -> Res<&str> {
        self.value("--output").ok_or_else(|| bad("--output is missing"))
    }
    /// Like 320x200
    fn size(&self, name: &str) -> Res<Option<(u32, u32)>> {
        if !self.has(name) {
            return Ok(None);
        }
        let size = self.value(name).and_then(|v| v.split_once('x')).and_then(|(w, h)| Some((w.parse().ok()?, h.parse().ok()?)));
        size.filter(|s| s.0 > 0 && s.1 > 0).map(Some).ok_or_else(|| bad(&format!("{name} must be like 320x200")))
    }
    fn target(&self) -> Res<Target> {
        let number = |s: &str| s.trim().parse::<u32>().map_err(|_| bad("The screen or window must be a number"));
        let target = match (self.value("--window"), self.value("--display")) {
            (Some("ask"), None) => Target::Ask { window: true },
            (None, Some("ask")) => Target::Ask { window: false },
            (Some(id), None) => Target::Window(number(id)?),
            (None, Some(id)) => match id.split_once(',') {
                Some((x, y)) => Target::Point(number(x)? as i32, number(y)? as i32),
                None => Target::Display(number(id)?),
            },
            _ => return Err(bad("Give one of --display and --window")),
        };
        if on_wayland() && !matches!(target, Target::Ask { .. }) {
            return Err(bad("On Wayland the screen or window must be “ask”"));
        }
        Ok(target)
    }
}
fn bad(text: &str) -> Fail {
    Fail("arguments", text.to_string())
}

fn open(target: Target) -> Res<Box<dyn Source>> {
    Ok(match target {
        Target::Ask { window } => Box::new(portal::Portal::open(window)?),
        _ => Box::new(x11::X11::open(target)?),
    })
}

fn first(source: &mut dyn Source) -> Res<Picture> {
    let started_waiting = now();
    let mut picture = Picture::default();
    while now() - started_waiting < 5.0 {
        match source.look(&mut picture)? {
            Look::New => return Ok(picture),
            Look::Same => std::thread::sleep(Duration::from_millis(10)),
            Look::Gone => return Err(Fail("not-found", "The screen or window was closed".into())),
        }
    }
    Err(Fail("no-picture", "No picture arrived".into()))
}

fn still(args: &Args) -> Res<()> {
    let (output, limit) = (args.output()?, args.size("--max")?);
    let mut source = open(args.target()?)?;
    let picture = first(&mut *source)?.within(limit);
    picture.save_png(output)?;
    say(&format!(r#"{{"type":"still","width":{},"height":{},"scale":{}}}"#, picture.width, picture.height, source.scale()));
    Ok(())
}

fn read_commands() -> Receiver<Event> {
    let (to, events) = channel();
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
    events
}

/// Puts pictures on the recorded timeline.
struct Recorder {
    source: Box<dyn Source>,
    picture: Picture,
    encoder: Encoder,
    timeline: Timeline,
    step: f64,
    last: f64,
    /// A newer picture than the last written one is waiting
    fresh: bool,
    told: bool,
}

impl Recorder {
    /// Writes the newest picture at recorded time t. The file can't tell moments less than a millisecond apart.
    fn write(&mut self, t: f64) -> Res<()> {
        if t > self.last + 0.001 {
            self.fresh = !self.encoder.picture(&self.picture, t)?;
            if !self.fresh {
                self.last = t;
            }
        }
        Ok(())
    }

    /// false when the screen or window went away
    fn look(&mut self) -> Res<bool> {
        let moment = now();
        match self.source.look(&mut self.picture)? {
            Look::Gone => return Ok(false),
            Look::New => self.fresh = true,
            Look::Same => {}
        }
        // A still screen is written again about once a second.
        if let Some(t) = self.timeline.at(moment).filter(|t| self.fresh || t - self.last > 0.9) {
            self.write(t)?;
        }
        Ok(true)
    }

    fn begin(&mut self, moment: f64) -> Res<()> {
        self.source.look(&mut self.picture)?;
        self.fresh = true;
        self.timeline.resume(moment);
        self.write(self.timeline.elapsed(moment))?;
        if !self.told {
            self.told = true;
            let at = wall() - (now() - moment) * 1000.0;
            say(&format!(r#"{{"type":"started","startedAt":{at:.1},"width":{},"height":{}}}"#, self.encoder.width, self.encoder.height));
        }
        Ok(())
    }

    fn finish(&mut self, end: f64) -> Res<f64> {
        self.timeline.pause(end);
        let mut duration = 0.0;
        if self.timeline.started() {
            // The last picture lasts until the end.
            duration = self.timeline.elapsed(end).max(self.last + self.step);
            self.write(duration - self.step)?;
        }
        self.encoder.finish()?;
        Ok(duration)
    }
}

fn record(args: &Args) -> Res<()> {
    let output = args.output()?;
    let fps: u32 = args.value("--fps").map_or(Ok(60), |v| v.parse()).map_err(|_| bad("--fps must be a number"))?;
    if !(1..=120).contains(&fps) {
        return Err(bad("--fps must be 1 to 120"));
    }
    let mut source = open(args.target()?)?;
    let picture = first(&mut *source)?;
    let encoder = Encoder::open(&picture, output, fps)?;
    say(&format!(r#"{{"type":"ready","width":{},"height":{},"codec":"avc"}}"#, encoder.width, encoder.height));
    let mut r = Recorder { source, picture, encoder, timeline: Timeline::default(), step: 1.0 / fps as f64, last: -1.0, fresh: false, told: false };
    if !args.has("--wait") {
        r.begin(now())?;
    }
    let events = read_commands();
    let mut next = now();
    let (end, reason) = loop {
        match events.recv_timeout(Duration::from_secs_f64((next - now()).max(0.0))) {
            Ok(Event::Command(name, moment)) => {
                let at = moment.map_or_else(now, |m| now() - (wall() - m) / 1000.0);
                match name.as_str() {
                    "stop" => break (at, "command"),
                    "pause" => r.timeline.pause(at),
                    "resume" if !r.timeline.running() => {
                        r.begin(at)?;
                        next = now() + r.step;
                    }
                    _ => {}
                }
            }
            Ok(Event::InputClosed) | Err(RecvTimeoutError::Disconnected) => break (now(), "input-closed"),
            Err(RecvTimeoutError::Timeout) => {
                if !r.look()? {
                    break (now(), "closed");
                }
                // Between recordings it is enough to notice that the window closed.
                next = (next + if r.timeline.running() { r.step } else { 0.25 }).max(now());
            }
        }
    };
    let duration = r.finish(end)?;
    say(&format!(r#"{{"type":"stopped","duration":{duration:.4},"reason":"{reason}"}}"#));
    Ok(())
}

fn run(args: &Args) -> Res<()> {
    gstreamer::init().code("unsupported", "GStreamer did not start")?;
    if args.has("--list") {
        list::print(args.value("--exclude-pid").and_then(|v| v.parse().ok()), args.size("--thumbnails")?)
    } else if args.has("--still") {
        still(args)
    } else if args.has("--sound") {
        sound::send(read_commands())
    } else {
        record(args)
    }
}

fn main() {
    now();
    let args = Args(std::env::args().skip(1).collect());
    let code = match run(&args) {
        Ok(()) => 0,
        Err(Fail(code, message)) => {
            let line = format!(r#"{{"type":"error","code":"{code}","message":{}}}"#, quote(&message));
            // With --sound the output holds samples.
            if args.has("--sound") { eprintln!("{line}") } else { say(&line) }
            1
        }
    };
    // The thread that reads commands may still be waiting for input.
    std::process::exit(code);
}
