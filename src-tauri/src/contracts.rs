use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CapabilitySupport {
    Supported,
    Unsupported,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CapabilitySource {
    Driver,
    System,
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PrinterOperationalState {
    Ready,
    Offline,
    Error,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterCapability {
    pub support: CapabilitySupport,
    pub source: CapabilitySource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// 驱动报告的一个进纸盒。
///
/// `code` 是 DEVMODE `dmDefaultSource` 使用的 DMBIN 编号，
/// `name` 是驱动返回的本地化名称，两者按顺序一一对应。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperSource {
    pub code: u16,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemPrinter {
    pub name: String,
    pub port_name: Option<String>,
    pub is_default: bool,
    pub state: PrinterOperationalState,
    pub status_code: u32,
    pub color: PrinterCapability,
    pub duplex: PrinterCapability,
    /// 驱动报告的进纸盒列表；驱动不上报时为空。
    pub paper_sources: Vec<PaperSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn default_page_scale_mode() -> String {
    "fit".to_string()
}

fn default_excel_option() -> String {
    "original".to_string()
}

fn default_ppt_layout() -> String {
    "slides".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedPrintSettingsPayload {
    pub printer_name: String,
    pub color_mode: String,
    pub sides_mode: String,
    pub flip_mode: String,
    pub copies: u32,
    pub page_range_mode: String,
    pub page_range_expression: String,
    /// 选中的纸盒编号（DMBIN）；None 表示不干预，沿用驱动默认。
    pub paper_source: Option<u16>,
    /// 纸张缩放模式：`fit`（默认）/ `actual` / `shrink`。
    #[serde(default = "default_page_scale_mode")]
    pub page_scale_mode: String,
    /// Excel 源文档缩放：`original`（默认）/ `fitSheet` / `fitAllColumns` / `fitAllRows`。
    #[serde(default = "default_excel_option")]
    pub excel_scale_mode: String,
    /// Excel 源文档方向：`original`（默认）/ `landscape` / `portrait`。
    #[serde(default = "default_excel_option")]
    pub excel_orientation: String,
    /// PowerPoint 讲义版面：`slides`（默认，每页 1 张）/ `twoPerPage`（每页 2 张）。
    #[serde(default = "default_ppt_layout")]
    pub ppt_layout: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintQueueItemPayload {
    pub queue_item_id: String,
    pub path: String,
    pub file_name: String,
    pub settings: ResolvedPrintSettingsPayload,
    pub allow_association_fallback: bool,
    /// 加密 PDF 的打开密码（仅随本次请求在内存中传递，不落盘）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintBatchRequest {
    pub items: Vec<PrintQueueItemPayload>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintBatchResultItem {
    pub queue_item_id: String,
    pub path: String,
    pub file_name: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintBatchResult {
    pub succeeded: u32,
    pub failed: u32,
    pub skipped: u32,
    pub results: Vec<PrintBatchResultItem>,
}

/// Progress notification emitted while a batch runs.
///
/// `kind` is one of `started`, `finished`, `timed_out`, `paused`, `resumed`
/// or `cancelled`. The batch result stays the single source of terminal truth;
/// this channel only feeds live per-item UI state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintBatchProgressEvent {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queue_item_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_size: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    pub use_system_proxy: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_proxy_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_contract_using_frontend_field_names() {
        let printer = SystemPrinter {
            name: "Office Printer".to_string(),
            port_name: Some("USB001".to_string()),
            is_default: true,
            state: PrinterOperationalState::Ready,
            status_code: 0,
            color: PrinterCapability {
                support: CapabilitySupport::Supported,
                source: CapabilitySource::Driver,
                detail: None,
            },
            duplex: PrinterCapability {
                support: CapabilitySupport::Unknown,
                source: CapabilitySource::Unavailable,
                detail: Some("driver query failed".to_string()),
            },
            paper_sources: Vec::new(),
            error: None,
        };

        let value = serde_json::to_value(printer).expect("contract should serialize");

        assert_eq!(value["portName"], "USB001");
        assert_eq!(value["isDefault"], true);
        assert_eq!(value["color"]["support"], "supported");
        assert_eq!(value["duplex"]["support"], "unknown");
        assert_eq!(value["paperSources"], serde_json::json!([]));
        assert!(value.get("error").is_none());
    }

    #[test]
    fn deserializes_legacy_print_settings_payload_with_default_scaling_fields() {
        let legacy_json = serde_json::json!({
            "printerName": "Office Printer",
            "colorMode": "monochrome",
            "sidesMode": "simplex",
            "flipMode": "longEdge",
            "copies": 1,
            "pageRangeMode": "all",
            "pageRangeExpression": "",
            "paperSource": null
        });

        let payload: ResolvedPrintSettingsPayload =
            serde_json::from_value(legacy_json).expect("legacy payload should deserialize");

        assert_eq!(payload.page_scale_mode, "fit");
        assert_eq!(payload.excel_scale_mode, "original");
        assert_eq!(payload.excel_orientation, "original");
        assert_eq!(payload.ppt_layout, "slides");

        let serialized = serde_json::to_value(&payload).expect("payload should serialize");
        assert_eq!(serialized["pageScaleMode"], "fit");
        assert_eq!(serialized["excelScaleMode"], "original");
        assert_eq!(serialized["excelOrientation"], "original");
        assert_eq!(serialized["pptLayout"], "slides");
    }

    #[test]
    fn roundtrips_two_per_page_ppt_layout() {
        let legacy_json = serde_json::json!({
            "printerName": "Office Printer",
            "colorMode": "monochrome",
            "sidesMode": "simplex",
            "flipMode": "longEdge",
            "copies": 1,
            "pageRangeMode": "all",
            "pageRangeExpression": "",
            "paperSource": null,
            "pptLayout": "twoPerPage"
        });

        let payload: ResolvedPrintSettingsPayload =
            serde_json::from_value(legacy_json).expect("payload should deserialize");
        assert_eq!(payload.ppt_layout, "twoPerPage");

        let serialized = serde_json::to_value(&payload).expect("payload should serialize");
        assert_eq!(serialized["pptLayout"], "twoPerPage");
    }
}
