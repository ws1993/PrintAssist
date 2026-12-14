# Office 预览转换耗时调研（大文件二次打开为何还要等）

日期：2026-12-12　基线：`73c9a9a`（v1.0.13 + 页面缩放/Excel 排版）　性质：调研，未改代码

---

## 1. 结论摘要

预览慢不是单一原因，而是**四层缓存各自失效**叠加的结果：

| 层 | 现状 | 失效条件 | 后果 |
| :--- | :--- | :--- | :--- |
| 转换结果（Office → PDF） | 进程内 `HashMap`，键含 `(规范化路径, ExcelPageOptions)` | **进程重启必然失效**（缓存文件名里混进了 `process::id()`） | 每次开应用后第一次预览都要重转 |
| Office 进程 | 每次转换 `CreateObject` + `Quit` | 每次转换都发生 | 固定 +2.4s（Word）/ +1.9s（Excel）/ +2.5s（PPT）|
| PDF 页面位图 | 前端 LRU，仅内存（缩略图 80 项 / 大图 6 项） | 抽屉关闭、切换文件 | 重开全部重渲 |
| PDF 文档句柄 | 无缓存，**每渲染一页就重新 `LoadFromFileAsync` 一次** | 每页 | 100 页文档 = 100 次整篇加载 |

一句话：**大文件的痛点在"每次都要从头再算一遍"，而不是"单次算法太慢"。** 先让算过的东西不再算第二遍，收益远大于换转换引擎。

---

## 2. 现状链路（谁在缓存、活多久）

| 关注点 | 位置 | 现状 |
| :--- | :--- | :--- |
| 预览准备命令 | `src-tauri/src/documents/preview.rs:60` `prepare_document_preview` | `spawn_blocking` 进入阻塞线程，全程持缓存锁（把并发转换串行化） |
| 转换缓存 | `preview.rs:51` `OFFICE_PREVIEW_CACHE` | `Mutex<HashMap<(PathBuf, ExcelPageOptions), CachedOfficePreview>>`，**仅进程内** |
| 缓存命中判据 | `preview.rs:119-126` | 指纹一致 + 缓存 PDF 仍存在 + `page_count > 0` |
| 缓存文件名 | `preview.rs:203-210` `preview_cache_path` | `DefaultHasher` 里**先 hash `std::process::id()`**，再 hash 指纹 → 每次启动文件名都不同 |
| 过期清理 | `preview.rs:159-181` | 每次预览前扫 `%TEMP%\printassist-document-preview-v1`，删 >24h 的 pdf；**无容量上限、无 LRU** |
| 页数读取 | `preview.rs:238` → `pdf_load::count_pdf_pages` | lopdf **全量解析**；PDF 类型每次 prepare 都会跑，Office 仅缓存未命中时跑 |
| 单页渲染 | `preview.rs:368` `winrt_preview::render_page` | 每页都做 `StorageFile::GetFileFromPathAsync` + `PdfDocument::LoadFromFileAsync` + `GetPage` + `PreparePageAsync` + `RenderWithOptionsToStreamAsync` |
| 位图缓存 | `src/features/settings/usePageImageLoader.ts:45-78` | `LruCache` 纯内存；卸载/换 `pdfPath` 即 `cache.clear()` |
| 转换引擎 | `src-tauri/src/documents/office.rs:44-290` | 每次转换新建 Office 实例，导出完 `Quit()` |
| 打印路径 | `src-tauri/src/printing/job_runner.rs:276-291` `fallback_office_via_pdf` | **独立再调用一次 `convert_office_to_pdf_with_options`**，不复用预览产物；直打路径 `print_excel` 也重新建实例 |
| 触发时机 | `src/features/settings/usePreparedPreview.ts:50-93` | 抽屉 `enabled` / `item.id` / Excel 选项 / 手动重试变化时 prepare；关闭抽屉只取消前端请求，不动后端缓存 |

> 所以"关闭预览再打开"在同一进程内**理论上是缓存命中**的。如果用户稳定观察到每次都重转，最可能是**中间经历了应用重启**（或换了 Excel 缩放/方向，键不同）。这点需要在应用内埋点确认，见 §5。

---

## 3. 实测数据（本机，Windows，Office 16.0.20625）

测法：PowerShell + COM，独立进程，与 `office.rs` 的调用序列一致（新建实例 → 打开 → 导出 → Quit）。

