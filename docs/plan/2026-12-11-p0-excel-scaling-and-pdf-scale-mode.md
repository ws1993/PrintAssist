# P0 实施规划：Excel 页面缩放与 PDF 页面缩放模式

日期：2026-12-11　基线：`6e12d30`（v1.0.13）　关联需求：Issue #2（第 2 项）、Issue #3（第 2、3 项）

---

## 1. 目标与用户可见验收

本阶段（P0）聚焦解决两个最高频、最影响实际出纸效果的痛点，并保证**预览所见即打印所得**：

| 编号 | 对应 Issue | 功能模块 | 用户可见验收标准 |
| :--- | :--- | :--- | :--- |
| **P0-1** | Issue #2-2、#3-2 | **Excel 页面缩放与方向** | Excel 单文件抽屉及批量设置支持选择：`保持原样` / `整表一页` / `所有列为一页` / `所有行为一页`，并可选方向：`保持原样` / `横向` / `纵向`。切换后预览自动重新转换并刷新真实总页数与缩略图，打印结果与预览完全一致，**绝不修改原始 `.xls/.xlsx` 文件**。 |
| **P0-2** | Issue #3-3 | **页面缩放模式（实际大小 / 适合页面 / 仅缩小过大页）** | 公共设置、单文件抽屉及批量设置支持选择页面缩放：`适合页面`（默认，保持现状）/ `实际大小 (100%)` / `仅缩小过大页`。标准 A4 PDF 选择「实际大小」打印到 A4 纸或 `Microsoft Print to PDF` 时按 1:1 物理尺寸输出，不再出现因可打印区二次缩放导致的额外白边与比例缩水。 |

### 非目标（2026-12-14 处置结论，详见 `docs/plan/2026-12-14-issue3-remaining-triage.md`）

- **P1 · 已收窄**：PPT 两页打一页改走 PowerPoint 原生 handout（`PrintOptions.OutputType = ppPrintOutputTwoSlideHandouts`），不再以通用 N-Up 引擎为前提；通用 N-Up（2/4/6/9 页合一）待真实需求出现再评估。
- **P2 · 已否决（仓库所有者决策）**：队列合并导出为单个 PDF 不做。打印阶段不承担文档合并职责，该需求交由成熟 PDF 工具处理。
- **P3 · 待澄清**：Word `PageSetup` 成员表无「缩到一页」属性，`Document.FitToPages()` 并不存在；能落地的只有 `TwoPagesOnOne` 与行级 `AllowBreakAcrossPages`，与 issue 字面诉求不等价。先向报告者收集真实文档再定。

> 架构上会把 GDI 渲染参数与契约结构设计成可扩展形态；若将来真要上通用 N-Up，也不必推翻现有契约。

---

## 2. 现状基线（Owner 表）

| 关注点 | 当前所有者 | 关键位置 | 现状说明 |
| :--- | :--- | :--- | :--- |
| 打印契约（Rust） | `ResolvedPrintSettingsPayload` | `src-tauri/src/contracts.rs:64` | 含 `printer_name` / `color_mode` / `sides_mode` / `flip_mode` / `copies` / `page_range_*` / `paper_source`，暂无缩放字段 |
| 打印设置与持久化（TS） | `PrintSettings` / `FileSettingsOverride` | `src/domain/printSettings.ts:10` | `parseStoredGlobalSettings` 做逐字段容错回退；`mergePrintSettings` 做单文件覆盖合并 |
| Office COM 基础封装 | `DispatchObject` | `src-tauri/src/documents/office_com.rs:51` | 已有 `put_bool/i32/string`、`get_property`、`call`，缺少 `get_i32_property` 与索引属性读取（用于遍历 `Worksheets.Item(i)`） |
| Excel 转 PDF | `convert_excel_to_pdf` | `src-tauri/src/documents/office.rs:102` | 以只读打开工作簿后直接 `ExportAsFixedFormat`，未触碰 `PageSetup` |
| Excel 直接打印 | `print_excel` | `src-tauri/src/documents/office_print.rs:124` | 以只读打开工作簿后直接 `PrintOut`，未触碰 `PageSetup` |
| 预览缓存与准备 | `prepare_document_preview` / `SourceFingerprint` | `src-tauri/src/documents/preview.rs:34` | 缓存键仅包含 `(path, size, modified)`，未包含转换选项 |
| PDF 渲染 | `render_single_page` / `NativePdfRasterContext` | `src-tauri/src/documents/pdf_print.rs:109`、`pdf_raster_d2d.rs:188` | 已有 `PdfPage.Size`（96 DIP/inch），但未把物理尺寸传给 `DecodedImage` |
| GDI 页面绘制 | `draw_image_on_page` / `compute_destination_rect` | `src-tauri/src/documents/image_print.rs:617` | 固定取 `HORZRES × VERTRES`（可打印区）做最大化等比缩放，导致标准 A4 PDF 被二次缩小至 ~95% |
| 任务路由 | `print_item_windows` | `src-tauri/src/printing/job_runner.rs:95` | 已有「需干预 DEVMODE/页码时 Office 自动走 PDF 路径」的成熟模式 |
| 预览与抽屉 UI | `usePreparedPreview` / `FileSettingsDrawer` / `QuickPreviewModal` | `src/features/settings/` | 抽屉与快捷预览共用 `usePreparedPreview`，目前仅以 `(enabled, item.id, attempt)` 触发准备 |

