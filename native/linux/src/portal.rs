//! Wayland: the system asks which screen or window to show, and sends its pictures through PipeWire.
use std::os::fd::{IntoRawFd, OwnedFd};

use ashpd::desktop::screencast::{CursorMode, Screencast, SourceType};
use ashpd::desktop::{PersistMode, ResponseError, Session};
use gstreamer::prelude::*;
use gstreamer_app::AppSink;
use gstreamer_video::{VideoCropMeta, VideoFormat, VideoFrameExt, VideoFrameRef, VideoInfo};

use crate::picture::Picture;
use crate::{Code, Fail, Look, Res, Source};

pub struct Portal {
    pipeline: gstreamer::Pipeline,
    sink: AppSink,
    // The pictures end with the session, and the session with its connection.
    _session: Session<'static, Screencast<'static>>,
    _runtime: tokio::runtime::Runtime,
}

async fn ask(window: bool) -> ashpd::Result<(Session<'static, Screencast<'static>>, u32, OwnedFd)> {
    let portal = Screencast::new().await?;
    let session = portal.create_session().await?;
    let kind = if window { SourceType::Window } else { SourceType::Monitor };
    portal.select_sources(&session, CursorMode::Embedded, kind.into(), false, None, PersistMode::DoNot).await?;
    let answer = portal.start(&session, None).await?.response()?;
    let node = answer.streams().first().ok_or(ashpd::Error::NoResponse)?.pipe_wire_node_id();
    let remote = portal.open_pipe_wire_remote(&session).await?;
    Ok((session, node, remote))
}

impl Portal {
    pub fn open(window: bool) -> Res<Portal> {
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().code("capture", "Capture could not be prepared")?;
        let (session, node, remote) = runtime.block_on(ask(window)).map_err(|e| match e {
            ashpd::Error::Response(ResponseError::Cancelled) => Fail("permission", "No screen or window was chosen".into()),
            e => Fail("unsupported", format!("The desktop's screen sharing can't be used: {e}")),
        })?;
        let text = format!(
            "pipewiresrc fd={} path={node} always-copy=true ! video/x-raw,format={{BGRx,BGRA,RGBx,RGBA}} ! appsink name=sink sync=false max-buffers=1 drop=true",
            remote.into_raw_fd()
        );
        let pipeline = gstreamer::parse::launch(&text).code("unsupported", "The PipeWire plugin of GStreamer is missing")?;
        let pipeline = pipeline.downcast::<gstreamer::Pipeline>().expect("several elements");
        let sink = pipeline.by_name("sink").and_downcast::<AppSink>().expect("named above");
        pipeline.set_state(gstreamer::State::Playing).code("capture", "Capture did not start")?;
        Ok(Portal { pipeline, sink, _session: session, _runtime: runtime })
    }
}

impl Source for Portal {
    fn look(&mut self, picture: &mut Picture) -> Res<Look> {
        let Some(sample) = self.sink.try_pull_sample(gstreamer::ClockTime::ZERO) else {
            let over = [gstreamer::MessageType::Error, gstreamer::MessageType::Eos];
            let ended = self.pipeline.bus().and_then(|b| b.pop_filtered(&over)).is_some();
            return Ok(if ended { Look::Gone } else { Look::Same });
        };
        let read = || {
            let (buffer, info) = (sample.buffer()?, VideoInfo::from_caps(sample.caps()?).ok()?);
            // A window may fill only a part of the picture.
            let part = buffer.meta::<VideoCropMeta>().map(|m| m.rect()).filter(|r| r.2 > 0 && r.3 > 0);
            let (x, y, width, height) = part.unwrap_or((0, 0, info.width(), info.height()));
            let frame = VideoFrameRef::from_buffer_ref_readable(buffer, &info).ok()?;
            let (all, stride) = (frame.plane_data(0).ok()?, frame.plane_stride()[0] as usize);
            let mut data = Vec::with_capacity((width * height * 4) as usize);
            for row in y..y + height {
                let from = row as usize * stride + x as usize * 4;
                data.extend_from_slice(all.get(from..from + width as usize * 4)?);
            }
            if matches!(info.format(), VideoFormat::Rgbx | VideoFormat::Rgba) {
                data.chunks_exact_mut(4).for_each(|p| p.swap(0, 2));
            }
            Some((width, height, data))
        };
        // PipeWire also sends empty buffers when only the pointer moved.
        let Some((width, height, data)) = read() else { return Ok(Look::Same) };
        Ok(if picture.update(width, height, &data) { Look::New } else { Look::Same })
    }
    /// The portal doesn't tell
    fn scale(&self) -> f64 {
        1.0
    }
}

impl Drop for Portal {
    fn drop(&mut self) {
        let _ = self.pipeline.set_state(gstreamer::State::Null);
    }
}
