//! Everything the computer plays, on the output, always as much as time has passed.
use std::io::Write;
use std::sync::mpsc::{Receiver, TryRecvError};

use gstreamer::prelude::*;
use gstreamer::{ClockTime, MessageView};
use gstreamer_app::AppSink;

use crate::{now, wall, Code, Event, Fail, Res};

const RATE: f64 = 48000.0;
const FRAME: usize = 8;
/// Seconds without sound from the system before silence takes its place
const PATIENCE: f64 = 0.25;

struct Output {
    /// The moment of the first sample
    from: Option<f64>,
    sent: u64,
    /// Smoothed seconds that the sound is behind the clock
    behind: f64,
}

impl Output {
    fn begin(&mut self, at: f64) -> std::io::Result<()> {
        self.from = Some(at);
        writeln!(std::io::stdout(), r#"{{"type":"sound","rate":48000,"channels":2,"startedAt":{:.1}}}"#, wall() - (now() - at) * 1000.0)
    }
    fn missing(&self) -> f64 {
        self.from.map_or(0.0, |from| now() - from - self.sent as f64 / RATE)
    }
    fn write(&mut self, samples: &[u8]) -> std::io::Result<()> {
        self.sent += (samples.len() / FRAME) as u64;
        let mut out = std::io::stdout().lock();
        out.write_all(samples)?;
        out.flush()
    }
    fn silence(&mut self) -> std::io::Result<()> {
        self.behind = 0.0;
        self.write(&vec![0; (self.missing().max(0.0) * RATE) as usize * FRAME])
    }
    fn sound(&mut self, samples: &[u8]) -> std::io::Result<()> {
        // Sound cards run a little faster or slower than the clock. One sample more or less at a time can't be heard.
        let after = self.missing() - (samples.len() / FRAME) as f64 / RATE;
        self.behind += (after - self.behind) * 0.02;
        if after < -PATIENCE {
            return Ok(()); // Late sound, after silence already took its place
        }
        if self.behind < -0.01 && samples.len() > FRAME {
            return self.write(&samples[FRAME..]);
        }
        self.write(samples)?;
        if self.behind > 0.01 && samples.len() >= FRAME {
            self.write(&samples[samples.len() - FRAME..])?;
        }
        Ok(())
    }
}

pub fn send(events: Receiver<Event>) -> Res<()> {
    let text = "pulsesrc device=@DEFAULT_MONITOR@ client-name=Sayreel buffer-time=200000 latency-time=10000 ! audioconvert ! audioresample \
        ! audio/x-raw,format=F32LE,layout=interleaved,rate=48000,channels=2,channel-mask=(bitmask)3 ! appsink name=sink sync=false";
    let pipeline = gstreamer::parse::launch(text).code("unsupported", "The PulseAudio plugin of GStreamer is missing")?;
    let sink = pipeline.downcast_ref::<gstreamer::Bin>().and_then(|b| b.by_name("sink")).and_downcast::<AppSink>().expect("named above");
    let bus = pipeline.bus().expect("a pipeline has one");
    let error = || match bus.pop_filtered(&[gstreamer::MessageType::Error]) {
        Some(m) => match m.view() {
            MessageView::Error(e) => Err(Fail("capture", format!("The computer's sound can't be recorded: {}", e.error()))),
            _ => Ok(()),
        },
        None => Ok(()),
    };
    if pipeline.set_state(gstreamer::State::Playing).is_err() {
        error()?;
        return Err(Fail("capture", "The computer's sound can't be recorded".into()));
    }
    let begun = now();
    let mut last = begun;
    let mut out = Output { from: None, sent: 0, behind: 0.0 };
    loop {
        match events.try_recv() {
            Ok(Event::Command(name, _)) if name == "stop" => break,
            Ok(Event::InputClosed) | Err(TryRecvError::Disconnected) => break,
            _ => {}
        }
        let sample = sink.try_pull_sample(ClockTime::from_mseconds(10));
        let map = sample.as_ref().and_then(|s| s.buffer()).and_then(|b| b.map_readable().ok());
        let written = if let Some(samples) = map.filter(|m| !m.is_empty()) {
            last = now();
            let begin = if out.from.is_none() { out.begin(last - (samples.len() / FRAME) as f64 / RATE) } else { Ok(()) };
            begin.and_then(|_| out.sound(&samples))
        } else {
            error()?;
            if now() - last < PATIENCE {
                continue;
            }
            // Some systems send nothing at all while nothing plays.
            let begin = if out.from.is_none() { out.begin(begun) } else { Ok(()) };
            begin.and_then(|_| out.silence())
        };
        if written.is_err() {
            break; // Nobody listens any more
        }
    }
    let _ = pipeline.set_state(gstreamer::State::Null);
    Ok(())
}
