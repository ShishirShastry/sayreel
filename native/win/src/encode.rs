use crate::gpu::Gpu;
use crate::{Code, Fail, Res};
use windows::core::{Interface, Result, GUID, HSTRING};
use windows::Win32::Foundation::E_FAIL;
use windows::Win32::Graphics::Direct3D11::{ID3D11Texture2D, D3D11_BIND_RENDER_TARGET, D3D11_BIND_VIDEO_ENCODER};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Variant::VARIANT;

/// Writes pictures into an MP4 made of small pieces that can be read after a crash.
pub struct Encoder {
    pub width: u32,
    pub height: u32,
    pub codec: &'static str,
    writer: IMFSinkWriter,
    stream: u32,
    samples: IMFVideoSampleAllocatorEx,
    control: Option<ICodecAPI>,
    /// Waits for the next one, because only then is it known how long it lasts.
    pending: Option<(IMFSample, f64)>,
    last_key: f64,
    step: f64,
    written: bool,
    _manager: IMFDXGIDeviceManager,
}

const fn pair(high: u32, low: u32) -> u64 {
    ((high as u64) << 32) | low as u64
}
const fn even(n: u32) -> u32 {
    if n < 2 { 2 } else { n & !1 }
}
/// Bits per second that keep small text sharp; the same as in capture/codec.ts
fn bitrate(width: u32, height: u32, fps: u32) -> u32 {
    (width as f64 * height as f64 * fps as f64 * 0.1).clamp(6e6, 80e6) as u32
}
fn time(t: f64) -> i64 {
    (t * 1e7).round() as i64
}

impl Encoder {
    /// Tries the real size in H.264, then in HEVC for pictures H.264 can't hold, then a smaller H.264 picture.
    pub fn open(gpu: &mut Gpu, path: &str, fps: u32) -> Res<Encoder> {
        let (w, h) = gpu.size();
        let small = (3840.0 / w as f64).min(2160.0 / h as f64).min(1.0);
        let mut tries = vec![];
        if w <= 4096 && h <= 4096 {
            tries.push(("avc", even(w), even(h)));
        }
        tries.push(("hevc", even(w), even(h)));
        if small < 1.0 {
            tries.push(("avc", even((w as f64 * small) as u32), even((h as f64 * small) as u32)));
        }
        let mut problem = None;
        for (codec, width, height) in tries {
            match Self::create(gpu, path, fps, codec, width, height) {
                Ok(encoder) => return Ok(encoder),
                Err(e) => {
                    eprintln!("{codec} {width}x{height}: {e}");
                    problem.get_or_insert(e);
                    let _ = std::fs::remove_file(path);
                }
            }
        }
        Err(problem.unwrap_or(E_FAIL.into())).code("encoder", "The video could not be started")
    }

    fn create(gpu: &mut Gpu, path: &str, fps: u32, codec: &'static str, width: u32, height: u32) -> Result<Encoder> {
        unsafe {
            let (mut token, mut manager) = (0u32, None);
            MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
            let manager: IMFDXGIDeviceManager = manager.ok_or(E_FAIL)?;
            manager.ResetDevice(&gpu.device, token)?;

            let mut settings = None;
            MFCreateAttributes(&mut settings, 6)?;
            let settings = settings.ok_or(E_FAIL)?;
            settings.SetGUID(&MF_TRANSCODE_CONTAINERTYPE, &MFTranscodeContainerType_FMPEG4)?;
            settings.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)?;
            // A busy encoder must not hold up the capture. The number of pictures under way is limited below.
            settings.SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING, 1)?;
            settings.SetUnknown(&MF_SINK_WRITER_D3D_MANAGER, &manager)?;
            let writer = MFCreateSinkWriterFromURL(&HSTRING::from(path), None, &settings)?;

