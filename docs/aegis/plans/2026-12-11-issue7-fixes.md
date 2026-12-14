# Issue #7 三条问题修复计划

日期：2026-12-11　目标版本：1.0.14　基线：`0eb9fb7`（v1.0.13）

## 目标与验收

修复 issue #7 的三条缺陷，用户可见验收：

| 条目 | 用户可见验收 |
|---|---|
| 1 PDF 页数探测 | 末尾空 xref / 垃圾尾的 PDF 在队列里显示正确页数，预览可翻页 |
| 2 右键多选 | 资源管理器多选 N 个文件 → 右键「使用打印助手打印」→ 队列出现 N 个文件 |
| 3 批量打印 | 单份卡住时整批不再死等：单份超时后报警，可暂停/继续/停止 |

Aegis Visibility：问题 3 会动批处理的所有权（串行阻塞 → 可控调度），并新增一个前端事件契约与三个命令，属于需要成文计划的边界变更；问题 1 会收敛三处重复的 PDF 加载逻辑。

## 现状基线（owner 表）

| 关注点 | 当前所有者 | 行 |
|---|---|---|
| PDF 页数（队列探测） | `commands::probe_document_info` | src-tauri/src/commands.rs:463 |
| PDF 页数（预览） | `preview::pdf_page_count` | src-tauri/src/documents/preview.rs:214 |
| PDF 载入（页码筛选） | `pdf_pages::extract_pages_to_temp_pdf` | src-tauri/src/documents/pdf_pages.rs:24 |
| WinRT 页数 | `PdfDocument::PageCount` | src-tauri/src/documents/pdf_print.rs:83、preview.rs:364 |
| 右键动词注册 | NSIS 安装钩子 | src-tauri/windows/installer-hooks.nsh:7、:11 |
| 批处理调度 | `run_print_batch_sync` | src-tauri/src/printing/job_runner.rs:26 |
| 前端批次状态 | `queueReducer` / `App.tsx` | src/features/queue/queueReducer.ts:204、src/App.tsx:412 |

`Document::load` 在三处各自硬编码，是本仓的重复所有者。

## 兼容边界

- `PrintBatchResult` 结构不破坏：取消/超时的文件走既有 `skipped`/`failed` 状态。
- `DocumentProbeResult` 只**新增**字段，`page_count` 语义不变。
- 前端 `QueueItemStatus` 不新增枚举值，超时用 `failed` + 文案。
- 旧安装包的右键菜单需重装才更新，属发布说明事项，不是代码兼容问题。

## TDD Route

mode `auto`，按 Aegis 自动判型：bugfix + 行为变更 → **strict**，权威来源为本计划的任务验收。
问题 2 只改安装脚本、无测试宿主 → **light**，验证改为注册表查询 + 手工多选冒烟。

---

## 任务 P1：PDF 载入韧性（问题 1）

### 根因

`Document::load` 严格解析，`startxref` 指向末尾空 xref 段即报 `Invalid file trailer`。实测三种形状全部失败（末尾空 xref、空增量 xref 带 `/Prev`、`%%EOF` 后垃圾尾），控制组正常。

### 最小改动边界

新增单一载入所有者 `src-tauri/src/documents/pdf_load.rs`，三处消费者改为调用它。不建议在 `commands.rs` 就地加重试——否则预览与页码筛选仍然失败，同一缺陷会以另一种形态复发。

### 设计

```rust
pub struct PdfLoadOutcome {
    pub document: Document,
    /// Some(n) 表示经 %%EOF 截断恢复，n 为截断字节位置
    pub recovered_at: Option<usize>,
}

/// 分层载入：严格 → %%EOF 逐个截断重试。
pub fn load_pdf_lenient(path: &Path) -> Result<PdfLoadOutcome, String>;

/// 仅取页数：lenient 失败后回落 WinRT PageCount（复用 pdf_print 的 COM 初始化）。
pub fn count_pdf_pages(path: &Path) -> Result<PdfPageCount, String>;

pub struct PdfPageCount {
    pub pages: u32,
    /// false 表示只拿到页数，无法做页码提取（lopdf 载入彻底失败）
    pub page_range_supported: bool,
}
```

要点：

