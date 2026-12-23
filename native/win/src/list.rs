use crate::{quote, say};
use windows::core::{BOOL, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::WindowsAndMessaging::*;

struct Found {
    lines: Vec<String>,
    without: Option<u32>,
}

unsafe extern "system" fn on_monitor(monitor: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> BOOL {
    let lines = &mut *(data.0 as *mut Vec<String>);
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    if GetMonitorInfoW(monitor, &mut info).as_bool() {
        let r = info.rcMonitor;
        lines.push(format!(r#"{{"id":{},"x":{},"y":{},"width":{},"height":{}}}"#, monitor.0 as isize, r.left, r.top, r.right - r.left, r.bottom - r.top));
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
    found.lines.push(format!(
        r#"{{"id":{},"title":{},"app":{},"pid":{pid},"bounds":{{"x":{},"y":{},"width":{},"height":{}}}}}"#,
        window.0 as isize, quote(&String::from_utf16_lossy(&title[..length as usize])), quote(&app_name(pid)), r.left, r.top, r.right - r.left, r.bottom - r.top
    ));
    next
}

pub fn print(without: Option<u32>) {
    let mut displays: Vec<String> = vec![];
    let mut found = Found { lines: vec![], without };
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(on_monitor), LPARAM(&mut displays as *mut _ as isize));
        let _ = EnumWindows(Some(on_window), LPARAM(&mut found as *mut _ as isize));
    }
    say(&format!(r#"{{"type":"list","displays":[{}],"windows":[{}]}}"#, displays.join(","), found.lines.join(",")));
}
