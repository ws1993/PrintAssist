# PrintAssist 全面重构 · 阶段一评估与方案（未改代码）

日期：2026-12-29　　基线：`72c4d72`（v1.2.1，main）　　性质：阶段一评估，**未修改任何源码**
模板来源：`prompt-vault` 模板 11《长程项目重构提示词（100 倍目标 · 第一性原理重写）》

> 模板里的「100 倍 / 内存 -70% / 启动 -90% / 速度 +200%」是**思维撬棍**，不是交付承诺。
> 本文先用实测数据确认项目真实起点，再自定主指标与度量口径，给出有证据、有收益评估、有验证方法、有风险预案的方案。

---

## 1. 实测基线（2026-12-29，本机）

### 1.1 运行性能（`src-tauri/target/release/print-assist.exe`，12.47 MB）

| 指标 | 实测值 | 测法 |
| :--- | :--- | :--- |
| 冷启动（进程启动 → 主窗口可见） | **2955 ms**（首测，3032 累计含 2s 观察） | `Start-Process` + 轮询 `MainWindowHandle` |
| 热启动（紧随其后的 3 次） | **125 / 127 / 256 ms** | 同上，间隔 800 ms |
| 空载工作集内存 | **46.7 ~ 47.1 MB** | 主窗口就绪后 2 s 读 `WorkingSet64` |
| 空载私有内存 | **13.9 ~ 14.0 MB** | 同上 `PrivateMemorySize64` |
| 前端构建耗时 | **11.8 s**（rsbuild 报 built in 6.16 s） | `npm run build` |
| 前端产物 | **918.2 KB / gzip 281.9 KB**；主包 `index` 177.6 KB + `lib-react` 189.0 KB + antd 块 456.8 KB + CSS 72.6 KB | 同上 |

结论：这台机器上**热启动与内存已经是优秀水平**（Tauri + WebView2），冷启动的 ~3 s 主要是 Windows 文件缓存 + WebView2 首次初始化，不是项目代码能单独吃掉 90% 的部分。因此不把「启动 -90% / 内存 -70%」设为承诺，而是作为持续观察的护栏指标。

### 1.2 代码与质量基线

| 维度 | 实测 |
| :--- | :--- |
| 前端源码 | 101 个文件 / 18,245 行（TS/TSX/CSS），非测试 TS/TSX 64 个；`any` 0 处、`console.log` 0 处、TODO/FIXME 0 处 |
| Rust 源码 | 39 个文件 / 14,971 行；`#[tauri::command]` 25 个；`unsafe` 172 处、`.expect(` 126 处、`.unwrap()` 14 处 |
| 全局 CSS | 8 个文件 / 4,006 行 / 92 KB（`modals.css` 1,286 行、`queue.css` 1,021 行） |
| 前端单测 | 29 个文件 / **237 条全部通过**，耗时 47.9 s（vitest 环境启动占大头） |
| Rust 测试 | `#[test]` / `#[cfg(test)]` 共 158 处（23 个内联测试模块） |
| 静态检查 | `tsc --noEmit` 0 错；UI 规则机检 101 个源文件 0 违规；`capabilities:check` 一致；**clippy 47 条告警**（21 条 `needless_borrow`、若干 `too_many_arguments`） |
| 依赖规模 | Cargo.lock 560 个包；node_modules 338 MB / 111 个顶层目录 |
| 仓库卫生 | 根目录有 3 个被 `.gitignore` 忽略但仍在盘上的残留：`verify-final.json`、`probe-verify.json`、`proc-check.txt`（0 B）；`prototypes/` 6 个文件约 250 KB 已跟踪；`src-tauri/tests/fixtures/` 有 3 个未跟踪的重复 PDF（「副本(2)(3)」） |
| 历史性能调研 | `docs/research/2026-12-12-office-preview-performance.md`：Excel 6000×8 冷转 6.43 s（CreateObject 2.01 s + Export 4.16 s）；Word/Excel/PPT CreateObject 1.88–2.49 s |