1. 严格 `Document::load` 先行，保持正常文件零额外开销。
2. 失败后 `fs::read` 一次，倒序枚举 `%%EOF`，对每个位置 `Document::load_mem(&bytes[..at])`，首个 `get_pages().len() > 0` 即返回；候选位置上限 16，防止病态文件扫全盘。
3. 仍失败则 Windows 下用 `PdfDocument::LoadFromFileAsync` 取 `PageCount`，`page_range_supported = false`。
4. `load_mem` 得到的内存文档若要保存（页码筛选），已有的 `prepare_document_for_full_rewrite` 会清掉残留 trailer 键，无需额外处理。

### 改动点

| 文件 | 改动 |
|---|---|
| `src-tauri/src/documents/pdf_load.rs` | 新增：lenient 载入 + WinRT 页数回落 + 单元测试 |
| `src-tauri/src/documents/mod.rs` | 注册 `pub mod pdf_load;` |
| `src-tauri/src/commands.rs:461-468` | 改用 `count_pdf_pages`，结果写入新增字段 |
| `src-tauri/src/documents/preview.rs:213-222` | `pdf_page_count` 改用 `count_pdf_pages` |
| `src-tauri/src/documents/pdf_pages.rs:23-24` | 改用 `load_pdf_lenient`，错误信息保留原文案 |
| `src-tauri/src/contracts.rs:443-446` | `DocumentProbeResult` 增 `page_range_supported` |
| `src/api/nativeBridge.ts:48-62` | 类型同步；返回值透传新字段 |
| `src/features/settings/FileSettingsDrawer.tsx` | `page_range_supported === false` 时禁用自定义页码并提示 |

### 测试（先红后绿）

1. `strict_load_fails_on_trailing_empty_xref`：构造该形状，断言严格载入失败（固化根因）。
2. `lenient_load_recovers_trailing_empty_xref`：断言 `recovered_at.is_some()` 且 5 页。
3. `lenient_load_recovers_empty_update_with_prev`、`lenient_load_recovers_junk_tail`。
4. `lenient_load_keeps_strict_path_for_valid_pdf`：正常文件 `recovered_at == None`。
5. `extract_pages_works_after_lenient_recovery`：对恢复后的文档跑 `1,3` 提取，得 2 页。
6. `count_pdf_pages_marks_unsupported_when_lopdf_and_winrt_differ`（仅 Windows）。

### 验证

```powershell
cargo test --manifest-path src-tauri/Cargo.toml
npm run lint; npm test
```

手工：把 issue 报告里那个「末尾空 xref 的证件拼版 PDF」拖入队列，页数应显示 5，预览可翻到第 5 页，自定义页码 `1-3` 实际只印 3 页。

### 回滚

`pdf_load.rs` 独立成模块，三处调用点各一行；回退即恢复原 `Document::load` 调用。

---

## 任务 P2：右键多选（问题 2）

### 根因

`%1` 只展开首个选中项，且缺少 `MultiSelectModel=Player`，Shell 只把第一项交给应用。

应用侧已具备能力：`ingress::collect_launch_paths` 遍历全部 argv（src-tauri/src/ingress.rs:12），`single_instance` 也转发全量参数（src-tauri/src/lib.rs:17-25）。**无需改 Rust。**

### 改动点

`src-tauri/windows/installer-hooks.nsh`

```nsis
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\*\shell\PrintAssist" "" "使用打印助手打印"
  WriteRegStr HKCU "Software\Classes\*\shell\PrintAssist" "Icon" "$INSTDIR\print-assist.exe"
  WriteRegStr HKCU "Software\Classes\*\shell\PrintAssist" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\*\shell\PrintAssist\command" "" '"$INSTDIR\print-assist.exe" "%L"'
```

文件夹动词（第 9-11 行）是否同样改为 `%L` + `MultiSelectModel=Player` 属可选范围：多选文件夹时 Shell 也能逐个传入，应用侧按目录展开已支持。默认只改文件动词，避免扩大范围。

> 2026-12-14 补充：文件夹动词（`installer-hooks.nsh:10-13`）已同改为 `%L` + `MultiSelectModel=Player`，本机注册表已同步并复核；上文「默认只改文件动词」的取舍作废。

