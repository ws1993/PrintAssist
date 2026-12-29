//! PrintAssist 能力清单单一事实源。
//!
//! 该清单同时供内置 MCP 的 `capabilities` 工具、`docs/capabilities.json` 与文档使用。
//! 任何面向用户的打印/预览/设置能力变化，都必须同步修改本文件的声明，
//! 再运行 `npm run capabilities:gen` 重新生成 `docs/capabilities.json`；
//! `cargo test` 中的单元测试会对照 `ingress` 与 `documents` 的真实常量，清单过期即失败。

use serde_json::{json, Value};

/// MCP 协议版本（Streamable HTTP，JSON-RPC 2.0）。
pub const MCP_PROTOCOL_VERSION: &str = "2025-03-26";
/// 内置 MCP 服务默认监听端口。
pub const MCP_DEFAULT_PORT: u16 = 38471;
/// 打印预览计划（planId）有效期（秒）。
pub const PLAN_TTL_SECONDS: u64 = 600;

fn string_array(values: &[&str]) -> Value {
    Value::Array(
        values
            .iter()
            .map(|value| Value::String((*value).to_string()))
            .collect(),
    )
}

/// MCP 工具定义（`tools/list` 直接返回，同时写入能力清单）。
pub fn mcp_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "probe",
            "title": "存活探查",
            "description": "探查 PrintAssist MCP 服务与桌面端是否存活。任何打印流程开始前先调用本方法确认服务可用；返回存活状态、应用版本、监听端口、当前是否有打印批次在执行以及待确认预览计划数量。",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {}
            }
        }),
        json!({
            "name": "capabilities",
            "title": "能力清单",
            "description": "返回 PrintAssist 的权威能力清单（支持格式、可预览性、打印设置选项、排序字段、已知限制与 MCP 工具列表）。生成打印预览时必须以此清单为唯一事实依据：清单未写明或标注不支持的能力一律视为不支持，不得自行推断或编造。",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {}
            }
        }),
        json!({
            "name": "prepare_print",
            "title": "生成打印预览（等待用户确认）",
            "description": "执行判断第一步，只生成预览、绝不打印。调用方必须先把用户的自然语言需求解析为结构化参数：paths（文件或文件夹）、settings（打印设置）、sort（排序规则）或 order（显式顺序），并把原始需求写入 userRequest 以便预览复核。程序会对照能力清单展开文件、计算并在预览中给出打印顺序对照表、探测页数、按打印机实测能力校验设置，把不支持或不确定的项列入 issues（severity=blocking 表示当前配置无法打印）。返回 planId、confirmationToken、preview（Markdown 预览文本）与结构化清单。必须把 preview 完整展示给用户并取得用户明确确认；用户要调整顺序时，用 order 按期望顺序列出全部文件重新调用本方法。不得在未调用本方法或未获用户确认时调用 execute_print。",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "required": ["paths"],
                "properties": {
                    "userRequest": {
                        "type": "string",
                        "description": "用户原始打印需求文本，仅用于预览中回显并请用户核对"
                    },
                    "paths": {
                        "type": "array",
                        "minItems": 1,
                        "items": { "type": "string" },
                        "description": "用户指定的文件或文件夹路径；文件夹会递归展开并只保留能力清单中支持打印的扩展名"
                    },
                    "printerName": {
                        "type": "string",
                        "description": "目标打印机名称；省略时使用系统默认打印机"
                    },
                    "sort": {
                        "type": "object",
                        "additionalProperties": false,
                        "description": "排序规则；省略时默认 name + asc（文件名自然排序，与 Windows 资源管理器一致）",
                        "properties": {
                            "field": {
                                "type": "string",
                                "enum": ["name", "added", "modified", "created"]
                            },
                            "direction": {
                                "type": "string",
                                "enum": ["asc", "desc"]
                            }
                        }
                    },
                    "order": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "显式打印顺序（文件名或完整路径），必须恰好覆盖全部可打印文件一次；提供后忽略 sort"
                    },
                    "settings": {
                        "type": "object",
                        "additionalProperties": false,
                        "description": "打印设置；未提供的字段取能力清单中的 MCP 默认值",
                        "properties": {
                            "colorMode": { "type": "string", "enum": ["monochrome", "color"] },
                            "sidesMode": { "type": "string", "enum": ["simplex", "duplex"] },
                            "flipMode": { "type": "string", "enum": ["longEdge", "shortEdge"] },
                            "copies": { "type": "integer", "minimum": 1, "maximum": 999 },
                            "pageRangeMode": { "type": "string", "enum": ["all", "custom"] },
                            "pageRangeExpression": {
                                "type": "string",
                                "description": "pageRangeMode=custom 时的页码表达式，例如 1,3,5-8，1 起计"
                            },
                            "paperSource": {
                                "type": ["integer", "null"],
                                "description": "打印机驱动上报的纸盒编号（DMBIN）；null 表示跟随打印机默认"
                            },
                            "pageScaleMode": { "type": "string", "enum": ["fit", "actual", "shrink"] },
                            "excelScaleMode": {
                                "type": "string",
                                "enum": ["original", "fitSheet", "fitAllColumns", "fitAllRows"]
                            },
                            "excelOrientation": {
                                "type": "string",
                                "enum": ["original", "landscape", "portrait"]
                            },
                            "pptLayout": { "type": "string", "enum": ["slides", "twoPerPage"] }
                        }
                    }
                }
            }
        }),
        json!({
            "name": "execute_print",
            "title": "执行打印（需用户二次确认）",
            "description": "执行判断第三步，真正下发打印。仅在用户已阅读并明确确认 prepare_print 返回的 preview 之后调用：原样传入该预览的 planId 与 confirmationToken，并在用户确认后把 userConfirmed 设为 true。若用户修改了任何设置或顺序，必须重新调用 prepare_print 生成新预览并重新确认。服务端会校验计划存在且未过期、确认码一致、userConfirmed=true、预览无阻断项，任一不满足都会拒绝执行。",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "required": ["planId", "confirmationToken", "userConfirmed"],
                "properties": {
                    "planId": { "type": "string", "description": "prepare_print 返回的预览计划 ID" },
                    "confirmationToken": {
                        "type": "string",
                        "description": "prepare_print 返回的确认码，必须与 planId 匹配"
                    },
                    "userConfirmed": {
                        "type": "boolean",
                        "description": "用户已阅读并明确同意预览内容后传 true；未确认不得传 true"
                    }
                }
            }
        }),
    ]
}