> 复核：该调研里的 P0-A（持久缓存）/ P0-C（PdfDocument 句柄池）在后继版本**已落地**（`preview.rs` 现有 7 天 TTL + 512 MB 上限 + `PDF_DOC_POOL` 容量 4）。因此不能把旧方案原样再提一遍，剩下的真瓶颈是 **Office COM 每次冷启 ~2 s** 与 **打印路径不复用预览产物**。

### 1.3 结构热点（按体量，证据在文件行数）

| 位置 | 体量 | 问题形态 |
| :--- | ---: | :--- |
| `src-tauri/src/mcp.rs` | 2,463 行 | 一个文件里混了 HTTP/1.1 解析、JSON-RPC 路由、计划生成、排序、设置校验、4 个工具处理器与内联测试 |
| `src-tauri/src/documents/xlsx_wps.rs` | 1,384 行 | WPS `.et` 解析 + `DISPIMG` 单元格图提取 + 导出 |
| `src-tauri/src/commands.rs` | 954 行 | 25 个 Tauri 命令集中一处 |
| `src-tauri/src/documents/preview.rs` | 927 行 | 磁盘缓存 + 清理 + 指纹 + WinRT 渲染 + 句柄池 + 测试 |
| `src/features/about/AboutModal.tsx` | 936 行 / 37.7 KB | 单个弹窗组件承载三个导航分栏全部逻辑 |
| `src/styles/modals.css` / `queue.css` | 1,286 / 1,021 行 | 全局作用域样式，无分文件作用域 |
| `src/app/usePrintExecution.ts` | 18.4 KB | payload 构造（单文件/批量）纯逻辑混在 hook 内，难单独测试 |

---

## 2. 主目标与度量口径（阶段一定稿建议）

**主目标**：以「用户可感知的端到端延迟」为主指标，把 PrintAssist 从"功能可用"提升到"大文件批量场景无感"。

| 优先级 | 指标 | 口径（固定测法） | 基线 | 阶段目标（务实） |
| :---: | :--- | :--- | :--- | :--- |
| 主 | 大文件（≥100 页）**二次预览**时间（应用重启后） | 固定样本 xlsx 101 页，重启后打开预览 → 首屏可见 | 待埋点实测（预计接近首次，即 10–30 s 量级） | ≤ 1 s |
| 主 | **预览后再打印**同一文件总耗时 | 与「直接打印」对比 | 预览后打印会再次转换（代码事实） | 与直接打印一致（复用产物） |
| 主 | 连续预览多个 Office 文件平均转换耗时 | 5 个不同文件首次打开 | 每次含 ~2 s COM 冷启 | -30% ~ -50%（常驻 worker） |
| 护栏 | 冷启动 / 热启动 | 10 次取中位数 | 2955 ms / 125–256 ms | 不退化 |
| 护栏 | 空载工作集内存 | 启动后 2 s | 47 MB | 不超 60 MB |
| 护栏 | 前端构建耗时 / 产物体积 | `npm run build` | 11.8 s / 918 KB（282 KB gzip） | 构建 ≤ 8 s，产物不增 |
| 护栏 | 回归安全 | 前端 237 + Rust 测试 + clippy + UI 机检 | 237 绿 / 47 clippy 警告 | 测试只增不减，clippy 0，UI 0 违规 |
| 护栏 | 工程健康 | clippy 告警、最大文件行数、死文件 | 47 / 2463 / 3 | 0 / ≤ 800 / 0 |

诚实说明：不承诺「100 倍」，也不承诺「启动 -90%」——冷启动受 OS/WebView2 主导，可压缩空间有限。真正的数量级收益在**Office 转换的"少算一遍"**。

---

## 3. 方案（分阶段，每阶段独立可回滚）

> 每个阶段结束都必须过 §4 的回归门；任一阶段出现回退即停下修，不带病前进。
> 动手前先建分支 `refactor/full-rewrite` 并打 tag `v1.2.1-rollback`（模板要求"使用前请备份，请git"）。