卸载钩子无需改（删的是整键）。

### 验证

1. `npm run tauri:build` 后装一遍，注册表断言：
   `reg query "HKCU\Software\Classes\*\shell\PrintAssist" /s` 应出现 `MultiSelectModel  REG_SZ  Player` 与 `... print-assist.exe" "%L"`。
2. 冒烟：资源管理器选中 3 个文件 → 右键该菜单 → 队列出现 3 个条目。
3. 旧版本升级路径：覆盖安装后重复步骤 1，确认键值被重写而非残留 `%1`。

### 风险

`%L` 对含空格路径由 Shell 负责加引号，命令串已带双引号，不需额外处理。若用户此前手工改过注册表，重装会覆盖，符合预期。

---

## 任务 P3：批处理可控化（问题 3）

### 根因

`run_print_batch_sync` 串行 `for`，每份同步等待返回；Office 路径的 `PrintOut` 是 `Background=false` 的阻塞 IDispatch 调用（src-tauri/src/documents/office_print.rs:98-115），全仓无打印超时。整批塞进一个 `spawn_blocking`（src-tauri/src/commands.rs:218），前端单次 `await`，因此既无进度也无法中断。

### 设计

把「调度」与「单份执行」拆开，调度可测、执行保持原样。

```rust
// src-tauri/src/printing/batch.rs
pub struct BatchControl {
    cancel: AtomicBool,
    paused: AtomicBool,
}

pub enum BatchEvent {
    ItemStarted { queue_item_id: String },
    ItemFinished { queue_item_id: String, status: String, message: Option<String> },
    ItemTimedOut { queue_item_id: String, timeout_secs: u64 },
    Paused,
    Resumed,
    Cancelled,
}

/// 逐份派发、逐份回收、单份超时、可暂停/取消。执行器注入，便于测试。
pub fn drive_batch<F>(
    items: Vec<PrintQueueItemPayload>,
    control: Arc<BatchControl>,
    timeout: Duration,
    execute: F,
    on_event: impl FnMut(BatchEvent),
) -> PrintBatchResult
where
    F: Fn(PrintQueueItemPayload) -> Result<(), String> + Send + Clone + 'static;
```

单份执行细节：

1. `let (tx, rx) = mpsc::channel();` 起一个 `std::thread` 跑 `execute(item)`，结果发回。
2. `rx.recv_timeout(timeout)`：`Ok(Ok/Err)` 正常归类；`Err(Timeout)` 记 `failed` +「单份打印超时（180 秒无响应）」并 `ItemTimedOut`。
3. 超时后**无法杀死**阻塞中的 COM 线程，线程泄露到该次调用结束；这是接受的风险（进程退出时回收）。UI 不再被它拖住才是本次目标。
4. 每份开始前检查 `cancel` → 剩余项记 `skipped` +「已取消」并跳出；`paused` → 100 ms 轮询等待。
5. 超时后默认策略见「未决决策 1」。

命令层：

| 文件 | 改动 |
|---|---|
| `src-tauri/src/printing/batch.rs` | 新增调度器 + 单测 |
| `src-tauri/src/printing/mod.rs` | 导出 `batch`、`BatchControl` |
| `src-tauri/src/printing/job_runner.rs:20-42` | 删除 `run_print_batch_sync`；`print_single_item` 改 `pub(crate)` 作为执行器 |
| `src-tauri/src/commands.rs:216-221` | `run_print_batch` 接 `AppHandle`，建 `BatchControl` 存全局，逐事件 `emit("print-batch-progress", …)` |
| `src-tauri/src/commands.rs` | 新增 `pause_print_batch` / `resume_print_batch` / `cancel_print_batch`；已有批次在跑时拒绝第二个批次 |
| `src-tauri/src/lib.rs:51-65` | 注册三个新命令 |
| `src-tauri/src/contracts.rs` | 新增 `PrintBatchProgressEvent`（camelCase） |

前端：

