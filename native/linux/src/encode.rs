use gstreamer::prelude::*;
use gstreamer::{glib, ClockTime, MessageView};
use gstreamer_app::AppSrc;
use gstreamer_video::DownstreamForceKeyUnitEvent;

use crate::picture::Picture;
use crate::{Code, Fail, Res};

/// Pictures that may wait for the encoder. More would fill the memory.
const WAITING: u64 = 8;

/// Writes pictures into an MP4 made of small pieces that can be read after a crash.
pub struct Encoder {
    pub width: u32,
    pub height: u32,
    pipeline: gstreamer::Pipeline,
    source: AppSrc,
    /// Size of the pictures sent last
    size: (u32, u32),
    fps: u32,
    last_key: f64,
    written: bool,
}

const fn even(n: u32) -> u32 {
    if n < 2 { 2 } else { n & !1 }
}
fn time(t: f64) -> ClockTime {
    ClockTime::from_nseconds((t.max(0.0) * 1e9).round() as u64)
}

/// The encoders from best to last resort, set so that small text stays sharp. None may hold pictures back:
/// on a still screen only one comes each second, and a crash would lose them.
fn encoders(width: u32, height: u32, fps: u32) -> Vec<String> {
    let kbits = (width as f64 * height as f64 * fps as f64 * 0.2 / 1000.0).clamp(12e3, 160e3) as u32;
    let hardware = |name| {
        [format!("rate-control=cqp qpi=18 qpp=20 key-int-max={fps}"), format!("bitrate={kbits} key-int-max={fps}")]
            .map(|how| format!("{name} b-frames=0 {how} ! h264parse"))
    };
    let mut all = vec![];
    all.extend(hardware("vah264enc"));
    all.extend(hardware("vah264lpenc"));
    // 4K must keep up on an ordinary processor too. It costs a larger file, not sharpness.
    let preset = if width * height * fps > 1920 * 1080 * 60 { "superfast" } else { "veryfast" };
    all.push(format!("x264enc pass=qual quantizer=12 speed-preset={preset} tune=zerolatency bitrate={kbits} vbv-buf-capacity=1000 key-int-max={fps}"));
    let bits = kbits * 1000;
    all.push(format!("openh264enc rate-control=bitrate bitrate={bits} max-bitrate={bits} qp-min=10 qp-max=24 gop-size={fps} complexity=medium ! h264parse"));
    all
}

fn caps(format: &str, width: u32, height: u32) -> String {
    format!("video/x-raw,format=(string){format},width={width},height={height},pixel-aspect-ratio=1/1,colorimetry=bt709,chroma-site=mpeg2")
}

/// Being installed doesn't mean that it works with this graphics card and size, so encode one picture.
fn works(encoder: &str, width: u32, height: u32, fps: u32) -> bool {
    let text = format!("videotestsrc num-buffers=1 pattern=black ! {},framerate={fps}/1 ! {encoder} ! fakesink", caps("{NV12,I420}", width, height));
    let Ok(test) = gstreamer::parse::launch(&text) else { return false };
    let started = test.set_state(gstreamer::State::Playing).is_ok();
    let over = [gstreamer::MessageType::Error, gstreamer::MessageType::Eos];
    let end = test.bus().filter(|_| started).and_then(|b| b.timed_pop_filtered(ClockTime::from_seconds(3), &over));
    let _ = test.set_state(gstreamer::State::Null);
    end.is_some_and(|m| m.type_() == gstreamer::MessageType::Eos)
}

impl Encoder {
    /// Tries the real size, then a smaller picture, because most players stop at 4096.
    pub fn open(picture: &Picture, path: &str, fps: u32) -> Res<Encoder> {
        let (w, h) = (picture.width, picture.height);
        let small = (3840.0 / w as f64).min(2160.0 / h as f64).min(1.0);
        let mut sizes = vec![];
        if w <= 4096 && h <= 4096 {
            sizes.push((even(w), even(h)));
        }
        if small < 1.0 {
            sizes.push((even((w as f64 * small) as u32), even((h as f64 * small) as u32)));
        }
        for (width, height) in sizes {
            if let Some(encoder) = encoders(width, height, fps).into_iter().find(|e| works(e, width, height, fps)) {
                eprintln!("{encoder}");
                return Self::create(&encoder, path, fps, width, height);
            }
        }
        Err(Fail("encoder", "GStreamer has no working H.264 encoder. Install gstreamer1.0-plugins-ugly (x264enc) or gstreamer1.0-plugins-bad (openh264enc)".into()))
    }