### Phase 0 · 埋点与基准固化（不改行为）

| 内容 | 证据/理由 |
| :--- | :--- |
| 固化 `scripts/bench/`：启动/内存 10 次取中位脚本、前端构建体积门、大文件预览计时脚本 | 当前所有性能数字都是本文临时手测，没有可复跑的基线 |
| 在 `prepare_document_preview`（缓存命中/未命中/转换耗时）、`render_page`（加载/渲染耗时）、打印链路打结构化耗时日志 | 旧调研 §5 已建议但未见落地证据；没有它无法证明后续收益 |
| 固定样本：101 页 xlsx（本机 TEMP 有 33.4 MB 产物来源）、≥150 页 docx | 旧调研明确提出库内无 Office 样本 |
| 保存现有 6 张 UI 截图为"重构前"基线 | `docs/screenshots/` 已具备 |

**收益**：为后续每一阶段提供可对比的实测数据，避免"优化了但说不清"。**风险**：埋点日志增加 IO → 限流/仅调试级别。

### Phase 1 · 工程基线清理（行为不变，零风险收益）

| 内容 | 证据 |
| :--- | :--- |
| clippy 47 条清零（机械修为主：`needless_borrow` 21 条、`div_ceil` 3 条、`too_many_arguments` 拆参数结构体） | 实测 47 条 |
| 清理根目录 3 个残留文件、未跟踪重复 PDF fixture、评估 `prototypes/` 归档 | 实测存在，`.gitignore` 已忽略其中 3 个 |
| 拆分超大文件（纯提取、不改逻辑）：`mcp.rs` → `mcp/{server,http,jsonrpc,planner,ordering,validation,tools}.rs`；`xlsx_wps.rs`、`commands.rs`、`preview.rs` 按职责拆；`AboutModal.tsx` 三个分栏拆子组件；`usePrintExecution` 的 payload 构造下沉 `src/domain/` 并补单测 | 行数证据见 §1.3 |
| 评估依赖裁剪（如 `tauri-runtime`/`tauri-runtime-wry` 是否存在冗余直依赖；`Cargo.lock` 560 包） | 需 `cargo tree` 复核，未确认前不删 |

**收益**：可维护性、可测性；为 Phase 2 改打印/预览链路降低风险。**风险**：纯搬迁引入隐性改动 → 每拆一个文件跑一次全量测试 + `cargo test`。

### Phase 2 · 性能与架构（模板主目标所在）

| 项 | 做法 | 预期收益（估算，需 Phase 0 实测确认） | 风险 |
| :--- | :--- | :--- | :--- |
| **P2-1 打印复用预览产物** | `job_runner` 打印前按同一指纹查 `preview_cache`，命中直接走 GDI；校验 Excel 选项/缩放一致 | 先预览再打印：省掉一次完整 Office→PDF 转换（大表 10–30 s 量级） | 参数不一致打错版面 → 指纹必须包含全部影响版面的参数 |
| **P2-2 Office 常驻转换 worker** | 独立线程/进程持有 COM 实例，空闲 5–10 min 自动 Quit；心跳探活 + 超时重建 + 回退一次一实例 | 每次转换省 1.9–2.5 s（实测 CreateObject） | Office COM STA 线程模型、用户手动关 Office、僵死 → 需超时与降级 |
| **P2-3 PDF 页数缓存** | `(路径, size, mtime) → 页数/是否支持转换`，持久化 | PDF 每次 prepare 不再跑 lopdf 全量解析 | 低；文件变更即失效 |
| **P2-4 前端按需加载** | `AboutModal` / 全局设置 / 更新弹窗动态 import；antd 块按需 | 主包减小、首屏解析更快；本地加载场景收益有限，**低优先** | 低 |
| **P2-5 内存与资源泄漏排查** | 预览缓存 512 MB 上限已有；检查句柄池/图片解码/日志缓冲 | 保持护栏不退化 | 低 |

