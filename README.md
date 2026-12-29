<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/banner-light.svg" />
  <img alt="PrintAssist — Windows 批量文件打印助手" src="./docs/assets/banner-light.svg" width="100%" />
</picture>

<br />
<br />

**面向 Windows 的批量文件打印控制桌面应用**  
参考 Print Conductor 任务流设计，提供多入口追加队列、逐页真实预览、打印机硬件能力校验与失败隔离重试。

<p>
  <a href="https://github.com/ws1993/PrintAssist/actions/workflows/ci.yml">
    <img src="https://github.com/ws1993/PrintAssist/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" />
  </a>
  <a href="https://github.com/ws1993/PrintAssist/actions/workflows/release.yml">
    <img src="https://github.com/ws1993/PrintAssist/actions/workflows/release.yml/badge.svg" alt="Release" />
  </a>
  <a href="https://github.com/ws1993/PrintAssist/stargazers">
    <img src="https://img.shields.io/github/stars/ws1993/PrintAssist" alt="Stars" />
  </a>
  <a href="https://github.com/ws1993/PrintAssist/releases">
    <img src="https://img.shields.io/github/downloads/ws1993/PrintAssist/total" alt="Downloads" />
  </a>
  <a href="https://github.com/ws1993/PrintAssist/releases">
    <img src="https://img.shields.io/badge/platform-Windows-0078D4" alt="Platform" />
  </a>
  <a href="https://polyformproject.org/licenses/noncommercial/1.0.0/">
    <img src="https://img.shields.io/badge/license-Noncommercial-blue" alt="License" />
  </a>
</p>

<p>
  <a href="https://github.com/ws1993/PrintAssist/releases"><b>下载安装包 (Releases)</b></a>
  &nbsp;·&nbsp;
  <a href="#核心亮点">核心亮点</a>
  &nbsp;·&nbsp;
  <a href="#界面导览">界面导览</a>
  &nbsp;·&nbsp;
  <a href="#支持格式与预览">支持格式与预览</a>
  &nbsp;·&nbsp;
  <a href="#重要限制">重要限制</a>
  &nbsp;·&nbsp;
  <a href="#开发构建">开发构建</a>
</p>

<br />

<img src="./docs/screenshots/main-workspace.png" alt="PrintAssist 主工作台" width="96%" />

</div>

---

## 核心亮点

- **多入口追加队列，单实例不覆盖**：支持拖放文件/文件夹、页面内选择、Windows 资源管理器经典右键菜单（可一次多选多个文件或文件夹）、右键“发送到”及命令行参数。二次启动自动把文件追加到已运行窗口，内存队列重启清空。
- **公共默认 + 单文件覆盖 + 批量控制**：左侧统一配置色彩、单双面/装订、纸张来源、页面缩放与份数；队列行内点击芯片即可就地微调（并支持一键恢复默认继承）；右侧抽屉支持单文件独立覆盖与自定义页码（`1,3,5-8` / 奇偶页）；勾选文件后（支持 `Shift` 连选）可一键批量应用各类打印参数。
- **逐页真实渲染预览**：内置行内 `👁` 快速预览弹窗（单页舞台 + 左侧缩略图栏）与单文件抽屉缩略图网格；PDF 预览与打印统一基于内置 PDFium 引擎渲染（完整支持电子签章、图章批注与表单域外观，无需逐个认证电子章），所见即所得，按物理页码直观勾选需要打印的页面。
- **PDF 页数探测韧性**：末尾 xref 段损坏、尾部多余字节，以及空密码即可打开但带权限限制的加密 PDF，都能读出真实页数、正常预览并支持页码筛选；带打开密码的 PDF 在加入队列、预览或打印时会弹出密码输入框，输入正确密码后同样可用（密码仅保存在本次运行内存中）；当只能取到页数、无法提取页面时，界面直接禁用自定义页码，而不是等到打印时才失败。
- **Win32 硬件能力实测校验**：直接枚举系统打印机、默认状态、在线/离线状态以及彩色、双面、纸盒真实能力；下发前按能力严格校验，不支持即阻止，不静默降级，并支持中途切换设备。
- **自然排序、手动装订与失败重试**：默认按文件名自然排序（与资源管理器一致），拖入即自动归位；可切到拖入顺序／修改时间／创建时间，或拖拽行首手柄定序；单项失败不阻断整批，支持**仅重试失败项**与**重新打印已成功项（二次确认）**；连打途中可暂停、继续或停止，单份 3 分钟无响应自动暂停整批并提示（该份可能仍在后台打印，重试前先确认结果）。
- **内建更新与网络代理**：自动检查 GitHub Release 最新稳定版（展示本次更新说明与安装包体积）并下载安装（带进度事件与网页兜底）；支持系统代理 / 直连 / 自定义代理三态配置（仅用于更新，不影响本地打印）。

