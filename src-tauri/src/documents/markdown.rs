//! Markdown 排版：把 `.md` 变成可分页打印的 HTML。
//!
//! 这里是 `.md` 唯一的排版所有者。同一份 HTML（进而同一份 PDF）既供页面预览、
//! 也供实际打印，所以「预览到的分页」就是「打印出来的分页」。
//!
//! 安全边界：
//! 1. 源文件里的原始 HTML 一律转义成可见文本，不执行、不注入；
//! 2. 图片不加载（既不发网络请求，也不读本地文件），只显示 alt 文本；
//! 3. 除 Markdown 文本自身外，不引入任何外部资源。

use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};

/// 打印用样式表。A4 纵向、固定页边距，标题与表格行避免被切断。
const DOCUMENT_STYLE: &str = r#"
@page {
  size: A4 portrait;
  margin: 18mm 16mm 18mm 16mm;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", sans-serif;
  font-size: 10.5pt;
  line-height: 1.65;
  color: #111827;
  overflow-wrap: break-word;
  word-break: break-word;
}
h1, h2, h3, h4, h5, h6 {
  line-height: 1.32;
  margin: 1.05em 0 0.5em;
  break-after: avoid;
  page-break-after: avoid;
}
h1 { font-size: 19pt; border-bottom: 1px solid #d8dee6; padding-bottom: 0.22em; }
h2 { font-size: 15.5pt; }
h3 { font-size: 13pt; }
h4 { font-size: 11.5pt; }
h5, h6 { font-size: 10.5pt; }
p { margin: 0.55em 0; orphans: 2; widows: 2; }
ul, ol { margin: 0.5em 0 0.5em 1.5em; padding: 0; }
li { margin: 0.18em 0; }
li > p { margin: 0.18em 0; }
blockquote {
  margin: 0.7em 0;
  padding: 0.15em 0 0.15em 0.9em;
  border-left: 3px solid #cbd5e1;
  color: #334155;
}
pre {
  background: #f6f8fa;
  border: 1px solid #e2e8f0;
  border-radius: 4px;
  padding: 0.6em 0.75em;
  margin: 0.7em 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 9.5pt;
  line-height: 1.5;
}
code {
  font-family: "Cascadia Mono", Consolas, "Courier New", monospace;
  font-size: 0.94em;
  background: #f2f4f7;
  padding: 0 0.18em;
  border-radius: 3px;
}
pre code { background: none; padding: 0; font-size: 1em; }
table {
  width: 100%;
  border-collapse: collapse;
  margin: 0.7em 0;
  font-size: 9.5pt;
}
th, td {
  border: 1px solid #d0d7de;
  padding: 0.32em 0.5em;
  text-align: left;
  vertical-align: top;
  word-break: break-word;
}
th { background: #f6f8fa; font-weight: 600; }
tr { break-inside: avoid; page-break-inside: avoid; }
hr { border: 0; border-top: 1px solid #d8dee6; margin: 1.15em 0; }
a { color: #1e5eff; text-decoration: none; overflow-wrap: break-word; }
.md-figure { color: #475569; }
.md-task { font-family: Consolas, monospace; }
"#;

/// 纯文本打印样式：保留原始换行，不做 Markdown 解析。
const PLAIN_TEXT_STYLE: &str = r#"
pre.plain-text {
  margin: 0;
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 0;
  font-family: "Cascadia Mono", Consolas, "Courier New", monospace;
  font-size: 9.5pt;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
"#;

/// 把纯文本排版成一页完整的、可打印的 HTML 文档。
///
/// 原文只做 HTML 转义，保留全部空白与换行，不解释任何 Markdown 语法。
pub fn render_plain_text_html(source: &str, title: &str) -> String {
    format!(
        "<!doctype html>\n<html lang=\"zh-CN\"><head><meta charset=\"utf-8\">\
<title>{}</title><style>{}{}</style></head><body><pre class=\"plain-text\">{}</pre></body></html>",
        escape_html(title),
        DOCUMENT_STYLE,
        PLAIN_TEXT_STYLE,
        escape_html(source)
    )
}

/// 把 Markdown 源码排版成一页完整的、可打印的 HTML 文档。
///
/// `title` 只用于文档标题，会被转义。
pub fn render_document_html(source: &str, title: &str) -> String {
    let body = render_body(source);
    format!(
        "<!doctype html>\n<html lang=\"zh-CN\"><head><meta charset=\"utf-8\">\
<title>{}</title><style>{}</style></head><body>{}</body></html>",
        escape_html(title),
        DOCUMENT_STYLE,
        body
    )
}

/// 把 Markdown 源码排版成文档正文片段（不含 `<html>` 外壳）。
fn render_body(source: &str) -> String {
    let mut options = Options::empty();
    options.insert(Options::ENABLE_TABLES);
    options.insert(Options::ENABLE_STRIKETHROUGH);
    options.insert(Options::ENABLE_TASKLISTS);

    let mut out = String::with_capacity(source.len() + 512);
    let mut in_table_head = false;

    for event in Parser::new_ext(source, options) {
        match event {
            Event::Start(tag) => match tag {
                Tag::Paragraph => out.push_str("<p>"),
                Tag::Heading { level, .. } => {
                    let name = heading_tag_name(level);
                    out.push('<');
                    out.push_str(name);
                    out.push('>');
                }
                Tag::BlockQuote(_) => out.push_str("<blockquote>"),
                Tag::CodeBlock(kind) => {
                    out.push_str("<pre><code");
                    if let CodeBlockKind::Fenced(language) = kind {
                        let language = language.trim();
                        if !language.is_empty() {
                            out.push_str(" class=\"language-");
                            out.push_str(&escape_html(language));
                            out.push('"');
                        }
                    }
                    out.push('>');
                }
                Tag::List(start) => match start {
                    Some(first) => out.push_str(&format!("<ol start=\"{first}\">")),
                    None => out.push_str("<ul>"),
                },
                Tag::Item => out.push_str("<li>"),
                Tag::Table(_) => out.push_str("<table>"),
                Tag::TableHead => {
                    in_table_head = true;
                    out.push_str("<thead><tr>");
                }
                Tag::TableRow => out.push_str("<tr>"),
                Tag::TableCell => {
                    out.push_str(if in_table_head { "<th>" } else { "<td>" });
                }
                Tag::Emphasis => out.push_str("<em>"),
                Tag::Strong => out.push_str("<strong>"),
                Tag::Strikethrough => out.push_str("<del>"),
                Tag::Link { dest_url, .. } => {
                    out.push_str("<a href=\"");
                    out.push_str(&escape_html(&dest_url));
                    out.push_str("\">");
                }
                // 图片不加载：只保留 alt 文本（后续 Text 事件），不写 src。
                Tag::Image { .. } => out.push_str("<span class=\"md-figure\">[图片："),
                _ => {}
            },
            Event::End(tag_end) => match tag_end {
                TagEnd::Paragraph => out.push_str("</p>"),
                TagEnd::Heading(level) => {
                    out.push_str("</");
                    out.push_str(heading_tag_name(level));
                    out.push('>');
                }
                TagEnd::BlockQuote(_) => out.push_str("</blockquote>"),
                TagEnd::CodeBlock => out.push_str("</code></pre>"),
                TagEnd::List(ordered) => {
                    out.push_str(if ordered { "</ol>" } else { "</ul>" });
                }
                TagEnd::Item => out.push_str("</li>"),
                TagEnd::Table => out.push_str("</table>"),
                TagEnd::TableHead => {
                    in_table_head = false;
                    out.push_str("</tr></thead>");
                }
                TagEnd::TableRow => out.push_str("</tr>"),
                TagEnd::TableCell => {
                    out.push_str(if in_table_head { "</th>" } else { "</td>" });
                }
                TagEnd::Emphasis => out.push_str("</em>"),
                TagEnd::Strong => out.push_str("</strong>"),
                TagEnd::Strikethrough => out.push_str("</del>"),
                TagEnd::Link => out.push_str("</a>"),
                TagEnd::Image => out.push_str("]</span>"),
                _ => {}
            },
            Event::Text(text) => out.push_str(&escape_html(&text)),
            Event::Code(code) => {
                out.push_str("<code>");
                out.push_str(&escape_html(&code));
                out.push_str("</code>");
            }
            // 原始 HTML 一律当纯文本，既不执行也不放大成标签。
            Event::Html(html) | Event::InlineHtml(html) => out.push_str(&escape_html(&html)),
            Event::SoftBreak => out.push('\n'),
            Event::HardBreak => out.push_str("<br/>"),
            Event::Rule => out.push_str("<hr/>"),
            Event::TaskListMarker(done) => {
                out.push_str(if done {
                    "<span class=\"md-task\">[x] </span>"
                } else {
                    "<span class=\"md-task\">[ ] </span>"
                });
            }
            Event::FootnoteReference(name) => {
                out.push_str("[^");
                out.push_str(&escape_html(&name));
                out.push(']');
            }
            _ => {}
        }
    }

    out
}

fn heading_tag_name(level: HeadingLevel) -> &'static str {
    match level {
        HeadingLevel::H1 => "h1",
        HeadingLevel::H2 => "h2",
        HeadingLevel::H3 => "h3",
        HeadingLevel::H4 => "h4",
        HeadingLevel::H5 => "h5",
        HeadingLevel::H6 => "h6",
    }
}

/// 最小 HTML 转义：文档内容只可能出现这几种会破坏结构的字符。
fn escape_html(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for character in text.chars() {
        match character {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&#39;"),
            other => escaped.push(other),
        }
    }
    escaped
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_headings_and_paragraphs() {
        let html = render_document_html("# 标题一\n\n正文段落。", "文档");
        assert!(html.contains("<h1>标题一</h1>"), "html={html}");
        assert!(html.contains("<p>正文段落。</p>"), "html={html}");
    }

    #[test]
    fn renders_tables_with_header_cells() {
        let source = "| 列一 | 列二 |\n| --- | --- |\n| 甲 | 乙 |";
        let html = render_document_html(source, "表格");
        assert!(html.contains("<table>"), "html={html}");
        assert!(html.contains("<thead><tr>"), "html={html}");
        assert!(html.contains("<th>列一</th>"), "html={html}");
        assert!(html.contains("<td>甲</td>"), "html={html}");
    }

    #[test]
    fn renders_fenced_code_block_verbatim() {
        let html = render_document_html("```rust\nfn main() {}\n```", "代码");
        assert!(
            html.contains("<pre><code class=\"language-rust\">"),
            "html={html}"
        );
        assert!(html.contains("fn main() {}"), "html={html}");
        assert!(html.contains("</code></pre>"), "html={html}");
    }

    #[test]
    fn renders_inline_code_and_lists() {
        let html = render_document_html("- 一\n- 二\n\n行内 `code` 结尾。", "列表");
        assert!(html.contains("<ul>"), "html={html}");
        assert!(html.contains("<li>一</li>"), "html={html}");
        assert!(html.contains("<code>code</code>"), "html={html}");
    }

    #[test]
    fn escapes_raw_html_instead_of_executing_it() {
        let html = render_document_html("<script>alert(1)</script>", "注入");
        assert!(
            !html.contains("<script>alert"),
            "原始 HTML 不得进入文档: {html}"
        );
        assert!(html.contains("&lt;script&gt;"), "应转义成文本: {html}");
    }

    #[test]
    fn never_emits_image_sources() {
        let html = render_document_html("![截图](https://example.com/a.png)", "图片");
        assert!(!html.contains("<img"), "不得产生 img 标签: {html}");
        assert!(
            !html.contains("example.com/a.png"),
            "不得保留图片地址: {html}"
        );
        assert!(html.contains("截图"), "应保留 alt 文本: {html}");
    }

    #[test]
    fn embeds_a4_page_rule_for_pagination() {
        let html = render_document_html("正文", "分页");
        assert!(html.contains("@page"), "html={html}");
        assert!(html.contains("A4"), "html={html}");
    }

    #[test]
    fn escapes_document_title() {
        let html = render_document_html("正文", "<标题>");
        assert!(html.contains("&lt;标题&gt;"), "html={html}");
        assert!(!html.contains("<title><标题>"), "html={html}");
    }

    #[test]
    fn renders_plain_text_with_escaped_markup_and_preserved_newlines() {
        let html = render_plain_text_html("第一行\n<script>alert(1)</script>", "<日志>");
        assert!(html.contains("<title>&lt;日志&gt;</title>"), "html={html}");
        assert!(
            html.contains(
                "<pre class=\"plain-text\">第一行\n&lt;script&gt;alert(1)&lt;/script&gt;</pre>"
            ),
            "html={html}"
        );
        assert!(
            !html.contains("<script>alert"),
            "原始 HTML 不得进入文档: {html}"
        );
        assert!(html.contains("pre.plain-text"), "html={html}");
    }
}
