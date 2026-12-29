//! WPS 表格「嵌入单元格图片」（DISPIMG / xl/cellimages.xml）归一化。
//!
//! WPS 把单元格图片保存为私有结构：单元格公式 `=DISPIMG("ID_xxx",1)`，
//! 图片经 `xl/cellimages.xml` → `xl/_rels/cellimages.xml.rels` → `xl/media/*` 关联。
//! Microsoft Excel 既不认识 `DISPIMG`，也不读 `cellimages.xml`，转 PDF 时图片丢失。
//!
//! 本模块在交给 Excel COM 之前把 `DISPIMG` 单元格改写成标准浮动图片
//! （工作表 drawing 部件中的 `xdr:twoCellAnchor`），产出临时 xlsx，源文件不动。
//! 只在文件确实含 `xl/cellimages.xml` 且存在可转换的 `DISPIMG` 单元格时才重写。

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use flate2::read::DeflateDecoder;

use crate::logging::zip::build_zip;

const REL_IMAGE_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
const REL_DRAWING_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing";
const DRAWING_CONTENT_TYPE: &str = "application/vnd.openxmlformats-officedocument.drawing+xml";
const CELLIMAGES_PATH: &str = "xl/cellimages.xml";
const CONTENT_TYPES_PATH: &str = "[Content_Types].xml";
const CALC_CHAIN_PATH: &str = "xl/calcChain.xml";

static TEMP_WORKBOOK_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// 交给 Excel COM 的 Excel 输入文件。`cleanup` 负责删除临时副本。
pub struct PreparedExcel {
    open_path: PathBuf,
    temporary: bool,
}

impl PreparedExcel {
    /// 直接使用原文件（无需预处理）。
    pub fn original(path: &Path) -> Self {
        Self {
            open_path: path.to_path_buf(),
            temporary: false,
        }
    }

    pub fn open_path(&self) -> &Path {
        &self.open_path
    }

    /// 删除临时副本；原文件不受影响。
    pub fn cleanup(&self) {
        if self.temporary {
            let _ = fs::remove_file(&self.open_path);
        }
    }
}

/// 准备 Excel 输入文件：遇到 WPS 单元格图片时产出归一化后的临时 xlsx，
/// `.et` 文件则确保交给 Excel COM 的路径带 `.xlsx` 扩展名。
pub fn prepare_excel_input(source: &Path) -> Result<PreparedExcel, String> {
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let is_wps_spreadsheet = extension == "et";
    if !matches!(extension.as_str(), "xlsx" | "xlsm" | "et") {
        return Ok(PreparedExcel::original(source));
    }

    let bytes = fs::read(source).map_err(|error| format!("读取 Excel 文件失败：{error}"))?;
    if bytes.len() < 4 || &bytes[..2] != b"PK" {
        // 旧版二进制 .xls 或非 zip 的 .et：保持原样，让 Excel 自行处理。
        return Ok(PreparedExcel::original(source));
    }

    let mut entries = read_zip_entries(&bytes)?;
    let has_cellimages = entries.iter().any(|(name, _)| name == CELLIMAGES_PATH);
    if has_cellimages {
        let converted = normalize_wps_cellimages(&mut entries)?;
        if converted > 0 {
            let packed = build_zip(&entries)
                .map_err(|error| format!("重新打包归一化 xlsx 失败：{error}"))?;
            let temp_path = temporary_workbook_path(source);
            fs::write(&temp_path, packed).map_err(|error| {
                format!("写入临时 xlsx 失败（{}）：{error}", temp_path.display())
            })?;
            return Ok(PreparedExcel {
                open_path: temp_path,
                temporary: true,
            });
        }
    }

    if is_wps_spreadsheet {
        let temp_path = temporary_workbook_path(source);
        fs::write(&temp_path, &bytes)
            .map_err(|error| format!("写入临时 xlsx 失败（{}）：{error}", temp_path.display()))?;
        return Ok(PreparedExcel {
            open_path: temp_path,
            temporary: true,
        });
    }

    Ok(PreparedExcel::original(source))
}

/// 带兜底的入口：预处理失败时记录日志并退回原文件，不让原本能打的表格直接打不了。
pub fn prepare_excel_input_or_original(source: &Path) -> PreparedExcel {
    match prepare_excel_input(source) {
        Ok(prepared) => prepared,
        Err(error) => {
            crate::logging::warn(
                "documents",
                &format!("WPS 单元格图片预处理失败，按原文件处理：{error}"),
            );
            PreparedExcel::original(source)
        }
    }
}