/// 文档类型条目：(kind, 中文名, 扩展名, 可预览, 支持自定义页码范围, 说明)。
pub type DocumentKindSpec = (
    &'static str,
    &'static str,
    &'static [&'static str],
    bool,
    bool,
    &'static str,
);

/// 文档类型描述。
pub const DOCUMENT_KINDS: &[DocumentKindSpec] = &[
    (
        "pdf",
        "PDF",
        &["pdf"],
        true,
        true,
        "进程内 WinRT/D2D 按页渲染预览与 GDI 打印；加密 PDF 需要打开密码（MCP 暂不支持传密码，会列为阻断项）；个别 PDF 仅能读取页数而不能按自定义页码打印，会在预览中标注",
    ),
    (
        "word",
        "Word",
        &["doc", "docx"],
        true,
        true,
        "依赖本机桌面版 Office 将文档转为 PDF 后预览/打印；缺少对应 Office 组件时会明确失败",
    ),
    (
        "excel",
        "Excel",
        &["xls", "xlsx", "et"],
        true,
        true,
        "依赖本机 Office 转 PDF；支持 WPS 表格（et）与 WPS 嵌入单元格图片（DISPIMG），自动转为标准图片后导出；支持工作表缩放（excelScaleMode）与方向（excelOrientation）覆盖",
    ),
    (
        "powerpoint",
        "PowerPoint",
        &["ppt", "pptx"],
        true,
        true,
        "依赖本机 Office 转 PDF；支持幻灯片版面（slides）与每页 2 张讲义版面（twoPerPage，固定适合页面缩放）",
    ),
    (
        "markdown",
        "Markdown",
        &["md"],
        true,
        true,
        "应用内按 A4 版式排版成分页 PDF 后打印，预览与打印共用同一分页；排版前无法预估页数",
    ),
    (
        "text",
        "纯文本",
        &["txt", "log"],
        false,
        true,
        "应用内按 A4 版式排版成分页 PDF 后打印；不提供逐页预览，页数为按行数估算值",
    ),
    (
        "image",
        "图片",
        &[
            "png", "jpg", "jpeg", "jpe", "jfif", "bmp", "dib", "tif", "tiff", "gif", "webp", "ico",
            "heic", "heif", "avif", "emf", "wmf",
        ],
        false,
        false,
        "原生 GDI 位图打印，不产出分页结果，不支持自定义页码范围与逐页预览；HEIC/AVIF 等依赖系统编解码器",
    ),
];

