# Issue #12 处理报告

- 日期：2026-12-28
- 仓库：ws1993/PrintAssist
- Issue：https://github.com/ws1993/PrintAssist/issues/12
- 标题：[Bug] 加密 PDF 一直显示「待测」且页面预览失败：PDF 不含任何页面
- 状态：已修复关闭
- 基线版本：v1.1.0（`package.json` / `src-tauri/tauri.conf.json` 均为 1.1.0，基线提交 `6fb7c96`）

## 1. 受理与基线

- Issue 正文、标签（`bug`）、评论（无）已读；报告版本 v1.1.0 与本地工程版本一致。
- `git remote` 指向 `https://github.com/ws1993/PrintAssist.git`，为本人仓库，按默认完整六步链处理。
- 复现样本：用 PyMuPDF 生成「空用户密码 + 权限限制（禁止打印/编辑）」的 AES-256 + 对象流 PDF（`src-tauri/tests/fixtures/encrypted-empty-password.pdf`，5 页），另生成带打开密码样本 `src-tauri/tests/fixtures/user-password.pdf`（用户密码 `123456`，3 页）。
- 复现前行为（基线）：`cargo test` 107 passed；新增回归用例 `count_pdf_pages_reads_permission_restricted_encrypted_pdf` 失败，报错 `PDF 不含任何页面`，与 Issue 描述一致。

## 2. 存在性双问

### ① 存在吗：**成立**（Issue 所指根因准确）

- lopdf 0.34 载入时不自动解密：加密 PDF 的页面树位于加密对象流中，`Document::load` 返回 `Ok` 但 `get_pages()` 为空（测试 `lopdf_parses_encrypted_fixture_without_pages` 固化）。
- 修复前 `src-tauri/src/documents/pdf_load.rs:46-58` 的严格路径把空页面文档直接当成功返回。
- 修复前 `src-tauri/src/documents/pdf_load.rs:90-105` 的 `count_pdf_pages` 在 `pages == 0` 时直接 `return Err("PDF 不含任何页面")`，没有进入 `page_count_fallback`（PDFium → WinRT）。
- 消费者表现：`src-tauri/src/commands.rs:793`（修复前）探测失败被忽略 → `page_count: None` → 队列显示「待测」；`src-tauri/src/documents/preview.rs:432-437`（修复前）把同一个 `Err` 抛给界面 → 页面预览报「PDF 不含任何页面」。

### ② 还存在着吗：**已治理**

- 引入提交：`2707483`（修复：加密 PDF 页数探测、页面预览与打开密码支持（#12））
- 生效防护坐标：
  - `src-tauri/src/documents/pdf_load.rs:61` `load_pdf_lenient`：严格路径 0 页视为载入失败，继续走 `%%EOF` 恢复与兜底。
  - `src-tauri/src/documents/pdf_load.rs:121` `count_pdf_pages(path, password)`：`pages` 语义需经 PDFium 兜底；加密文件即使 lopdf 能数页也会让 PDFium 校验密码。
  - `src-tauri/src/documents/pdf_load.rs:162` `page_count_fallback`：PDFium 成功即 `page_range_supported: true`（打印端按 PDFium 流式渲染所选页码）。
  - 带打开密码支持：`src-tauri/src/documents/pdfium.rs:294`（密码传入 `FPDF_LoadMemDocument`，316 行按错误码 4 区分 `PDF_PASSWORD_REQUIRED` / `PDF_PASSWORD_INVALID`）、`commands.rs:769`、`preview.rs:71/448`、`pdf_print.rs:41`、`src/features/settings/PdfPasswordPrompt.tsx:35`。
- 锁定测试：
  - `count_pdf_pages_reads_permission_restricted_encrypted_pdf`
  - `preview_renders_permission_restricted_encrypted_pdf`
  - `lopdf_parses_encrypted_fixture_without_pages`
  - `count_pdf_pages_requires_password_for_protected_pdf`
  - `count_pdf_pages_reports_invalid_password_for_wrong_password`
  - `count_pdf_pages_reads_protected_pdf_with_correct_password`
  - `preview_renders_protected_pdf_only_with_password`

### 结论（四选一）

| 条目 | 结论 |
|---|---|
| 空密码权限限制 PDF 探测/预览报「PDF 不含任何页面」 | **成立**（根因定位准确） |

## 3. 价值闸

非功能请求，不适用。

## 4. 定级、最小修复与验证

- 定级：**一般缺陷（中）**。可达性中（常见 PDF 导出器默认加密 + 对象流）；后果中（该类 PDF 无法看到页数、无法预览，但打印链路原本走 PDFium，未损坏文件）；可恢复（用户可另存无加密 PDF 绕过）；影响面：所有遇到该类 PDF 的用户。非阻断性崩溃/数据损坏，故不升为严重。
- 最小改动：
  1. `load_pdf_lenient` 零页视为失败 → 进入既有 PDFium/WinRT 兜底；
  2. PDFium 兜底支持页码范围；PDFium 分支错误码 4 直接上抛密码标记；
  3. 由 Issue 后续确认的扩展需求：给加密 PDF 全链路增加打开密码支持（探测/预览准备/预览渲染/打印），密码只保存在会话内存。
- 副作用五问：
  - 误拦正常路径：普通 PDF 仍走 lopdf 严格路径；只有 `is_encrypted()` 且 PDFium 可用时多一次校验。
  - 跨会话状态残留：密码保存在 React 队列条目内存，不写本地存储/日志/磁盘，清空队列或关闭应用即失效。
  - 边界值：密码为空字符串按未提供处理；含 NUL 字符的密码返回 `PDF_PASSWORD_INVALID`。
  - 契约兼容：`probe_document_info` / `prepare_document_preview` / `render_document_preview_page` 新增可选 `password` 参数；`PrintQueueItemPayload.password` 默认 `None` 且序列化时省略，旧调用方不受影响。
  - 未覆盖入口：队列探测阶段取消密码后直接「开始打印」会以可读文案失败（不卡整批），先预览输入密码后可正常打印；缺少 `pdfium.dll` 的环境明确拒绝带密码文件（WinRT 兜底不支持密码）。
- 验证：
  - `cargo test`：修复前 107 passed（1 条新用例红）→ 修复后 **111 passed / 0 failed / 1 ignored**。
  - `cargo fmt --check`：通过。
  - `npm run lint`（tsc + UI 机检 99 文件）：0 违规。
  - `npm test`：**233 passed**（含新增 `set_item_pdf_password` reducer 用例）。
  - `npm run build`：通过。
  - 同一输入前后行为差异：`encrypted-empty-password.pdf` 由「Err PDF 不含任何页面」变为「计数 5 页、可渲染预览第 1 页」；`user-password.pdf` 无密码 → `PDF_PASSWORD_REQUIRED`、错密码 → `PDF_PASSWORD_INVALID`、密码 `123456` → 3 页且渲染成功。

## 5. 带坐标回帖

回帖见 Issue #12 评论（附修复提交、根因与测试坐标）。

## 6. 关闭决策

**已修复关闭**（先回帖后关闭）。

## 7. 交付坐标

- 修复提交：`2707483`（main）
- 新增测试样本：`src-tauri/tests/fixtures/encrypted-empty-password.pdf`、`src-tauri/tests/fixtures/user-password.pdf`
- 新增锁定测试（Rust）：`documents::pdf_load::tests::*` 中 7 条加密 PDF 用例（见第 2 节）
- 新增前端用例：`queueReducer.test.ts` 的 `stores and clears the PDF open password in memory`
- 发布说明：`CHANGELOG.md` 未发布段已同步（“修复”与“新增”各一条），随下个版本发布。

