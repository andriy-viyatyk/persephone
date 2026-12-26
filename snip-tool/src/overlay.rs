use std::ffi::c_void;
use std::mem;
use std::ptr;

use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

use crate::capture::CapturedMonitor;
use crate::selection::{self, Rect};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// The cropped screenshot returned after a successful selection.
pub struct SnipResult {
    pub pixels: Vec<u8>, // BGRA, top-down
    pub width: u32,
    pub height: u32,
}

/// Show fullscreen overlays on every captured monitor.
/// Returns `Ok(Some(_))` on a selection, `Ok(None)` on cancel, `Err` when no overlay
/// could be shown.
pub fn run(captures: Vec<CapturedMonitor>) -> Result<Option<SnipResult>, String> {
    if captures.is_empty() {
        return Err("no monitor was captured".into());
    }

    unsafe { run_inner(captures) }
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

/// GDI resources for one overlay window.
struct MonitorGdi {
    hwnd: HWND,
    /// Memory DC with the original (full-brightness) screenshot.
    hdc_original: HDC,
    hbmp_original: HBITMAP,
    /// Pointer into the original DIB section's pixel buffer (for cropping).
    original_bits: *const u8,
    /// Memory DC with the dimmed screenshot.
    hdc_dimmed: HDC,
    hbmp_dimmed: HBITMAP,
    /// Back-buffer DC used for flicker-free painting.
    hdc_back: HDC,
    hbmp_back: HBITMAP,
    width: i32,
    height: i32,
}

/// Releases whatever was created; a zero handle is harmless to these calls.
impl Drop for MonitorGdi {
    fn drop(&mut self) {
        unsafe {
            if self.hwnd != 0 {
                DestroyWindow(self.hwnd);
            }
            DeleteDC(self.hdc_back);
            DeleteObject(self.hbmp_back);
            DeleteDC(self.hdc_original);
            DeleteObject(self.hbmp_original);
            DeleteDC(self.hdc_dimmed);
            DeleteObject(self.hbmp_dimmed);
        }
    }
}

/// Global application state accessed from the window procedure.
struct App {
    monitors: Vec<MonitorGdi>,
    dragging: bool,
    drag_idx: usize,
    start: (i32, i32),
    current: (i32, i32),
    completed: bool,
}

static mut APP: *mut App = ptr::null_mut();

// ---------------------------------------------------------------------------
// Core logic
// ---------------------------------------------------------------------------

unsafe fn run_inner(captures: Vec<CapturedMonitor>) -> Result<Option<SnipResult>, String> {
    let hinstance = GetModuleHandleW(ptr::null());

    // Register the overlay window class.
    let class_name = wide("PersephoneSnipOverlay");
    let wc = WNDCLASSEXW {
        cbSize: mem::size_of::<WNDCLASSEXW>() as u32,
        style: CS_HREDRAW | CS_VREDRAW,
        lpfnWndProc: Some(wnd_proc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: hinstance,
        hIcon: 0,
        hCursor: LoadCursorW(0, IDC_CROSS),
        hbrBackground: 0,
        lpszMenuName: ptr::null(),
        lpszClassName: class_name.as_ptr(),
        hIconSm: 0,
    };
    if RegisterClassExW(&wc) == 0 {
        return Err("could not register the overlay window class".into());
    }

    // Initialise global state (before creating windows so the wnd_proc is safe).
    let app = Box::new(App {
        monitors: Vec::with_capacity(captures.len()),
        dragging: false,
        drag_idx: 0,
        start: (0, 0),
        current: (0, 0),
        completed: false,
    });
    APP = Box::into_raw(app);

    // Create one overlay window per captured monitor.
    for cap in &captures {
        match create_monitor_gdi(hinstance, &class_name, cap) {
            Some(gdi) => (*APP).monitors.push(gdi),
            None => eprintln!("persephone-snip: could not create the overlay of one monitor"),
        }
    }
    if (*APP).monitors.is_empty() {
        let app = Box::from_raw(APP);
        APP = ptr::null_mut();
        drop(app);
        UnregisterClassW(class_name.as_ptr(), hinstance);
        return Err("could not create an overlay window".into());
    }

    // Show all overlays at once.
    for m in &(*APP).monitors {
        ShowWindow(m.hwnd, SW_SHOWNA);
    }
    // Activate the first overlay so it receives keyboard input.
    if let Some(first) = (*APP).monitors.first() {
        SetForegroundWindow(first.hwnd);
    }

    // ---- message loop ----
    let mut msg: MSG = mem::zeroed();
    while GetMessageW(&mut msg, 0, 0, 0) > 0 {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    // ---- extract result ----
    // APP is null before the windows are destroyed, so their WM_DESTROY is ignored.
    let app = Box::from_raw(APP);
    APP = ptr::null_mut();

    let result = if app.completed {
        extract_selection(&app)
    } else {
        None
    };

    drop(app);
    UnregisterClassW(class_name.as_ptr(), hinstance);

    Ok(result)
}

/// Build GDI resources and create the overlay window for one monitor. `None` when a
/// step fails; what was already created is released.
unsafe fn create_monitor_gdi(
    hinstance: HINSTANCE,
    class_name: &[u16],
    cap: &CapturedMonitor,
) -> Option<MonitorGdi> {
    let mut gdi = MonitorGdi {
        hwnd: 0,
        hdc_original: 0,
        hbmp_original: 0,
        original_bits: ptr::null(),
        hdc_dimmed: 0,
        hbmp_dimmed: 0,
        hdc_back: 0,
        hbmp_back: 0,
        width: cap.width,
        height: cap.height,
    };
    let hdc_screen = GetDC(0);
    if hdc_screen == 0 {
        return None;
    }
    let created = create_bitmaps(&mut gdi, hdc_screen, cap);
    ReleaseDC(0, hdc_screen);
    if !created {
        return None;
    }

    // Create the window.
    gdi.hwnd = CreateWindowExW(
        WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
        class_name.as_ptr(),
        ptr::null(),
        WS_POPUP,
        cap.left,
        cap.top,
        cap.width,
        cap.height,
        0,
        0,
        hinstance,
        ptr::null(),
    );
    if gdi.hwnd == 0 {
        return None;
    }
    Some(gdi)
}

/// Fill the memory DCs and bitmaps of `gdi`. `false` when one could not be created.
unsafe fn create_bitmaps(gdi: &mut MonitorGdi, hdc_screen: HDC, cap: &CapturedMonitor) -> bool {
    let (w, h) = (cap.width, cap.height);

    // Original screenshot (DIB section — gives us a bits pointer for cropping).
    (gdi.hdc_original, gdi.hbmp_original, gdi.original_bits) =
        create_dib(hdc_screen, &cap.pixels, w, h);

    // Dimmed copy.
    let dimmed = dim_pixels(&cap.pixels);
    let dimmed_bits;
    (gdi.hdc_dimmed, gdi.hbmp_dimmed, dimmed_bits) = create_dib(hdc_screen, &dimmed, w, h);

    // Back-buffer (compatible bitmap — no pixel access needed).
    gdi.hdc_back = CreateCompatibleDC(hdc_screen);
    gdi.hbmp_back = CreateCompatibleBitmap(hdc_screen, w, h);

    if gdi.hdc_original == 0
        || gdi.original_bits.is_null()
        || gdi.hdc_dimmed == 0
        || dimmed_bits.is_null()
        || gdi.hdc_back == 0
        || gdi.hbmp_back == 0
    {
        return false;
    }
    SelectObject(gdi.hdc_back, gdi.hbmp_back);
    true
}

/// Create a memory DC + DIB section and copy `pixels` into it.
/// Returns (hdc, hbitmap, bits_ptr).
unsafe fn create_dib(
    hdc_ref: HDC,
    pixels: &[u8],
    w: i32,
    h: i32,
) -> (HDC, HBITMAP, *const u8) {
    let hdc = CreateCompatibleDC(hdc_ref);

    let mut bmi: BITMAPINFO = mem::zeroed();
    bmi.bmiHeader.biSize = mem::size_of::<BITMAPINFOHEADER>() as u32;
    bmi.bmiHeader.biWidth = w;
    bmi.bmiHeader.biHeight = -h; // top-down
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;

    let mut bits: *mut c_void = ptr::null_mut();
    let hbmp = CreateDIBSection(hdc_ref, &bmi, DIB_RGB_COLORS, &mut bits, 0, 0);

    // Copy pixel data into the DIB section.
    if !bits.is_null() && !pixels.is_empty() {
        ptr::copy_nonoverlapping(pixels.as_ptr(), bits as *mut u8, pixels.len());
    }

    SelectObject(hdc, hbmp);
    (hdc, hbmp, bits as *const u8)
}

/// Produce a dimmed copy of a BGRA pixel buffer (65% brightness).
fn dim_pixels(pixels: &[u8]) -> Vec<u8> {
    let mut out = pixels.to_vec();
    for chunk in out.chunks_exact_mut(4) {
        chunk[0] = (chunk[0] as u16 * 165 / 255) as u8;
        chunk[1] = (chunk[1] as u16 * 165 / 255) as u8;
        chunk[2] = (chunk[2] as u16 * 165 / 255) as u8;
    }
    out
}

/// Extract the selected rectangle from the original pixel data.
unsafe fn extract_selection(app: &App) -> Option<SnipResult> {
    let mon = &app.monitors[app.drag_idx];
    let Rect { x, y, w, h } = marked(app);

    if w <= 0 || h <= 0 {
        return None;
    }

    let stride = mon.width as usize * 4;
    let row_bytes = w as usize * 4;
    let mut cropped = vec![0u8; (w as usize) * (h as usize) * 4];

    for row in 0..h as usize {
        let src = mon.original_bits.add((y as usize + row) * stride + x as usize * 4);
        let dst = cropped.as_mut_ptr().add(row * row_bytes);
        ptr::copy_nonoverlapping(src, dst, row_bytes);
    }

    Some(SnipResult {
        pixels: cropped,
        width: w as u32,
        height: h as u32,
    })
}

// ---------------------------------------------------------------------------
// Window procedure
// ---------------------------------------------------------------------------

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if APP.is_null() {
        return DefWindowProcW(hwnd, msg, wparam, lparam);
    }
    let app = &mut *APP;

    match msg {
        WM_ERASEBKGND => 1, // we paint the full window ourselves

        WM_PAINT => {
            if let Some(idx) = find_window(app, hwnd) {
                paint(app, idx);
            }
            // Must call DefWindowProcW so Windows validates the
            // update region even if we didn't find the window.
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }

        WM_LBUTTONDOWN => {
            if let Some(idx) = find_window(app, hwnd) {
                let (x, y) = mouse_pos(lparam);
                app.dragging = true;
                app.drag_idx = idx;
                app.start = (x, y);
                app.current = (x, y);
                SetCapture(hwnd);
            }
            0
        }

        WM_MOUSEMOVE => {
            if app.dragging {
                app.current = mouse_pos(lparam);
                InvalidateRect(hwnd, ptr::null(), 0);
            }
            0
        }

        WM_LBUTTONUP => {
            if app.dragging {
                app.current = mouse_pos(lparam);
                app.completed = selection::completes(&marked(app));
                end(app);
            }
            0
        }

        WM_RBUTTONDOWN | WM_MBUTTONDOWN => {
            end(app);
            0
        }

        WM_KEYDOWN => {
            if wparam as u16 == VK_ESCAPE {
                end(app);
            }
            0
        }

        // Alt+F4 is a cancel; the windows are destroyed after the loop.
        WM_CLOSE => {
            end(app);
            0
        }

        // The captured pictures no longer match the screen: a cancel.
        WM_DISPLAYCHANGE => {
            end(app);
            0
        }

        // Somebody else destroyed the last overlay: nothing is left to end the loop.
        WM_DESTROY => {
            let others_alive = app
                .monitors
                .iter()
                .any(|m| m.hwnd != hwnd && IsWindow(m.hwnd) != 0);
            if !others_alive && find_window(app, hwnd).is_some() {
                end(app);
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }

        // The capture was taken away: drop the drag, stay open.
        WM_CAPTURECHANGED => {
            if app.dragging && lparam as HWND != hwnd {
                app.dragging = false;
                InvalidateRect(hwnd, ptr::null(), 0);
            }
            0
        }

        WM_SETCURSOR => {
            if (lparam & 0xFFFF) as u32 == HTCLIENT {
                SetCursor(LoadCursorW(0, IDC_CROSS));
                return 1;
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }

        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

/// End the message loop. `dragging` is cleared before the capture is released, so
/// `WM_CAPTURECHANGED` sees no drag.
unsafe fn end(app: &mut App) {
    if app.dragging {
        app.dragging = false;
        ReleaseCapture();
    }
    PostQuitMessage(0);
}

// ---------------------------------------------------------------------------
// Painting
// ---------------------------------------------------------------------------

unsafe fn paint(app: &App, idx: usize) {
    let mon = &app.monitors[idx];

    let mut ps: PAINTSTRUCT = mem::zeroed();
    let hdc = BeginPaint(mon.hwnd, &mut ps);

    // 1. Blit dimmed screenshot → back buffer.
    BitBlt(
        mon.hdc_back, 0, 0, mon.width, mon.height,
        mon.hdc_dimmed, 0, 0, SRCCOPY,
    );

    // 2. If this is the active drag monitor, draw the selection highlight.
    if app.dragging && app.drag_idx == idx {
        let area = marked(app);
        if selection::highlights(&area) {
            let Rect { x, y, w, h } = area;
            // Bright (undimmed) pixels inside the selection.
            BitBlt(
                mon.hdc_back, x, y, w, h,
                mon.hdc_original, x, y, SRCCOPY,
            );
            // White 1px border.
            let pen = CreatePen(PS_SOLID as i32, 1, 0x00FF_FFFF); // white COLORREF
            let old_pen = SelectObject(mon.hdc_back, pen);
            let old_brush = SelectObject(mon.hdc_back, GetStockObject(NULL_BRUSH as i32));
            Rectangle(mon.hdc_back, x, y, x + w, y + h);
            SelectObject(mon.hdc_back, old_pen);
            SelectObject(mon.hdc_back, old_brush);
            DeleteObject(pen);
        }
    }

    // 3. Present back buffer → window.
    BitBlt(
        hdc, 0, 0, mon.width, mon.height,
        mon.hdc_back, 0, 0, SRCCOPY,
    );

    EndPaint(mon.hwnd, &ps);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn find_window(app: &App, hwnd: HWND) -> Option<usize> {
    app.monitors.iter().position(|m| m.hwnd == hwnd)
}

/// The marked area on the monitor of the drag.
fn marked(app: &App) -> Rect {
    let mon = &app.monitors[app.drag_idx];
    selection::selection_rect(app.start, app.current, (mon.width, mon.height))
}

fn mouse_pos(lparam: LPARAM) -> (i32, i32) {
    let x = (lparam & 0xFFFF) as i16 as i32;
    let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
    (x, y)
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}
