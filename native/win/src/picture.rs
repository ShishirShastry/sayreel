//! Single pictures: the still, and the thumbnails of the list.
use crate::{at_least_one, find, prepare, Code, Fail, Res, Target, PIXELS};
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};
use windows::core::{IInspectable, Interface, Result, GUID};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::Direct3D11CaptureFramePool;
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Win32::Foundation::{E_FAIL, HGLOBAL, HMODULE};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::Graphics::Imaging::*;
use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};

pub const PNG: GUID = GUID_ContainerFormatPng;
pub const JPEG: GUID = GUID_ContainerFormatJpeg;

/// Four bytes for each pixel: blue, green, red, unused
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pixels: Vec<u8>,
}

/// Takes pictures and turns them into files. One for each thread.
pub struct Camera {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    winrt: IDirect3DDevice,
    imaging: IWICImagingFactory,
}

impl Camera {
    pub fn new() -> Result<Camera> {
        unsafe {
            let (mut device, mut context) = (None, None);
            // The slow software device is good enough for a picture when there is no graphics card.
            let mut made = Err(E_FAIL.into());
            for kind in [D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP] {
                made = D3D11CreateDevice(None, kind, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut device), None, Some(&mut context));
                if made.is_ok() {
                    break;
                }
            }
            made?;
            let device: ID3D11Device = device.ok_or(E_FAIL)?;
            let context: ID3D11DeviceContext = context.ok_or(E_FAIL)?;
            // Capture uses the device from a thread of its own.
            let _ = context.cast::<ID3D11Multithread>()?.SetMultithreadProtected(true);
            let winrt = CreateDirect3D11DeviceFromDXGIDevice(&device.cast::<IDXGIDevice>()?)?.cast()?;
            Ok(Camera { device, context, winrt, imaging: CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)? })
        }
    }

    pub fn take(&self, target: &Target, within: Duration) -> Res<Picture> {
        let failed = "The picture could not be taken";
        let item = find(target)?;
        let size = item.Size().code("capture", "The size is unknown")?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&self.winrt, PIXELS, 1, at_least_one(size)).code("capture", failed)?;
        let (to, arrived) = channel();
        pool.FrameArrived(&TypedEventHandler::<Direct3D11CaptureFramePool, IInspectable>::new(move |_, _| {
            let _ = to.send(());
            Ok(())
        }))
        .code("capture", failed)?;
        let session = pool.CreateCaptureSession(&item).code("capture", failed)?;
        prepare(&session)?;
        session.StartCapture().code("capture", failed)?;

        let end = Instant::now() + within;
        let picture = loop {
            if arrived.recv_timeout(end.saturating_duration_since(Instant::now())).is_err() {
                break Err(Fail("no-picture", "No picture arrived".into()));
            }
            let Ok(frame) = pool.TryGetNextFrame() else { continue };
            let content = frame.ContentSize().code("capture", failed)?;
            if content.Width > 0 && content.Height > 0 {
                let access: IDirect3DDxgiInterfaceAccess = frame.Surface().and_then(|s| s.cast()).code("capture", failed)?;
                let texture: ID3D11Texture2D = unsafe { access.GetInterface() }.code("capture", failed)?;
                break self.read(&texture, content.Width as u32, content.Height as u32).code("capture", failed);
            }
        };
        let _ = session.Close();
        let _ = pool.Close();
        picture
    }

    /// Brings the pixels from the graphics card into memory
    fn read(&self, from: &ID3D11Texture2D, width: u32, height: u32) -> Result<Picture> {
        unsafe {
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            from.GetDesc(&mut desc);
            let (width, height) = (width.min(desc.Width), height.min(desc.Height));
            desc.Usage = D3D11_USAGE_STAGING;
            desc.BindFlags = 0;
            desc.MiscFlags = 0;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            let mut copy = None;
            self.device.CreateTexture2D(&desc, None, Some(&mut copy))?;
            let copy = copy.ok_or(E_FAIL)?;
            self.context.CopyResource(&copy, from);
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            self.context.Map(&copy, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
            let row = width as usize * 4;
            let mut pixels = Vec::with_capacity(row * height as usize);
            for y in 0..height as usize {
                let start = (map.pData as *const u8).add(y * map.RowPitch as usize);
                pixels.extend_from_slice(std::slice::from_raw_parts(start, row));
            }
            self.context.Unmap(&copy, 0);
            Ok(Picture { width, height, pixels })
        }
    }

    /// The finished file, no larger than `max`, with its size
    pub fn encode(&self, picture: &Picture, max: Option<(u32, u32)>, format: &GUID) -> Result<(Vec<u8>, u32, u32)> {
        let (width, height) = within(picture.width, picture.height, max);
        unsafe {
            let bitmap = self.imaging.CreateBitmapFromMemory(picture.width, picture.height, &GUID_WICPixelFormat32bppBGR, picture.width * 4, &picture.pixels)?;
            let mut source: IWICBitmapSource = bitmap.cast()?;
            if (width, height) != (picture.width, picture.height) {
                let scaler = self.imaging.CreateBitmapScaler()?;
                scaler.Initialize(&source, width, height, WICBitmapInterpolationModeFant)?;
                source = scaler.cast()?;
            }
            // Both encoders take this format as it is.
            let source = WICConvertBitmapSource(&GUID_WICPixelFormat24bppBGR, &source)?;

            let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
            let encoder = self.imaging.CreateEncoder(format, std::ptr::null())?;
            encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
            let (mut frame, mut settings) = (None, None);
            encoder.CreateNewFrame(&mut frame, &mut settings)?;
            let frame: IWICBitmapFrameEncode = frame.ok_or(E_FAIL)?;
            frame.Initialize(settings.as_ref())?;
            frame.SetSize(width, height)?;
            let mut pixels = GUID_WICPixelFormat24bppBGR;
            frame.SetPixelFormat(&mut pixels)?;
            frame.WriteSource(&source, std::ptr::null())?;
            frame.Commit()?;
            encoder.Commit()?;

            let mut info = STATSTG::default();
            stream.Stat(&mut info, STATFLAG_NONAME)?;
            let mut file = vec![0u8; info.cbSize as usize];
            stream.Seek(0, STREAM_SEEK_SET, None)?;
            let mut done = 0u32;
            stream.Read(file.as_mut_ptr() as _, file.len() as u32, Some(&mut done)).ok()?;
            file.truncate(done as usize);
            Ok((file, width, height))
        }
    }
}

