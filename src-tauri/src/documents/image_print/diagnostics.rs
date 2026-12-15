use std::ffi::OsStr;
use std::mem::size_of;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{BOOL, HANDLE, HGLOBAL, HWND};
use windows::Win32::Graphics::Gdi::{DEVMODEW, DM_IN_BUFFER, DM_OUT_BUFFER};
use windows::Win32::Graphics::Printing::PrintTicket::{
    PTCloseProvider, PTGetPrintCapabilities, PTOpenProvider,
};
use windows::Win32::Graphics::Printing::{DocumentPropertiesW, OpenPrinterW};
use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
use windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, STREAM_SEEK_END, STREAM_SEEK_SET,
};

use crate::documents::PrintSides;

use super::devmode::{
    describe_print_sides, query_devmode, read_devmode_duplex, read_devmode_paper_source,
    set_duplex_from_sides, set_paper_source_from_code,
};
use super::gdi::{os_str_to_wide, PrinterGuard};

/// Driver-level duplex report for diagnostics (see `printer_probe` binary).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplexProbeReport {
    pub printer: String,
    pub requested_sides: String,
    pub base_duplex: i16,
    pub requested_duplex: i16,
    pub validated_duplex: i16,
    pub driver_honored_request: bool,
}

/// Driver-level paper source report for diagnostics (see `printer_probe` binary).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperSourceProbeReport {
    pub printer: String,
    pub requested_source: i16,
    pub base_source: i16,
    pub validated_source: i16,
    pub driver_honored_request: bool,
}

/// Diagnostic: build the same DEVMODE a real job would submit, let the driver
/// validate it, and report the `dmDuplex` value the driver actually kept.
///
/// `dmDuplex`: 1 = simplex, 2 = duplex long edge, 3 = duplex short edge.
/// A validated value that differs from the request means the driver silently
/// downgrades duplex — no code fix on our side can make that printer duplex.
pub fn probe_duplex_devmode(
    printer_name: &str,
    sides: PrintSides,
) -> Result<DuplexProbeReport, String> {
    if printer_name.trim().is_empty() {
        return Err("打印机名称不能为空".to_string());
    }
    let printer_wide = os_str_to_wide(OsStr::new(printer_name));
    let mut printer_handle = HANDLE::default();
    unsafe {
        OpenPrinterW(PCWSTR(printer_wide.as_ptr()), &mut printer_handle, None)
            .map_err(|error| format!("打开打印机失败：{error}"))?;
    }
    let _printer_guard = PrinterGuard(printer_handle);

    let base_devmode = query_devmode(printer_handle, &printer_wide)?;
    let base_duplex = read_devmode_duplex(&base_devmode)?;

    let mut requested_devmode = base_devmode.clone();
    set_duplex_from_sides(&mut requested_devmode, sides);
    let requested_duplex = read_devmode_duplex(&requested_devmode)?;

    // Mirror the real job path: merge through DocumentPropertiesW and keep
    // whatever the driver returns.
    let mut validated = vec![0_u8; requested_devmode.len()];
    let result = unsafe {
        DocumentPropertiesW(
            HWND::default(),
            printer_handle,
            PCWSTR(printer_wide.as_ptr()),
            Some(validated.as_mut_ptr() as *mut DEVMODEW),
            Some(requested_devmode.as_ptr() as *const DEVMODEW),
            DM_IN_BUFFER.0 | DM_OUT_BUFFER.0,
        )
    };
    if result < 0 {
        return Err(format!("驱动校验 DEVMODE 失败：返回码 {result}"));
    }
    let validated_duplex = read_devmode_duplex(&validated)?;

    Ok(DuplexProbeReport {
        printer: printer_name.to_string(),
        requested_sides: describe_print_sides(sides).to_string(),
        base_duplex,
        requested_duplex,
        validated_duplex,
        driver_honored_request: validated_duplex == requested_duplex,
    })
}

