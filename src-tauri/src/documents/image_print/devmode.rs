use std::mem::size_of;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{HANDLE, HWND};
use windows::Win32::Graphics::Gdi::{
    DEVMODEW, DEVMODE_COLOR, DEVMODE_DUPLEX, DMCOLOR_COLOR, DMCOLOR_MONOCHROME, DMDUP_HORIZONTAL,
    DMDUP_SIMPLEX, DMDUP_VERTICAL, DMORIENT_LANDSCAPE, DMORIENT_PORTRAIT, DM_COLOR,
    DM_DEFAULTSOURCE, DM_DUPLEX, DM_IN_BUFFER, DM_ORIENTATION, DM_OUT_BUFFER,
};
use windows::Win32::Graphics::Printing::DocumentPropertiesW;

use crate::documents::{PrintColorMode, PrintSides};

pub fn describe_print_sides(sides: PrintSides) -> &'static str {
    match sides {
        PrintSides::Simplex => "simplex",
        PrintSides::DuplexLongEdge => "duplex-long-edge",
        PrintSides::DuplexShortEdge => "duplex-short-edge",
    }
}

pub(super) fn read_devmode_duplex(devmode_bytes: &[u8]) -> Result<i16, String> {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return Err("DEVMODE 缓冲区过短".to_string());
    }
    let devmode = unsafe { &*(devmode_bytes.as_ptr() as *const DEVMODEW) };
    Ok(devmode.dmDuplex.0)
}

/// DEVMODE 里当前记录的纸盒编号。
pub(super) fn read_devmode_paper_source(devmode_bytes: &[u8]) -> Result<i16, String> {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return Err("DEVMODE 缓冲区过短".to_string());
    }
    let devmode = unsafe { &*(devmode_bytes.as_ptr() as *const DEVMODEW) };
    Ok(unsafe { devmode.Anonymous1.Anonymous1.dmDefaultSource })
}

/// 把驱动枚举到的纸盒编号写进 `dmDefaultSource`。
///
/// 编号来自 `DeviceCapabilitiesW(DC_BINS)`，只能原样回写。
/// 同一物理纸盒在不同驱动下编号不同，跨驱动不可换算。
pub(super) fn set_paper_source_from_code(devmode_bytes: &mut [u8], code: u16) {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return;
    }
    let devmode = unsafe { &mut *(devmode_bytes.as_mut_ptr() as *mut DEVMODEW) };
    devmode.dmFields |= DM_DEFAULTSOURCE;
    devmode.Anonymous1.Anonymous1.dmDefaultSource = code as i16;
}

/// 驱动可能改写 `dmDefaultSource`。改写即代表纸盒选择会被忽略，
/// 这里直接失败，避免打到错误纸盒却报告成功。
fn verify_paper_source(devmode_bytes: &[u8], paper_source: Option<u16>) -> Result<(), String> {
    let Some(code) = paper_source else {
        return Ok(());
    };
    let validated = read_devmode_paper_source(devmode_bytes)?;
    if validated != code as i16 {
        return Err(format!(
            "驱动未接受纸盒编号 {code}（校验后为 {validated}），已阻止静默忽略"
        ));
    }
    Ok(())
}

pub(super) fn query_devmode(
    printer_handle: HANDLE,
    printer_wide: &[u16],
) -> Result<Vec<u8>, String> {
    let needed = unsafe {
        DocumentPropertiesW(
            HWND::default(),
            printer_handle,
            PCWSTR(printer_wide.as_ptr()),
            None,
            None,
            0,
        )
    };
    if needed <= 0 {
        return Err("查询打印机 DEVMODE 大小失败".to_string());
    }

    let mut buffer = vec![0_u8; needed as usize];
    let filled = unsafe {
        DocumentPropertiesW(
            HWND::default(),
            printer_handle,
            PCWSTR(printer_wide.as_ptr()),
            Some(buffer.as_mut_ptr() as *mut DEVMODEW),
            None,
            DM_OUT_BUFFER.0,
        )
    };
    if filled < 0 {
        return Err("读取打印机 DEVMODE 失败".to_string());
    }
    Ok(buffer)
}

