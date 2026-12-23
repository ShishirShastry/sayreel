//! Everything the computer plays, as raw samples on the output.
use crate::filler::{Filler, RATE};
use crate::{now, read_commands, wall, Code, Event, Fail, Res};
use std::fs::File;
use std::io::Write;
use std::mem::ManuallyDrop;
use std::os::windows::io::AsHandle;
use std::sync::mpsc::{channel, sync_channel, Receiver, Sender, SyncSender, TryRecvError, TrySendError};
use std::time::Duration;
use windows::core::{implement, Error, Interface, Owned, Ref, Result, HRESULT};
use windows::Win32::Foundation::{ERROR_NOT_FOUND, E_FAIL, HANDLE};
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0};
use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, BLOB, CLSCTX_ALL};
use windows::Win32::System::Threading::{CreateEventW, GetCurrentProcess, SetPriorityClass, WaitForSingleObject, ABOVE_NORMAL_PRIORITY_CLASS};
use windows::Win32::System::Variant::VT_BLOB;

/// Two channels of 32-bit float
const SAMPLE: usize = 8;

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Activated(Sender<()>);
impl IActivateAudioInterfaceCompletionHandler_Impl for Activated_Impl {
    fn ActivateCompleted(&self, _: Ref<IActivateAudioInterfaceAsyncOperation>) -> Result<()> {
        let _ = self.0.send(());
        Ok(())
    }
}

/// All sound but that of a process and its children. Needs Windows 10 version 2004.
unsafe fn all_but(pid: u32) -> Result<IAudioClient> {
    let params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS { TargetProcessId: pid, ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE },
        },
    };
    // Never freed: Windows may still read it after we stopped waiting. It is tiny.
    let blob = BLOB { cbSize: size_of_val(&params) as u32, pBlobData: Box::into_raw(Box::new(params)) as *mut u8 };
    let inner = PROPVARIANT_0_0 { vt: VT_BLOB, wReserved1: 0, wReserved2: 0, wReserved3: 0, Anonymous: PROPVARIANT_0_0_0 { blob } };
    let variant = Box::into_raw(Box::new(PROPVARIANT { Anonymous: PROPVARIANT_0 { Anonymous: ManuallyDrop::new(inner) } }));

    let (to, done) = channel();
    let handler: IActivateAudioInterfaceCompletionHandler = Activated(to).into();
    let operation = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, &IAudioClient::IID, Some(variant), &handler)?;
    done.recv_timeout(Duration::from_secs(3)).map_err(|_| Error::from(E_FAIL))?;
    let (mut result, mut client) = (HRESULT(0), None);
    operation.GetActivateResult(&mut result, &mut client)?;
    result.ok()?;
    client.ok_or(E_FAIL)?.cast()
}

/// The device that plays sound now, and its name inside Windows
unsafe fn default_device() -> Result<(IMMDevice, String)> {
    let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
    let device = devices.GetDefaultAudioEndpoint(eRender, eConsole)?;
    let id = device.GetId()?;
    let name = id.to_string().unwrap_or_default();
    CoTaskMemFree(Some(id.0 as _));
    Ok((device, name))
}

struct Source {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    arrived: Owned<HANDLE>,
    /// None when Windows itself follows the default device
    device: Option<String>,
}

impl Source {
    fn open(without: Option<u32>) -> Result<Source> {
        unsafe {
            if let Some(pid) = without {
                if let Ok(source) = all_but(pid).and_then(|client| Self::start(client, None)) {
                    return Ok(source);
                }
            }
            let (device, name) = default_device()?;
            Self::start(device.Activate(CLSCTX_ALL, None)?, Some(name))
        }
    }

    unsafe fn start(client: IAudioClient, device: Option<String>) -> Result<Source> {
        let format = WAVEFORMATEX {
            wFormatTag: 3, // WAVE_FORMAT_IEEE_FLOAT
            nChannels: 2,
            nSamplesPerSec: RATE as u32,
            nAvgBytesPerSec: RATE as u32 * SAMPLE as u32,
            nBlockAlign: SAMPLE as u16,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        // Windows converts from the format of the device.
        let flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 5_000_000, 0, &format, None)?;
        let arrived = Owned::new(CreateEventW(None, false, false, None)?);
        client.SetEventHandle(*arrived)?;
        let capture = client.GetService()?;
        client.Start()?;
        Ok(Source { client, capture, arrived, device })
    }

    /// The default device is another one now
    fn is_old(&self) -> bool {
        self.device.as_ref().is_some_and(|mine| unsafe { default_device() }.map_or(true, |(_, name)| name != *mine))
    }