**收益量级判断**：P2-1 + P2-2 是大文件场景里**唯一有数量级意义**的两项（把"每次都要重算"变成"一次算完反复用"）；其余是锦上添花。

### Phase 3 · UI/UX 推倒重做（有边界）

- 已有三套原型 `prototypes/direction-{a,b,c}` 与 `next-gen`，先与用户确认选定方向，不擅自选型。
- 现状基线：Ant Design 6.5 + lucide-react + 全局 CSS 4,006 行；`docs/design-system.md` 与 `npm run ui:check`（8 条硬规则，当前 0 违规）必须继续通过。
- 动手前先读 `docs/design-system.md`、`docs/desktop-tool-ui-rules.md`、`AGENTS.md` 的 UI 强制流程；UI 改动同步更新 `README.md` 与 `docs/screenshots/`。
- 保持项目现有约束：仅 lucide-react 图标、颜色/圆角走 `var(--*)` Token、不引入第二套组件库。

**风险**：UI 重构最易造成功能回退 → 以 237 条前端测试 + 手工清单 + 截图对比兜底。

### 迭代轮次（按模板：首轮后最多再 2 轮）

每轮只针对 Phase 0 测出的当前瓶颈换方案挑战，保留通过回归测试的最优版本；每轮产出同口径实测对比表。

---

## 4. 验证方法（每阶段必过）

1. **自动门**：`npm run lint`（tsc + UI 规则 0 违规）、`npm test`（≥237 全绿）、`cargo test --manifest-path src-tauri/Cargo.toml`、`cargo clippy --all-targets`（目标 0 警告）、`npm run build`、`npm run capabilities:check`。
2. **性能门**：Phase 0 固化脚本同机复测，产出同等条件对比表；**禁止编造数据**，未测项如实标注。
3. **真机打印清单**（Phase 2 必须）：PDF / Word / Excel / PPT / 图片 各至少 1 份，覆盖颜色、双面、份数、自定义页码、失败重试、暂停继续；无打印机时至少验证到"生成打印任务不报错"。
4. **UI 对比**：重构前后同尺寸窗口截图对比（`docs/screenshots/` 6 张为"前"）。
5. **MCP 契约**：`capabilities:check` + MCP `probe`/`capabilities`/`prepare_print` 冒烟。

---

## 5. 风险预案

| 风险 | 影响 | 预案 |
| :--- | :--- | :--- |
| 打印链路回归（GDI/驱动/Office COM） | 核心功能失效 | 分支开发 + tag 回滚；每阶段真机清单；打印相关改动单独提交 |
| 用户数据（设置文件、`mcp-settings.json`、预览缓存、日志）**属模板第 1 条例外** | 升级后设置丢失 | 任何 schema 变更提供迁移与回滚方案；缓存目录带版本号，升级整体作废即可 |
| Office worker 僵死/被用户关闭 | 预览永久卡住 | 心跳 + 超时重建 + 回退"一次一实例" |
| WinRT `PdfDocument` 跨线程复用 | 崩溃 | 保持单渲染线程内加锁串行，mtime 变化即废弃 |
| 大文件拆模块引入隐性回归 | 难以定位 | 单文件一提交，先测后拆 |
| UI 推倒重做超范围 | 工期失控 | 方向先经用户确认；以设计系统与 ui:check 为硬边界 |
| 依赖裁剪 | 构建失败 | 仅 `cargo tree` 证实冗余后删，逐项跑构建 |

---

## 6. 待用户确认的事项（确认后才进入阶段二）

1. **范围**：四阶段全做（清理 → 性能 → UI），还是先做 Phase 0–2（性能/架构），UI 单独排期？
2. **UI 方向**：原型里的 A/B/C/next-gen 选哪套，还是重新做方向初稿？
3. **Phase 2 打印相关改动**：是否有真机打印机可做验收？
4. **基线版本**：以当前 `main@72c4d72` 打 tag 作为回滚点是否同意？

---