/// 中文类型名；未知类型返回“未知”。
pub fn kind_label(kind: &str) -> &'static str {
    DOCUMENT_KINDS
        .iter()
        .find(|(key, _, _, _, _, _)| *key == kind)
        .map(|(_, label, _, _, _, _)| *label)
        .unwrap_or("未知")
}

/// 完整能力清单（`capabilities` 工具与 `docs/capabilities.json` 的唯一来源）。
pub fn manifest() -> Value {
    let document_kinds: Vec<Value> = DOCUMENT_KINDS
        .iter()
        .map(
            |(kind, label, extensions, previewable, custom_page_range, notes)| {
                json!({
                    "kind": kind,
                    "label": label,
                    "extensions": string_array(extensions),
                    "previewable": previewable,
                    "printable": true,
                    "customPageRange": custom_page_range,
                    "notes": notes
                })
            },
        )
        .collect();

    json!({
        "schemaVersion": 1,
        "generatedBy": "src-tauri/src/capabilities.rs",
        "app": {
            "name": "PrintAssist",
            "productName": "打印助手",
            "version": env!("CARGO_PKG_VERSION"),
            "platform": "windows"
        },
        "background": {
            "tray": true,
            "closeToTray": true,
            "quit": "只能通过托盘菜单「退出 PrintAssist」或系统任务结束进程退出；关闭主窗口只会隐藏到托盘，MCP 继续可用",
            "requiredForMcp": true
        },
        "mcp": {
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "transport": "streamable-http（HTTP POST JSON-RPC 2.0）",
            "endpoint": format!("http://127.0.0.1:{MCP_DEFAULT_PORT}/mcp"),
            "healthEndpoint": format!("http://127.0.0.1:{MCP_DEFAULT_PORT}/health"),
            "bind": "127.0.0.1（仅本机回环）",
            "auth": "无额外鉴权（仅限本机回环访问）",
            "confirmation": {
                "planTtlSeconds": PLAN_TTL_SECONDS,
                "rule": "prepare_print 只生成预览，不打印；execute_print 必须携带同一预览的 planId 与 confirmationToken，且 userConfirmed=true、预览无 blocking 项，才会真正下发打印"
            },
            "tools": mcp_tool_definitions()
        },
        "documentKinds": document_kinds,
        "printSettings": {
            "defaults": {
                "colorMode": "monochrome",
                "sidesMode": "simplex",
                "flipMode": "longEdge",
                "copies": 1,
                "pageRangeMode": "all",
                "pageRangeExpression": "",
                "paperSource": null,
                "pageScaleMode": "fit",
                "excelScaleMode": "original",
                "excelOrientation": "original",
                "pptLayout": "slides"
            },
            "options": {
                "colorMode": ["monochrome", "color"],
                "sidesMode": ["simplex", "duplex"],
                "flipMode": ["longEdge", "shortEdge"],
                "copies": { "min": 1, "max": 999 },
                "pageRangeMode": ["all", "custom"],
                "pageRangeExpression": "形如 1,3,5-8，1 起计、去重升序；pageRangeMode=custom 时必填",
                "paperSource": "打印机驱动上报的纸盒编号（DMBIN）或 null（跟随打印机默认）",
                "pageScaleMode": ["fit", "actual", "shrink"],
                "excelScaleMode": ["original", "fitSheet", "fitAllColumns", "fitAllRows"],
                "excelOrientation": ["original", "landscape", "portrait"],
                "pptLayout": ["slides", "twoPerPage"]
            },
            "scoping": {
                "excelScaleMode/excelOrientation": "仅对 Excel 文件生效，其它类型忽略",
                "pptLayout": "仅对 PowerPoint 生效；twoPerPage 时页面缩放固定为适合页面",
                "paperSource": "仅当编号存在于目标打印机驱动上报的进纸盒列表时有效"
            }
        },
        "sortOptions": {
            "default": { "field": "name", "direction": "asc" },
            "fields": [
                {
                    "field": "name",
                    "label": "文件名",
                    "description": "自然排序，与 Windows 资源管理器一致：数字段按数值比较（数值相等时前导零更多者靠前），文本段按中文排序；同名文件按完整路径兜底。资源管理器显示顺序与拖入顺序可能不同，默认用它保证装订次序可复现"
                },
                {
                    "field": "added",
                    "label": "传入顺序",
                    "description": "按调用方在 paths 中传入的先后顺序排列（文件夹展开结果保持文件名自然排序）"
                },
                {
                    "field": "modified",
                    "label": "修改时间",
                    "description": "按文件修改时间排序；修改时间未知的文件无论正序反序都排在最后，时间相同按文件名升序兜底"
                },
                {
                    "field": "created",
                    "label": "创建时间",
                    "description": "按文件创建时间排序；创建时间未知的文件无论正序反序都排在最后，时间相同按文件名升序兜底"
                }
            ],
            "directions": ["asc", "desc"],
            "override": "提供 order 数组（文件名或完整路径，恰好覆盖全部可打印文件一次）可完全覆盖排序规则；预览会给出序号对照表供用户核对和调整"
        },
        "limitations": [
            "MCP 的打印预览是结构化清单（顺序对照、页数、设置、风险项），不是逐页图像预览",
            "图片与纯文本不提供逐页预览；图片不支持自定义页码范围",
            "Office 文档的页数探测、预览与打印依赖本机桌面版 Office；缺少组件会明确失败",
            "需要打开密码的加密 PDF 无法通过 MCP 传密码，prepare_print 会列为阻断项",
            "preview 中 Office/Markdown 的页数可能为未知（打印前才真实排版），不会编造",
            "打印队列不跨重启持久化；MCP 预览计划仅存内存且 10 分钟过期",
            "同一时间只允许一个打印批次执行",
            "颜色/双面/纸盒能力按打印机实测能力校验，不支持时阻断而不是静默降级",
            "MCP 服务仅监听 127.0.0.1、无额外鉴权；应用保持运行（可在托盘）时可用"
        ]
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::detect_document_kind;
    use crate::ingress::SUPPORTED_EXTENSIONS;
    use std::path::Path;

    #[test]
    fn manifest_extensions_match_ingress_supported_extensions_exactly() {
        let manifest = manifest();
        let mut manifest_extensions: Vec<String> = manifest["documentKinds"]
            .as_array()
            .expect("documentKinds should be an array")
            .iter()
            .flat_map(|kind| {
                kind["extensions"]
                    .as_array()
                    .expect("extensions should be an array")
                    .iter()
                    .map(|value| {
                        value
                            .as_str()
                            .expect("extension should be a string")
                            .to_lowercase()
                    })
            })
            .collect();
        manifest_extensions.sort();
        manifest_extensions.dedup();

        let mut ingress_extensions: Vec<String> = SUPPORTED_EXTENSIONS
            .iter()
            .map(|extension| extension.to_lowercase())
            .collect();
        ingress_extensions.sort();
        ingress_extensions.dedup();

        assert_eq!(manifest_extensions, ingress_extensions);
    }

    #[test]
    fn manifest_kinds_match_document_kind_detection() {
        let manifest = manifest();
        for kind in manifest["documentKinds"].as_array().expect("array") {
            let key = kind["kind"].as_str().expect("kind key");
            for extension in kind["extensions"].as_array().expect("extensions") {
                let extension = extension.as_str().expect("extension");
                let detected = format!(
                    "{:?}",
                    detect_document_kind(Path::new(&format!("sample.{extension}")))
                )
                .to_lowercase();
                assert_eq!(detected, key, "扩展名 .{extension} 的清单类型应为 {key}");
            }
        }
    }

    #[test]
    fn manifest_declares_required_mcp_tools() {
        let tools = mcp_tool_definitions();
        let names: Vec<&str> = tools
            .iter()
            .map(|tool| tool["name"].as_str().expect("tool name"))
            .collect();
        for required in ["probe", "capabilities", "prepare_print", "execute_print"] {
            assert!(names.contains(&required), "缺少必需工具：{required}");
        }
        for tool in &tools {
            assert!(tool.get("inputSchema").is_some(), "工具缺少 inputSchema");
        }
    }

    #[test]
    fn committed_capability_document_matches_manifest() {
        let generated = serde_json::to_string_pretty(&manifest()).expect("manifest serializes");
        let committed = include_str!("../../docs/capabilities.json");
        let normalized_committed = committed.replace("\r\n", "\n");
        assert_eq!(
            normalized_committed.trim_end(),
            generated.trim_end(),
            "docs/capabilities.json 已过期：请运行 npm run capabilities:gen 重新生成"
        );
    }
}
