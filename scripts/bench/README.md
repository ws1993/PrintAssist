# PrintAssist 基准测量工装

> 阶段 0 埋点与基准固化的配套脚本。所有数据必须在同一台机器、同一构建产物上复测。

## 脚本

| 脚本 | 测什么 | 用法 |
| :--- | :--- | :--- |
| `measure-startup.ps1` | 冷启动、热启动（10 次取中位）、空载工作集/私有内存 | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bench\measure-startup.ps1` |
| `measure-build.ps1` | 前端构建耗时、`dist` 体积、release exe 体积 | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bench\measure-build.ps1` |

## 结构化耗时日志

后端在上述位置写入 `logging`，类别分别为 `preview` 与 `print`（日志目录见应用设置「日志与反馈」）：

| 日志前缀 | 含义 |
| :--- | :--- |
| `preview-hit memory` | 进程内缓存命中（含耗时 ms、页数、路径） |
| `preview-hit disk` | 跨进程磁盘缓存命中 |
| `preview-hit disk-after-lock` | 拿到转换锁后二次命中 |
| `preview-miss convert_ms=… total_ms=…` | 真实 Office COM 转换；`convert_ms` 为转换本身耗时 |
| `pdf-page-count` | PDF 页数读取耗时（lopdf 解析） |
| `preview-render` | 单页渲染耗时 |
| `print-office-pdf` | 打印链路取 Office PDF 的耗时（命中缓存时很小） |

## 大文件实测步骤（需人工操作）

1. 准备固定样本：一份 ≥100 页的 xlsx、一份 ≥150 页的 docx（不入库）。
2. 启动 release 构建，打开样本预览 → 读 `preview-miss convert_ms=… total_ms=…`（首次）。
3. 完全退出应用再启动，再次打开同一文件 → 读 `preview-hit disk ms=…`（二次）。
4. 连续翻 10 页 → 读 10 条 `preview-render`。
5. 打印同一文件 → 读 `print-office-pdf ms=…`（应接近缓存命中耗时，而非转换耗时）。

## 基线（2026-12-29，main@72c4d72）

| 指标 | 数值 |
| :--- | :--- |
| 冷启动 | 2955 ms |
| 热启动 | 125 / 127 / 256 ms |
| 空载工作集 | 46.7–47.1 MB |
| 空载私有内存 | 13.9–14.0 MB |
| 前端构建 | 11.8 s |
| dist | 918.2 KB（gzip 281.9 KB） |
| release exe | 12.47 MB |