## 7. 阶段二执行记录（2026-12-29，分支 `refactor/full-rewrite`）

> 回滚基线：tag `pre-refactor-2026-12-29`（= `72c4d72`）。用户确认范围：阶段 0–2，UI 单独排期。

### 7.1 现状修正

- **打印复用预览产物已存在**：`printing/job_runner.rs` 通过 `documents::preview::get_or_convert_office_pdf` 取 PDF，走同一持久缓存。§1.3/§3 中"预览后再打印会再次转换"的描述作废，不再作为待做项。
- 预览磁盘缓存（7 天 TTL / 512 MB）、`PdfDocument` 句柄池均已在基线版本存在。

### 7.2 已完成

| 项 | 内容 | 验证 |
| :--- | :--- | :--- |
| 阶段 0 基准工装 | 新增 `scripts/bench/measure-startup.ps1`、`measure-build.ps1`、`README.md` | 两脚本实跑通过 |
| 阶段 0 埋点 | `preview.rs`：缓存命中（内存/磁盘/锁后）、`preview-miss convert_ms/total_ms`、`pdf-page-count`、`preview-render`；`job_runner.rs`：`print-office-pdf` | `cargo test` 通过 |
| 阶段 1 clippy | 47 条告警 → **0**（自动修复 37 条 + 手工处理 10 条：类型别名、`enumerate` 计数器、`too_many_arguments` 标注） | `cargo clippy --all-targets` 0 |
| 阶段 1 清理 | 删除 3 个与 `user-password.pdf` 哈希相同的未跟踪副本 PDF、根目录 3 个忽略残留文件 | `git status` |
| 阶段 1 拆分 | `mcp.rs` 的 HTTP 传输层拆到 `src-tauri/src/mcp/http.rs` | 编译 + 测试通过 |
| 阶段 2 PDF 页数缓存 | `preview.rs` 新增 `PDF_PAGE_COUNT_CACHE`（键 = 路径 + 大小 + mtime + 密码，容量 128，超限清空），并补单测 | 新增 1 条测试通过（Rust 133 条） |

### 7.3 未完成 / 后续

| 项 | 状态 | 原因 |
| :--- | :--- | :--- |
| `mcp.rs` 计划/工具子模块继续拆分；`xlsx_wps.rs`、`commands.rs` 拆分 | 未做 | 本轮只拆出 HTTP 层；其余需逐模块搬移与可见性调整，留待下一轮 |
| UI 文件拆分（`AboutModal.tsx`、CSS） | 不在本轮范围 | 用户已确认 UI 单独排期 |
| P2-2 Office 常驻转换 worker | 未实现 | 需真机 Office 与打印设备验收；待先用阶段 0 日志量化 `preview-miss convert_ms` 收益后再实施 |
| 前端按需加载（P2-4） | 未做 | 本地加载场景收益低，低优先 |

### 7.4 重构后实测（2026-12-29，release 重建后）

| 指标 | 基线 | 重构后 |
| :--- | :--- | :--- |
| 启动到主窗口（5 次） | 冷 2955 ms / 热 125–256 ms | 冷 367 ms / 热 123–134 ms（中位 127.5 ms） |
| 空载工作集 | 46.7–47.1 MB | 38.2–38.4 MB |
| 空载私有内存 | 13.9–14.0 MB | 10.7–10.9 MB |
| 前端单测 | 237 通过 | 237 通过 |
| 前端构建 | 918.2 KB | 908.2 KB（gzip 273.5 KB，1.4 s 增量构建） |
| Rust 测试 | 132 通过 | 133 通过（新增页数缓存键测试） |
| clippy 告警 | 47 | 0 |
| UI 规则机检 | 0 违规 | 0 违规 |

> 说明：启动/内存为同机连续测量，冷启动受系统缓存影响波动大；release exe 由 12.47 MB 变为 13.78 MB，原因是本次用 `cargo build --release` 直接构建未经过 NSIS 打包侧的 strip 处理，不能据此判断体积回归。