| 项目 | 实测 | 说明 |
| :--- | ---: | :--- |
| `Word.Application` CreateObject | **2.40 s** | Quit 0.12 s，属完全冷启动 |
| `Excel.Application` CreateObject | **1.88 s** | Quit 0.32 s |
| `PowerPoint.Application` CreateObject | **2.49 s** | Quit 0.32 s |
| Excel 6000 行 × 8 列 → PDF 全流程 | **6.43 s** | Create+Open 2.01 s / Export 4.16 s，产物 4.0 MB |
| 合成大表导出（参考） | 生成 6000×8 工作簿本身 3.1 s | Excel 写入成本，非预览路径 |
| 真实大文件产物（本机 TEMP 缓存） | **33.4 MB / 101 页** | 来自一次真实 Excel 预览转换，可作大文件验收样本 |

读法：

- 每次转换「固定开销」≈ 2 s（Office 进程启动），**与文件大小无关**；也就是说 101 页的表里，约 1/3 的时间只是把 Office 拉起来。
- Excel 导出本体随页数线性增长（4 MB / 约 30 页 用时 4.2 s），大表 10~30 s 属正常量级——这部分靠"少算一遍"消除，而不是靠换引擎。

**未测项（如实标注）**：

- Word 大文档 `ExportAsFixedFormat` 的干净计时**没拿到**。手写 OOXML 合成件与"Word 内 1.2 MB 文本灌入"两种构造方式都让 Word 长时间占用 CPU 未返回（>10 min），判断为合成样本病态（缺 styles/settings、超大单次文本赋值），**不能作为结论**。若需该数据，应在应用内对真实 docx 埋点取。
- WinRT `PdfDocument` 单页重载的真实耗时未取到（PowerShell 5.1 的 `AsTask` 重载解析失败，未继续绕）。§2 中"每页一次整篇加载"是**代码事实**，具体秒数需埋点实测。

---

## 4. 提速方案候选（按性价比排序）

### P0-A 转换结果持久化 + 跨进程复用

