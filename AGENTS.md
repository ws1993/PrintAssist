# AGENTS.md — PrintAssist 项目执行协议

PrintAssist 是面向 Windows 的批量文件打印控制桌面应用（Rsbuild + React + Ant Design + Tauri 2）。本文件约束所有在本仓库内新增或修改功能、组件、样式的执行流程，**UI 约束是硬性门槛，不是建议**。

## 必读事实源

| 文件 | 权威内容 |
| --- | --- |
| `docs/design-system.md` | 本项目 UI 设计规范（Token、控件、图标、布局、交互准则、机检项） |
| `docs/desktop-tool-ui-rules.md` | 抽象出的通用桌面端工具类 UI 规则（跨项目、框架无关） |
| `README.md`（文档维护约束） | README 是功能契约，功能与文档必须同源 |
| `scripts/check-ui-rules.mjs` | UI 规则机检脚本（UI-001 ~ UI-008） |
| `CHANGELOG.md` | 面向用户变更的更新日志，发布说明唯一真源（`scripts/changelog-policy.mjs` 校验） |

## UI 强制流程（新增功能或组件时逐条执行）

任何涉及界面、控件、样式、图标、弹窗、文案、状态的改动，按以下顺序执行，**不得跳步**：

1. **先读规范**：动手前读 `docs/design-system.md`；需求属于通用桌面工具场景时对照 `docs/desktop-tool-ui-rules.md`。禁止凭记忆或其它项目的设计习惯直接写 UI。
2. **先查复用**：在 `src/components/` 与 `src/features/` 检索现有控件与类名。已有共享实现必须复用：
   - 下拉 / 列表选择 → `src/components/FloatingSelect.tsx`
   - 复选框 → 统一圆角矢量复选框（`ui-checkbox-native`）
   - 分段切换 → `.setting-segmented`；步进输入 → `.stepper-input`
   - 图标 → 仅 `lucide-react`；反馈 → `AntdApp.useApp()` 的 `message` / `modal`
   - 颜色 / 圆角 / 字号 / 阴影 → `src/styles.css` 的 `:root` Token，业务代码只写 `var(--*)`
   确需新控件时，优先沉淀进 `src/components/` 并在交付说明中写明新增原因，不在页面内另造第二套。
3. **实现约束**：能力不支持时禁用并写明原因，不静默降级；破坏性操作（清空、批量删除、放弃未保存修改）必须有确认防护；空 / 加载 / 错误态必须覆盖；状态不能只靠颜色表达。
4. **提交前机检**：必须跑 `npm run ui:check`（已并入 `npm run lint`）并保持 0 违规；同时 `npm run lint && npm test && npm run build` 通过。机检不通过不得声称完成。
5. **文档与截图同步**：界面或交互变化必须在同一次提交内更新 `README.md` 对应章节与 `docs/screenshots/` 下的真实桌面窗口截图（遵守 README「文档维护约束」）。
6. **目检兜底**：机检只覆盖可机械判定的 8 条硬约束；共享组件语义、三态、界面可读性、平台适配需按规则逐条人工核对并在完成后说明检查了什么。

## 被机检硬性拦截的行为（`npm run ui:check`）

| 规则 | 禁止 |
| --- | --- |
| UI-001 | 用系统彩色 Emoji 充当图标 |
| UI-002 | 原生 `<select>` / `<textarea>` |
| UI-003 | 无 `className` 的原生 `<input>`；非 `text` / 非统一复选框类型的原生 `<input>` |
| UI-004 | 从 antd 引入 `Select` / `DatePicker` / `TimePicker` / `Cascader` / `TreeSelect` / `AutoComplete` |
| UI-005 | 静态 `message` / `notification` 导入或 `Modal.confirm()` 等静态调用 |
| UI-006 | 从 `@ant-design/icons` / `react-icons` 引入图标 |
| UI-007 | 业务源码硬编码 `#hex` / `rgb()`（白名单仅 `src/App.tsx`、`src/components/AppLogo.tsx`） |
| UI-008 | 移除根组件 `ConfigProvider(zhCN)`、`<AntdApp>` 或 `AntdApp.useApp()` |

白名单只保留两处：`src/App.tsx`（antd 主题 Token 镜像）与 `src/components/AppLogo.tsx`（品牌矢量资产）。**禁止为通过检查而扩大白名单**；确有例外，必须在 `docs/design-system.md` 写明理由并获用户确认。

## 常用校验命令

```bash
npm run ui:check   # 仅跑 UI 规则机检
npm run lint       # tsc --noEmit + UI 规则机检
npm test           # vitest（含 FloatingSelect、布局、队列等用例）
npm run build      # 前端构建
node scripts/changelog-policy.mjs check   # 更新日志策略自检（按工作区改动）
node scripts/release-notes.mjs vX.Y.Z     # 提取版本发布说明
```

## 更新日志强制流程（面向用户变更）

`CHANGELOG.md` 是发布说明的唯一真源，应用内「检查更新」弹窗的「本次更新内容」与 GitHub Release 正文都取自对应版本段落。

1. 面向用户的新增 / 修复 / 优化 / 调整，必须在同一次提交内更新 `CHANGELOG.md` 顶部 `## [未发布]` 段落的对应分类。条目要做取舍：只写主体更新，改个别文字、调颜色等细节不写，成批同类改动合并为一条总述（例如「UI 升级重构」）。
2. 纯内部改动（重构 / 文档 / 运维 / 测试）用对应提交前缀，或在提交信息中加 `[skip changelog]`，免于校验。
3. 本地校验：`.githooks/commit-msg` 在 `npm install`（`prepare`）后自动启用；未同步的提交会被阻断。CI 在 `Check changelog sync` 步骤执行同一校验。
4. 发版：`release-version` 流程的 `bump_version.py` 会把 `[未发布]` 固化为 `## [x.y.z] - 日期` 并生成新的空 `[未发布]` 段落；`[未发布]` 为空时脚本拒绝发版。
5. 发布 workflow 按 tag 用 `scripts/release-notes.mjs` 提取版本段落作为 Release 正文，找不到段落或段落为空即构建失败。

## 边界

- 原生打印 / 预览链路在 `src-tauri/`，前端通过 `src/api/nativeBridge.ts` 访问；改 UI 时不要顺手改动未涉及的原生逻辑。
- `src/domain/` 为纯逻辑与单测所在，界面状态规则尽量下沉为可测试的纯函数。
