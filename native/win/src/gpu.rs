use std::mem::ManuallyDrop;
use windows::core::{Interface, Result};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Win32::Foundation::{E_FAIL, HMODULE, RECT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::System::WinRT::Direct3D11::CreateDirect3D11DeviceFromDXGIDevice;

/// Holds the newest picture and turns it into the colours and size of the video.
pub struct Gpu {
    pub device: ID3D11Device,
    pub winrt: IDirect3DDevice,
    context: ID3D11DeviceContext,
    video: ID3D11VideoDevice,
    video_context: ID3D11VideoContext1,
    picture: Option<(ID3D11Texture2D, u32, u32)>,
    /// Texture size
    room: (u32, u32),
    converter: Option<(ID3D11VideoProcessorEnumerator, ID3D11VideoProcessor, [u32; 4])>,
}

impl Gpu {
    pub fn new() -> Result<Gpu> {
        let (mut device, mut context) = (None, None);
        unsafe {
            D3D11CreateDevice(
                None, D3D_DRIVER_TYPE_HARDWARE, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                None, D3D11_SDK_VERSION, Some(&mut device), None, Some(&mut context),
            )?;
        }
        let device: ID3D11Device = device.ok_or(E_FAIL)?;
        let context: ID3D11DeviceContext = context.ok_or(E_FAIL)?;
        unsafe {
            // The encoder uses the device from its own threads.
            let _ = context.cast::<ID3D11Multithread>()?.SetMultithreadProtected(true);
            let winrt = CreateDirect3D11DeviceFromDXGIDevice(&device.cast::<IDXGIDevice>()?)?.cast()?;
            Ok(Gpu { winrt, video: device.cast()?, video_context: context.cast()?, device, context, picture: None, room: (0, 0), converter: None })
        }
    }

    pub fn has_picture(&self) -> bool {
        self.picture.is_some()
    }
    pub fn size(&self) -> (u32, u32) {
        self.picture.as_ref().map_or((0, 0), |p| (p.1, p.2))
    }

    /// Copies a captured picture, because its texture is used again for a later one.
    pub fn keep(&mut self, from: &ID3D11Texture2D, width: u32, height: u32) -> Result<()> {
        unsafe {
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            from.GetDesc(&mut desc);
            // While a window grows, its content can be larger than the texture.
            let (width, height) = (width.min(desc.Width), height.min(desc.Height));
            if self.room != (desc.Width, desc.Height) || self.picture.is_none() {
                let own = D3D11_TEXTURE2D_DESC {
                    Width: desc.Width, Height: desc.Height, MipLevels: 1, ArraySize: 1, Format: desc.Format,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32, CPUAccessFlags: 0, MiscFlags: 0,
                };
                let mut texture = None;
                self.device.CreateTexture2D(&own, None, Some(&mut texture))?;
                self.picture = Some((texture.ok_or(E_FAIL)?, width, height));
                self.room = (desc.Width, desc.Height);
            }
            if let Some(picture) = &mut self.picture {
                self.context.CopyResource(&picture.0, from);
                (picture.1, picture.2) = (width, height);
            }
        }
        Ok(())
    }

    /// Draws the kept picture into an NV12 texture: BT.709 with limited range, fitted without stretching.
    pub fn draw(&mut self, target: &ID3D11Texture2D, slice: u32, width: u32, height: u32) -> Result<()> {
        let (picture, w, h) = self.picture.as_ref().ok_or(E_FAIL)?;
        let key = [self.room.0, self.room.1, width, height];
        unsafe {
            if self.converter.as_ref().is_none_or(|c| c.2 != key) {
                let rate = DXGI_RATIONAL { Numerator: 60, Denominator: 1 };
                let desc = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                    InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE, InputFrameRate: rate, InputWidth: key[0], InputHeight: key[1],
                    OutputFrameRate: rate, OutputWidth: width, OutputHeight: height, Usage: D3D11_VIDEO_USAGE_OPTIMAL_QUALITY,
                };
                let list = self.video.CreateVideoProcessorEnumerator(&desc)?;
                let converter = self.video.CreateVideoProcessor(&list, 0)?;
                let c = &self.video_context;
                c.VideoProcessorSetStreamFrameFormat(&converter, 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
                // Drivers may otherwise "improve" the picture.
                c.VideoProcessorSetStreamAutoProcessingMode(&converter, 0, false);
                c.VideoProcessorSetStreamColorSpace1(&converter, 0, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
                c.VideoProcessorSetOutputColorSpace1(&converter, DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
                let black = D3D11_VIDEO_COLOR { Anonymous: D3D11_VIDEO_COLOR_0 { RGBA: D3D11_VIDEO_COLOR_RGBA { R: 0.0, G: 0.0, B: 0.0, A: 1.0 } } };
                c.VideoProcessorSetOutputBackgroundColor(&converter, false, &black);
                self.converter = Some((list, converter, key));
            }
            let (list, converter, _) = self.converter.as_ref().ok_or(E_FAIL)?;
            let (source, place) = fit(*w, *h, width, height);
            let c = &self.video_context;
            c.VideoProcessorSetStreamSourceRect(converter, 0, true, Some(&source));
            c.VideoProcessorSetStreamDestRect(converter, 0, true, Some(&place));
            c.VideoProcessorSetOutputTargetRect(converter, true, Some(&RECT { left: 0, top: 0, right: width as i32, bottom: height as i32 }));

            let input = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                FourCC: 0, ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
                Anonymous: D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPIV { MipSlice: 0, ArraySlice: 0 } },
            };
            let mut from = None;
            self.video.CreateVideoProcessorInputView(picture, list, &input, Some(&mut from))?;
            let mut target_desc = D3D11_TEXTURE2D_DESC::default();
            target.GetDesc(&mut target_desc);
            let output = if target_desc.ArraySize > 1 {
                D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2DARRAY,
                    Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 { Texture2DArray: D3D11_TEX2D_ARRAY_VPOV { MipSlice: 0, FirstArraySlice: slice, ArraySize: 1 } },
                }
            } else {
                D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                    Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 } },
                }
            };
            let mut to = None;
            self.video.CreateVideoProcessorOutputView(target, list, &output, Some(&mut to))?;
            let mut stream = D3D11_VIDEO_PROCESSOR_STREAM { Enable: true.into(), pInputSurface: ManuallyDrop::new(from), ..Default::default() };
            let result = c.VideoProcessorBlt(converter, &to.ok_or(E_FAIL)?, 0, std::slice::from_ref(&stream));
            ManuallyDrop::drop(&mut stream.pInputSurface);
            result
        }
    }
}

/// Source and target rectangle. One row or column too many is cut off, because scaling by a pixel would blur everything.
fn fit(w: u32, h: u32, width: u32, height: u32) -> (RECT, RECT) {
    let rect = |x: u32, y: u32, w: u32, h: u32| RECT { left: x as i32, top: y as i32, right: (x + w) as i32, bottom: (y + h) as i32 };
    if w >= width && h >= height && w - width <= 1 && h - height <= 1 {
        return (rect(0, 0, width, height), rect(0, 0, width, height));
    }
    let scale = (width as f64 / w as f64).min(height as f64 / h as f64);
    let tw = ((w as f64 * scale).round() as u32).clamp(1, width);
    let th = ((h as f64 * scale).round() as u32).clamp(1, height);
    (rect(0, 0, w, h), rect((width - tw) / 2, (height - th) / 2, tw, th))
}