---

## 3. 设计原则与兼容边界

1. **默认行为零回归**：
   - `pageScaleMode` 默认为 `'fit'`（适合页面），`excelScaleMode` 默认为 `'original'`，`excelOrientation` 默认为 `'original'`。
   - 用户不改动新选项时，所有既有格式（PDF / Office / 图片 / 文本）的执行路径与像素坐标与 v1.0.13 完全一致。
2. **预览与打印单一事实源**：
   - Excel 的 `PageSetup` 修改逻辑收口到同一函数 `apply_excel_page_options`，`convert_excel_to_pdf`（预览与 PDF 打印共用）和 `print_excel`（直打）调用完全同一套实现。
   - 修改 Excel 缩放后，预览缓存键变化、自动重新转换、缩略图与总页数实时刷新。
3. **只读安全，绝不修改源文件**：
   - Excel COM 打开一律 `ReadOnly = true`，关闭一律 `Close(SaveChanges = false)`，仅在内存工作簿中调整打印设置。
4. **不静默降级、明确能力边界**：
   - **页面缩放模式（`actual` / `shrink`）**：对 **PDF** 与走 PDF 路径的 **Office 文档** 精确生效；对 **图片（Image）** 与 **文本（Text）** 明确标注不支持「实际大小 / 仅缩小」（图片缺乏可靠的物理打印 DPI，强行 1:1 极易打出邮票或严重裁切；文本走系统关联程序 `printto`），沿用既有可用性模式（参考 `resolvePaperSourceAvailability`）在界面禁用/提示，下发时自动归一为 `'fit'`。
   - **Excel 页面缩放 / 方向**：仅对 `kind === 'excel'` 生效，其它文件类型不展示、不透传。
5. **契约向后兼容**：
   - Rust 侧新增字段均带 `#[serde(default)]`，反序列化旧 JSON 不报错。
   - 前端 `parseStoredGlobalSettings` 对 `localStorage` 中无新字段的旧配置自动回退到默认值。

---

## 4. 核心数据契约设计

### 4.1 TypeScript 领域类型（`src/domain/printSettings.ts`）

```ts
/** 纸张缩放模式：适用于 PDF 及走 PDF 渲染链路的 Office 文档 */
export type PageScaleMode = 'fit' | 'actual' | 'shrink';

/** Excel 源文档级页面缩放模式 */
export type ExcelScaleMode =
  | 'original'       // 保持文档原设置（默认）
  | 'fitSheet'       // 将工作表调整为一页（1×1）
  | 'fitAllColumns'  // 将所有列调整为一页（宽 1 × 高自动）
  | 'fitAllRows';    // 将所有行调整为一页（宽自动 × 高 1）

/** Excel 源文档级页面方向 */
export type ExcelOrientation =
  | 'original'   // 保持文档原方向（默认）
  | 'landscape'  // 横向
  | 'portrait';  // 纵向
```

字段归属拆分：

| 字段 | `PrintSettings`（公共默认） | `FileSettingsOverride`（单文件覆盖） | 说明 |
| :--- | :---: | :---: | :--- |
| `pageScaleMode` | 必填（默认 `'fit'`） | 可选 | 通用纸张映射；支持公共设置、单文件覆盖、批量设置 |
| `excelScaleMode` | 无（不污染通用公共栏） | 可选（仅 `excel` 有效，默认 `'original'`） | 源文档级重排；在单文件抽屉及批量设置（所选含 Excel 时）配置 |
| `excelOrientation` | 无 | 可选（仅 `excel` 有效，默认 `'original'`） | 与 Excel 宽表“所有列为一页”强绑定，单文件与批量均可配置 |

> **为什么 `excelScaleMode` 不放进左侧公共默认栏？**
> 左侧「03 / 公共设置」面向所有文件类型，保持精简；若用户在队列中同时放 PDF、Word 和 Excel，Excel 专属参数放在单文件抽屉 + 批量设置弹窗（当选中项包含 Excel 时显示）更符合“按需显现、不增加无关噪音”的工作台原则。如果后续用户反馈强烈需要“全局默认所有 Excel 按列缩为一页”，可无缝在 `PrintSettings` 中追加，契约完全向前兼容。

### 4.2 前后端传输契约

**TypeScript（`src/shared/contracts/printJob.ts`）**：

```ts
export interface ResolvedPrintSettingsPayload {
  printerName: string;
  colorMode: ColorMode;
  sidesMode: SidesMode;
  flipMode: FlipMode;
  copies: number;
  pageRangeMode: 'all' | 'custom';
  pageRangeExpression: string;
  paperSource: number | null;
  /** P0 新增 */
  pageScaleMode: PageScaleMode;
  excelScaleMode: ExcelScaleMode;
  excelOrientation: ExcelOrientation;
}
```

**Rust（`src-tauri/src/contracts.rs`）**：

```rust
fn default_page_scale_mode() -> String {
    "fit".to_string()
}

fn default_excel_option() -> String {
    "original".to_string()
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
    pub paper_source: Option<u16>,
    #[serde(default = "default_page_scale_mode")]
    pub page_scale_mode: String,
    #[serde(default = "default_excel_option")]
    pub excel_scale_mode: String,
    #[serde(default = "default_excel_option")]
    pub excel_orientation: String,
}
```