/// Diagnostic: 驱动是否保留请求的纸盒编号。
///
/// 校验后的值与请求值不同，说明驱动不认这个值，选中纸盒会被静默忽略。
pub fn probe_paper_source_devmode(
    printer_name: &str,
    paper_source: u16,
) -> Result<PaperSourceProbeReport, String> {
    if printer_name.trim().is_empty() {
        return Err("打印机名称不能为空".to_string());
    }
    let printer_wide = os_str_to_wide(OsStr::new(printer_name));
    let mut printer_handle = HANDLE::default();
    unsafe {
        OpenPrinterW(PCWSTR(printer_wide.as_ptr()), &mut printer_handle, None)
            .map_err(|error| format!("打开打印机失败：{error}"))?;
    }
    let _printer_guard = PrinterGuard(printer_handle);

    let base_devmode = query_devmode(printer_handle, &printer_wide)?;
    let base_source = read_devmode_paper_source(&base_devmode)?;

    let mut requested_devmode = base_devmode.clone();
    set_paper_source_from_code(&mut requested_devmode, paper_source);
    let requested_source = read_devmode_paper_source(&requested_devmode)?;

    let mut validated = vec![0_u8; requested_devmode.len()];
    let result = unsafe {
        DocumentPropertiesW(
            HWND::default(),
            printer_handle,
            PCWSTR(printer_wide.as_ptr()),
            Some(validated.as_mut_ptr() as *mut DEVMODEW),
            Some(requested_devmode.as_ptr() as *const DEVMODEW),
            DM_IN_BUFFER.0 | DM_OUT_BUFFER.0,
        )
    };
    if result < 0 {
        return Err(format!("驱动校验 DEVMODE 失败：返回码 {result}"));
    }
    let validated_source = read_devmode_paper_source(&validated)?;

    Ok(PaperSourceProbeReport {
        printer: printer_name.to_string(),
        requested_source,
        base_source,
        validated_source,
        driver_honored_request: validated_source == requested_source,
    })
}

/// DEVMODE 探测报告：公开字段与驱动私有区。
///
/// 纸盒与纸型的绑定关系若存在，只会出现在驱动私有区（`dmDriverExtra`）里，
/// 格式由驱动自己决定。这里只如实导出，供人工判断，不做解析假设。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevmodeDumpReport {
    pub printer: String,
    pub dm_size: u16,
    pub dm_driver_extra: u16,
    pub buffer_len: usize,
    pub dm_fields: u32,
    pub paper_size: i16,
    pub paper_width: i16,
    pub paper_length: i16,
    pub default_source: i16,
    pub media_type: i16,
    pub driver_extra_hex: String,
    pub driver_extra_strings: Vec<String>,
}

/// Diagnostic: 导出当前 DEVMODE 的公开字段与驱动私有区字节。
pub fn probe_devmode_dump(printer_name: &str) -> Result<DevmodeDumpReport, String> {
    if printer_name.trim().is_empty() {
        return Err("打印机名称不能为空".to_string());
    }
    let printer_wide = os_str_to_wide(OsStr::new(printer_name));
    let mut printer_handle = HANDLE::default();
    unsafe {
        OpenPrinterW(PCWSTR(printer_wide.as_ptr()), &mut printer_handle, None)
            .map_err(|error| format!("打开打印机失败：{error}"))?;
    }
    let _printer_guard = PrinterGuard(printer_handle);

    let buffer = query_devmode(printer_handle, &printer_wide)?;
    if buffer.len() < size_of::<DEVMODEW>() {
        return Err("DEVMODE 缓冲区过短".to_string());
    }

    let devmode = unsafe { &*(buffer.as_ptr() as *const DEVMODEW) };
    let dm_size = devmode.dmSize;
    let dm_driver_extra = devmode.dmDriverExtra;

    let private_start = (dm_size as usize).max(size_of::<DEVMODEW>());
    let private_end = private_start
        .saturating_add(dm_driver_extra as usize)
        .min(buffer.len());
    let private_bytes = if private_start < private_end {
        &buffer[private_start..private_end]
    } else {
        &[][..]
    };

    // union 字段必须 unsafe 读取。
    let (paper_size, paper_width, paper_length, default_source) = unsafe {
        (
            devmode.Anonymous1.Anonymous1.dmPaperSize,
            devmode.Anonymous1.Anonymous1.dmPaperWidth,
            devmode.Anonymous1.Anonymous1.dmPaperLength,
            devmode.Anonymous1.Anonymous1.dmDefaultSource,
        )
    };

    Ok(DevmodeDumpReport {
        printer: printer_name.to_string(),
        dm_size,
        dm_driver_extra,
        buffer_len: buffer.len(),
        dm_fields: devmode.dmFields.0,
        paper_size,
        paper_width,
        paper_length,
        default_source,
        media_type: devmode.dmMediaType as i16,
        driver_extra_hex: hex_preview(private_bytes, 512),
        driver_extra_strings: extract_readable_strings(private_bytes),
    })
}