---

## 快速上手

1. 前往 [GitHub Releases](https://github.com/ws1993/PrintAssist/releases) 下载最新的 Windows NSIS 安装包并完成安装（自动注册资源管理器经典右键菜单与“发送到”快捷方式；升级安装时默认直接覆盖安装，不先卸载旧版本）。
2. 通过拖放、界面按钮或右键菜单将待打印文件追加至队列，在左侧确认目标打印机与默认参数。
3. 如需针对单个文件调整页码或预览内容，点击行内设置或 `👁` 预览，确认后点击**开始打印**。

---

## 界面导览

生产界面采用“明亮精密工作台”三栏布局：左侧为「文件入口 / 打印设备 / 公共设置」，右侧为队列工作区，单文件高级设置以右侧抽屉形式展开。

### 1. 主工作台

上方首屏截图展示完整工作台结构：

- **顶栏**：批次与设备概览（如 `6 个文件已就绪 | FUJI XEROX DocuCentre SC2020 (在线)`）、操作指南、代理设置、检查更新、关于。
- **01 / 文件入口**：支持文件与文件夹拖放（追加语义，标注已支持格式），下方提供「选择文件」「选择文件夹」。
- **02 / 打印设备**：显示默认标记、在线/就绪/离线状态及实测能力徽章（彩色打印、双面翻转），支持「切换设备」；选择器右侧提供行内刷新按钮，点击后图标旋转并重新枚举系统打印机，完成后提示发现数量。
- **03 / 公共设置**：色彩模式、单双面与装订、纸张来源、整批打印份数；此处保存的是**用户意图**，不掺入按设备能力的降级结果。
- **队列工具条与表格**：提供已选项计数、批量设置/删除、排序与重排、文件数与页数汇总、清空与开始打印；行内支持点击色彩/单双面芯片就地切换，打印顺序由行首手柄拖拽控制。打印完成后工具栏下方显示内联结果条：汇总成功/失败/跳过，支持展开失败原因、仅重试失败项、重新打印已成功项（二次确认）与清空列表。

### 2. 单文件高级设置与逐页预览

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>单文件高级设置抽屉</b></p>
      <img src="./docs/screenshots/file-settings.png" alt="单文件高级设置" width="100%" />
      <ul>
        <li>在队列右侧展开，保持队列上下文可见；顶部提供文件信息与「保存设置」「打印选中页」「取消」。</li>
        <li>覆盖开关未开启的项自动继承公共默认值，开启后仅覆盖独立项。</li>
        <li><b>页码范围</b>：支持全部页 / 仅奇数页 / 仅偶数页 / 自定义表达式（如 <code>1,3,5-8</code>，1 起计、去重升序、越界校验），配合「全部 / 清空 / 反选」与已选页数统计。</li>
        <li><b>真实缩略图网格</b>：按物理页码渲染，点击卡片勾选/取消，放大后可直接「选择此页」。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>行内 👁 快速预览弹窗</b></p>
      <img src="./docs/screenshots/preview-page-rail.png" alt="预览弹窗的左侧缩略图栏" width="100%" />
      <ul>
        <li><b>单页舞台 + 左侧缩略图栏</b>：点击缩略图跳页（蓝边高亮），翻页时自动滚动跟随；点击栏头 <code>«</code> 可收起为 34px 窄轨，按可视区 <code>IntersectionObserver</code> 懒加载，失败支持单页重试。</li>
        <li><b>内联翻页</b>：顶部 <code>页码：[12] / 22 ‹ ›</code> 支持回车直达（越界自动钳制）及键盘 <code>←</code> / <code>→</code> / <code>PageUp</code> / <code>PageDown</code> 连翻。</li>
        <li><b>右下角浮动缩放</b>：滚页时固定不动，支持 <code>−/+</code> 按 25% 步进（50%–200%）及 <code>⤢</code> 一键还原 100%。</li>
      </ul>
    </td>
  </tr>
</table>

### 3. 批量设置、代理与内置指南

<table>
  <tr>
    <td width="33%" valign="top">
      <p align="center"><b>批量设置</b></p>
      <img src="./docs/screenshots/batch-settings.png" alt="批量设置" width="100%" />
      <p>勾选文件后点亮（支持 Shift 区间连选），标题标明已选数量，支持一次性批量应用页码范围、色彩、单双面、进纸盒、页面缩放、Excel/PPT 版面与份数，或带确认保护地批量移除；批量双面仅对真正支持双面下发的文件生效。</p>
    </td>
    <td width="33%" valign="top">
      <p align="center"><b>代理设置</b></p>
      <img src="./docs/screenshots/proxy-settings.png" alt="代理设置" width="100%" />
      <p>支持系统代理 / 不使用代理（直连） / 自定义代理（<code>http</code>、<code>https</code>、<code>socks</code>，可选认证）。代理<b>仅用于检查更新</b>，不影响打印机枚举与打印。</p>
    </td>
    <td width="33%" valign="top">
      <p align="center"><b>常用操作指南</b></p>
      <img src="./docs/screenshots/operation-guide.png" alt="常用操作指南" width="100%" />
      <p>内置四条高频操作说明：文件追加、快捷微调、批量控制、装订顺序与重排规则，提供界面内自解释入口。</p>
    </td>
  </tr>
</table>

### 4. 关于与系统设置

<p align="center"><img src="./docs/screenshots/about-modal.png" alt="关于与系统设置弹窗" width="76%" /></p>

- **左侧导航分栏**：按职责拆分为「概览与关于」「MCP 服务」「日志与反馈」三栏，左侧边栏常驻应用版本与「检查更新」入口，并在「MCP 服务」旁透出实时运行状态圆点；详细规则统一收纳进 `ⓘ` 与底部特性胶囊悬浮卡片，不打断浏览流。
- **概览与关于**：展示版本与当前打印机/系统摘要、「更新日志」、GitHub 仓库 / 问题反馈 / 版本发布入口，以及精简后的「本地与联网」声明、非商业使用许可（PolyForm Noncommercial 1.0.0）与 `LICENSE` / `THIRD-PARTY-NOTICES.md` 链接。
- **MCP 服务**：区分展示「运行中 / 已停止 / 启动中 / 启动失败」四种状态（图标 + 徽章 + 原因文案），支持一键启动/停止、修改监听端口（`1024–65535`，默认 `38471`，支持回车应用与一键恢复默认）与复制服务地址；开关状态与端口自动持久化，若设置了 `PRINTASSIST_MCP_PORT` 环境变量则诚实禁用端口输入并标明原因。
- **日志与反馈**：支持 14 / 30 / 90 / 180 天保留时长切换、50 MB 总量占用进度条与路径查看、一键导出 zip 日志包（日志文件 + 版本与环境诊断信息，不含文档正文），以及「复制诊断信息」与「新建 Issue」排障闭环。

---

## 支持格式与预览

预览链路为「先将文档准备为 PDF，再由 Windows WinRT `PdfDocument` 按页渲染为 PNG」，因此能否预览取决于能否转换为 PDF，而非能否打印。不支持预览的类型在队列行内不渲染 `👁` 按钮，改为只读的「不可预览」标记（悬停查看原因）。

| 类型 | 支持扩展名 | 可预览 | 打印与预览实现说明 |
| :--- | :--- | :---: | :--- |
| **PDF** | `.pdf` | ✅ | 进程内 WinRT/D2D 按页流式光栅化 + GDI 打印（内存峰值恒定单页级，自定义页码直接按页号跳渲无需生成临时切片 PDF；`DEVMODEW.dmColor` 与像素灰度化双重保障黑白/彩色准确输出）；预览复用 `PdfDocument` 句柄池与本地磁盘位图缓存 |
| **Word** | `.doc` `.docx` | ✅ | 本机 Office COM 将文档转为 PDF，再走统一 GDI 打印链路（颜色、双面、纸盒、缩放与自定义页码均在该链路生效）；转 PDF 失败时明确报错，不回退关联程序；转换产物与缩略图跨进程持久缓存（7 天 / 512MB LRU），预览与打印共享同一缓存产物 |
| **Excel** | `.xls` `.xlsx` `.et` | ✅ | 支持 WPS 表格（`.et`）与 WPS「嵌入单元格图片」（`DISPIMG`）：导出前自动转换为标准图片，不再丢图或显示公式文本；支持工作表源级缩放（所有列一页/整表一页/所有行一页）与方向覆盖；转 PDF 后走统一 GDI 打印链路，颜色等参数严格按设置下发；转换产物跨进程持久缓存，预览后再打印直接秒级复用 |
| **PowerPoint** | `.ppt` `.pptx` | ✅ | 支持每页 1 张或每页 2 张讲义拼版（客户端流式双格拼版，纸张统计自动折算）；转 PDF 后走统一 GDI 打印链路；转换产物跨进程持久缓存并供打印复用 |
| **图片** | `.png` `.jpg` `.jpeg` `.jpe` `.jfif` `.bmp` `.dib` `.tif` `.tiff` `.gif` `.webp` `.ico` `.heic` `.heif` `.avif` `.emf` `.wmf` | ❌ | 原生 GDI 位图打印，保持源方向；页面缩放支持「实际大小」按图片 DPI 元数据 1:1 输出（元数据缺失或非法时按 96 DPI）与「仅缩小超幅页」，默认「适合页面」按比例铺满纸张（HEIC/AVIF 等依赖系统编解码器）；不产出分页结果，暂不走 PDF 预览通道 |
| **文本** | `.txt` `.log` | ❌ | 应用内按 A4 版式排版成分页 PDF 后打印（原文转义并保留换行与空白），颜色、双面、纸盒、页面缩放与自定义页码均走统一的 PDF→GDI 链路；暂不提供逐页预览 |
| **Markdown** | `.md` | ✅ | 应用内按 A4 版式排版成分页 PDF，预览与打印共用同一份产物，因此预览到的分页就是打印的分页；原始 HTML 按文本显示、图片只显示替代文字，不执行脚本也不联网取图 |

<details>
<summary><b>展开查看：完整功能模块清单</b></summary>

<br />

| 模块 | 能力 |
| :--- | :--- |
| **文件入口** | 拖放文件/文件夹、页面内选择文件或文件夹、Windows 资源管理器经典右键菜单、右键“发送到”、命令行参数；多入口均为**追加**语义，不覆盖已有队列 |
| **批量队列** | 内存队列（重启清空）、文件类型徽章、逐项页数统计、批次页数汇总、单项失败不阻断整批 |
| **队列状态** | 待打印 / 分析中（探测页数）/ 就绪 / 打印中 / 成功 / 失败 / 跳过 |
| **排序与整理** | 默认文件名自然排序（与资源管理器一致，拖入即归位）；可切到拖入顺序、修改时间、创建时间正序/反序；也可拖拽行首手柄手动排序，手动排序后不再自动重排；工具条显示「自动／手动顺序」 |
| **打印参数** | 公共默认设置 + 单文件覆盖：色彩模式（黑白/彩色）、单双面与翻转（单面/双面长边/双面短边）、份数、页码范围、纸张来源（驱动实名进纸盒，可自填纸型标注）、页面缩放（适合页面/实际大小/仅缩小超幅）、PPT 版面（每页 1 张 / 每页 2 张） |
| **批量设置** | 勾选文件后（支持 `Shift` 区间连选）整体应用页码范围、色彩、单双面、份数、纸张来源、页面缩放及 Excel/PPT 专属版面，或带二次确认地批量删除 |
| **页码范围** | 全部页 / 仅奇数页 / 仅偶数页 / 自定义；自定义表达式形如 `1,3,5-8`，1 起计、去重升序、越界校验 |
| **逐页预览** | 行内 `👁` 快速预览（单页舞台 + 左侧缩略图栏 + 内联页码 + 浮动缩放）+ 单文件抽屉真实缩略图网格，只读不修改打印设置 |
| **打印设备** | Win32 枚举系统打印机、默认打印机、在线/离线与就绪状态、彩色/双面/纸盒能力读取，支持中途切换设备 |
| **执行与结果** | 单打印机定向能力校验（批次内缓存驱动快照）后下发，工具条与顶栏实时回显 `(已完成/总数)` 进度；成功/失败/跳过汇总，可**仅重试失败项**、**重新打印已成功项**（二次确认列明数量与文件名）或一键清空已完成列表 |
| **更新与网络** | 读取 GitHub Release 最新稳定版、展示更新说明与安装包大小、下载并安装（带进度事件）、打开下载页兜底；代理支持系统代理/不使用/自定义三态 |
| **关于与反馈** | 顶栏「关于」左侧导航设置中心（概览与关于 / MCP 服务 / 日志与反馈）：应用版本、检查更新与更新日志、GitHub 仓库 / Issue / Releases 入口、MCP 启停与端口配置（四态显示与持久化）、本地日志（14 / 30 / 90 / 180 天、50 MB 上限进度条与一键导出 zip）、诊断信息复制、悬浮隐私/许可与第三方声明 |
| **系统集成** | NSIS 安装包注册文件与文件夹经典右键菜单、创建“发送到”快捷方式；单实例运行，二次启动把文件追加到已运行窗口 |
| **MCP 与后台常驻** | 系统托盘常驻（关闭窗口隐藏到托盘、托盘菜单退出）；内置本机回环 MCP 服务（`probe` / `capabilities` / `prepare_print` / `execute_print`），对照能力清单生成打印预览、校验用户二次确认与打印顺序对照，支持显式顺序覆盖 |

</details>

---

## MCP 自动化接口与后台常驻

- **后台常驻**：应用启动后常驻系统托盘；关闭主窗口只隐藏到托盘（应用继续运行、MCP 仍可调用），左键点击托盘图标可恢复主窗口，只有托盘菜单「退出 PrintAssist」才会真正退出。
- **内置 MCP 服务**：仅监听本机回环 `127.0.0.1`（默认端口 `38471`，可在「关于 → MCP 服务」直接修改 `1024–65535` 并手动启停，配置持久化；设置环境变量 `PRINTASSIST_MCP_PORT` 时优先由环境变量接管），Streamable HTTP（POST `/mcp`，JSON-RPC 2.0），健康检查 `GET /health`，无额外鉴权。
- **工具**（`tools/list`）：
  - `probe`：探查 MCP 与桌面端是否存活（版本、端口、当前是否有打印批次在执行、待确认预览数）；
  - `capabilities`：返回权威能力清单；
  - `prepare_print`：把调用方解析后的需求对照能力清单生成打印预览（文件展开、顺序对照表、页数、打印机实测能力校验、不支持/不确定项），只返回 `planId` + `confirmationToken`，**绝不打印**；
  - `execute_print`：必须携带同一份预览的 `planId` + `confirmationToken` 且 `userConfirmed=true`、预览无阻断项，才会真正下发打印。
- **能力清单同步**：单一事实源为 `src-tauri/src/capabilities.rs`，生成的快照在 [`docs/capabilities.json`](docs/capabilities.json)；功能更新后执行 `npm run capabilities:gen` 重新生成，`npm run capabilities:check` 与 `cargo test` 会校验快照与代码常量（支持扩展名、文档类型）一致，清单过期即失败。
- **打印顺序**：默认按文件名自然排序（与 Windows 资源管理器一致）；支持 `sort.field`：`name`（文件名）、`added`（传入顺序）、`modified`（修改时间）、`created`（创建时间）与 `asc` / `desc` 方向；预览会输出序号对照表和排序依据说明，并支持用 `order` 显式指定完整顺序覆盖排序。时间未知项始终排在最后，同时间/同名按文件名升序兜底。
- **MCP 客户端配置示例**（支持 Streamable HTTP 的客户端）：

```json
{
  "mcpServers": {
    "printassist": {
      "type": "http",
      "url": "http://127.0.0.1:38471/mcp"
    }
  }
}
```

---

## 重要限制

> [!NOTE]
> 以下为当前版本的已知边界与行为约定，使用前请留意：

1. **自定义页码范围**：PDF、转成 PDF 后的 Office 文档、Markdown 与纯文本直接在进程内按选定的物理页码流式光栅化打印（无需重写临时切片 PDF）；图片不支持自定义页码。
2. **能力强校验**：颜色、双面与纸张来源在执行前按打印机实测能力校验，不支持时直接阻止，不静默降级。
3. **色彩严格控制**：所有可打印类型（含 Office 与纯文本）都经应用可控的 PDF→GDI 链路下发颜色设置；COM `PrintOut` 与 Shell `printto` 无法携带 DEVMODE，不再承接任务。无法保证设置时明确报错，不会出现“选了黑白却打印彩色”。
4. **Windows 11 右键菜单**：暂未实现 Win11 现代一级右键菜单，安装后提供经典“显示更多选项”右键菜单与“发送到”。
5. **应用更新方式**：读取 GitHub Release 并下载 NSIS 安装包，启动安装程序后退出应用；签名静默安装可在配置 CI 签名密钥后升级。
6. **Office 依赖**：Word / Excel / PowerPoint 打印依赖本机桌面版 Office 完成 PDF 导出；不再回退系统关联程序，缺少对应 Office 组件时会明确报错。
7. **内存态队列**：队列仅驻留内存，应用重启后自动清空，不持久化待打印任务。
8. **纸张来源（纸盒）**：编号由打印机驱动上报，同一台设备的不同驱动编号体系不同；切换打印机后按新驱动列表重新校验。文本、Markdown 与 Office 统一走 PDF 打印链路，纸盒按驱动编号下发。驱动自带「自动选择」时，它与「跟随打印机默认」合并成下拉里的同一项（也是缺省值），菜单里不会出现两个「自动」，也不会出现「默认值不在菜单里」的错位。驱动**不提供**「哪个纸盒装什么纸」的对应关系（DEVMODE 私有区、注册表 `TrayFormQueueProp`、PrintTicket 约束均为空），因此纸型标注由用户按需自填：填过才显示「纸盘2 · A4」，标注按打印机名隔离，换设备不串，不填就只显示驱动名。
9. **PPT 讲义版面（每页 2 张）**：由客户端在打印链路里拼版（两页并排、页数减半），因此定型为「适合页面」缩放——选讲义版面时页面缩放会被禁用并说明原因；预览仍按单张幻灯片渲染，缩略图页数是幻灯片数而非纸张数；`src-tauri/src/documents/office.rs` 对 PowerPoint 的 PDF 导出优先 `ExportAsFixedFormat`，失败时退回 `SaveAs(ppSaveAsPDF)`，两条通道都只产出每页一张的 PDF，讲义拼版由 `image_print.rs` 完成。
10. **MCP 边界**：内置 MCP 只监听 `127.0.0.1` 且无额外鉴权，本机任意进程均可调用；应用必须保持运行（关闭主窗口会隐藏到托盘）服务才可用。`prepare_print` 的预览是结构化清单（顺序、页数、设置、风险项），不是逐页图像预览；Office/Markdown 页数在排版前为未知。需要打开密码的加密 PDF 用 MCP 打印会被列为阻断项（MCP 暂不支持传递密码）。

---

## 开发构建

项目采用 **Rsbuild + React + Ant Design** 前端与 **Tauri 2** 原生壳（Win32 / WinRT）。生产 UI 设计规范见 [`docs/design-system.md`](./docs/design-system.md) 与 `prototypes/`；通用桌面端工具类 UI 规则见 [`docs/desktop-tool-ui-rules.md`](./docs/desktop-tool-ui-rules.md)；新增或修改界面功能须遵守 [`AGENTS.md`](./AGENTS.md) 中的 UI 强制流程。

### 环境与命令

工具链要求：**Node 22+** / `npm` / **Rust 1.97.1**（见 [`rust-toolchain.toml`](./rust-toolchain.toml)）。

```bash
# 安装依赖与前端开发
npm install
npm run pdfium:fetch           # 下载并校验内置 PDFium 运行时 DLL（CI / 打包前必跑）
npm run dev

# 原生打印机探针
npm run printer:probe          # 全量 JSON，含每台设备的 paperSources
npm run printer:probe -- bins  # 可读纸盒清单（省略打印机名时用默认打印机）

# 桌面端开发
npm run tauri:dev

# 代码检查、测试与打包
npm run lint
npm run ui:check               # UI 规则机检（已并入 npm run lint）
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri:build
```

<details>
<summary><b>开发者参考：扩展图片 / 文本预览的实现路径</b></summary>

<br />

- **图片**：`src-tauri/src/documents/image_print.rs` 已能解码为 BGRA 像素，新增一个 `render_image_preview` 命令直接输出 PNG（不经过 PDF），前端把 `kind === 'image'` 接入 `usePageImageLoader` 即可，页码恒为 1。
- **纯文本**：需要先按固定字体与页边距做一次排版估算（或调用系统「打印到 PDF」生成真实分页），再喂给现有 PDF 渲染通道；只有「打印到 PDF」方案能与实际打印完全一致。
- **Markdown（已实现，可作参照）**：`documents/markdown.rs` 负责排版成 HTML，`documents/markdown_pdf.rs` 用隐藏窗口把它导出 PDF 并按源文件指纹 + 转换器版本缓存；预览与打印都消费同一份 PDF。改动排版模板时同步递增 `CONVERTER_VERSION`，旧缓存即整体失效。
- 上述路径都需要同步放开 `src-tauri/src/documents/preview.rs` 的对应 `DocumentKind` 分支，并更新 `src/domain/previewSupport.ts` 的判定。

</details>

<details>
<summary><b>文档维护约束（强制，面向所有提交者）</b></summary>

<br />

README 是本项目的功能契约。**功能与文档必须同源**，以下规则对任何提交者生效：

1. **同提交同步**：任何面向用户的功能变更——新增、修改或移除界面元素与交互、可用打印参数、支持的文件格式、队列状态与行为、更新机制、系统集成入口（右键菜单/发送到/命令行）——必须在**同一次提交**内更新 README 的对应章节。功能完成而 README 未同步的提交视为未完成。
2. **截图同步**：涉及界面变化时，必须同步更新 `docs/screenshots/` 下的对应截图。截图要求：
   - 来自**真实桌面应用运行**（`npm run tauri:dev` 或已构建的桌面窗口），不得用原型图、设计稿或示意图冒充；
   - 文件名保持 kebab-case 语义命名（如 `main-workspace.png`、`file-settings.png`），并在 README 中就近引用；
   - 界面出现重大改版时，先替换截图再合入，避免文档展示过期界面。
3. **失效即改写**：功能被移除或行为改变时，README 中描述该功能的段落与「重要限制」条目必须改写或删除，不允许保留旧描述；限制被解除时同步删除对应限制条目，而不是留着“以后会做”。
4. **能力描述不得超前**：README 只写已实现且可复现的能力；规划中的能力写在 issues 或设计文档，不进入 README 的功能描述。
5. **版本号不硬编码**：README 不写具体版本号，版本以 `package.json` 与 `src-tauri/tauri.conf.json` 为准，避免版本漂移。
6. **提交前自检**：① 变更是否改变用户可见行为？② 若是，README 对应章节是否已更新？③ 涉及界面是否已替换 `docs/screenshots/` 截图？④ 面向用户的变更是否已在 `CHANGELOG.md` 的「未发布」段落记录？四问答“否/未更新”即不得合入。
7. **更新日志同步**：面向用户的新增 / 修复 / 优化 / 调整必须在同一次提交内写入 `CHANGELOG.md` 顶部「## [未发布]」段落的对应分类，从用户视角描述，并做取舍：只写主体更新，改个别文字、调颜色等细节不写，成批同类改动合并为一条总述（例如「UI 升级重构」）。发布时 `bump_version.py` 把该段落固化为 `## [x.y.z] - 日期`，Release 工作流据其生成 GitHub Release 正文，应用内「检查更新」弹窗的「本次更新内容」同源。纯内部改动（重构 / 文档 / 运维 / 测试前缀，或提交信息加 `[skip changelog]`）免检；提交由 `.githooks/commit-msg`（`npm install` 后自动启用）校验，CI 同样拦截未同步的提交。

</details>

---

## 许可证

**非商业使用许可（Noncommercial License）** — 本项目仅授权非商业用途，商业使用需取得仓库所有者书面授权。版权归仓库所有者所有。完整条款见仓库根目录 [`LICENSE`](./LICENSE)。

- **允许**：个人学习、研究、技术验证与自用；非营利性教学、评估与安全审计；在完整保留本许可与版权声明的前提下复制、修改、分发。
- **禁止**：销售、收费分发，或作为付费/托管服务（含 SaaS、在线打印平台）的一部分提供；集成进以营利为目的的产品、硬件捆绑销售或商业外包交付；企业内部生产环境使用及其他直接或间接产生商业收益的使用；移除、修改或隐藏本许可与版权声明。
- **其他**：商业授权请联系仓库所有者单独协商；本软件按“现状”提供，不附带任何明示或默示担保，使用风险由使用者自行承担。条款细节参照 [PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0/)。

---

## Star 历史

[![Star History Chart](https://api.star-history.com/svg?repos=ws1993/PrintAssist&type=Date&theme=light)](https://star-history.com/#ws1993/PrintAssist&Date)

---

## 友链

- [Linux.do](https://linux.do/) — 技术交流社区
