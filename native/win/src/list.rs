use crate::picture::{base64, Camera, JPEG};
use crate::{quote, say, Target};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use windows::core::{BOOL, PWSTR};
use windows::Win32::Devices::Display::*;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW};
use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::*;

/// What can be captured, and its JSON without the last bracket
type Entry = (Target, String);

struct Found {
    lines: Vec<Entry>,
    without: Option<u32>,
}

fn text(wide: &[u16]) -> String {
    String::from_utf16_lossy(wide.split(|c| *c == 0).next().unwrap_or(&[]))
}

/// Pixels for each point
pub fn scale(monitor: HMONITOR) -> f64 {
    let (mut x, mut y) = (96, 96);
    let _ = unsafe { GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut x, &mut y) };
    x as f64 / 96.0
}

/// The name the maker gave to a screen, by its device name like \\.\DISPLAY1. Screens inside laptops have none.
unsafe fn screen_name(device: &str) -> Option<String> {
    let (mut paths, mut modes) = (0, 0);
    GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut paths, &mut modes).ok().ok()?;
    let mut path = vec![DISPLAYCONFIG_PATH_INFO::default(); paths as usize];
    let mut mode = vec![DISPLAYCONFIG_MODE_INFO::default(); modes as usize];
    QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut paths, path.as_mut_ptr(), &mut modes, mode.as_mut_ptr(), None).ok().ok()?;
    path.iter().take(paths as usize).find_map(|p| {
        let mut from = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
        from.header = DISPLAYCONFIG_DEVICE_INFO_HEADER { r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, size: size_of_val(&from) as u32, adapterId: p.sourceInfo.adapterId, id: p.sourceInfo.id };
        if DisplayConfigGetDeviceInfo(&mut from.header) != 0 || text(&from.viewGdiDeviceName) != device {
            return None;
        }
        let mut to = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
        to.header = DISPLAYCONFIG_DEVICE_INFO_HEADER { r#type: DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME, size: size_of_val(&to) as u32, adapterId: p.targetInfo.adapterId, id: p.targetInfo.id };
        (DisplayConfigGetDeviceInfo(&mut to.header) == 0).then(|| text(&to.monitorFriendlyDeviceName)).filter(|name| !name.is_empty())
    })
}

unsafe extern "system" fn on_monitor(monitor: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> BOOL {
    let lines = &mut *(data.0 as *mut Vec<Entry>);
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    if GetMonitorInfoW(monitor, &mut info as *mut _ as *mut MONITORINFO).as_bool() {
        let r = info.monitorInfo.rcMonitor;
        let place = format!(r#""x":{},"y":{},"width":{},"height":{}"#, r.left, r.top, r.right - r.left, r.bottom - r.top);
        let name = screen_name(&text(&info.szDevice)).unwrap_or_else(|| format!("Screen {}", lines.len() + 1));
        lines.push((Target::Monitor(monitor.0 as isize), format!(
            r#"{{"id":{},{place},"name":{},"bounds":{{{place}}},"scale":{},"primary":{}"#,
            monitor.0 as isize, quote(&name), scale(monitor), info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0
        )));
    }
    true.into()
}

unsafe fn app_name(pid: u32) -> String {
    let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return String::new() };
    let mut path = [0u16; 1024];
    let mut length = path.len() as u32;
    let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut length);
    let _ = CloseHandle(process);
    if ok.is_err() {
        return String::new();
    }
    let path = String::from_utf16_lossy(&path[..length as usize]);
    let name = path.rsplit('\\').next().unwrap_or("");
    name.strip_suffix(".exe").or(name.strip_suffix(".EXE")).unwrap_or(name).to_string()
}

unsafe extern "system" fn on_window(window: HWND, data: LPARAM) -> BOOL {
    let found = &mut *(data.0 as *mut Found);
    let next = true.into();
    let style = WINDOW_EX_STYLE(GetWindowLongPtrW(window, GWL_EXSTYLE) as u32);
    if !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() || style.contains(WS_EX_TOOLWINDOW) {
        return next;
    }
    // Windows on other desktops and sleeping Store apps are "visible" but hidden.
    let mut cloaked = 0u32;
    let _ = DwmGetWindowAttribute(window, DWMWA_CLOAKED, &mut cloaked as *mut _ as _, 4);
    let mut title = [0u16; 512];
    let length = GetWindowTextW(window, &mut title);
    let mut pid = 0u32;
    GetWindowThreadProcessId(window, Some(&mut pid));
    if cloaked != 0 || length <= 0 || found.without == Some(pid) {
        return next;
    }
    let mut r = RECT::default();
    if DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as _, size_of::<RECT>() as u32).is_err() {
        let _ = GetWindowRect(window, &mut r);
    }
    if r.right <= r.left || r.bottom <= r.top {
        return next;
    }
    found.lines.push((Target::Window(window.0 as isize), format!(
        r#"{{"id":{},"title":{},"app":{},"pid":{pid},"bounds":{{"x":{},"y":{},"width":{},"height":{}}}"#,
        window.0 as isize, quote(&String::from_utf16_lossy(&title[..length as usize])), quote(&app_name(pid)), r.left, r.top, r.right - r.left, r.bottom - r.top
    )));
    next
}

/// Several at once, because each one takes a moment. Whatever is not there in time stays empty.
fn thumbnails(entries: &[Entry], size: (u32, u32)) -> Vec<String> {
    let end = Instant::now() + Duration::from_secs(5);
    let next = AtomicUsize::new(0);
    let work = || {
        let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
        let mut made = vec![];
        let Ok(camera) = Camera::new() else { return made };
        loop {
            let i = next.fetch_add(1, Ordering::Relaxed);
            let left = end.saturating_duration_since(Instant::now());
            if i >= entries.len() || left.is_zero() {
                return made;
            }
            if let Ok(picture) = camera.take(&entries[i].0, left.min(Duration::from_millis(1500))) {
                if let Ok((file, ..)) = camera.encode(&picture, Some(size), &JPEG) {
                    made.push((i, base64(&file)));
                }
            }
        }
    };
    let mut all = vec![String::new(); entries.len()];
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..entries.len().min(4)).map(|_| scope.spawn(work)).collect();
        for (i, thumbnail) in workers.into_iter().flat_map(|w| w.join().unwrap_or_default()) {
            all[i] = thumbnail;
        }
    });
    all
}

pub fn print(without: Option<u32>, size: Option<(u32, u32)>) {
    let mut displays: Vec<Entry> = vec![];
    let mut found = Found { lines: vec![], without };
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(on_monitor), LPARAM(&mut displays as *mut _ as isize));
        let _ = EnumWindows(Some(on_window), LPARAM(&mut found as *mut _ as isize));
    }
    let screens = displays.len();
    let mut all = displays;
    all.append(&mut found.lines);
    let mut lines: Vec<String> = match size {
        Some(size) => thumbnails(&all, size).iter().zip(&all).map(|(t, e)| format!(r#"{},"thumbnail":"{t}"}}"#, e.1)).collect(),
        None => all.iter().map(|e| format!("{}}}", e.1)).collect(),
    };
    let windows = lines.split_off(screens);
    say(&format!(r#"{{"type":"list","displays":[{}],"windows":[{}]}}"#, lines.join(","), windows.join(",")));
}
