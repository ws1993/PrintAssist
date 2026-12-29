# WPS 嵌入单元格图片（DISPIMG / cellimages.xml）支持调研

日期：2026-12-29　基线：当前 `main`（v1.2.0）　性质：调研，未改代码

---

## 1. 结论

| 问题 | 结论 |
| :--- | :--- |
| PrintAssist 现在支持吗？ | **不支持**。表格里的图片会丢失，打印/预览只剩公式文本 `=DISPIMG("ID_…",1)`（或 `#NAME?`） |
| 原因 | PrintAssist 的 xlsx → PDF 走本机 **Microsoft Excel COM**；Excel 不认识 WPS 私有函数 `DISPIMG`，也不读 `xl/cellimages.xml`，导出的 PDF 里没有这张图 |
| 能支持吗？ | **能**，而且不必要求用户装 WPS：在转 PDF 之前对 xlsx 做一次「WPS 单元格图片归一化」，把 `DISPIMG` 单元格重写成标准浮动图片（`twoCellAnchor`），再交给现有 Excel COM 导出即可 |
| 额外缺口 | 当前可加入队列的 Excel 扩展名只有 `xls / xlsx`（`ingress.rs:7`、`documents/mod.rs:212`），WPS 默认保存的 `.et` 还进不了队列，支持时需要一并加上 |

---

## 2. 现状链路（为什么丢图）

| 环节 | 位置 | 行为 |
| :--- | :--- | :--- |
| 扩展名白名单 | `src-tauri/src/ingress.rs:7`、`documents/mod.rs:212` | 仅 `xls` / `xlsx`，无 `et` |
| 预览与打印共用的转换入口 | `documents/preview.rs:141` `get_or_convert_office_pdf` → `documents/office.rs:17` `convert_office_to_pdf_with_options` | 所有 Office 类型统一走「COM 打开 → `ExportAsFixedFormat` 导出 PDF」 |
| Excel 转换 | `documents/office.rs:215` `convert_excel_to_pdf` | `Excel.Application` + `Workbooks.Open(path, 0, true)` 只读打开 → `ExportAsFixedFormat(0, out)` |
| 缓存 | `documents/preview.rs` | 以源文件指纹为键，转换产物缓存；预处理只影响转换产物，不影响缓存键设计 |

**没有任何 xlsx 预处理步骤**：没有解包、没有读写 xlsx 内部 XML、没有图片抽取逻辑。Cargo 依赖里也没有 zip 读写库（`logging/zip.rs` 是手写的极简 zip 写入器，只写不读）。

---

## 3. WPS 嵌入单元格图片的存储结构

WPS 的「嵌入单元格图片」不是标准浮动图，而是一条私有引用链：

```
单元格公式 =DISPIMG("ID_<32位hex>",1)
        │
        ▼
xl/cellimages.xml（etc:cellImages / etc:cellImage，命名空间 http://www.wps.cn/officeDocument/2017/etCustomData）
   xdr:cNvPr@name = "ID_xxx"   ←→   a:blip@r:embed = "rIdN"
        │
        ▼
xl/_rels/cellimages.xml.rels（rIdN → Target="media/imageN.png"）
        │
        ▼
xl/media/imageN.png（图片字节，与标准 xlsx 图床同一位置）
```

配套声明：
- `xl/_rels/workbook.xml.rels`：新增 `Type="http://www.wps.cn/officeDocument/2020/cellImage" Target="cellimages.xml"`
- `[Content_Types].xml`：`Override PartName="/xl/cellimages.xml" ContentType="application/vnd.wps-officedocument.cellimage+xml"`
- 工作表 sheet XML 的单元格形如：
  ```xml
  <c r="A2" t="str">
    <f>_xlfn.DISPIMG("ID_XXXX",1)</f>
    <v>=DISPIMG("ID_XXXX",1)</v>
  </c>
  ```
  第二个参数是显示方式（1 = 在单元格内显示）。

来源：CSDN《WPS 表格 DISPIMG 函数实战》、GitHub genspark-ai/genoffice#693、pandas-dev/pandas#61888、博客园《摸鱼笔记[15]》、docs.rs fast-excel。

---

## 4. 实证（本机 2026-12-29）

本机环境：Microsoft Excel 16.0（COM 可用）、LibreOffice 26.2.2.2、**未安装 WPS**。磁盘扫描未找到真实 WPS 样例，于是按上述结构对一个普通 xlsx 注入 `cellimages.xml` + `DISPIMG` 公式，合成 WPS 风格样本 `wps_dispimg_sample.xlsx`（会话 scratch 目录），分别测三种引擎：

