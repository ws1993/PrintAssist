# Markdown 分页预览与打印实施计划

日期：2026-12-15　基线：`51d44e2`（当前工作区 HEAD）　状态：用户已批准实现设计

## Goal / 验收

`.md` 在 PrintAssist 内按固定纸张样式排版成分页 PDF；队列真实页数、逐页预览和实际打印共用同一个 PDF 产物。纯文本 `.txt/.log` 维持现有系统关联 `printto` 行为。Markdown 转换失败时显示明确错误，不退回另一套分页路径。

验收：
1. `.md` 队列页数来自准备后的 PDF；打开快速预览和设置抽屉能看到同一份分页 PDF，页码可翻动。
2. `.md` 打印不调用 Shell `printto`；打印走现有 PDF 页码/DEVMODE/GDI 路径，预览后复用缓存产物。
3. `.txt/.log` 保持估算页数与系统关联打印；不获得 Markdown 解析或转换行为。
4. Markdown 标题、段落、列表、表格、引用、围栏代码块、行内代码和代码围栏均可分页；不执行原始 HTML、不联网加载资源；源文件不变。
5. 预览失败可见原因与重试；不可用时自定义页码/双面/色彩/纸盒等能力按项目已有 PDF 能力规则呈现。
6. `cargo fmt --check`、相关 Rust 测试、`npm run lint`、`npm test`、`npm run build` 与 `node scripts/changelog-policy.mjs check` 通过。

## Architecture / 最小 owner 边界

- 文档识别：`DocumentKind::Markdown` 独立 `.md`；`DocumentKind::Text` 仅 `.txt/.log`。
- 唯一 Markdown 排版 owner：新增 `src-tauri/src/documents/markdown.rs`，使用 `pulldown-cmark` 解析 CommonMark，受限 HTML 模板；原始 HTML 转义/排除，外部 URL 不下载。相对本地图片作为嵌入资源支持与否须先通过能力探针；若不在本次可行边界，明确作为不支持引用并报告，不能绕过路径授权。
- PDF 导出：复用 Tauri 已捆绑的 WebView2 运行时和 `webview2-com` 接口，建立专用隐藏渲染 WebView，异步导出 PDF；不能导航/隐藏现有主工作区 WebView。
- 产物/分页 authority：复用 `preview.rs` 的持久 PDF 缓存与 PDF 页数/WinRT 页面预览。Markdown 转换器版本参加缓存指纹，避免模板升级后复用旧版 PDF。
- 消费者：预览继续用 `prepare_document_preview` / `PagePreviewModal`；打印时 Markdown 分支取得同一 prepared PDF 后调用现有 PDF 打印器。失败时 fail-closed，不调用关联程序。
- 队列：Markdown 入队不再填每 60 行估值；通过真实 prepare 获得 PDF 页数。纯文本探测逻辑原样留在 `probe_document_info`。

## Compatibility / 非目标

- `.txt/.log` 的打印程序、估算、单双面/纸盒/缩放限制均不变。
- 不改图片打印、不改 Office 转换和 PDF 打印 DPI 策略。
- 不实现完整浏览器 Markdown 扩展、GitHub 风格 HTML 执行、在线资源抓取、外部 Markdown 编辑器关联兼容。
- 不静默回退；本次不更改打印副本调度或全局批次超时。

## TDD Route

- Mode：`auto`；Decision：`strict`；Authority：本计划记录的 auto 决策（跨层行为、缓存 owner 与生产者/消费者合同）。
- Test posture：对 Markdown renderer 安全/格式、类型识别、前端预览合同、打印分支分别先写测试并确认失败，再做最小实现。
- WebView2 真实打印集成不能由纯单测证明；另做 Windows Tauri 构建和人工端到端 PDF/打印验证，报告运行设备未覆盖的 DPI/驱动差异。

## Change Necessity / Ripple

- Change necessity：仅修改文档不能给 Markdown 建立真实分页；在预览侧单独排版而打印继续走关联程序会造成可见分叉。最小改动涉及文档类型 owner、PDF prepare/缓存 owner、打印分派和前端预览支持。
- Ripple canonical owner：`DocumentKind` 在 Rust 与前端必须同步；Markdown 转换只属于 `documents::markdown`，PDF prepare/cache 仍属于 `documents::preview`；打印仅消费 prepare 结果。缓存版本和源文件 fingerprint 是重要失效边界。
- 退役：只退役 `.md` 对 `estimate_text_file_pages` 与系统 `printto` 的调用；`.txt/.log` 继续依赖旧文本路径。

## Tasks

### 1. Markdown parser 与 document kind（先红后绿）

文件：`src-tauri/Cargo.toml`、`Cargo.lock`、`src-tauri/src/documents/mod.rs`、新增 `src-tauri/src/documents/markdown.rs`。