fn hex_preview(bytes: &[u8], limit: usize) -> String {
    bytes
        .iter()
        .take(limit)
        .map(|byte| format!("{byte:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_readable_wide(unit: u16) -> bool {
    if unit == 0 {
        return false;
    }
    (0x20..=0x7e).contains(&unit) || (0x4e00..=0x9fff).contains(&unit)
}

/// 从私有区提取可读字符串：ASCII 连续段与 UTF-16LE 连续段。
fn extract_readable_strings(bytes: &[u8]) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();

    let mut ascii = String::new();
    for &byte in bytes {
        if (0x20..=0x7e).contains(&byte) {
            ascii.push(byte as char);
        } else {
            if ascii.len() >= 4 {
                found.push(ascii.clone());
            }
            ascii.clear();
        }
    }
    if ascii.len() >= 4 {
        found.push(ascii);
    }

    let mut wide = String::new();
    let mut index = 0;
    while index + 1 < bytes.len() {
        let unit = u16::from_le_bytes([bytes[index], bytes[index + 1]]);
        if is_readable_wide(unit) {
            wide.push(char::from_u32(unit as u32).unwrap_or('?'));
        } else {
            if wide.chars().count() >= 4 {
                found.push(wide.clone());
            }
            wide.clear();
        }
        index += 2;
    }
    if wide.chars().count() >= 4 {
        found.push(wide);
    }

    found.sort();
    found.dedup();
    found.truncate(64);
    found
}

/// Diagnostic: 取打印机 PrintCapabilities XML（PrintTicket API）。
///
/// 纸盒与纸张尺寸的关联若存在，会体现在 JobInputBin 与 PageMediaSize 两个特性里。
pub fn probe_print_capabilities(printer_name: &str) -> Result<String, String> {
    if printer_name.trim().is_empty() {
        return Err("打印机名称不能为空".to_string());
    }

    let init_result = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let should_uninitialize = init_result.is_ok();
    if init_result.is_err() {
        let code = init_result.0 as u32;
        // RPC_E_CHANGED_MODE：已有其它套间，COM 仍可用。
        if code != 0x8001_0106 {
            return Err(format!("初始化 COM 失败：0x{code:08X}"));
        }
    }

    let printer_wide = os_str_to_wide(OsStr::new(printer_name));
    let provider = match unsafe { PTOpenProvider(PCWSTR(printer_wide.as_ptr()), 1) } {
        Ok(provider) => provider,
        Err(error) => {
            if should_uninitialize {
                unsafe { CoUninitialize() };
            }
            return Err(format!("打开 PrintTicket 提供程序失败：{error}"));
        }
    };

    let result = read_print_capabilities(provider);

    unsafe {
        let _ = PTCloseProvider(provider);
    }
    if should_uninitialize {
        unsafe { CoUninitialize() };
    }

    result
}

fn read_print_capabilities(
    provider: windows::Win32::Graphics::Printing::PrintTicket::HPTPROVIDER,
) -> Result<String, String> {
    let stream = unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), BOOL::from(true)) }
        .map_err(|error| format!("创建内存流失败：{error}"))?;

    unsafe { PTGetPrintCapabilities(provider, None, &stream, None) }
        .map_err(|error| format!("读取 PrintCapabilities 失败：{error}"))?;

    let mut end = 0_u64;
    unsafe { stream.Seek(0, STREAM_SEEK_END, Some(&mut end)) }
        .map_err(|error| format!("定位流末尾失败：{error}"))?;
    unsafe { stream.Seek(0, STREAM_SEEK_SET, None) }
        .map_err(|error| format!("回到流开头失败：{error}"))?;
    if end == 0 {
        return Err("PrintCapabilities 为空".to_string());
    }

    let mut buffer = vec![0_u8; end as usize];
    let mut bytes_read = 0_u32;
    let read_result = unsafe {
        stream.Read(
            buffer.as_mut_ptr().cast(),
            end as u32,
            Some(&mut bytes_read),
        )
    };
    read_result
        .ok()
        .map_err(|error| format!("读取流内容失败：{error}"))?;
    buffer.truncate(bytes_read as usize);

    String::from_utf8(buffer).map_err(|error| format!("PrintCapabilities 不是合法 UTF-8：{error}"))
}