            let describe = |format: &GUID| -> Result<IMFMediaType> {
                let t = MFCreateMediaType()?;
                t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                t.SetGUID(&MF_MT_SUBTYPE, format)?;
                t.SetUINT64(&MF_MT_FRAME_SIZE, pair(width, height))?;
                t.SetUINT64(&MF_MT_FRAME_RATE, pair(fps, 1))?;
                t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))?;
                t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
                t.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32)?;
                t.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32)?;
                t.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)?;
                t.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)?;
                Ok(t)
            };
            let bits = bitrate(width, height, fps);
            let output = describe(if codec == "avc" { &MFVideoFormat_H264 } else { &MFVideoFormat_HEVC })?;
            output.SetUINT32(&MF_MT_AVG_BITRATE, bits)?;
            if codec == "avc" {
                output.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32)?;
            }
            let stream = writer.AddStream(&output)?;

            let mut tuning = None;
            MFCreateAttributes(&mut tuning, 4)?;
            let tuning = tuning.ok_or(E_FAIL)?;
            tuning.SetUINT32(&CODECAPI_AVEncCommonRateControlMode, eAVEncCommonRateControlMode_UnconstrainedVBR.0 as u32)?;
            tuning.SetUINT32(&CODECAPI_AVEncCommonMeanBitRate, bits)?;
            tuning.SetUINT32(&CODECAPI_AVEncMPVGOPSize, fps)?;
            tuning.SetUINT32(&CODECAPI_AVEncMPVDefaultBPictureCount, 0)?;
            let input = describe(&MFVideoFormat_NV12)?;
            // Some drivers refuse a setting they don't know; their own are good enough.
            writer.SetInputMediaType(stream, &input, &tuning).or_else(|_| writer.SetInputMediaType(stream, &input, None))?;

            let samples = allocator(&manager, &input, (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_VIDEO_ENCODER.0) as u32)
                .or_else(|_| allocator(&manager, &input, D3D11_BIND_RENDER_TARGET.0 as u32))?;
            writer.BeginWriting()?;
            let mut control = std::ptr::null_mut();
            let control = writer.GetServiceForStream(stream, &GUID::zeroed(), &ICodecAPI::IID, &mut control).ok()
                .filter(|_| !control.is_null()).map(|_| ICodecAPI::from_raw(control));
            let mut encoder = Encoder {
                width, height, codec, writer, stream, samples, control, pending: None, last_key: -10.0, step: 1.0 / fps as f64, written: false, _manager: manager,
            };
            // Find out now, not after the start, whether this graphics card can draw into these textures.
            encoder.sample(gpu)?;
            Ok(encoder)
        }
    }

    fn sample(&mut self, gpu: &mut Gpu) -> Result<IMFSample> {
        unsafe {
            let sample = self.samples.AllocateSample()?;
            let buffer = sample.GetBufferByIndex(0)?;
            let surface: IMFDXGIBuffer = buffer.cast()?;
            let mut texture = std::ptr::null_mut();
            surface.GetResource(&ID3D11Texture2D::IID, &mut texture)?;
            let texture = ID3D11Texture2D::from_raw(texture);
            gpu.draw(&texture, surface.GetSubresourceIndex()?, self.width, self.height)?;
            // Without a length, the encoder takes the picture for empty.
            buffer.SetCurrentLength(buffer.cast::<IMF2DBuffer>()?.GetContiguousLength()?)?;
            Ok(sample)
        }
    }

    /// Adds the newest picture at this time. false when the encoder is too far behind and it was left out.
    pub fn picture(&mut self, gpu: &mut Gpu, t: f64) -> Res<bool> {
        let sample = match self.sample(gpu) {
            Err(e) if e.code() == MF_E_SAMPLEALLOCATOR_EMPTY => return Ok(false),
            other => other.code("capture", "A picture could not be prepared")?,
        };
        self.send(t)?;
        self.pending = Some((sample, t));
        Ok(true)
    }

    /// Writes the waiting picture, now that the next one begins at `until`
    fn send(&mut self, until: f64) -> Res<()> {
        let Some((sample, t)) = self.pending.take() else { return Ok(()) };
        let write = || -> Result<()> {
            unsafe {
                sample.SetSampleTime(time(t))?;
                sample.SetSampleDuration((time(until) - time(t)).max(1))?;
                // A still screen sends few pictures, so counting them would put the key frames far apart.
                if t - self.last_key >= 0.95 {
                    if let Some(control) = &self.control {
                        let _ = control.SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &VARIANT::from(1u32));
                    }
                }
                self.writer.WriteSample(self.stream, &sample)
            }
        };
        write().map_err(|e| {
            // HRESULT_FROM_WIN32(ERROR_DISK_FULL)
            let full = e.code().0 as u32 == 0x8007_0070;
            Fail("write", if full { "The disk is full".into() } else { format!("The video could not be written: {e}") })
        })?;
        if t - self.last_key >= 0.95 {
            self.last_key = t;
        }
        self.written = true;
        Ok(())
    }

    pub fn finish(&mut self, end: f64) -> Res<()> {
        let until = self.pending.as_ref().map_or(end, |p| end.max(p.1 + self.step * 0.01));
        self.send(until)?;
        // Finalize refuses a file without pictures; then there is nothing to keep.
        if self.written {
            unsafe { self.writer.Finalize() }.code("write", "The file could not be finished")?;
        }
        Ok(())
    }
}

/// Up to 12 pictures may wait for the encoder. More would fill the graphics memory.
unsafe fn allocator(manager: &IMFDXGIDeviceManager, kind: &IMFMediaType, bind: u32) -> Result<IMFVideoSampleAllocatorEx> {
    let mut raw = std::ptr::null_mut();
    MFCreateVideoSampleAllocatorEx(&IMFVideoSampleAllocatorEx::IID, &mut raw)?;
    let samples = IMFVideoSampleAllocatorEx::from_raw(raw);
    samples.SetDirectXManager(manager)?;
    let mut settings = None;
    MFCreateAttributes(&mut settings, 2)?;
    let settings = settings.ok_or(E_FAIL)?;
    settings.SetUINT32(&MF_SA_D3D11_BINDFLAGS, bind)?;
    settings.SetUINT32(&MF_SA_BUFFERS_PER_SAMPLE, 1)?;
    samples.InitializeSampleAllocatorEx(3, 12, &settings, kind)?;
    Ok(samples)
}