- 添加 `pulldown-cmark` 直接依赖；调用受配置 Cargo registry 获取，并锁定解析器版本。
- 先添加测试：`.md` 独立识别；CommonMark 元素输出；输入中的 `<script>`/原始 HTML 不执行/不泄漏；相对与远程图片/链接的安全边界。
- 实现纯函数 Markdown→受限 HTML；内嵌 `@page` A4 纵向、固定边距与可打印样式（标题、表格、代码、长行换行）。
- 确定是否以 base64 内嵌相对本地图片；若没有安全且可测的实现，不扩大路径/安全边界，转换内容中显示可读占位或跳过该资源。

### 2. WebView2 转 PDF 与 Markdown 缓存

文件：`src-tauri/Cargo.toml`、新增 `documents/markdown.rs` 或按 owner 拆出最少渲染 helper、`documents/preview.rs`。

- 先写 cache-key/version 失效测试与 PDF page-count 主路径测试。
- 通过独立隐藏 WebView2 承载 HTML；导航完成后调用 `PrintToPdf`/stream，等待异步回调、验证输出 PDF 非空并确认页数大于零。
- 探针/集成风险：Tauri `with_webview` 在主 UI 线程回调；批次执行位于 worker 线程。必须在开始实现时确认隐藏窗口创建/关闭、COM event pump/timeout 与销毁能在现有批次执行环境工作，且不触碰主窗口。若无法成立，停止并报告确切阻塞，不引入替代浏览器进程。
- 在现有 preview cache 增加 Markdown converter schema/version 指纹，沿用原子存储、TTL、大小清理；复用已生成 PDF，预览与打印不得并行重复生成。
- 权限与信任边界：PDF prepare 命令沿用 `is_path_authorized` 后访问文件；渲染器只读取授权 Markdown 本身及经过限定/授权的本地图片（若图片支持被批准）。

### 3. 预览/打印 producer-consumer 接线

文件：`documents::preview`、`commands.rs`、`lib.rs`、`printing/job_runner.rs`、`src/api/nativeBridge.ts`、`src/domain/previewSupport.ts`、相关前端设置/预览组件与测试。

- 先增加前端预览类型、打印 dispatch、Markdown 页数 prepare 的失败测试并确认失败。
- Markdown prepare 产生 `PreparedDocumentPreview { pdf_path, page_count }`；应用启动时将 Tauri `AppHandle` 或专用 renderer context 注入 prepare 命令与打印 executor，不能使用全局活动 UI 窗口。
- 打印分支对 Markdown 请求同一 cache prepare 结果，按用户范围解析页码并调用已有 PDF 打印器；prepare 失败直接作为打印失败返回，绝不进入 `printto`。
- 前端将 Markdown 加入 `PreviewableKind`，预览状态提示区显示“正在排版 Markdown 并生成分页 PDF”；重试沿用既有状态组件。
- 自定义页码对 Markdown 在 PDF ready 之前禁用/显示探测状态；准备成功后用真实页数启用。Markdown 预览入口与设置抽屉复用当前 PagePreviewModal。
- 所有前端 `kind === 'text'` 能力判断需逐处复核；确保新增 Markdown 不被 text 的禁用规则误伤，`.txt/.log` 限制保留。

### 4. 文档、截图与验证

文件：`README.md`、`CHANGELOG.md`，真实桌面截图 `docs/screenshots/`，所有受影响测试。

- 更新格式表、预览说明、页数统计与 Markdown 打印/打印参数边界；删除 README 里过期的“Markdown 必须系统关联打印/文本一律不可预览”设计提示，仅保留确实仍适用于 `.txt/.log` 的限制。
- 更新 `[未发布]` 的新增条目。
- 启动真实 Tauri 桌面窗口，用包含多页表格、代码围栏和中文长段落的 `.md` 样本完成：队列页数→快速预览→抽屉预览→范围打印至测试目标/打印到 PDF；检查缓存复用及错误重试。保存对应真实截图。不得用浏览器 mock 截图替代桌面应用截图。
- 执行：`cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`、`cargo test --manifest-path src-tauri/Cargo.toml`、`npm run lint`、`npm test`、`npm run build`、`node scripts/changelog-policy.mjs check`。

## Failure / Stop Conditions

- 隐藏 WebView2 的创建、导航、异步完成或输出校验失败：预览/打印返回可行动错误，不走关联程序回退。
- PDF 为空、页数读取失败或 source fingerprint/cache version 不匹配：丢弃不完整缓存并明确失败/重新转换。
- 构建期间不能访问 Cargo 镜像：保留已获批工作范围，报告具体拉取错误；不改全局 Cargo 配置、不改用 Edge 路径。
- 设备级 UI 手工验收无法在本会话完成：将功能逻辑测试与运行时/截图缺口分别声明，不声称端到端通过。

## Review / Self-check

- `.txt/.log` 原行为完整保留；`.md` 的队列计数、预览与打印只有同一个 PDF authority。
- 新依赖仅 Markdown parser 与其 Windows WebView2 direct binding（已随 Tauri 锁定版本间接存在）；不引入独立 Edge、外部联网资源或 Office 要求。
- 原始 Markdown HTML 和远程资源不会执行或被自动下载；Markdown 只从应用内受限模板进行排版。
- 缓存键将来源与转换器版本一起纳入；失败路径没有隐式回退。
- README/CHANGELOG/真实截图与可观察 UI 行为同源。
