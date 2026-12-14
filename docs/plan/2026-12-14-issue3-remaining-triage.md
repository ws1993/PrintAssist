# Issue #3 剩余项处置决策

日期：2026-12-14　基线：`a2363ed`（v1.0.14 + 3）　决策人：仓库所有者　关联：Issue #3

---

## 1. 背景

Issue #3 是五条不同格式的排版诉求合集，不是单一功能。其中两条已随 v1.0.14 交付：

| 子项 | 交付证据 |
| :--- | :--- |
| Excel「所有列打印在一页」 | `a6ef01a` + `73c9a9a`，`ExcelScaleMode` |
| PDF「按实际大小打印，不留边距」 | `a6ef01a` + `73c9a9a`，`PageScaleMode::Actual` |

本文只处置剩余三条，并把结论固化下来，避免规划漂移。

## 2. 处置结论

| 子项 | 结论 | 依据 |
| :--- | :--- | :--- |
| Word 有表格自动缩在一页 | **待澄清，暂停实施** | Word 无等价 API，近似实现会造成期待落差 |
| PPT 两页打印在一页 | **做，走 PowerPoint 原生 handout** | 现有代码只需换 `OutputType` 常量，不必自建拼版引擎 |
| 多个 PDF 合并为一个文件 | **明确不做** | 打印阶段不承担文档合并职责，交由成熟 PDF 工具 |

## 3. PPT 两页打印在一页

### 3.1 用户可见验收

1. PPT 单文件抽屉出现「打印版面」：`每页 1 张`（默认）/ `每页 2 张`。
2. 切到 2 张后，预览与总页数刷新为 handout 页数，不走旧值。
3. 打印结果与预览一致，包含经 PDF 回退的路径（自定义页码、双面、纸盒、页面缩放）。
4. 非 PPT 文件不出现该选项，队列行内以紧凑标签展示非默认版面。

### 3.2 现状 owner 表

| 关注点 | 位置 | 现状 |
| :--- | :--- | :--- |
| PPT COM 直打 | `src-tauri/src/documents/office_print.rs:211` | `FitToPage=false`、`OutputType=1` 写死 |
| PPT 转 PDF | `src-tauri/src/documents/office.rs:258` | `ExportAsFixedFormat` 只传 `(Path, 2)` |
| 打印路由 | `src-tauri/src/printing/job_runner.rs:187` | 自定义页码、双面、纸盒、缩放 → PDF 路径 |
| 预览缓存 | `src-tauri/src/documents/preview.rs:39`、`:114` | 指纹含 `excel_options`，缓存键是 `(path, excel_options)` |
| 打印契约 | `src-tauri/src/contracts.rs:74` | 无 PPT 版面字段 |

### 3.3 实际实现（2026-12-14 完成回填）

方案与开工前预估有差异：原生讲义导出在本机不可用（实测见 3.6），改为**客户端拼版**。

1. `documents/mod.rs`：`PptLayout { Slides, TwoPerPage }`、`parse`、`output_type_code`、单测。
2. `contracts.rs`：`ppt_layout` 字段（`#[serde(default = "default_ppt_layout")]`），旧 payload 反序列化与 camelCase 序列化单测。
3. `image_print.rs`：`HANDOUT_PAGES_PER_SHEET`、`sheet_dimensions`、`handout_cell_rect`、`draw_handout_sheet`；`print_decoded_pages*` 增加 `handout` 参数并按「张」循环。
4. `pdf_print.rs`：`print_pdf_to_printer` 透传 `handout`。
5. `job_runner.rs`：解析 `ppt_layout`（仅 PPT 生效，其它类型归一为默认）；非默认版面强制走 PDF 路径，并在转换失败时禁止关联程序回退。
6. `office.rs`：PPT→PDF 改为 `SaveAs(ppSaveAsPDF=32)` 优先、`ExportAsFixedFormat` 兜底；顺带修掉本机 PPT 预览无法转换的既有缺陷。
7. 前端：`PptLayout` 类型、`supportsPptLayout`、`describePptLayout`；抽屉「幻灯片版面」区块（选讲义版面时禁用页面缩放并说明原因）；批量菜单 PPT 版面；行内「🖼 每页 2 张」标签；`App.tsx` 下发时把页面缩放归一为 `fit`。
8. 测试：Rust 侧新增/改写 6 项（含真机导出冒烟，标记 `#[ignore]`）；前端新增 2 项。
9. README 同提交更新：支持格式表 PowerPoint 行、功能清单「打印参数」、重要限制第 9 条。