- 现状：文件名由 `process::id()` 参与哈希，语义上等于"永久不跨进程复用"。
- 改法：指纹 = `(规范化路径, size, mtime, ExcelPageOptions, 转换器版本/Office 主版本)`；产物放 `%LOCALAPPDATA%\PrintAssist\preview-cache\<schema-version>\`，旁边放 `<hash>.json` 元数据（源指纹、页数、创建时间、大小）。
- 命中判据改为"读元数据比对指纹"，而不是"内存里查"，并**touch mtime** 让常用文件不被 24h TTL 误删。
- 必须做：原子写（临时名 + rename）、LRU 容量上限（例如 512 MB / 最多 N 条）、按 Office 主版本分目录（避免升级后拿到旧引擎产物）。
- 收益：应用重启后首个预览不再重转 → 大文件从"每次 10~30 s"降到"一次 10~30 s + 之后 <300 ms"。

### P0-B 页面位图磁盘缓存

- 键：`(转换产物哈希, maxEdge)`；值：PNG 文件（缩略图 @220、大图 @1400 分开存）。
- 后端出图前先查磁盘缓存，命中直接返回 base64；前端 LRU 保留即可，命中磁盘时无感。
- 好处：不只是"关闭再打开"，连**换页、滚动回看、缩略图栏与大图共用**都能秒回。
- 代价：磁盘占用（220px PNG 约 20~60 KB/页，101 页 ≈ 3~6 MB），随转换产物一起 LRU 回收。

### P0-C 常驻 `PdfDocument` 句柄池

- 现状：一页一次 `LoadFromFileAsync`，大 PDF 每页都付一次解析成本。
- 改法：进程内维护 `HashMap<PathBuf, (mtime, PdfDocument)>`（例如最多 2~3 个句柄），渲染时复用；文件 mtime 变化或池满则重建。
- 注意：WinRT 对象非线程安全，渲染已在 `spawn_blocking` 且需 `ComApartment`，池要加锁并保证同一句柄串行使用（现有渲染本来就是串行调度）。
- 收益：每页固定开销从"整篇加载 + 页准备"降到"页准备"。

### P1-D Office 实例常驻（转换服务化）

- 每次转换 `CreateObject` + `Quit` 的 ~2 s 是纯浪费；改成一个**常驻的转换 worker**（独立线程或独立子进程 + 消息通道），实例复用、空闲 5~10 min 后自动 `Quit` 回收。
- 关键约束：Office COM 单线程套间模型，必须固定线程/进程持有；异常（用户手动关闭 Office、崩溃）要能探活重建；绝不能出现"进程活着但实例僵死"让预览永久卡住——建议 worker 侧带超时心跳与自杀重启。
- 收益：每次转换省 1.9~2.5 s；对"连续预览多个文件"的场景收益最大。
- 风险最高，建议放在 A/B/C 之后，或先只做"同一进程内跨请求复用"再演进。

### P1-E 打印复用预览产物

- `job_runner::fallback_office_via_pdf` 目前独立转换一次 → 同一文件"先预览再打印"至少转两次。
- 改法：按同样的指纹查 P0-A 的持久缓存；命中就直接拿 PDF 走 GDI 打印。注意必须校验 Excel 选项/页缩放等参数与打印设置一致（否则落到不同 PDF 会打错版面）。

### P1-F 加入队列时后台预热

- 文件进队列后（低优先级线程）预跑一次转换，并在 `idle` 时预渲染前 8~12 张缩略图。用户点"预览"时已是热态。
- 需限流：同时只允许 1 个预热任务，且用户主动请求优先（复用现有缓存锁即可串行化）。

### P2-G PDF 页数缓存

- PDF 类型每次 prepare 都跑 lopdf 全量解析；持久缓存 `(路径, size, mtime) → (pages, page_range_supported)` 即可，几十行代码。
- 对 33 MB 级 PDF 的收益取决于 lopdf 解析成本，需埋点确认再决定是否值得。

### 不建议的方向

- **降预览分辨率**：解决不了转换（Office→PDF）耗时，那是主要成本。
- **逐页按需转换 Office**：Word/Excel 没有"只导出第 N 页"的稳定路径（`ExportAsFixedFormat` 支持页码范围但不跨页式文档语义一致），会破坏"预览即打印"一致性。
- **换 LibreOffice 提升速度**：LO 冷启动同样数秒，且对 Excel 页面设置/字体的还原度不如 COM，属于"换一套兼容性问题"，不做首选。

---

## 5. 建议的实施与验收顺序

1. **先埋点，别猜**：在 `prepare_document_preview_blocking`（缓存命中/未命中、转换耗时）、`render_page`（加载耗时、渲染耗时）打结构化日志。用 §3 的 33.4 MB / 101 页样本量化"到底是谁在等"。
2. `P0-A` 持久缓存 → 验收：重启应用后二次开同一文件 < 300 ms，且 TEMP/LOCALAPPDATA 中只有 1 份该文件产物。
3. `P0-B` 位图缓存 → 验收：关闭抽屉再打开，网络/命令层 0 次 `render_document_preview_page`。
4. `P0-C` 句柄池 → 验收：单文件连续翻 30 页，`LoadFromFileAsync` 调用次数 = 1。
5. `P1-D`/`P1-E`/`P1-F` 按收益再排。

验收样本建议直接固化到 `docs/`：一份 `33 MB / 101 页` 的 xlsx，一份 `≥150 页` 的真实 docx（现库内没有 Office 样本，`docs/` 下只有 png/svg）。

---

## 6. 风险与边界

| 风险 | 影响 | 对策 |
| :--- | :--- | :--- |
| 缓存键漏了影响因素（Office 版本、默认打印机、页面设置） | 预览与实际打印不一致 | 指纹纳入转换器/Office 版本；打印复用前再校验参数一致性 |
| 磁盘缓存无限增长 | 用户磁盘被吃 | 容量上限 + LRU + 启动清扫；目录带 schema 版本号，升级即整体作废 |
| 常驻 Office 实例被用户手动关闭/崩溃 | 预览永久卡住 | worker 心跳 + 超时重建；失败回退到"一次一实例"老路径 |
| WinRT `PdfDocument` 句柄复用跨线程 | 崩溃/内存错乱 | 只在单一渲染线程内复用，加锁串行；mtime 变化即废弃 |
| 临时目录权限 | 多用户机器数据串号 | 用 `%LOCALAPPDATA%` 而非公共 TEMP |

---

## 7. 一句话回答

**给"算过的"东西一个活得比进程久的地方**：转换产物 + 页面位图落盘、PDF 句柄常驻、Office 实例别每次都拉起来——四件事做完，超大文件的二次预览从"每次十几秒"降到"首次之后基本无感"，且不改变现有预览=打印一致性的契约。