/// Clone base DEVMODE, apply content-matched orientation, duplex, color and paper source,
/// then let the driver validate/merge via DocumentPropertiesW(DM_IN_BUFFER | DM_OUT_BUFFER).
#[allow(clippy::too_many_arguments)]
pub(super) fn prepare_page_devmode(
    printer_handle: HANDLE,
    printer_wide: &[u16],
    base_devmode: &[u8],
    content_width: u32,
    content_height: u32,
    sides: PrintSides,
    color_mode: PrintColorMode,
    paper_source: Option<u16>,
) -> Result<Vec<u8>, String> {
    let mut modified = base_devmode.to_vec();
    set_page_orientation_from_content(&mut modified, content_width, content_height);
    set_duplex_from_sides(&mut modified, sides);
    set_color_from_mode(&mut modified, color_mode);
    if let Some(code) = paper_source {
        set_paper_source_from_code(&mut modified, code);
    }

    let mut validated = vec![0_u8; modified.len()];
    let result = unsafe {
        DocumentPropertiesW(
            HWND::default(),
            printer_handle,
            PCWSTR(printer_wide.as_ptr()),
            Some(validated.as_mut_ptr() as *mut DEVMODEW),
            Some(modified.as_ptr() as *const DEVMODEW),
            DM_IN_BUFFER.0 | DM_OUT_BUFFER.0,
        )
    };
    if result < 0 {
        // Some virtual printers reject custom sizes; fall back to our modified DEVMODE.
        return Ok(modified);
    }
    // Keep validated buffer if driver wrote a full DEVMODE; otherwise use modified.
    if validated.len() >= size_of::<DEVMODEW>() {
        let size = unsafe { (*(validated.as_ptr() as *const DEVMODEW)).dmSize as usize };
        if size >= size_of::<DEVMODEW>() {
            verify_paper_source(&validated, paper_source)?;
            return Ok(validated);
        }
    }
    Ok(modified)
}

/// Select the printer coordinate system that matches the rendered page.
///
/// Paper size and dimensions must remain unchanged. Combining portrait
/// orientation with landscape custom dimensions gives drivers conflicting
/// signals and can make them rotate already-oriented content by 90 degrees.
pub(super) fn set_page_orientation_from_content(
    devmode_bytes: &mut [u8],
    content_width: u32,
    content_height: u32,
) {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return;
    }

    let devmode = unsafe { &mut *(devmode_bytes.as_mut_ptr() as *mut DEVMODEW) };
    let requested_orientation = if content_width > content_height {
        DMORIENT_LANDSCAPE
    } else {
        DMORIENT_PORTRAIT
    };

    devmode.dmFields |= DM_ORIENTATION;
    devmode.Anonymous1.Anonymous1.dmOrientation = requested_orientation as i16;
}

/// Apply the resolved duplex intent to the DEVMODE.
///
/// `DMDUP_VERTICAL` flips on the long edge, `DMDUP_HORIZONTAL` on the short
/// edge — matching the UI's 双面长边/双面短边 wording. Setting `DMDUP_SIMPLEX`
/// explicitly also protects against a driver default that is duplex.
pub(super) fn set_duplex_from_sides(devmode_bytes: &mut [u8], sides: PrintSides) {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return;
    }

    let requested_duplex: DEVMODE_DUPLEX = match sides {
        PrintSides::Simplex => DMDUP_SIMPLEX,
        PrintSides::DuplexLongEdge => DMDUP_VERTICAL,
        PrintSides::DuplexShortEdge => DMDUP_HORIZONTAL,
    };

    let devmode = unsafe { &mut *(devmode_bytes.as_mut_ptr() as *mut DEVMODEW) };
    devmode.dmFields |= DM_DUPLEX;
    devmode.dmDuplex = requested_duplex;
}

/// Apply the resolved color mode (`dmColor`) to the DEVMODE so physical color
/// printers switch hardware toner/ink paths appropriately.
pub(super) fn set_color_from_mode(devmode_bytes: &mut [u8], color_mode: PrintColorMode) {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return;
    }

    let requested_color: DEVMODE_COLOR = match color_mode {
        PrintColorMode::Monochrome => DMCOLOR_MONOCHROME,
        PrintColorMode::Color => DMCOLOR_COLOR,
    };

    let devmode = unsafe { &mut *(devmode_bytes.as_mut_ptr() as *mut DEVMODEW) };
    devmode.dmFields |= DM_COLOR;
    devmode.dmColor = requested_color;
}