### 3.4 与预估不同的取舍

| 原计划 | 实际做法 | 原因 |
| :--- | :--- | :--- |
| 用 `PrintOptions.OutputType=2` 走直打 handout | 回退为 `1` | 2 张/页一律走 PDF 路径，直打分支拿不到非默认版面 |
| `PptLayout` 进预览指纹与缓存键 | 不做 | 预览不做拼版，版面不影响预览 PDF |
| 通用 N-Up（2/4/6/9） | 只做 2 张/页 | 用户诉求就是每页 2 张 |

### 3.5 验收与验证记录

- `cargo test --manifest-path src-tauri/Cargo.toml`：71 passed、1 ignored。
- 真机：`PRINTASSIST_PPT_FIXTURE` 指向 3 页样例，`exports_powerpoint_pdf` 通过；实测 Open + SaveAs 合计约 2.1 秒。
- `npm run lint`（`tsc --noEmit`）通过；`npm test` 174 passed。
- 未做：物理打印机出纸验证（本机无可用物理打印机）；README 截图更新（需真实桌面运行，见第 6 节）。

### 3.6 实测发现（决定方案走向）

1. `Presentation.ExportAsFixedFormat` 在本机 Office 16.0 上：只传 2 参返回 `DISP_E_TYPEMISMATCH`；补到 8 参且第 8 参传对象（VBScript `Nothing`）才成功。`windows` crate 的 `VARIANT` 没有公开构造该空对象的通道。
2. `Presentation.SaveAs(path, ppSaveAsPDF=32)` 可用且约 2 秒，但**忽略** `PrintOptions.OutputType`，只出「每页一张幻灯片」。
3. 结论：讲义拼版放进我们自己的 GDI 链路，代价是预览仍按单张幻灯片显示，且讲义版面下页面缩放固定为「适合页面」（界面已禁用并说明）。

## 4. Word 表格诉求：需要追问的问题

向报告者收集以下信息，再决定给近似能力还是明确不做：

1. 文档类型、总页数、表格在文档中的位置（是否是整篇唯一的表）。
2. 期望是「整张表不跨页」，还是「有表格的那一页整体缩到一页」。
3. 是否接受近似做法：禁止表格行跨页断行、调整页边距、或先用 Word 自行「另存为 PDF」。
4. 若三项都不接受，本项按不做处理，并在 issue 回复中写明原因。

## 5. 多个 PDF 合并为一个文件：否决记录

- **决策**：不做。
- **理由（仓库所有者）**：打印阶段不承担文档合并职责，PDF 合并有大量成熟工具可处理。
- **影响**：`2026-12-11-p0-excel-scaling-and-pdf-scale-mode.md` 的 P2 已改写为否决；未新增任何合并逻辑。
- **重启条件**：若未来再提，必须以新需求单独立项，并先回答三个问题：输出到哪里、结果归属到哪个队列项、单文件的色彩/双面/份数如何收敛。

## 6. 本次范围与遗留

- **已改**：Rust 打印链路（`image_print.rs` / `pdf_print.rs` / `job_runner.rs` / `office.rs` / `contracts.rs` / `mod.rs`）、前端领域与 UI（`printSettings` / `App` / `FileSettingsDrawer` / `PrintQueue` / `printJob` 契约）、测试、README 功能与限制描述。
- **遗留 1（截图）**：README 文档契约要求界面变化同提交替换截图，但 `docs/screenshots/file-settings.png` 必须来自真实桌面运行（`npm run tauri:dev` 或已构建窗口）。本轮在无桌面交互的环境里完成，未生成截图。补图步骤：启动应用 → 拖入一个 `.pptx` → 打开单文件抽屉 → 截取含「幻灯片版面」区块的界面 → 覆盖 `docs/screenshots/file-settings.png`。
- **遗留 2（真机出纸）**：本机无可用物理打印机，未验证双面 + 每页 2 张的实际出纸顺序；建议验收时用 `Microsoft Print to PDF` 先确认页数减半，再用物理机确认横向与双面朝向。
- **遗留 3（既有问题）**：测试进程退出时 PowerPoint COM 对象未显式释放，`cargo test` 单条真机用例末尾约有 60 秒延迟；应用进程常驻，不受影响，未在本次范围内修。