fn temporary_workbook_path(source: &Path) -> PathBuf {
    let sequence = TEMP_WORKBOOK_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let stem = source
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("document");
    let safe_stem: String = stem
        .chars()
        .map(|ch| {
            if ch.is_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    std::env::temp_dir().join(format!(
        "printassist-wps-{}-{}-{}.xlsx",
        std::process::id(),
        sequence,
        safe_stem
    ))
}

// ---------------------------------------------------------------------------
// zip 读取（仅支持 xlsx 用到的 stored / deflate）
// ---------------------------------------------------------------------------

const EOCD_SIGNATURE: u32 = 0x0605_4b50;
const CENTRAL_SIGNATURE: u32 = 0x0201_4b50;

fn read_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

/// 读出 zip 全部条目（名称 → 内容）。不处理 zip64。
pub fn read_zip_entries(bytes: &[u8]) -> Result<Vec<(String, Vec<u8>)>, String> {
    if bytes.len() < 22 {
        return Err("zip 文件过短".to_string());
    }
    let scan_floor = bytes.len().saturating_sub(22 + u16::MAX as usize);
    let mut eocd = None;
    let mut probe = bytes.len() - 22;
    loop {
        if read_u32(bytes, probe) == Some(EOCD_SIGNATURE) {
            eocd = Some(probe);
            break;
        }
        if probe == scan_floor {
            break;
        }
        probe -= 1;
    }
    let eocd = eocd.ok_or_else(|| "zip 缺少中央目录结尾".to_string())?;

    let entry_count = read_u16(bytes, eocd + 10).ok_or("zip 中央目录长度无效")? as usize;
    let central_offset = read_u32(bytes, eocd + 16).ok_or("zip 中央目录偏移无效")? as usize;
    let mut cursor = central_offset;
    let mut entries = Vec::with_capacity(entry_count);

    for _ in 0..entry_count {
        if read_u32(bytes, cursor) != Some(CENTRAL_SIGNATURE) {
            return Err("zip 中央目录记录签名无效".to_string());
        }
        let method = read_u16(bytes, cursor + 10).ok_or("zip 条目字段无效")?;
        let compressed_size = read_u32(bytes, cursor + 20).ok_or("zip 条目字段无效")?;
        let name_len = read_u16(bytes, cursor + 28).ok_or("zip 条目字段无效")? as usize;
        let extra_len = read_u16(bytes, cursor + 30).ok_or("zip 条目字段无效")? as usize;
        let comment_len = read_u16(bytes, cursor + 32).ok_or("zip 条目字段无效")? as usize;
        let local_offset = read_u32(bytes, cursor + 42).ok_or("zip 条目字段无效")? as usize;
        if compressed_size == u32::MAX || local_offset == u32::MAX as usize {
            return Err("暂不支持 zip64 文件".to_string());
        }

        let name_bytes = bytes
            .get(cursor + 46..cursor + 46 + name_len)
            .ok_or("zip 条目文件名越界")?;
        let name = String::from_utf8_lossy(name_bytes).to_string();

        let local_name_len = read_u16(bytes, local_offset + 26).ok_or("zip 本地头无效")? as usize;
        let local_extra_len = read_u16(bytes, local_offset + 28).ok_or("zip 本地头无效")? as usize;
        let data_start = local_offset + 30 + local_name_len + local_extra_len;
        let data = bytes
            .get(data_start..data_start + compressed_size as usize)
            .ok_or("zip 条目内容越界")?;

        let content = match method {
            0 => data.to_vec(),
            8 => {
                let mut decoded = Vec::new();
                DeflateDecoder::new(data)
                    .read_to_end(&mut decoded)
                    .map_err(|error| format!("zip 条目解压失败（{name}）：{error}"))?;
                decoded
            }
            other => return Err(format!("不支持的 zip 压缩方式：{other}（{name}）")),
        };

        entries.push((name, content));
        cursor += 46 + name_len + extra_len + comment_len;
    }

    Ok(entries)
}

// ---------------------------------------------------------------------------
// XML 小工具（xlsx 内部结构固定，做定点扫描而不引入 XML 依赖）
// ---------------------------------------------------------------------------

fn entry_index(entries: &[(String, Vec<u8>)], name: &str) -> Option<usize> {
    entries
        .iter()
        .position(|(entry_name, _)| entry_name == name)
}

fn entry_text(entries: &[(String, Vec<u8>)], name: &str) -> Option<String> {
    entry_index(entries, name).map(|index| String::from_utf8_lossy(&entries[index].1).to_string())
}

fn set_entry_text(entries: &mut Vec<(String, Vec<u8>)>, name: &str, text: &str) {
    if let Some(index) = entry_index(entries, name) {
        entries[index].1 = text.as_bytes().to_vec();
    } else {
        entries.push((name.to_string(), text.as_bytes().to_vec()));
    }
}

/// 解析开始标签里的属性列表。
fn parse_attrs(tag: &str) -> Vec<(String, String)> {
    let mut attrs = Vec::new();
    let bytes = tag.as_bytes();
    let mut index = 0usize;
    if index < bytes.len() && bytes[index] == b'<' {
        index += 1;
    }
    // 跳过元素名
    while index < bytes.len()
        && !bytes[index].is_ascii_whitespace()
        && bytes[index] != b'>'
        && bytes[index] != b'/'
    {
        index += 1;
    }
    while index < bytes.len() {
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        if index >= bytes.len() || bytes[index] == b'>' || bytes[index] == b'/' {
            break;
        }
        let key_start = index;
        while index < bytes.len()
            && bytes[index] != b'='
            && bytes[index] != b'>'
            && !bytes[index].is_ascii_whitespace()
        {
            index += 1;
        }
        if index >= bytes.len() || bytes[index] != b'=' {
            break;
        }
        let key = &tag[key_start..index];
        index += 1;
        if index >= bytes.len() {
            break;
        }
        let quote = bytes[index];
        if quote != b'"' && quote != b'\'' {
            break;
        }
        index += 1;
        let value_start = index;
        while index < bytes.len() && bytes[index] != quote {
            index += 1;
        }
        if index >= bytes.len() {
            break;
        }
        let value = &tag[value_start..index];
        attrs.push((key.to_string(), unescape_xml(value)));
        index += 1;
    }
    attrs
}

fn attr<'a>(attrs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}

/// 返回从 `start` 处的 `<` 起、包含结束 `>` 的索引（跳过引号内的字符）。
fn find_tag_end(xml: &str, start: usize) -> Option<usize> {
    let bytes = xml.as_bytes();
    let mut quote: Option<u8> = None;
    let mut index = start + 1;
    while index < bytes.len() {
        let byte = bytes[index];
        match quote {
            Some(active) => {
                if byte == active {
                    quote = None;
                }
            }
            None => {
                if byte == b'"' || byte == b'\'' {
                    quote = Some(byte);
                } else if byte == b'>' {
                    return Some(index + 1);
                }
            }
        }
        index += 1;
    }
    None
}

fn unescape_xml(value: &str) -> String {
    value
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn escape_attr(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

// ---------------------------------------------------------------------------
// 工作表引用与合并单元格
// ---------------------------------------------------------------------------

/// 解析 A1 引用 → (行, 列)，均为 0 起算。
fn parse_cell_ref(reference: &str) -> Option<(u32, u32)> {
    let reference = reference.trim().trim_start_matches('$');
    let bytes = reference.as_bytes();
    let mut column: u32 = 0;
    let mut letters = 0usize;
    for &byte in bytes {
        if byte.is_ascii_alphabetic() {
            let digit = (byte.to_ascii_uppercase() - b'A' + 1) as u32;
            column = column.checked_mul(26)?.checked_add(digit)?;
            letters += 1;
        } else {
            break;
        }
    }
    if letters == 0 {
        return None;
    }
    let digits = &reference[letters..];
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let row: u32 = digits.parse().ok()?;
    if row == 0 {
        return None;
    }
    Some((row - 1, column - 1))
}

fn parse_merge_ranges(xml: &str) -> Vec<(u32, u32, u32, u32)> {
    let mut ranges = Vec::new();
    let mut cursor = 0usize;
    while let Some(relative) = xml[cursor..].find("<mergeCell") {
        let start = cursor + relative;
        let after = xml.as_bytes().get(start + "<mergeCell".len()).copied();
        if !matches!(after, Some(b' ') | Some(b'>') | Some(b'/')) {
            cursor = start + "<mergeCell".len();
            continue;
        }
        let Some(tag_end) = find_tag_end(xml, start) else {
            break;
        };
        let attrs = parse_attrs(&xml[start..tag_end]);
        if let Some(reference) = attr(&attrs, "ref") {
            if let Some((left, right)) = reference.split_once(':') {
                if let (Some((row1, col1)), Some((row2, col2))) =
                    (parse_cell_ref(left), parse_cell_ref(right))
                {
                    if row2 >= row1 && col2 >= col1 {
                        ranges.push((row1, col1, row2, col2));
                    }
                }
            }
        }
        cursor = tag_end;
    }
    ranges
}

fn merge_bounds_for(merges: &[(u32, u32, u32, u32)], row: u32, column: u32) -> Option<(u32, u32)> {
    merges
        .iter()
        .find(|(row1, col1, row2, col2)| {
            row >= *row1 && row <= *row2 && column >= *col1 && column <= *col2
        })
        .map(|(_, _, row2, col2)| (*row2, *col2))
}

// ---------------------------------------------------------------------------
// cellimages.xml 与 rels
// ---------------------------------------------------------------------------

/// 提取公式/缓存值里的 DISPIMG 图片 ID（第一个字符串参数）。
fn extract_dispimg_id(text: &str) -> Option<String> {
    let needle = "DISPIMG(";
    let bytes = text.as_bytes();
    let mut found = None;
    for index in 0..bytes.len() {
        if bytes.len() - index >= needle.len()
            && text[index..index + needle.len()].eq_ignore_ascii_case(needle)
        {
            found = Some(index + needle.len());
            break;
        }
    }
    let rest = &text[found?..];
    let quote_index = rest.find(['"', '\''])?;
    let quote = rest.as_bytes()[quote_index];
    let after = &rest[quote_index + 1..];
    let end = after.as_bytes().iter().position(|&b| b == quote)?;
    let id = after[..end].trim();
    if id.is_empty() {
        None
    } else {
        Some(id.to_string())
    }
}

/// 从单元格内部 XML（`<f>` / `<v>`）读取 DISPIMG 图片 ID。
fn dispimg_id_from_cell_inner(inner: &str) -> Option<String> {
    for tag in ["f", "v"] {
        let open_pattern = format!("<{tag}");
        let close_pattern = format!("</{tag}>");
        let Some(open_index) = inner.find(&open_pattern) else {
            continue;
        };
        let Some(tag_end_rel) = inner[open_index..].find('>') else {
            continue;
        };
        let text_start = open_index + tag_end_rel + 1;
        let Some(close_index) = inner[text_start..].find(&close_pattern) else {
            continue;
        };
        // WPS 在 XML 里把引号写成 &quot;，解析前先还原实体。
        let text = unescape_xml(&inner[text_start..text_start + close_index]);
        if let Some(id) = extract_dispimg_id(&text) {
            return Some(id);
        }
    }
    None
}

/// 解析 cellimages.xml：`ID_xxx` → `rIdN`。
fn parse_cellimages(xml: &str) -> Vec<(String, String)> {
    let mut mappings = Vec::new();
    let mut cursor = 0usize;
    while let Some(relative) = xml[cursor..].find("<etc:cellImage") {
        let start = cursor + relative;
        let after = xml.as_bytes().get(start + "<etc:cellImage".len()).copied();
        if !matches!(
            after,
            Some(b' ') | Some(b'>') | Some(b'\t') | Some(b'\r') | Some(b'\n')
        ) {
            cursor = start + "<etc:cellImage".len();
            continue;
        }
        let Some(tag_end) = find_tag_end(xml, start) else {
            break;
        };
        let block_end = if xml[start..tag_end].ends_with("/>") {
            tag_end
        } else {
            match xml[tag_end..].find("</etc:cellImage>") {
                Some(close) => tag_end + close + "</etc:cellImage>".len(),
                None => break,
            }
        };
        let block = &xml[start..block_end];

        let mut name = None;
        if let Some(cnvpr_start) = block.find("<xdr:cNvPr") {
            if let Some(cnvpr_end) = find_tag_end(block, cnvpr_start) {
                let attrs = parse_attrs(&block[cnvpr_start..cnvpr_end]);
                name = attr(&attrs, "name").map(|value| value.to_string());
            }
        }
        let mut embed = None;
        if let Some(blip_start) = block.find("<a:blip") {
            if let Some(blip_end) = find_tag_end(block, blip_start) {
                let attrs = parse_attrs(&block[blip_start..blip_end]);
                embed = attr(&attrs, "r:embed").map(|value| value.to_string());
            }
        }
        if let (Some(name), Some(embed)) = (name, embed) {
            mappings.push((name, embed));
        }
        cursor = block_end;
    }
    mappings
}

/// 解析 `.rels`：`(Id, Type, Target)`。
fn parse_relationships(xml: &str) -> Vec<(String, String, String)> {
    let mut relationships = Vec::new();
    let mut cursor = 0usize;
    while let Some(relative) = xml[cursor..].find("<Relationship") {
        let start = cursor + relative;
        let after = xml.as_bytes().get(start + "<Relationship".len()).copied();
        if !matches!(after, Some(b' ') | Some(b'>') | Some(b'/')) {
            cursor = start + "<Relationship".len();
            continue;
        }
        let Some(tag_end) = find_tag_end(xml, start) else {
            break;
        };
        let attrs = parse_attrs(&xml[start..tag_end]);
        if let (Some(id), Some(kind), Some(target)) = (
            attr(&attrs, "Id"),
            attr(&attrs, "Type"),
            attr(&attrs, "Target"),
        ) {
            relationships.push((id.to_string(), kind.to_string(), target.to_string()));
        }
        cursor = tag_end;
    }
    relationships
}

fn normalize_part_path(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

/// 把关系目标解析成包内路径（相对于 `base_dir`）。
fn resolve_part_path(base_dir: &str, target: &str) -> String {
    if let Some(stripped) = target.strip_prefix('/') {
        return normalize_part_path(stripped);
    }
    normalize_part_path(&format!("{base_dir}/{target}"))
}

fn parent_dir(path: &str) -> &str {
    path.rfind('/').map(|index| &path[..index]).unwrap_or("")
}

fn file_name(path: &str) -> &str {
    path.rfind('/')
        .map(|index| &path[index + 1..])
        .unwrap_or(path)
}

fn relative_target(from_dir: &str, to_path: &str) -> String {
    let from_parts: Vec<&str> = from_dir
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    let to_parts: Vec<&str> = to_path.split('/').filter(|part| !part.is_empty()).collect();
    let mut common = 0usize;
    while common < from_parts.len()
        && common < to_parts.len()
        && from_parts[common] == to_parts[common]
    {
        common += 1;
    }
    let mut parts: Vec<String> = Vec::new();
    for _ in common..from_parts.len() {
        parts.push("..".to_string());
    }
    for part in &to_parts[common..] {
        parts.push((*part).to_string());
    }
    parts.join("/")
}

// ---------------------------------------------------------------------------
// 工作表清单
// ---------------------------------------------------------------------------

fn collect_sheet_paths(entries: &[(String, Vec<u8>)]) -> Vec<String> {
    let Some(workbook_xml) = entry_text(entries, "xl/workbook.xml") else {
        return Vec::new();
    };
    let rels_xml = entry_text(entries, "xl/_rels/workbook.xml.rels").unwrap_or_default();
    let mut targets = HashMap::new();
    for (id, _, target) in parse_relationships(&rels_xml) {
        targets.insert(id, target);
    }

    let mut sheet_paths = Vec::new();
    let mut cursor = 0usize;
    while let Some(relative) = workbook_xml[cursor..].find("<sheet") {
        let start = cursor + relative;
        let after = workbook_xml.as_bytes().get(start + "<sheet".len()).copied();
        if !matches!(after, Some(b' ') | Some(b'>') | Some(b'/')) {
            cursor = start + "<sheet".len();
            continue;
        }
        let Some(tag_end) = find_tag_end(&workbook_xml, start) else {
            break;
        };
        let attrs = parse_attrs(&workbook_xml[start..tag_end]);
        if let Some(rid) = attr(&attrs, "r:id") {
            if let Some(target) = targets.get(rid) {
                let path = resolve_part_path("xl", target);
                if entry_index(entries, &path).is_some() {
                    sheet_paths.push(path);
                }
            }
        }
        cursor = tag_end;
    }
    sheet_paths
}

// ---------------------------------------------------------------------------
// 单元格重写
// ---------------------------------------------------------------------------

struct Anchor {
    from_col: u32,
    from_row: u32,
    to_col: u32,
    to_row: u32,
    media_path: String,
}

/// 把工作表里可解析的 DISPIMG 单元格清成空单元格（保留样式），并收集图片锚点。
fn rewrite_sheet_dispimg(
    xml: &str,
    id_map: &HashMap<String, String>,
) -> Result<(String, Vec<Anchor>), String> {
    let bytes = xml.as_bytes();
    let merges = parse_merge_ranges(xml);
    let mut output = String::with_capacity(xml.len());
    let mut anchors: Vec<Anchor> = Vec::new();
    let mut cursor = 0usize;

    while let Some(relative) = xml[cursor..].find("<c") {
        let start = cursor + relative;
        let after = bytes.get(start + 2).copied();
        if !matches!(
            after,
            Some(b' ') | Some(b'\t') | Some(b'\r') | Some(b'\n') | Some(b'>')
        ) {
            output.push_str(&xml[cursor..start + 2]);
            cursor = start + 2;
            continue;
        }
        let tag_end = match find_tag_end(xml, start) {
            Some(index) => index,
            None => {
                output.push_str(&xml[cursor..]);
                cursor = xml.len();
                break;
            }
        };
        let tag = &xml[start..tag_end];
        if tag.ends_with("/>") {
            output.push_str(&xml[cursor..tag_end]);
            cursor = tag_end;
            continue;
        }
        let Some(close_rel) = xml[tag_end..].find("</c>") else {
            output.push_str(&xml[cursor..]);
            cursor = xml.len();
            break;
        };
        let close_end = tag_end + close_rel + "</c>".len();
        let cell_inner = &xml[tag_end..tag_end + close_rel];

        let attrs = parse_attrs(tag);
        let cell_reference = attr(&attrs, "r").map(|value| value.to_string());
        let converted = match (dispimg_id_from_cell_inner(cell_inner), cell_reference) {
            (Some(image_id), Some(reference)) => id_map
                .get(&image_id)
                .zip(parse_cell_ref(&reference))
                .map(|(media_path, (row, column))| {
                    let (to_row, to_col) = match merge_bounds_for(&merges, row, column) {
                        Some((end_row, end_col)) => (end_row + 1, end_col + 1),
                        None => (row + 1, column + 1),
                    };
                    let duplicate = anchors
                        .iter()
                        .any(|anchor| anchor.from_row == row && anchor.from_col == column);
                    if !duplicate {
                        anchors.push(Anchor {
                            from_col: column,
                            from_row: row,
                            to_col,
                            to_row,
                            media_path: media_path.clone(),
                        });
                    }
                    let style = attr(&attrs, "s")
                        .map(|value| format!(" s=\"{}\"", escape_attr(value)))
                        .unwrap_or_default();
                    format!("<c r=\"{}\"{} />", reference, style)
                }),
            _ => None,
        };

        output.push_str(&xml[cursor..start]);
        match converted {
            Some(replacement) => output.push_str(&replacement),
            None => output.push_str(&xml[start..close_end]),
        }
        cursor = close_end;
    }

    if cursor < xml.len() {
        output.push_str(&xml[cursor..]);
    }
    let image_rows: Vec<u32> = anchors.iter().map(|anchor| anchor.from_row + 1).collect();
    let adjusted = ensure_row_custom_heights(&output, &image_rows);
    Ok((adjusted, anchors))
}

/// WPS 写出的自定义行高可能缺少 `customHeight="1"`，Excel 会忽略 `ht` 退回默认行高，
/// 导致嵌入图片被压扁。给承载图片的行补上自定义行高标记。
fn ensure_row_custom_heights(xml: &str, rows: &[u32]) -> String {
    if rows.is_empty() {
        return xml.to_string();
    }
    let mut output = String::with_capacity(xml.len() + rows.len() * 16);
    let mut cursor = 0usize;
    while let Some(relative) = xml[cursor..].find("<row") {
        let start = cursor + relative;
        let after = xml.as_bytes().get(start + 4).copied();
        if !matches!(after, Some(b' ') | Some(b'>') | Some(b'/')) {
            output.push_str(&xml[cursor..start + 4]);
            cursor = start + 4;
            continue;
        }
        let Some(tag_end) = find_tag_end(xml, start) else {
            break;
        };
        let tag = &xml[start..tag_end];
        let attrs = parse_attrs(tag);
        let row_number = attr(&attrs, "r").and_then(|value| value.parse::<u32>().ok());
        let hosts_image = row_number
            .map(|number| rows.contains(&number))
            .unwrap_or(false);
        let has_height = attr(&attrs, "ht").is_some();
        let custom_height = attr(&attrs, "customHeight");
        output.push_str(&xml[cursor..start]);
        if hosts_image && has_height && custom_height.is_none() {
            output.push_str(&tag[..4]);
            output.push_str(" customHeight=\"1\"");
            output.push_str(&tag[4..]);
        } else if hosts_image && has_height && matches!(custom_height, Some("0") | Some("false")) {
            output.push_str(
                &tag.replace("customHeight=\"0\"", "customHeight=\"1\"")
                    .replace("customHeight=\"false\"", "customHeight=\"1\""),
            );
        } else {
            output.push_str(tag);
        }
        cursor = tag_end;
    }
    output.push_str(&xml[cursor..]);
    output
}

// ---------------------------------------------------------------------------
// 内容类型与关系
// ---------------------------------------------------------------------------

fn image_content_type(extension: &str) -> Option<&'static str> {
    match extension.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "tif" | "tiff" => Some("image/tiff"),
        "emf" => Some("image/x-emf"),
        "wmf" => Some("image/x-wmf"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

fn ensure_content_type_default(
    entries: &mut Vec<(String, Vec<u8>)>,
    extension: &str,
    content_type: &str,
) -> Result<(), String> {
    let xml = entry_text(entries, CONTENT_TYPES_PATH)
        .ok_or_else(|| "缺少 [Content_Types].xml".to_string())?;
    let extension_lower = extension.to_ascii_lowercase();
    let mut has_default = false;
    let mut cursor = 0usize;
    while let Some(relative) = xml[cursor..].find("<Default") {
        let start = cursor + relative;
        let Some(tag_end) = find_tag_end(&xml, start) else {
            break;
        };
        let tag = &xml[start..tag_end];
        let attrs = parse_attrs(tag);
        if let Some(value) = attr(&attrs, "Extension") {
            if value.eq_ignore_ascii_case(&extension_lower) {
                has_default = true;
                break;
            }
        }
        cursor = tag_end;
    }
    if has_default {
        return Ok(());
    }
    let insertion = format!(
        "<Default Extension=\"{}\" ContentType=\"{}\"/>",
        escape_attr(&extension_lower),
        escape_attr(content_type)
    );
    let updated = insert_before(&xml, "</Types>", &insertion);
    set_entry_text(entries, CONTENT_TYPES_PATH, &updated);
    Ok(())
}

fn ensure_content_type_override(
    entries: &mut Vec<(String, Vec<u8>)>,
    part_name: &str,
    content_type: &str,
) -> Result<(), String> {
    let xml = entry_text(entries, CONTENT_TYPES_PATH)
        .ok_or_else(|| "缺少 [Content_Types].xml".to_string())?;
    let mut cursor = 0usize;
    while let Some(relative) = xml[cursor..].find("<Override") {
        let start = cursor + relative;
        let Some(tag_end) = find_tag_end(&xml, start) else {
            break;
        };
        let attrs = parse_attrs(&xml[start..tag_end]);
        if attr(&attrs, "PartName") == Some(part_name) {
            return Ok(());
        }
        cursor = tag_end;
    }
    let insertion = format!(
        "<Override PartName=\"{}\" ContentType=\"{}\"/>",
        escape_attr(part_name),
        escape_attr(content_type)
    );
    let updated = insert_before(&xml, "</Types>", &insertion);
    set_entry_text(entries, CONTENT_TYPES_PATH, &updated);
    Ok(())
}

fn insert_before(xml: &str, closing: &str, insertion: &str) -> String {
    match xml.rfind(closing) {
        Some(index) => format!("{}{}{}", &xml[..index], insertion, &xml[index..]),
        None => format!("{xml}{insertion}"),
    }
}

/// 分配下一个 `rIdN`。
fn next_relationship_number(relationships: &[(String, String, String)]) -> u32 {
    let mut max = 0u32;
    for (id, _, _) in relationships {
        if let Some(number) = id
            .strip_prefix("rId")
            .and_then(|rest| rest.parse::<u32>().ok())
        {
            max = max.max(number);
        }
    }
    max + 1
}

/// 最大形状编号 `cNvPr@id`，新形状从它 + 1 开始。
fn next_shape_id(drawing_xml: &str) -> u32 {
    let mut max = 1u32;
    let mut cursor = 0usize;
    while let Some(relative) = drawing_xml[cursor..].find("<xdr:cNvPr") {
        let start = cursor + relative;
        let Some(tag_end) = find_tag_end(drawing_xml, start) else {
            break;
        };
        let attrs = parse_attrs(&drawing_xml[start..tag_end]);
        if let Some(value) = attr(&attrs, "id").and_then(|text| text.parse::<u32>().ok()) {
            max = max.max(value);
        }
        cursor = tag_end;
    }
    max + 1
}

// ---------------------------------------------------------------------------
// drawing 注入
// ---------------------------------------------------------------------------

fn find_child_attr(xml: &str, element: &str, attribute: &str) -> Option<String> {
    let needle = format!("<{element}");
    let mut cursor = 0usize;
    while let Some(relative) = xml[cursor..].find(&needle) {
        let start = cursor + relative;
        let after = xml.as_bytes().get(start + needle.len()).copied();
        if !matches!(after, Some(b' ') | Some(b'>') | Some(b'/')) {
            cursor = start + needle.len();
            continue;
        }
        let Some(tag_end) = find_tag_end(xml, start) else {
            break;
        };
        let attrs = parse_attrs(&xml[start..tag_end]);
        if let Some(value) = attr(&attrs, attribute) {
            return Some(value.to_string());
        }
        cursor = tag_end;
    }
    None
}

fn next_drawing_index(entries: &[(String, Vec<u8>)]) -> u32 {
    let mut max = 0u32;
    for (name, _) in entries {
        if let Some(rest) = name.strip_prefix("xl/drawings/drawing") {
            if let Some(number) = rest
                .strip_suffix(".xml")
                .and_then(|v| v.parse::<u32>().ok())
            {
                max = max.max(number);
            }
        }
    }
    max + 1
}

fn drawing_anchor_xml(shape_id: u32, embed_rid: &str, anchor: &Anchor) -> String {
    format!(
        concat!(
            "<xdr:twoCellAnchor editAs=\"oneCell\">",
            "<xdr:from><xdr:col>{from_col}</xdr:col><xdr:colOff>0</xdr:colOff>",
            "<xdr:row>{from_row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>",
            "<xdr:to><xdr:col>{to_col}</xdr:col><xdr:colOff>0</xdr:colOff>",
            "<xdr:row>{to_row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>",
            "<xdr:pic><xdr:nvPicPr>",
            "<xdr:cNvPr id=\"{shape_id}\" name=\"Picture {shape_id}\"/>",
            "<xdr:cNvPicPr><a:picLocks noChangeAspect=\"1\"/></xdr:cNvPicPr>",
            "</xdr:nvPicPr>",
            "<xdr:blipFill>",
            "<a:blip xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" r:embed=\"{embed}\"/>",
            "<a:stretch><a:fillRect/></a:stretch>",
            "</xdr:blipFill>",
            "<xdr:spPr><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></xdr:spPr>",
            "</xdr:pic><xdr:clientData/>",
            "</xdr:twoCellAnchor>"
        ),
        from_col = anchor.from_col,
        from_row = anchor.from_row,
        to_col = anchor.to_col,
        to_row = anchor.to_row,
        shape_id = shape_id,
        embed = escape_attr(embed_rid),
    )
}

fn drawing_root_open() -> &'static str {
    concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<xdr:wsDr",
        " xmlns:xdr=\"http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing\"",
        " xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\"",
        " xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">"
    )
}

/// 把锚点追加进 drawing 部件（没有则新建），返回更新后的 drawing XML。
fn attach_anchors(
    entries: &mut Vec<(String, Vec<u8>)>,
    drawing_path: &str,
    existing_drawing_xml: Option<&str>,
    anchors: &[Anchor],
) -> Result<String, String> {
    let drawing_dir = parent_dir(drawing_path).to_string();
    let drawing_file = file_name(drawing_path).to_string();
    let rels_path = format!("{drawing_dir}/_rels/{drawing_file}.rels");
    let existing_rels_xml = entry_text(entries, &rels_path).unwrap_or_default();
    let mut relationships = parse_relationships(&existing_rels_xml);
    let first_rid = next_relationship_number(&relationships);

    let first_shape_id = match existing_drawing_xml {
        Some(xml) => next_shape_id(xml),
        None => 2,
    };

    let mut new_rels = String::new();
    let mut new_anchors = String::new();
    for (offset, anchor) in anchors.iter().enumerate() {
        let offset = offset as u32;
        let extension = anchor
            .media_path
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_string())
            .unwrap_or_default();
        let content_type = image_content_type(&extension)
            .ok_or_else(|| format!("不支持的图片类型：{}（{}）", extension, anchor.media_path))?;
        ensure_content_type_default(entries, &extension, content_type)?;

        let embed_rid = format!("rId{}", first_rid + offset);
        let target = relative_target(&drawing_dir, &anchor.media_path);
        new_rels.push_str(&format!(
            "<Relationship Id=\"{}\" Type=\"{}\" Target=\"{}\"/>",
            escape_attr(&embed_rid),
            escape_attr(REL_IMAGE_TYPE),
            escape_attr(&target)
        ));
        relationships.push((embed_rid.clone(), REL_IMAGE_TYPE.to_string(), target));
        new_anchors.push_str(&drawing_anchor_xml(
            first_shape_id + offset,
            &embed_rid,
            anchor,
        ));
    }

    // 写回 drawing rels（保留原有条目，仅追加新关系）。
    if existing_rels_xml.trim().is_empty() {
        let rels_xml = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
             <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{new_rels}</Relationships>"
        );
        set_entry_text(entries, &rels_path, &rels_xml);
    } else {
        let updated = insert_before(&existing_rels_xml, "</Relationships>", &new_rels);
        set_entry_text(entries, &rels_path, &updated);
    }

    // 写回 drawing XML。
    let updated_drawing = match existing_drawing_xml {
        Some(xml) => insert_before(xml, "</xdr:wsDr>", &new_anchors),
        None => format!("{}{}{}", drawing_root_open(), new_anchors, "</xdr:wsDr>"),
    };
    Ok(updated_drawing)
}

/// 把 `<drawing r:id="..."/>` 插到 CT_Worksheet 允许的位置。
fn insert_drawing_element(sheet_xml: &str, rid: &str) -> String {
    let element = format!("<drawing r:id=\"{}\" />", escape_attr(rid));
    let markers = [
        "<legacyDrawing",
        "<legacyDrawingHF",
        "<picture",
        "<oleObjects",
        "<controls",
        "<webPublishItems",
        "<tableParts",
        "<extLst",
    ];
    let mut insert_at = sheet_xml.rfind("</worksheet>").unwrap_or(sheet_xml.len());
    for marker in markers {
        if let Some(position) = sheet_xml.find(marker) {
            if position < insert_at {
                insert_at = position;
            }
        }
    }
    format!(
        "{}{}{}",
        &sheet_xml[..insert_at],
        element,
        &sheet_xml[insert_at..]
    )
}

/// 为某张工作表注入图片锚点；返回更新后的工作表 XML。
fn inject_drawing_anchors(
    entries: &mut Vec<(String, Vec<u8>)>,
    sheet_path: &str,
    sheet_xml: &str,
    anchors: &[Anchor],
) -> Result<String, String> {
    let sheet_dir = parent_dir(sheet_path).to_string();
    let sheet_file = file_name(sheet_path).to_string();
    let sheet_rels_path = format!("{sheet_dir}/_rels/{sheet_file}.rels");
    let sheet_rels_xml = entry_text(entries, &sheet_rels_path).unwrap_or_default();
    let sheet_relationships = parse_relationships(&sheet_rels_xml);

    if let Some(drawing_rid) = find_child_attr(sheet_xml, "drawing", "r:id") {
        let target = sheet_relationships
            .iter()
            .find(|(id, _, _)| *id == drawing_rid)
            .map(|(_, _, target)| target.clone())
            .ok_or_else(|| format!("工作表缺少 drawing 关系：{drawing_rid}"))?;
        let drawing_path = resolve_part_path(&sheet_dir, &target);
        let drawing_xml = entry_text(entries, &drawing_path)
            .ok_or_else(|| format!("缺少 drawing 部件：{drawing_path}"))?;
        let updated = attach_anchors(entries, &drawing_path, Some(&drawing_xml), anchors)?;
        set_entry_text(entries, &drawing_path, &updated);
        ensure_content_type_override(entries, &format!("/{drawing_path}"), DRAWING_CONTENT_TYPE)?;
        return Ok(sheet_xml.to_string());
    }

    // 没有现成 drawing：新建 drawing 部件与工作表关系。
    let drawing_index = next_drawing_index(entries);
    let drawing_path = format!("xl/drawings/drawing{drawing_index}.xml");
    let updated_drawing = attach_anchors(entries, &drawing_path, None, anchors)?;
    set_entry_text(entries, &drawing_path, &updated_drawing);
    ensure_content_type_override(entries, &format!("/{drawing_path}"), DRAWING_CONTENT_TYPE)?;

    let new_rid = format!("rId{}", next_relationship_number(&sheet_relationships));
    let drawing_target = relative_target(&sheet_dir, &drawing_path);
    let relationship = format!(
        "<Relationship Id=\"{}\" Type=\"{}\" Target=\"{}\"/>",
        escape_attr(&new_rid),
        escape_attr(REL_DRAWING_TYPE),
        escape_attr(&drawing_target)
    );
    let updated_sheet_rels = if sheet_rels_xml.trim().is_empty() {
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
             <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{relationship}</Relationships>"
        )
    } else {
        insert_before(&sheet_rels_xml, "</Relationships>", &relationship)
    };
    set_entry_text(entries, &sheet_rels_path, &updated_sheet_rels);

    Ok(insert_drawing_element(sheet_xml, &new_rid))
}

// ---------------------------------------------------------------------------
// calcChain 清理
// ---------------------------------------------------------------------------

fn remove_calc_chain(entries: &mut Vec<(String, Vec<u8>)>) {
    entries.retain(|(name, _)| name != CALC_CHAIN_PATH);

    if let Some(rels_xml) = entry_text(entries, "xl/_rels/workbook.xml.rels") {
        let relationships = parse_relationships(&rels_xml);
        let kept: Vec<(String, String, String)> = relationships
            .into_iter()
            .filter(|(_, _, target)| !target.ends_with("calcChain.xml"))
            .collect();
        let mut rebuilt = String::from(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
             <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        );
        for (id, kind, target) in kept {
            rebuilt.push_str(&format!(
                "<Relationship Id=\"{}\" Type=\"{}\" Target=\"{}\"/>",
                escape_attr(&id),
                escape_attr(&kind),
                escape_attr(&target)
            ));
        }
        rebuilt.push_str("</Relationships>");
        set_entry_text(entries, "xl/_rels/workbook.xml.rels", &rebuilt);
    }

    if let Some(content_types) = entry_text(entries, CONTENT_TYPES_PATH) {
        let mut updated = String::new();
        let mut cursor = 0usize;
        let mut removed_any = false;
        while let Some(relative) = content_types[cursor..].find("<Override") {
            let start = cursor + relative;
            let Some(tag_end) = find_tag_end(&content_types, start) else {
                break;
            };
            let attrs = parse_attrs(&content_types[start..tag_end]);
            let is_calc_chain = attr(&attrs, "PartName")
                .map(|value| value.eq_ignore_ascii_case("/xl/calcChain.xml"))
                .unwrap_or(false);
            updated.push_str(&content_types[cursor..start]);
            if !is_calc_chain {
                updated.push_str(&content_types[start..tag_end]);
            } else {
                removed_any = true;
            }
            cursor = tag_end;
        }
        if cursor <= content_types.len() {
            updated.push_str(&content_types[cursor..]);
        }
        if removed_any {
            set_entry_text(entries, CONTENT_TYPES_PATH, &updated);
        }
    }
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

fn normalize_wps_cellimages(entries: &mut Vec<(String, Vec<u8>)>) -> Result<usize, String> {
    let cellimages_xml =
        entry_text(entries, CELLIMAGES_PATH).ok_or_else(|| "缺少 xl/cellimages.xml".to_string())?;
    let rels_xml = entry_text(entries, "xl/_rels/cellimages.xml.rels").unwrap_or_default();

    let mut rid_targets: HashMap<String, String> = HashMap::new();
    for (id, _, target) in parse_relationships(&rels_xml) {
        rid_targets.insert(id, resolve_part_path("xl", &target));
    }

    let mut id_map: HashMap<String, String> = HashMap::new();
    for (name, embed) in parse_cellimages(&cellimages_xml) {
        if let Some(target) = rid_targets.get(&embed) {
            if entry_index(entries, target).is_some() {
                id_map.insert(name, target.clone());
            }
        }
    }
    if id_map.is_empty() {
        return Ok(0);
    }

    let sheet_paths = collect_sheet_paths(entries);
    let mut converted = 0usize;
    let mut pending: Vec<(String, String, Vec<Anchor>)> = Vec::new();
    for sheet_path in sheet_paths {
        let Some(xml) = entry_text(entries, &sheet_path) else {
            continue;
        };
        let (rewritten, anchors) = rewrite_sheet_dispimg(&xml, &id_map)?;
        if anchors.is_empty() {
            continue;
        }
        converted += anchors.len();
        pending.push((sheet_path, rewritten, anchors));
    }
    if converted == 0 {
        return Ok(0);
    }

    for (sheet_path, rewritten, anchors) in pending {
        let updated = inject_drawing_anchors(entries, &sheet_path, &rewritten, &anchors)?;
        set_entry_text(entries, &sheet_path, &updated);
    }
    remove_calc_chain(entries);
    Ok(converted)
}

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn text_entry(entries: &[(String, Vec<u8>)], name: &str) -> String {
        entry_text(entries, name).unwrap_or_default()
    }

    fn sample_entries(with_existing_drawing: bool) -> Vec<(String, Vec<u8>)> {
        let mut sheet_xml = String::from(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
             <worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" \
             xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">\
             <sheetData>\
             <row r=\"1\"><c r=\"A1\" t=\"s\"><v>0</v></c></row>\
             <row r=\"2\" ht=\"68.55\"><c r=\"A2\" s=\"3\" t=\"str\"><f>_xlfn.DISPIMG(\"ID_ONE\",1)</f><v>=DISPIMG(\"ID_ONE\",1)</v></c>\
             <c r=\"B2\"></c></row>\
             <row r=\"3\"><c r=\"A3\" s=\"5\" t=\"str\"><f>_xlfn.DISPIMG(\"ID_TWO\",1)</f><v>=DISPIMG(\"ID_TWO\",1)</v></c></row>\
             </sheetData>\
             <mergeCells count=\"1\"><mergeCell ref=\"A3:C4\"/></mergeCells>\
             <pageMargins left=\"0.7\" right=\"0.7\" top=\"0.75\" bottom=\"0.75\" header=\"0.3\" footer=\"0.3\"/>\
             </worksheet>",
        );
        if with_existing_drawing {
            sheet_xml = sheet_xml.replace("</worksheet>", "<drawing r:id=\"rId1\"/></worksheet>");
        }

        let mut entries: Vec<(String, Vec<u8>)> = vec![
            (
                "[Content_Types].xml".to_string(),
                br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/>
</Types>"#
                    .to_vec(),
            ),
            (
                "xl/workbook.xml".to_string(),
                br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#
                    .to_vec(),
            ),
            (
                "xl/_rels/workbook.xml.rels".to_string(),
                br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/>
<Relationship Id="rId3" Type="http://www.wps.cn/officeDocument/2020/cellImage" Target="cellimages.xml"/>
</Relationships>"#
                    .to_vec(),
            ),
            ("xl/worksheets/sheet1.xml".to_string(), sheet_xml.into_bytes()),
            (
                "xl/cellimages.xml".to_string(),
                br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<etc:cellImages xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:etc="http://www.wps.cn/officeDocument/2017/etCustomData">
<etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="ID_ONE"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic></etc:cellImage>
<etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="3" name="ID_TWO"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId2"/></xdr:blipFill></xdr:pic></etc:cellImage>
</etc:cellImages>"#
                    .to_vec(),
            ),
            (
                "xl/_rels/cellimages.xml.rels".to_string(),
                br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.png"/>
</Relationships>"#
                    .to_vec(),
            ),
            ("xl/media/image1.png".to_string(), vec![0x89, b'P', b'N', b'G']),
            ("xl/media/image2.png".to_string(), vec![0x89, b'P', b'N', b'G']),
            ("xl/calcChain.xml".to_string(), b"<calcChain/>".to_vec()),
        ];

        if with_existing_drawing {
            entries.push((
                "xl/worksheets/_rels/sheet1.xml.rels".to_string(),
                br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>"#
                    .to_vec(),
            ));
            entries.push((
                "xl/drawings/drawing1.xml".to_string(),
                br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="1" cy="1"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="7" name="Existing"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId1"/></xdr:blipFill><xdr:spPr/></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>"#
                    .to_vec(),
            ));
            entries.push((
                "xl/drawings/_rels/drawing1.xml.rels".to_string(),
                br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
</Relationships>"#
                    .to_vec(),
            ));
        }

        entries
    }

    #[test]
    fn parses_cell_refs_and_dispimg_ids() {
        assert_eq!(parse_cell_ref("A2"), Some((1, 0)));
        assert_eq!(parse_cell_ref("AB12"), Some((11, 27)));
        assert_eq!(parse_cell_ref("bad"), None);
        assert_eq!(
            extract_dispimg_id("=_xlfn.DISPIMG(\"ID_ABC\",1)").as_deref(),
            Some("ID_ABC")
        );
        assert_eq!(extract_dispimg_id("plain text"), None);
        assert_eq!(
            dispimg_id_from_cell_inner(
                "<f xml:space=\"preserve\">_xlfn.DISPIMG(&quot;ID_REAL&quot;,1)</f>\
                 <v>=DISPIMG(&quot;ID_REAL&quot;,1)</v>"
            )
            .as_deref(),
            Some("ID_REAL")
        );
    }

    #[test]
    fn zip_reader_roundtrips_written_entries() {
        let entries = vec![
            ("a/b.txt".to_string(), b"hello".to_vec()),
            ("c.bin".to_string(), vec![0u8, 1, 2, 255]),
        ];
        let packed = build_zip(&entries).expect("pack");
        let read = read_zip_entries(&packed).expect("read");
        assert_eq!(read, entries);
    }

    #[test]
    fn normalizes_dispimg_cells_into_floating_anchors() {
        let mut entries = sample_entries(false);
        let converted = normalize_wps_cellimages(&mut entries).expect("normalize");
        assert_eq!(converted, 2);

        let sheet = text_entry(&entries, "xl/worksheets/sheet1.xml");
        assert!(!sheet.contains("DISPIMG"));
        assert!(sheet.contains("<c r=\"A2\" s=\"3\" />"));
        assert!(sheet.contains("<c r=\"A3\" s=\"5\" />"));
        assert!(sheet.contains("<drawing r:id=\"rId1\" />"));
        // WPS 行高缺少 customHeight 时 Excel 会忽略 ht，需给图片行补上标记。
        assert!(sheet.contains("<row customHeight=\"1\" r=\"2\" ht=\"68.55\">"));
        let row3_start = sheet.find("<row r=\"3\"").expect("row 3");
        let row3 = &sheet[row3_start..row3_start + 60];
        assert!(!row3.contains("customHeight"));

        let drawing = text_entry(&entries, "xl/drawings/drawing1.xml");
        assert_eq!(drawing.matches("<xdr:twoCellAnchor").count(), 2);
        assert!(drawing.contains("<xdr:col>0</xdr:col>"));
        assert!(drawing.contains("<xdr:row>1</xdr:row>"));
        // A2 单格：from (col 0,row 1) → to (col 1,row 2)
        assert!(drawing.contains(
            "<xdr:to><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row>"
        ));
        // A3:C4 合并区：from (col 0,row 2) → to (col 3,row 4)
        assert!(drawing.contains(
            "<xdr:to><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>4</xdr:row>"
        ));

        let drawing_rels = text_entry(&entries, "xl/drawings/_rels/drawing1.xml.rels");
        assert!(drawing_rels.contains("Target=\"../media/image1.png\""));
        assert!(drawing_rels.contains("Target=\"../media/image2.png\""));

        let sheet_rels = text_entry(&entries, "xl/worksheets/_rels/sheet1.xml.rels");
        assert!(sheet_rels.contains("Target=\"../drawings/drawing1.xml\""));

        let content_types = text_entry(&entries, "[Content_Types].xml");
        assert!(content_types.contains("/xl/drawings/drawing1.xml"));
        assert!(content_types.contains("drawing+xml"));

        // calcChain 必须移除，否则 Excel 打开会提示修复。
        assert!(entry_index(&entries, "xl/calcChain.xml").is_none());
        assert!(!content_types.contains("calcChain"));
        let workbook_rels = text_entry(&entries, "xl/_rels/workbook.xml.rels");
        assert!(!workbook_rels.contains("calcChain"));
    }

    #[test]
    fn appends_anchors_to_existing_drawing() {
        let mut entries = sample_entries(true);
        let converted = normalize_wps_cellimages(&mut entries).expect("normalize");
        assert_eq!(converted, 2);

        let sheet = text_entry(&entries, "xl/worksheets/sheet1.xml");
        // 原有 drawing 引用保持不变。
        assert_eq!(sheet.matches("<drawing").count(), 1);
        assert!(sheet.contains("<drawing r:id=\"rId1\"/>"));

        let drawing = text_entry(&entries, "xl/drawings/drawing1.xml");
        assert_eq!(drawing.matches("<xdr:twoCellAnchor").count(), 2);
        assert_eq!(drawing.matches("<xdr:oneCellAnchor").count(), 1);
        // 新形状编号从已有最大 cNvPr id（7）之后开始。
        assert!(drawing.contains("id=\"8\""));
        assert!(drawing.contains("id=\"9\""));

        let drawing_rels = text_entry(&entries, "xl/drawings/_rels/drawing1.xml.rels");
        assert!(drawing_rels.contains("Id=\"rId2\""));
        assert!(drawing_rels.contains("Id=\"rId3\""));
    }

    #[test]
    fn leaves_sheets_without_dispimg_untouched() {
        let mut entries = sample_entries(false);
        // 去掉单元格公式，只留 cellimages.xml：应判定为无需改写。
        let sheet = text_entry(&entries, "xl/worksheets/sheet1.xml")
            .replace(
                "<f>_xlfn.DISPIMG(\"ID_ONE\",1)</f><v>=DISPIMG(\"ID_ONE\",1)</v>",
                "<v>1</v>",
            )
            .replace(
                "<f>_xlfn.DISPIMG(\"ID_TWO\",1)</f><v>=DISPIMG(\"ID_TWO\",1)</v>",
                "<v>2</v>",
            );
        set_entry_text(&mut entries, "xl/worksheets/sheet1.xml", &sheet);
        assert_eq!(
            normalize_wps_cellimages(&mut entries).expect("normalize"),
            0
        );
        assert!(entry_index(&entries, "xl/drawings/drawing1.xml").is_none());
    }

    #[test]
    fn prepare_keeps_plain_xlsx_and_renames_et_copy() {
        let dir = std::env::temp_dir();
        let unique = format!(
            "printassist-wps-test-{}-{}",
            std::process::id(),
            TEMP_WORKBOOK_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        );

        // 普通 xlsx（无 cellimages.xml）直接使用原文件。
        let plain_entries = vec![("xl/workbook.xml".to_string(), b"<workbook/>".to_vec())];
        let plain_path = dir.join(format!("{unique}.xlsx"));
        std::fs::write(&plain_path, build_zip(&plain_entries).expect("pack")).expect("write");
        let prepared = prepare_excel_input(&plain_path).expect("prepare plain");
        assert_eq!(prepared.open_path(), plain_path.as_path());
        assert!(prepared.open_path().exists());
        prepared.cleanup();
        assert!(plain_path.exists());
        let _ = std::fs::remove_file(&plain_path);

        // .et 复制成 .xlsx 临时副本供 Excel COM 打开。
        let et_path = dir.join(format!("{unique}.et"));
        std::fs::write(&et_path, build_zip(&plain_entries).expect("pack")).expect("write et");
        let prepared = prepare_excel_input(&et_path).expect("prepare et");
        assert_ne!(prepared.open_path(), et_path.as_path());
        assert_eq!(
            prepared
                .open_path()
                .extension()
                .and_then(|value| value.to_str()),
            Some("xlsx")
        );
        assert!(prepared.open_path().exists());
        let temp_path = prepared.open_path().to_path_buf();
        prepared.cleanup();
        assert!(!temp_path.exists());
        assert!(et_path.exists());
        let _ = std::fs::remove_file(&et_path);
    }
}