同时在 `src-tauri/src/documents/mod.rs` 定义强类型枚举（拒绝在核心渲染/COM 模块中到处传裸字符串）：

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum PageScaleMode {
    #[default]
    Fit,
    Actual,
    Shrink,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExcelScaleMode {
    #[default]
    Original,
    FitSheet,
    FitAllColumns,
    FitAllRows,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExcelOrientation {
    #[default]
    Original,
    Landscape,
    Portrait,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExcelPageOptions {
    #[serde(default)]
    pub scale_mode: ExcelScaleMode,
    #[serde(default)]
    pub orientation: ExcelOrientation,
}

impl ExcelPageOptions {
    pub fn is_original(&self) -> bool {
        self.scale_mode == ExcelScaleMode::Original
            && self.orientation == ExcelOrientation::Original
    }
}
```

---

## 5. 模块一详细设计：Excel 页面缩放与预览联动

### 5.1 `office_com.rs` 扩展

现有 `DispatchObject` 缺少读取整数属性与按 1-based 下标访问集合成员的能力。补充以下通用方法：

```rust
impl DispatchObject {
    /// 读取整数属性（兼容 VT_I4 / VT_I2 / VT_UI4 等常见 COM 整数返回）。
    pub fn get_i32_property(&self, name: &str) -> Result<i32, String>;

    /// 读取带单个整型参数的索引属性（如 `Worksheets.Item(1)`）。
    /// 使用 `DISPATCH_PROPERTYGET | DISPATCH_METHOD` 兼容不同版本 Office。
    pub fn get_indexed_object_property(&self, name: &str, index: i32) -> Result<Self, String>;
}
```

> **实现要点**：`VARIANT` 提取整数时，读取 `raw.Anonymous.Anonymous.vt` 并处理 `VT_I4 (3)`、`VT_I2 (2)`、`VT_UI4 (19)`、`VT_INT (22)`，避免不同 Office 版本返回类型细微差异造成失败。

### 5.2 Excel `PageSetup` 统一应用逻辑（`documents/office.rs`）

新增 `pub(crate) fn apply_excel_page_options(application: &DispatchObject, workbook: &DispatchObject, options: ExcelPageOptions) -> Result<(), String>`，由 `convert_excel_to_pdf` 与 `office_print::print_excel` 共同调用：

1. **短路检查**：若 `options.is_original()`，直接 `Ok(())`，零开销、不触碰原文档任何属性。
2. **通信优化**：尝试 `let _ = application.put_bool_property("PrintCommunication", false);`（若旧版 Office 不支持则忽略）。完成后在任何退出路径（包括错误）前恢复 `let _ = application.put_bool_property("PrintCommunication", true);`，避免遍历多工作表时逐属性触发打印驱动 RPC 导致慢卡。
3. **只遍历工作表（`Worksheets`）**：
   - 使用 `workbook.get_object_property("Worksheets")`，**禁止使用 `Sheets`**（`Sheets` 包含 `Chart` 图表页，访问部分 `PageSetup` 属性会触发 COM 异常）。
   - 读取 `count = worksheets.get_i32_property("Count")?`。
   - 对 `index in 1..=count`：
     - 取 `sheet = worksheets.get_indexed_object_property("Item", index)?`。
     - 检查可见性：`visible = sheet.get_i32_property("Visible").unwrap_or(-1)`。仅处理 `visible == -1`（`xlSheetVisible`），跳过隐藏表（`0`）和深度隐藏表（`2`）。
     - 取 `page_setup = sheet.get_object_property("PageSetup")?`。
     - **应用方向**（若非 `Original`）：
       - `Landscape` → `put_i32_property("Orientation", 2)`（`xlLandscape`）
       - `Portrait` → `put_i32_property("Orientation", 1)`（`xlPortrait`）
     - **应用缩放**（若非 `Original`）：
       - **必须先置 `Zoom = false`**（`put_bool_property("Zoom", false)`），否则 Excel 会静默忽略后续 `FitToPages*` 属性。
       - `FitSheet` → `FitToPagesWide = 1_i32`、`FitToPagesTall = 1_i32`
       - `FitAllColumns` → `FitToPagesWide = 1_i32`、`FitToPagesTall = false`
       - `FitAllRows` → `FitToPagesWide = false`、`FitToPagesTall = 1_i32`
       - **关键约束**：“自动/不限页数”必须传布尔 `VARIANT::from(false)`，不能传 `0_i32`（传 `0` 在多个 Office 版本中会抛 `DISP_E_EXCEPTION` 或退化为 1 页）。
4. **错误处理**：
   - 若某张可见工作表处于受保护状态导致 `PageSetup` 写入报错，明确返回可读错误（如 `"设置工作表第 N 页缩放失败：工作表可能受保护（...）"`），不静默吞错。

### 5.3 预览缓存与实时联动（`documents/preview.rs` + `usePreparedPreview.ts`）

#### 后端改造（`src-tauri/src/documents/preview.rs`）

1. 命令签名扩展（保持可选，向后兼容）：
   ```rust
   #[tauri::command]
   pub async fn prepare_document_preview(
       path: String,
       excel_options: Option<ExcelPageOptions>,
   ) -> Result<PreparedDocumentPreview, String>
   ```
2. **缓存键升级**：
   - `SourceFingerprint` 增加 `excel_options: ExcelPageOptions` 字段（仅 `DocumentKind::Excel` 时填入请求值，其他类型固定 `ExcelPageOptions::default()`）。
   - `OFFICE_PREVIEW_CACHE` 的键由 `PathBuf` 升级为 `(PathBuf, ExcelPageOptions)`，避免用户在「原样」和「所有列为一页」之间切换时反复覆盖同一个缓存条目、反复触发 COM 转换！
   - `preview_cache_path(&fingerprint)` 自动把 `excel_options` 纳入哈希，生成独立缓存 PDF 文件。
3. **文件转换调用**：
   - `convert_office_to_pdf_with_options(path, kind, excel_options)`（原 `convert_office_to_pdf` 作为默认参数薄包装保留，避免影响既有测试）。

#### 前端联动（`src/api/nativeBridge.ts` + `usePreparedPreview.ts` + `FileSettingsDrawer.tsx` + `QuickPreviewModal.tsx`）

1. `prepareDocumentPreview(path, excelOptions?)`：仅当 `excelOptions` 存在且非默认时传入 `excelOptions`（或始终显式传入 `{ scaleMode, orientation }`）。
2. `usePreparedPreview` 新增参数：
   ```ts
   export function usePreparedPreview(options: {
     enabled: boolean;
     item: QueueItem | null;
     excelScaleMode?: ExcelScaleMode;
     excelOrientation?: ExcelOrientation;
   }): PreparedPreviewSession
   ```
   - `useEffect` 依赖中加入 `excelScaleMode` 和 `excelOrientation`（仅 `item.kind === 'excel'` 时生效，非 Excel 归一为 `'original'`，避免无关文件重复请求）。
   - `prepared` 返回值校验除了 `state.itemId === item?.id`，还需匹配当前请求的选项键，防止旧选项的预览结果闪现。
3. **抽屉内实时预览与页数同步**：
   - `FileSettingsDrawer` 内编辑 `excelScaleMode` / `excelOrientation` 时，把当前表单草稿态传给 `usePreparedPreview`。用户点选「所有列为一页」后，右侧缩略图立即进入转换加载态，几秒后呈现新的 2 页缩略图（而非原来的 8 页），顶部 `共 N 页` 徽章同步更新。
   - **自定义页码联动**：若用户此前填了 `1-6`，缩放后总页数变成 `2`，既有 `selectionState` 会自动标红提示页码越界；若当前是「全部页」，表达式自动从 `1-8` 同步为 `1-2`。
   - **队列总页数同步**：在 `FileSettingsDrawer` 点击「保存设置」或预览就绪且配置已保存时，若 Excel 缩放/方向发生变化，调用 `set_item_page_count` 更新队列中该文件的 `pageCount`（若预览已就绪直接写入新的 `preparedPreview.pageCount`；若未就绪则置 `null` 避免展示过期的旧页数，保证底栏统计真实准确）。
4. **快捷预览（`QuickPreviewModal.tsx`）**：
   - 读取 `item.override.excelScaleMode` / `item.override.excelOrientation` 传给 `usePreparedPreview`，确保列表页点 `👁` 预览与最终打印结果一致。

---

## 6. 模块二详细设计：PDF 页面缩放模式（实际大小 / 适合页面 / 仅缩小过大页）

### 6.1 根因回顾

当前 `src-tauri/src/documents/image_print.rs` 的绘制逻辑：
- `draw_image_on_page` 读取 `GetDeviceCaps(hdc, HORZRES)` 与 `VERTRES`（已扣除打印机约 4–6mm 物理边距的**可打印区域**）。
- `compute_destination_rect` 把整张 PDF 渲染位图塞进这个小一圈的矩形，导致本身已是 A4 尺寸且自带页边距的 PDF 被**二次等比缩小到约 95%**，出现明显多余边距与比例误差。

### 6.2 物理尺寸透传（`pdf_print.rs` + `pdf_raster_d2d.rs` + `image_print.rs`）

1. 扩展 `DecodedImage`：
   ```rust
   #[derive(Clone)]
   pub struct DecodedImage {
       pub width: u32,
       pub height: u32,
       /// BGRA8 pixels, row-major, top-down.
       pub pixels: Vec<u8>,
       /// 页面真实物理尺寸（英寸）：Some((width_in, height_in))。
       /// PDF 由 `PdfPage.Size` (96 DIP/inch) 精确换算，不受 MAX_RENDER_EDGE_PX 钳制影响；
       /// 普通图片保持 None（避免缺乏可靠 DPI 时按错误比例输出）。
       pub physical_size_inches: Option<(f64, f64)>,
   }
   ```
2. 在 `pdf_print.rs::render_single_page` 中：
   - 已有 `size: Size = page.Size()?`（单位 DIP，96 DIP = 1 inch）。
   - 计算 `physical_size_inches = Some((f64::from(size.Width) / PDF_DIP_DPI, f64::from(size.Height) / PDF_DIP_DPI))`。
   - 无论走 D2D 快速路径（`NativePdfRasterContext::render_page`）还是 WinRT Stream 回退路径，都写入这份精确的 `physical_size_inches`。

### 6.3 GDI 物理纸张坐标系与纯函数算法（`image_print.rs`）

定义独立、无副作用的几何参数结构，便于全量单元测试：

```rust
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PrinterPageMetrics {
    /// 可打印区域像素（HORZRES / VERTRES）
    pub printable_width: u32,
    pub printable_height: u32,
    /// 物理纸张总像素（PHYSICALWIDTH / PHYSICALHEIGHT）；驱动未上报时回落为 printable_*
    pub physical_width: u32,
    pub physical_height: u32,
    /// 可打印区域左上角相对物理纸张左上角的偏移（PHYSICALOFFSETX / PHYSICALOFFSETY）
    pub offset_x: i32,
    pub offset_y: i32,
    /// 打印机设备分辨率（LOGPIXELSX / LOGPIXELSY）
    pub dpi_x: u32,
    pub dpi_y: u32,
}
```

读取 `PrinterPageMetrics` 的安全回落规则：
- `printable_w = GetDeviceCaps(hdc, HORZRES)`、`printable_h = GetDeviceCaps(hdc, VERTRES)`（≤ 0 直接报错）。
- `phys_w = GetDeviceCaps(hdc, PHYSICALWIDTH)`、`phys_h = GetDeviceCaps(hdc, PHYSICALHEIGHT)`。
- `offset_x = GetDeviceCaps(hdc, PHYSICALOFFSETX)`、`offset_y = GetDeviceCaps(hdc, PHYSICALOFFSETY)`。
- 若 `phys_w < printable_w` 或 `phys_h < printable_h`（极少数老旧/异常驱动返回 0），回落 `phys_w = printable_w`、`phys_h = printable_h`、`offset_x = 0`、`offset_y = 0`。
- `dpi_x = GetDeviceCaps(hdc, LOGPIXELSX)`、`dpi_y = GetDeviceCaps(hdc, LOGPIXELSY)`（≤ 0 时视为无效，退回 `Fit`）。

#### 目标矩形计算纯函数 `compute_page_destination_rect`

```rust
/// 判定页面是否超出物理纸张的容差（约 2mm ≈ 0.08 inch）。
/// 避免 A4 PDF (210.0mm) 与驱动上报纸张 (209.9mm) 因浮点舍入误触发 Shrink 缩小。
const OVERSIZE_TOLERANCE_INCHES: f64 = 0.08;

pub fn compute_page_destination_rect(
    metrics: PrinterPageMetrics,
    image_width: u32,
    image_height: u32,
    physical_size_inches: Option<(f64, f64)>,
    scale_mode: PageScaleMode,
) -> RECT
```

三种模式精确逻辑：

1. **`PageScaleMode::Fit`（或无 `physical_size_inches` / 无有效 DPI）**：
   - 调用现有 `compute_destination_rect(metrics.printable_width, metrics.printable_height, image_width, image_height)`。
   - 坐标范围完全落在 `[0..printable_width, 0..printable_height]` 内，与现有逻辑逐像素一致。
2. **`PageScaleMode::Actual`（实际大小 100%）**：
   - 设 `(phys_w_in, phys_h_in) = physical_size_inches`。
   - 目标尺寸（打印机设备像素）：
     - `draw_w = (phys_w_in * metrics.dpi_x as f64).round().max(1.0)`
     - `draw_h = (phys_h_in * metrics.dpi_y as f64).round().max(1.0)`
   - 以**物理纸张中心**对齐，再换算到 GDI 可打印区原点（减去 `offset_x / offset_y`）：
     - `left = ((metrics.physical_width as f64 - draw_w) / 2.0).round() as i32 - metrics.offset_x`
     - `top = ((metrics.physical_height as f64 - draw_h) / 2.0).round() as i32 - metrics.offset_y`
     - `right = left + draw_w as i32`、`bottom = top + draw_h as i32`
   - **效果验证**：
     - 物理打印机（A4 纸，左右各 5mm 硬件不可打印区）：`left = -offset_x`，`right = physical_width - offset_x`。PDF 边缘精确对齐物理纸张边缘，四周 5mm 空白落在硬件不可打印区外自然裁切，正文 1:1 零缩水。
     - 虚拟打印机（如 `Microsoft Print to PDF`，`offset_x = 0, offset_y = 0, physical_width = printable_width`）：`left = 0, top = 0`，A4 PDF 精确 1:1 铺满无额外边距。
     - 超大页面（如 A3 PDF 打在 A4 纸上）：按 1:1 居中绘制，超出纸张部分自然裁切（与 Acrobat「实际大小」行为完全一致）。
3. **`PageScaleMode::Shrink`（仅缩小过大页面）**：
   - 计算 1:1 尺寸 `draw_w = phys_w_in * metrics.dpi_x as f64`，`draw_h = phys_h_in * metrics.dpi_y as f64`。
   - 计算容差 `tol_x = OVERSIZE_TOLERANCE_INCHES * metrics.dpi_x as f64`，`tol_y = OVERSIZE_TOLERANCE_INCHES * metrics.dpi_y as f64`。
   - 若 `draw_w <= metrics.physical_width as f64 + tol_x && draw_h <= metrics.physical_height as f64 + tol_y`：
     - **未超幅** → 执行 `Actual` 逻辑（100% 物理纸张居中，不产生多余白边）。
   - 否则：
     - **已超幅**（如 A3 打 A4）→ 执行 `Fit` 逻辑（等比缩小进可打印区域，防止内容被裁切）。

### 6.4 任务路由分流（`src-tauri/src/printing/job_runner.rs`）

在 `print_item_windows` 中解析：
- `scale_mode = parse_page_scale_mode(&item.settings.page_scale_mode)`
- `excel_options = parse_excel_page_options(&item.settings.excel_scale_mode, &item.settings.excel_orientation)`

各文件类型路由规则：

| 文件类型 | 条件 | 执行路径 |
| :--- | :--- | :--- |
| **PDF** | 任意 `scale_mode` | 走现有 `print_pdf_preserving_orientation`，透传 `scale_mode` 到 `pdf_print` → `image_print` |
| **Image** | `scale_mode != Fit` | 前端能力判断已阻止；后端防御性忽略非 `Fit` 或显式按 `Fit` 输出（与 `print_image_to_printer` 兼容） |
| **Excel** | `custom_range \|\| sides != Simplex \|\| paper_source.is_some() \|\| scale_mode != Fit` | 走 `fallback_office_via_pdf`：调用 `convert_office_to_pdf_with_options(path, Excel, excel_options)`，再按 `scale_mode` 打印 PDF |
| **Excel** | 单面、无纸盒、全部页且 `scale_mode == Fit` | 走 `office_print::print_office_to_printer_with_options`（内部调用 `apply_excel_page_options` 后 `PrintOut`），失败则回落 `fallback_office_via_pdf`（同样带 `excel_options`） |
| **Word / PPT** | `scale_mode != Fit`（新增条件）或原有双面/纸盒/自定义页码条件 | 走 `fallback_office_via_pdf`，导出 PDF 后由我们的 GDI 路径按 `scale_mode` 精确绘制 |
| **Text** | 任意 | 保持 `print_file_to_printer`（前端对文本禁用页面缩放） |

> **关键保护**：在 `fallback_office_via_pdf` 中，如果 `convert_office_to_pdf_with_options` 失败，且 `!excel_options.is_original() || scale_mode != PageScaleMode::Fit`，**禁止静默回退到 `print_file_to_printer` 关联程序**（因为关联程序无法保证缩放选项生效），必须像双面打印一样明确返回错误。

---

## 7. 前端领域层与 UI/UX 交互规划

### 7.1 能力可用性判定（`src/domain/printSettings.ts`）

参照已有的 `resolveDuplexAvailability` 与 `resolvePaperSourceAvailability`，新增统一纯函数：

```ts
export interface PageScaleAvailability {
  enabled: boolean;
  reason?: string;
}

/**
 * 页面缩放模式可用性：
 * - PDF / Word / Excel / PowerPoint 均支持精确物理尺寸映射；
 * - Image 无可靠物理打印 DPI，固定按「适合页面」输出；
 * - Text / Unknown 走系统关联程序，无法控制缩放。
 */
export function resolvePageScaleAvailability(kind?: string): PageScaleAvailability;

export function supportsExcelPageOptions(kind?: string): boolean {
  return kind === 'excel';
}
```

### 7.2 界面改动点

1. **左侧 `GlobalSettingsPanel.tsx`（03 / 公共设置）**：
   - 在「纸张来源」与「打印份数」之间新增 **页面缩放** 配置项：
     - 使用现有的 `.setting-segmented.three-cols` 样式（与「单双面与装订」完全一致的视觉密度）：
       - `适合页面`（默认）
       - `实际大小`
       - `仅缩小`
     - 右上副提示动态说明当前模式含义：
       - `fit`：`缩放填满可打印区域`
       - `actual`：`按 100% 原始物理尺寸，不留多余边距`
       - `shrink`：`仅缩小超幅页面，常规页按 100%`
2. **右侧 `FileSettingsDrawer.tsx`（单文件高级设置）**：
   - **Excel 专属区块**（仅 `item.kind === 'excel'` 时渲染，置于「页码范围选择」上方，因为改缩放会直接决定总页数与缩略图）：
     - 标题：**Excel 页面排版**（带 `FileSpreadsheet` 图标，不设继承开关，直接以「保持原样」为默认态）。
     - **缩放方式**：分段或 4 项单选：`保持原样` / `所有列为一页` / `所有行为一页` / `整表一页`。
     - **页面方向**：分段：`保持原样` / `横向` / `纵向`。
     - 辅助提示：`仅影响预览与本次打印，不修改原 Excel 文件；切换后将自动刷新下方页面预览。`
   - **页面缩放区块**（所有文件展示，位置在「单双面与装订」之后）：
     - 遵循既有「开启开关覆盖公共默认值」模式。
     - 当 `resolvePageScaleAvailability(item?.kind).enabled === false`（图片/文本）时禁用开关并展示 `Alert` 说明原因，与「纸张来源」交互保持完全一致。
3. **队列批量设置与行内标签（`PrintQueue.tsx`）**：
   - **批量设置弹窗**（`.batch-settings-popover`）：
     - 新增 **页面缩放** 三个按钮：`适合页面` / `实际大小` / `仅缩小`（自动跳过图片/文本并 `message.warning` 提示跳过个数，与现有纸张来源逻辑一致）。
     - 当选中文件包含至少 1 个 Excel 时，条件显示 **Excel 页面缩放**（`保持原样` / `所有列为一页` / `所有行为一页` / `整表一页`）与 **Excel 方向**（`保持原样` / `横向` / `纵向`），点击后仅应用于选中项中的 Excel 文件，并把对应项的 `pageCount` 置空触发重新感知或等待预览更新。
   - **队列行内状态指示**：
     - 当单文件设置了非默认的 `pageScaleMode`（如 `实际大小`）或 Excel 设置了非默认缩放（如 `所有列为一页` / `横向`），在队列行参数区以紧凑胶囊标签展示（不破坏行高与现有对齐）。

---

## 8. 改动文件清单与实施顺序

按依赖顺序分为 4 个清晰里程碑，每个里程碑均可独立通过单测：

### Milestone 1：后端纯模型与 GDI 物理缩放算法（无 UI 变更）
| 文件 | 改动内容 |
| :--- | :--- |
| `src-tauri/src/documents/mod.rs` | 新增 `PageScaleMode`、`ExcelScaleMode`、`ExcelOrientation`、`ExcelPageOptions` 及解析辅助 |
| `src-tauri/src/contracts.rs` | `ResolvedPrintSettingsPayload` 新增 3 个 `#[serde(default)]` 字段 + 序列化单测 |
| `src-tauri/src/documents/image_print.rs` | `DecodedImage` 新增 `physical_size_inches`；新增 `PrinterPageMetrics`、`compute_page_destination_rect`；`draw_image_on_page` 与 `print_decoded_pages` 支持 `PageScaleMode` + 完整几何单测 |
| `src-tauri/src/documents/pdf_raster_d2d.rs` | `render_page` 接收/填充 `physical_size_inches`（或由 `pdf_print.rs` 统一写入） |
| `src-tauri/src/documents/pdf_print.rs` | `print_pdf_to_printer` 新增 `scale_mode: PageScaleMode`；渲染时由 `PdfPage.Size / 96.0` 写入精确 `physical_size_inches` |

### Milestone 2：Excel COM 缩放、预览缓存与任务路由
| 文件 | 改动内容 |
| :--- | :--- |
| `src-tauri/src/documents/office_com.rs` | 补充 `get_i32_property`、`get_indexed_object_property` |
| `src-tauri/src/documents/office.rs` | 新增 `apply_excel_page_options`、`convert_office_to_pdf_with_options`，保留旧函数签名兼容 |
| `src-tauri/src/documents/office_print.rs` | 新增 `print_office_to_printer_with_options`，`print_excel` 复用 `apply_excel_page_options` |
| `src-tauri/src/documents/preview.rs` | `prepare_document_preview` 接收可选 `excel_options`；`SourceFingerprint` 与缓存键纳入 `excel_options` + 缓存指纹单测 |
| `src-tauri/src/printing/job_runner.rs` | 解析 3 个新字段，按 6.4 路由表分流，并在失败回退路径阻止静默降级 |

### Milestone 3：前端领域模型、桥接层与预览 Hook
| 文件 | 改动内容 |
| :--- | :--- |
| `src/domain/printSettings.ts` | 新增类型、默认值、`parseStoredGlobalSettings`、`mergePrintSettings`、`resolvePageScaleAvailability`、`supportsExcelPageOptions` |
| `src/domain/printSettings.test.ts` | 补充新字段合并、持久化容错、可用性边界测试 |
| `src/shared/contracts/printJob.ts` | 同步 `ResolvedPrintSettingsPayload` 新字段 |
| `src/api/nativeBridge.ts` | `prepareDocumentPreview` 支持可选 `excelOptions` |
| `src/features/settings/usePreparedPreview.ts` | 支持 `excelScaleMode` / `excelOrientation` 变化时自动重新准备预览并防竞态 |
| `src/App.tsx` | `buildItemPayload` 下发 3 个新字段（对不支持 `pageScaleMode` 的文件类型自动归一为 `'fit'`；非 Excel 固定 `'original'`） |

### Milestone 4：前端交互组件与样式
| 文件 | 改动内容 |
| :--- | :--- |
| `src/features/settings/GlobalSettingsPanel.tsx` | 03 公共设置增加「页面缩放」三段切换 |
| `src/features/settings/FileSettingsDrawer.tsx` | 新增 Excel 页面排版区块（实时联动预览与页数）+ 页面缩放覆盖区块 |
| `src/features/settings/QuickPreviewModal.tsx` | 透传 `item.override` 的 Excel 缩放参数给 `usePreparedPreview` |
| `src/features/queue/PrintQueue.tsx` | 批量设置弹窗补齐页面缩放与 Excel 缩放；行内展示非默认缩放标签；Excel 批量改缩放时清除旧 `pageCount` |
| `src/features/settings/GlobalSettingsPanel.test.ts` | 补齐页面缩放交互测试 |
| `src/styles.css` | 补齐行内缩放胶囊与抽屉 Excel 排版区块样式（复用现有设计 Token） |

---

## 9. 测试矩阵与验证计划

### 9.1 自动化测试（先红后绿）

**Rust 单元测试（`cargo test --manifest-path src-tauri/Cargo.toml`）**：
1. `contracts::tests`：
   - 旧版 JSON（缺少新 3 字段）能正常反序列化为 `fit` / `original` / `original`。
   - 新版结构按 camelCase 正确序列化。
2. `image_print::tests`：
   - `actual_mode_maps_a4_pdf_1to1_onto_a4_paper_with_hardware_margins`：300 DPI 下 A4 物理纸（2480×3508）、硬件边距 60px（可打印区 2360×3388），A4 PDF（8.2677×11.6929 in）计算出的 `RECT` 应为 `left = -60, top = -60, width = 2480, height = 3508`，与物理纸张 1:1 重合。
   - `actual_mode_fills_virtual_printer_with_zero_offset`：`offset = 0` 且 `physical == printable` 时 `RECT` 为 `(0, 0, 2480, 3508)`。
   - `shrink_mode_keeps_actual_size_for_a4_within_tolerance`：A4 PDF 比 A4 纸大 0.5mm（在 2mm 容差内）仍走 100% 实际大小，不误触发缩小。
   - `shrink_mode_scales_down_a3_pdf_into_a4_printable_area`：A3 PDF（11.69×16.54 in）打 A4 纸时缩小进 `HORZRES × VERTRES` 且不裁切。
   - `actual_mode_without_physical_size_falls_back_to_fit`：`physical_size_inches = None` 时安全退回 `Fit`。
   - `fit_mode_matches_legacy_destination_rect`：验证默认 `Fit` 与原 `compute_destination_rect` 完全一致。
3. `preview::tests`：
   - `fingerprint_changes_with_excel_page_options`：同一文件仅改变 `scale_mode` 或 `orientation` 时，`SourceFingerprint` 与 `preview_cache_path` 均不同。
4. `documents::tests`：
   - `excel_page_options_and_scale_mode_parsing`：未知/空字符串安全回退默认值。

**前端测试（`npm test` + `npm run build`）**：
1. `printSettings.test.ts`：
   - `parseStoredGlobalSettings` 读取无 `pageScaleMode` 的旧缓存自动回退 `'fit'`；非法值回退 `'fit'`。
   - `mergePrintSettings` 单文件覆盖 `pageScaleMode` 生效，未覆盖时继承公共默认。
   - `resolvePageScaleAvailability`：PDF/Word/Excel/PPT 为 `enabled: true`，Image/Text/Unknown 为 `enabled: false` 且带原因文案。
2. `GlobalSettingsPanel.test.ts`：切换 `适合页面 / 实际大小 / 仅缩小` 正确触发 `onChange`。

### 9.2 Windows 真机手工冒烟清单

1. **Excel 宽表测试**：准备一份 12 列宽的 `.xlsx`（原样导出会被拆成横向 2 页甚至 4 页）：
   - 打开单文件抽屉 → 选「所有列为一页」+「横向」→ 预览自动重新转换，总页数明显减少，所有列完整落在一页宽度内；
   - 切回「保持原样」→ 命中缓存秒切回原页数；
   - 点击打印到 `Microsoft Print to PDF` 或物理打印机 → 出纸与预览一致；
   - 检查原 `.xlsx` 文件的修改时间与大小，确认**未被改写**。
2. **Excel 复杂工作簿测试**：含 2 个可见表 + 1 个隐藏表 + 1 个独立图表页（Chart Sheet）：
   - 设为「所有列为一页」后预览与打印不抛 COM 异常。
3. **PDF 实际大小对比测试**：准备一份带精确 100mm×100mm 方框标尺的标准 A4 PDF：
   - 分别用「适合页面」和「实际大小」打印到同一台物理打印机（及 `Microsoft Print to PDF`）；
   - 「实际大小」打出的标尺实测应为 100mm（原「适合页面」会缩至 ~95mm 且白边明显变宽）。
4. **超幅 PDF 测试**：准备一份 A3 尺寸 PDF 打到 A4 纸：
   - 「仅缩小过大页」完整缩进 A4 无裁切；
   - 「实际大小」按 1:1 居中输出（边缘裁切符合预期）。
5. **非目标类型保护测试**：队列加入 `.png` 和 `.txt`：
   - 单文件抽屉中页面缩放明确禁用提示，不展示 Excel 排版区块，打印流程零回归。

---

## 10. 风险点与回滚策略

| 风险点 | 影响 | 缓解措施 |
| :--- | :--- | :--- |
| Excel 含受保护工作表时修改 `PageSetup` 报 COM 异常 | 转换/打印失败 | 返回明确中文提示（指出工作表可能受保护，建议切回「保持原样」），不静默忽略 |
| 部分老旧打印机驱动 `PHYSICALWIDTH` 返回 0 | 实际大小计算异常 | `PrinterPageMetrics` 检测异常值后自动回落为可打印区宽高 + 0 偏移 |
| 多工作表 Excel 每次修改 `PageSetup` 触发驱动 RPC 耗时过长 | 预览等待时间拉长 | 遍历前尝试关闭 `Application.PrintCommunication`，结束后恢复 |
| 预览中频繁切换 Excel 选项造成并发 COM 冲突 | Office 进程卡死 | 复用现有 `OFFICE_PREVIEW_CACHE` 互斥锁串行化 COM 转换，前端 `generationRef` 丢弃过期结果 |

**回滚路径**：所有新参数均有默认零侵入值（`fit` / `original`），前后端契约向后兼容；如需回退，移除 UI 入口即可使全部请求退回原有默认分支，不影响既有用户配置。
