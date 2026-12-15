# 第三方组件声明

打印助手（PrintAssist）自身按 [`LICENSE`](./LICENSE) 中的非商业使用许可发布，并在构建与运行时使用下列第三方组件。各组件的版权与许可归其各自的作者所有，清单按直接依赖整理，版本以 `package.json`、`src-tauri/Cargo.toml` 及锁文件为准。

## 前端运行时

| 组件 | 许可 | 用途 |
| :--- | :--- | :--- |
| [React](https://github.com/facebook/react) | MIT | 界面渲染 |
| [Ant Design](https://github.com/ant-design/ant-design) | MIT | 弹窗、按钮等基础控件与主题 |
| [lucide-react](https://github.com/lucide-icons/lucide) | ISC | 单色线性矢量图标 |
| [@tauri-apps/api](https://github.com/tauri-apps/tauri) | Apache-2.0 OR MIT | 前端调用原生命令与事件 |

## 构建与测试工具

| 组件 | 许可 | 用途 |
| :--- | :--- | :--- |
| [Rsbuild](https://github.com/web-infra-dev/rsbuild) | MIT | 前端构建与开发服务器 |
| [TypeScript](https://github.com/microsoft/TypeScript) | Apache-2.0 | 类型检查 |
| [Vitest](https://github.com/vitest-dev/vitest) | MIT | 单元测试 |
| [Testing Library](https://github.com/testing-library) | MIT | 组件测试 |
| [jsdom](https://github.com/jsdom/jsdom) | MIT | 测试用 DOM 环境 |

## 原生运行时（Rust）

| 组件 | 许可 | 用途 |
| :--- | :--- | :--- |
| [Tauri](https://github.com/tauri-apps/tauri) 及其官方插件（dialog、single-instance） | Apache-2.0 OR MIT | 桌面壳、窗口与对话框 |
| [Serde / serde_json](https://github.com/serde-rs/serde) | Apache-2.0 OR MIT | 前后端数据序列化 |
| [Reqwest](https://github.com/seanmonstar/reqwest) | Apache-2.0 OR MIT | 检查更新与下载安装包 |
| [Tokio](https://github.com/tokio-rs/tokio) | MIT | 异步运行时 |
| [futures-util](https://github.com/rust-lang/futures-rs) | Apache-2.0 OR MIT | 流式下载辅助 |
| [walkdir](https://github.com/BurntSushi/walkdir) | Unlicense OR MIT | 文件夹展开 |
| [lopdf](https://github.com/J-F-Liu/lopdf) | MIT | PDF 解析与页数统计 |
| [open](https://github.com/Byron/open-rs) | MIT | 在默认浏览器/程序中打开链接与安装包 |
| [windows](https://github.com/microsoft/windows-rs) | Apache-2.0 OR MIT | Win32 / WinRT 打印与图形接口 |

## 说明

- 本文只列直接依赖；间接依赖的许可信息以各自包元数据与锁文件为准。
- 若发现遗漏或需要更完整的逐包清单，请在仓库 Issue 中反馈。