    /// Sends what has come. False when nobody listens any more.
    fn drain(&self, filler: &mut Filler, output: &Output) -> Result<bool> {
        unsafe {
            while self.capture.GetNextPacketSize()? > 0 {
                let (mut data, mut count, mut flags, mut at) = (std::ptr::null_mut(), 0u32, 0u32, 0u64);
                self.capture.GetBuffer(&mut data, &mut count, &mut flags, None, Some(&mut at))?;
                let count = count as usize;
                let silent = data.is_null() || flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
                let sound = if silent { vec![0; count * SAMPLE] } else { std::slice::from_raw_parts(data, count * SAMPLE).to_vec() };
                self.capture.ReleaseBuffer(count as u32)?;
                if count == 0 {
                    break;
                }
                let time = now();
                let mut moment = at as f64 / 1e7;
                if flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 != 0 || !(time - 3.0..time + 0.05).contains(&moment) {
                    moment = time - count as f64 / RATE;
                }
                if !silence(output, || filler.until(moment - 1.0)) || !output.send(placed(filler, moment, time, sound)) {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }
}
impl Drop for Source {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

fn placed(filler: &mut Filler, moment: f64, time: f64, sound: Vec<u8>) -> Vec<u8> {
    let place = filler.place(moment, sound.len() / SAMPLE, time);
    let mut out = vec![0; place.silence * SAMPLE];
    out.extend_from_slice(&sound[place.skip * SAMPLE..]);
    if place.again {
        out.extend_from_slice(&sound[sound.len() - SAMPLE..]);
    }
    out
}

/// Sends silence until no more is needed. After the computer slept this can be hours.
fn silence(output: &Output, mut more: impl FnMut() -> usize) -> bool {
    loop {
        match more() {
            0 => return true,
            count if !output.send(vec![0; count * SAMPLE]) => return false,
            _ => {}
        }
    }
}

/// Writes from a thread of its own, because an app that is busy must not hold up the sound.
struct Output {
    to: SyncSender<Vec<u8>>,
    done: Receiver<()>,
    events: Receiver<Event>,
}

impl Output {
    fn new(mut file: File, events: Receiver<Event>) -> Output {
        // More than half a minute. What comes after that is lost, and silence takes its place.
        let (to, from) = sync_channel::<Vec<u8>>(4000);
        let (finished, done) = channel();
        std::thread::spawn(move || {
            for sound in from {
                if file.write_all(&sound).is_err() {
                    break;
                }
            }
            let _ = finished.send(());
        });
        Output { to, done, events }
    }

    /// False when it is time to end
    fn send(&self, mut sound: Vec<u8>) -> bool {
        while !sound.is_empty() {
            match self.to.try_send(sound) {
                Ok(()) => return true,
                Err(TrySendError::Disconnected(_)) => return false,
                Err(TrySendError::Full(back)) => sound = back,
            }
            if self.should_stop() {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        true
    }

    fn should_stop(&self) -> bool {
        loop {
            match self.events.try_recv() {
                Ok(Event::Command(name, _)) if name != "stop" => {}
                Err(TryRecvError::Empty) => return false,
                _ => return true,
            }
        }
    }

    fn finish(self) {
        drop(self.to);
        let _ = self.done.recv_timeout(Duration::from_secs(2));
    }
}

pub fn record(without: Option<u32>) -> Res<()> {
    let _ = unsafe { SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS) };
    let mut source = match Source::open(without) {
        // No loudspeaker is no error: one may be plugged in later.
        Err(e) if e.code() == ERROR_NOT_FOUND.to_hresult() => None,
        other => Some(other.code("capture", "The computer's sound can't be recorded")?),
    };
    let mut file = std::io::stdout().as_handle().try_clone_to_owned().map(File::from).map_err(|e| Fail("write", e.to_string()))?;
    let start = now();
    let mut filler = Filler::new(start);
    let head = format!("{{\"type\":\"sound\",\"rate\":{RATE},\"channels\":2,\"startedAt\":{:.1}}}\n", wall());
    file.write_all(head.as_bytes()).map_err(|e| Fail("write", e.to_string()))?;
    let (to, events) = channel();
    read_commands(to);
    let output = Output::new(file, events);

    let mut checked = start;
    while !output.should_stop() {
        match &source {
            Some(s) => unsafe { _ = WaitForSingleObject(*s.arrived, 10) },
            None => std::thread::sleep(Duration::from_millis(10)),
        }
        match source.as_ref().map(|s| s.drain(&mut filler, &output)) {
            Some(Ok(false)) => break,
            // The device is gone or has changed.
            Some(Err(_)) => {
                source = None;
                checked = now() - 0.45;
            }
            _ => {}
        }
        if now() - checked > 0.5 {
            if source.as_ref().is_none_or(Source::is_old) {
                source = Source::open(without).ok();
            }
            checked = now();
        }
        if !silence(&output, || filler.idle(now())) {
            break;
        }
    }
    silence(&output, || filler.until(now()));
    output.finish();
    Ok(())
}