    fn create(encoder: &str, path: &str, fps: u32, width: u32, height: u32) -> Res<Encoder> {
        // Find out about a bad path before anything else can go wrong.
        std::fs::File::create(path).code("write", "The file can't be written")?;
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get() / 2).clamp(1, 4);
        let text = format!(
            "appsrc name=source is-live=true format=time ! videoscale n-threads={threads} ! videoconvert \
             ! {},framerate={fps}/1 ! queue max-size-buffers=2 max-size-bytes=0 max-size-time=0 ! {encoder} \
             ! mp4mux fragment-duration=1000 ! filesink name=file",
            caps("{NV12,I420}", width, height)
        );
        let pipeline = gstreamer::parse::launch(&text).code("encoder", "The video could not be started")?;
        let pipeline = pipeline.downcast::<gstreamer::Pipeline>().expect("several elements");
        pipeline.by_name("file").expect("named above").set_property("location", path);
        let source = pipeline.by_name("source").and_downcast::<AppSrc>().expect("named above");
        pipeline.set_state(gstreamer::State::Playing).code("encoder", "The video could not be started")?;
        Ok(Encoder { width, height, pipeline, source, size: (0, 0), fps, last_key: -10.0, written: false })
    }

    /// Adds a picture at this time. false when the encoder is too far behind and it was left out.
    pub fn picture(&mut self, picture: &Picture, t: f64) -> Res<bool> {
        self.check()?;
        if self.source.current_level_buffers() >= WAITING {
            return Ok(false);
        }
        // Cut off an odd last row or column. Making the picture smaller by one point would blur all of it.
        let (width, height) = (picture.width & !1, picture.height & !1);
        if width == 0 || height == 0 {
            return Ok(true);
        }
        if self.size != (width, height) {
            self.size = (width, height);
            self.source.set_caps(Some(&format!("{},framerate={}/1", caps("NV12", width, height), self.fps).parse().expect("well formed")));
        }
        let mut buffer = gstreamer::Buffer::with_size(Picture::nv12_size(width, height)).code("capture", "There is not enough memory")?;
        {
            let buffer = buffer.get_mut().expect("nobody else has it");
            buffer.set_pts(time(t));
            buffer.set_duration(time(1.0 / self.fps as f64));
            picture.nv12(width, height, &mut buffer.map_writable().code("capture", "There is not enough memory")?);
        }
        // A still screen sends few pictures, so counting them would put the key frames far apart.
        if t - self.last_key >= 0.85 {
            self.last_key = t;
            self.source.send_event(DownstreamForceKeyUnitEvent::builder().all_headers(true).build());
        }
        if self.source.push_buffer(buffer).is_err() {
            self.check()?;
            return Err(Fail("encoder", "The encoder stopped".into()));
        }
        self.written = true;
        Ok(true)
    }

    fn check(&self) -> Res<()> {
        let message = self.pipeline.bus().and_then(|b| b.pop_filtered(&[gstreamer::MessageType::Error]));
        message.map_or(Ok(()), |m| Err(problem(&m)))
    }

    pub fn finish(&mut self) -> Res<()> {
        let mut end = Ok(());
        if self.written {
            let _ = self.source.end_of_stream();
            let over = [gstreamer::MessageType::Error, gstreamer::MessageType::Eos];
            end = match self.pipeline.bus().and_then(|b| b.timed_pop_filtered(ClockTime::from_seconds(25), &over)) {
                Some(m) if m.type_() == gstreamer::MessageType::Eos => Ok(()),
                Some(m) => Err(problem(&m)),
                None => Err(Fail("write", "The file could not be finished".into())),
            };
        }
        let _ = self.pipeline.set_state(gstreamer::State::Null);
        end
    }
}

fn problem(message: &gstreamer::Message) -> Fail {
    let MessageView::Error(e) = message.view() else { return Fail("encoder", "The encoder stopped".into()) };
    eprintln!("{:?}", e.debug());
    let error: glib::Error = e.error();
    match error.kind::<gstreamer::ResourceError>() {
        Some(gstreamer::ResourceError::NoSpaceLeft) => Fail("write", "The disk is full".into()),
        Some(_) => Fail("write", format!("The video could not be written: {error}")),
        None => Fail("encoder", error.to_string()),
    }
}
