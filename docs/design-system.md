# 打印助手生产设计系统（2.0 工作台统一基线）

## 设计定位

生产界面统一采用 **2.0 现代精密工作台（Next-Gen Pro）** 视觉标准，面向需要连续处理混合格式批量打印任务的 Windows 办公用户，兼顾高密度参数可读性、硬件能力诚实反馈与现代桌面软件的精致秩序感。

## 视觉 Token 标准

- **画布与表面**：应用底色 `--bg-app: #f4f6fa`；主卡片 `--bg-card: #ffffff`；次级表面 `--bg-card-subtle: #f8fafc`；悬停态 `--bg-hover: #f1f5f9`。
- **顶栏品牌区**：深海蓝渐变 `#0b1528 → #112344 → #162f5d`（高度 `56px`），承载矢量 `<AppLogo />`、版本号、实时批次/设备状态胶囊与全局工具入口。
- **品牌与语义色**：
  - 主色：`--primary: #1e5eff`；悬停 `--primary-hover: #0f4de6`；浅底选中 `--primary-light: #eff4ff`；选中描边 `--primary-border: #bfdbfe`。
  - 文字层级：主文字 `#0f172a`；次级 `#475569`；弱提示 `#94a3b8`。
  - 状态语义：成功 `#10b981`（底 `#ecfdf5`）、警告 `#f59e0b`（底 `#fffbeb`）、危险/失败 `#ef4444`（底 `#fef2f2`），所有状态均配合明确中文文案与图标，不单靠颜色表达。
- **圆角与阴影体系**：
  - 微圆角 `--radius-xs: 4px`（芯片/微标签）、小圆角 `--radius-sm: 6px`（内嵌按钮/输入框）、标准控件 `--radius-md: 10px`（按钮/下拉触发器/分段容器）、大容器 `--radius-lg: 14px`（工作台卡片/弹窗/抽屉区块）、胶囊 `--radius-pill: 9999px`。
- **字体**：系统无衬线优先（`Segoe UI Variable Display`、`Segoe UI`、`Microsoft YaHei UI`）；文件路径、页码输入与版本号采用等宽字体（`Cascadia Code`、`Consolas`）并启用 `tabular-nums`。

## 组件与图标统一规范

1. **禁止系统彩色 Emoji 充当图标**：全局统一使用 `lucide-react` 单色线性矢量图标，保持描边与视觉权重一致。
2. **禁止裸露浏览器原生表单弹层**：
   - 所有下拉菜单（系统打印机、进纸盒、排序字段、批量页码预设）统一走 [`FloatingSelect`](../src/components/FloatingSelect.tsx)（挂到 `body`、自动翻转避让视口、完整键盘与 ARIA `listbox` 支持，右侧统一带 `ChevronDown` 指示）。
   - 所有复选框统一使用圆角矢量复选框（支持全选框 `indeterminate` 半选态与 `Shift` 区间连选）。
   - 所有分段切换统一走 `.setting-segmented`，所有份数/页数步进统一走 `.stepper-input`。
   - Ant Design 弹窗、消息与确认框必须运行在根部 `<ConfigProvider locale={zhCN}><App>` 上下文中，确保主题色与圆角完全一致。

## 布局与交互准则

- **三区骨架**：顶栏 `56px`；左侧控制轨 `360px`（`01 文件入口` / `02 打印设备` / `03 公共设置`）；右侧弹性队列工作区；单文件高级设置采用 `860px` 右侧抽屉，不丢失队列上下文。
- **先勾选再批量操作**：批量设置与批量删除严格作用于已勾选文件（未勾选时禁用并提示），破坏性操作（清空队列、批量移除、放弃抽屉未保存修改）均提供确认防护。
- **能力诚实与零静默降级**：打印机硬件或文件类型不支持的参数直接禁用并解释原因；单文件覆盖项支持在列表行内或抽屉内一键恢复继承公共设置。

## 流程强制与自动校验

以上约束不是可选项。新增功能或组件（新控件、新弹窗、新配色、新图标、新状态）必须走完以下闸门：

1. **动手前**：先读本文件；在 `src/components/` 与 `src/features/` 检索可复用控件，`FloatingSelect`、统一复选框、`.setting-segmented`、`.stepper-input` 不得在页面内另造一套；新增颜色、圆角、字号只能落在 `src/styles.css` 的 `:root` Token，业务文件用 `var(--*)` 引用。
2. **实现中**：控件、图标、弹层与提示必须遵守「组件与图标统一规范」；能力不支持时禁用并说明原因，不静默降级。
3. **提交前**：`npm run ui:check`（已并入 `npm run lint`，CI 同步执行）必须 0 违规；`npm run lint && npm test && npm run build` 通过；按 README「文档维护约束」同步 README 与 `docs/screenshots/` 真实截图。

机检项（`scripts/check-ui-rules.mjs`）：

| 规则 | 强制内容 |
| --- | --- |
| UI-001 | 禁止用系统彩色 Emoji 充当图标，统一 `lucide-react` |
| UI-002 | 禁止原生 `<select>` / `<textarea>`，下拉统一走 `FloatingSelect` |
| UI-003 | 原生 `<input>` 必须带 `className`；只允许 `text` / 复选（`ui-checkbox-native`） |
| UI-004 | 禁止从 antd 引入 `Select` / `DatePicker` / `TimePicker` / `Cascader` / `TreeSelect` / `AutoComplete` |
| UI-005 | antd 反馈必须走 `AntdApp.useApp()`；禁止静态 `message` / `notification` / `Modal.xxx()` |
| UI-006 | 图标只允许 `lucide-react`，禁止 `@ant-design/icons` / `react-icons` |
| UI-007 | 业务源码禁止硬编码 `#hex` / `rgb()`；唯一颜色源为 `:root` Token（白名单：`src/App.tsx` 的 antd 主题镜像、`src/components/AppLogo.tsx` 品牌矢量） |
| UI-008 | 根组件必须保留 `ConfigProvider(zhCN)` + `<AntdApp>` + `AntdApp.useApp()` |

超出口径的部分（共享组件语义、空/加载/错误三态、破坏性确认防护、能力诚实、截图走查）由代码评审与真实桌面窗口验收兜底；跨项目、框架无关的同类规则见 `docs/desktop-tool-ui-rules.md`。