| 文件 | 改动 |
|---|---|
| `src/api/nativeBridge.ts` | `subscribePrintBatchProgress`、`pausePrintBatch`、`resumePrintBatch`、`cancelPrintBatch` |
| `src/domain/queueTypes.ts:53-61` | `QueueState` 增 `isPaused`；`createEmptyQueueState` 同步 |
| `src/features/queue/queueReducer.ts:204-240` | 新增 `print_item_update`、`pause_print`、`resume_print` |
| `src/App.tsx:403-450` | 订阅事件逐项 dispatch；`executePayloads` 仍在结束时用既有 `finish_print` 收口 |
| `src/features/queue/PrintQueue.tsx:688-705` | `isPrinting` 时并排显示「暂停/继续」与「停止打印」 |

契约说明：进度事件是新增通道，`PrintBatchResult` 仍是唯一终态来源，两者不争夺同一事实。

### 测试（先红后绿）

调度器单测（执行器注入，不碰打印机）：

1. `dispatches_items_sequentially_and_aggregates`：3 项成功 → `succeeded == 3`。
2. `times_out_single_item_and_continues`：第 2 项 sleep 超时值 → 该项 `failed` + 超时文案，后续项仍执行。
3. `cancel_marks_remaining_items_skipped`：第 1 项执行中取消 → 剩余 `skipped` +「已取消」。
4. `pause_blocks_next_item_until_resume`：暂停后不派发，恢复后继续。
5. `second_batch_rejected_while_running`（命令层，可测控制权占用）。

前端 reducer 单测：`print_item_update` 逐项置 `succeeded`/`failed`；`pause_print`→`isPaused=true`，`resume_print`→false。

### 验证

```powershell
cargo test --manifest-path src-tauri/Cargo.toml; cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
npm run lint; npm test; npm run build
```

手工：3 份文件连打，中途让中间那份弹出 Office 模态（或指向无响应驱动），确认①其余项照常推进或按策略暂停②「停止打印」在 1 秒内让按钮回到可用③超时项有明确文案。

### 回滚

`batch.rs` 独立；命令层若出问题，把 `run_print_batch` 换回 `spawn_blocking(run_print_batch_sync)` 即恢复旧行为，前端隐藏两个按钮。

---

## 退役清单

| 退役对象 | 取代者 | 条件 |
|---|---|---|
| `commands.rs:463` 的内联 `Document::load` | `pdf_load::count_pdf_pages` | P1 合入 |
| `preview.rs:214` 的内联 `Document::load` | `pdf_load::count_pdf_pages` | P1 合入 |
| `pdf_pages.rs:24` 的内联 `Document::load` | `pdf_load::load_pdf_lenient` | P1 合入 |
| `job_runner::run_print_batch_sync` | `batch::drive_batch` | P3 合入 |
| `.nsh` 的 `%1` 文件动词 | `%L` + `MultiSelectModel=Player` | P2 合入，随安装包生效 |

## 交付顺序

| 顺序 | 任务 | 预估 | 独立性 |
|---|---|---|---|
| 1 | P2 右键多选 | 0.5 h | 完全独立，先落地拿正反馈 |
| 2 | P1 PDF 韧性 | 3–4 h | 独立 |
| 3 | P3 批处理可控化 | 1–1.5 d | 独立，但改动面最大 |

三段互不依赖，可分别提交。全部完成后再走 `release-version` 升 1.0.14，并在 README 功能契约补三条：左键多选、页数探测韧性、批量暂停/停止。

## 风险与取舍

1. **超时线程无法回收**：COM 阻塞不可中断，只能让 UI 脱身。若将来要真正杀掉，需改为子进程隔离（成本高，本轮不做）。
2. **WinRT 兜底只给页数**：lopdf 彻底读不了的文件仍不能自定义页码，UI 必须显式禁用而不是让它到打印时失败。
3. **`%L` 只在新装/覆盖安装后生效**：老用户需升级，属发布说明。
4. **进度事件频率**：每份两个事件，N 份 2N 条，无需节流。

## 未决决策（需你点头）

1. **单份超时后的默认策略**：A 自动暂停整批并报警（issue 建议，推荐）／B 仅标记该份失败并继续。
2. **超时阈值**：180 秒（issue 建议）／其它。
3. **P2 是否连文件夹动词一起改**：只改文件（最小）／文件+文件夹都支持多选。

其余按上文默认执行，无需确认。