| 引擎 | 单元格显示 | 导出 PDF 内图片数 |
| :--- | :--- | :---: |
| **Microsoft Excel COM**（PrintAssist 现行路径） | `A2.Text = =DISPIMG("ID_TEST…",1)`（公式文本）；`Formula = =_xlfn.DISPIMG("ID_TEST…",1)` | **0** |
| LibreOffice 26.2.2.2（`--convert-to pdf` / `csv`） | csv 单元格内容为 `=DISPIMG("ID_TEST…",1)` 文本 | **0** |
| WPS | 本机未安装，无法实测（WPS 原生支持，显示为图片） | — |

结论：**Excel 与 LibreOffice 都不渲染这类图片；不预处理就必然丢图。** 另外两引擎都不一定显示 `#NAME?`——当单元格缓存值（`<v>`）里带着公式文本时，显示的是那串文本，与用户看到的「像路径的字符串」一致。

---

## 5. 可选方案

| 方案 | 做法 | 优点 | 代价 / 风险 |
| :--- | :--- | :--- | :--- |
| **A. xlsx 预处理归一化（推荐）** | 检测到 `xl/cellimages.xml` 后：解包读出 `ID → media` 映射；把每个 `DISPIMG` 单元格重写为标准浮动图片（在 sheet 的 drawing 部件中追加 `xdr:twoCellAnchor`，锚定该单元格/合并区域），清掉原公式，补 drawing 关系与内容类型；写出临时副本再交 Excel COM | 对用户零操作、不要求装 WPS；输出是标准 xlsx，Excel/WPS 都正常；打印与预览走同一入口自动生效 | 需要新增依赖（`zip` 读写 + `quick-xml`，或手写读 zip 复用 `flate2`）；XML 手术约 400–700 行，需覆盖已有 drawing 的工作表、合并单元格、多图同表、异常包等边界；有单测和真实样例门禁成本 |
| **B. COM 层贴图** | Rust 侧只解包解析 `cellimages.xml` 拿 `ID → media` 并导出媒体到临时文件；Excel 打开后用 COM 清除 `DISPIMG` 单元格，按单元格（或合并区）`Left/Top/Width/Height` 用 `Shapes.AddPicture` 贴回 | 不用改 xlsx 内部 drawing/rels/Content_Types，XML 部分只剩读；代码量较小 | 逐单元格 COM 调用偏慢；`Left/Top` 依赖页面布局计算，合并单元格/隐藏行列/缩放需逐一验证；改的是内存工作簿，打印缩放相关属性可能受影响 |
| **C. WPS COM 通道** | 检测本机装了 WPS 且文件含 `cellimages.xml` 时，改走 WPS 的 COM（`Ket.Application` / `KET.Application`）转 PDF | 保真度最高（WPS 自己渲染） | 要求用户装 WPS（本机就没有）；双引擎两套排版行为要维护；只能作为可选后备，不能作为主路径 |
| **D. 转写成 Excel 365 richData（Place in Cell）** | 写成 Excel 新版单元格内图片格式 | Excel 365 原生 | 格式复杂（`xl/richData/*`），旧版 Excel 不识别，投入高、收益窄，**不做** |

---

## 6. 建议

1. **主方案走 A**：在 `convert_excel_to_pdf` 打开 COM 之前，对 Excel 文件做一次「WPS 单元格图片归一化」，产物写到临时目录，源文件不动；预览缓存键仍用源文件指纹，无需改动。
2. 归一化只对「zip 包内存在 `xl/cellimages.xml` 且 sheet XML 出现 `DISPIMG(`」的文件触发，其余文件零开销。
3. 同步把 `.et` 加进可入队扩展名（WPS 默认就是 `.et`），`.et` 按 xlsx 同样处理（同为 OOXML zip）。
4. 验收门禁用真实 WPS 文件 + 合成样本双份；关键检查点：图片位置/尺寸、合并单元格、多工作表、打印分页、`DISPIMG` 第二参数、以及不改变无此特征文件的既有输出。

---

## 7. 待确认 / 风险

- **没有真实 WPS 样例**：本机无 WPS、磁盘未扫到含 `cellimages.xml` 的文件，实证基于按公开结构合成的样本。落地前需要一个真实 WPS 导出的 xlsx/et 样例做验收。
- `.et` 内部结构是否与 `.xlsx` 完全一致未做实测（预期一致，需样例验证）。
- `DISPIMG` 第二参数非 1 的语义、多图共存于一个 `cellimages.xml` 的 ID 冲突、带已有 drawing 的工作表如何追加锚点，属于方案 A 的实现边界，需在实现时定规则。
- 依赖新增：需要 zip 读写能力（可加 `zip` crate，或手写读取器复用现有 `flate2`）与 XML 解析（可加 `quick-xml`，已在 `Cargo.lock` 里以传递依赖存在）。