/// The largest size inside `max` with the same shape. Never larger than the picture.
fn within(width: u32, height: u32, max: Option<(u32, u32)>) -> (u32, u32) {
    let Some((w, h)) = max else { return (width, height) };
    let scale = (w as f64 / width as f64).min(h as f64 / height as f64).min(1.0);
    (((width as f64 * scale).round() as u32).max(1), ((height as f64 * scale).round() as u32).max(1))
}

pub fn base64(data: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for part in data.chunks(3) {
        let n = (part[0] as u32) << 16 | (*part.get(1).unwrap_or(&0) as u32) << 8 | *part.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            out.push(if i <= part.len() { LETTERS[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_the_shape() {
        assert_eq!(within(1920, 1080, None), (1920, 1080));
        assert_eq!(within(1920, 1080, Some((480, 300))), (480, 270));
        assert_eq!(within(1000, 3000, Some((480, 300))), (100, 300));
        assert_eq!(within(200, 100, Some((480, 300))), (200, 100));
        assert_eq!(within(5000, 2, Some((480, 300))), (480, 1));
    }
    #[test]
    fn writes_base64() {
        let all = ["", "f", "fo", "foo", "foob", "fooba", "foobar"].map(|t| base64(t.as_bytes()));
        assert_eq!(all, ["", "Zg==", "Zm8=", "Zm9v", "Zm9vYg==", "Zm9vYmE=", "Zm9vYmFy"]);
        assert_eq!(base64(&[0xfb, 0xff, 0xfe]), "+//+");
    }
}
