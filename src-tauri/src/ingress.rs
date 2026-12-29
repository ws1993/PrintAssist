use std::path::{Path, PathBuf};

pub const SUPPORTED_EXTENSIONS: &[&str] = &[
    "pdf", // images
    "png", "jpg", "jpeg", "jpe", "jfif", "bmp", "dib", "tif", "tiff", "gif", "webp", "ico", "heic",
    "heif", "avif", "emf", "wmf", // text / office
    "txt", "log", "md", "doc", "docx", "xls", "xlsx", "et", "ppt", "pptx",
];

pub fn collect_launch_paths(arguments: &[String]) -> Vec<String> {
    let mut paths = Vec::new();
    for argument in arguments.iter().skip(1) {
        collect_path_argument(argument, &mut paths);
    }
    paths
}

pub fn collect_path_argument(argument: &str, paths: &mut Vec<String>) {
    let trimmed = argument.trim().trim_matches('"');
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return;
    }
    let path = PathBuf::from(trimmed);
    if path.is_file() {
        if is_supported_file(&path) {
            paths.push(path.to_string_lossy().to_string());
        }
        return;
    }
    if path.is_dir() {
        let mut collected: Vec<String> = Vec::new();
        for entry in walkdir::WalkDir::new(&path)
            .max_depth(8)
            .into_iter()
            .filter_map(|result| result.ok())
        {
            if entry.file_type().is_file() && is_supported_file(entry.path()) {
                collected.push(entry.path().to_string_lossy().to_string());
            }
        }
        // WalkDir 的枚举顺序取决于文件系统，换台机器就可能变。
        // 按名称自然排序，与资源管理器显示顺序一致，装订次序才稳定。
        collected.sort_by(|left, right| natural_compare(left, right));
        paths.extend(collected);
    }
}

pub fn is_supported_file(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| {
            SUPPORTED_EXTENSIONS
                .iter()
                .any(|supported| supported.eq_ignore_ascii_case(extension))
        })
        .unwrap_or(false)
}

use std::cmp::Ordering;

/// 与 Windows 资源管理器一致的自然排序：数字段按数值比较，数值相等时前导零更多者靠前。
pub fn natural_compare(left: &str, right: &str) -> Ordering {
    let left_lower = left.to_lowercase();
    let right_lower = right.to_lowercase();
    let mut left_chars = left_lower.chars().peekable();
    let mut right_chars = right_lower.chars().peekable();

    loop {
        let left_next = left_chars.peek().copied();
        let right_next = right_chars.peek().copied();
        match (left_next, right_next) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(left_char), Some(right_char)) => {
                let left_is_digit = left_char.is_ascii_digit();
                let right_is_digit = right_char.is_ascii_digit();
                if left_is_digit && right_is_digit {
                    let left_run = take_run(&mut left_chars, true);
                    let right_run = take_run(&mut right_chars, true);
                    let order = compare_digit_runs(&left_run, &right_run);
                    if order != Ordering::Equal {
                        return order;
                    }
                } else if left_is_digit != right_is_digit {
                    // 数字段排在文本段之前，与 ASCII 码位顺序一致。
                    return if left_is_digit {
                        Ordering::Less
                    } else {
                        Ordering::Greater
                    };
                } else {
                    let left_run = take_run(&mut left_chars, false);
                    let right_run = take_run(&mut right_chars, false);
                    if left_run != right_run {
                        return if left_run < right_run {
                            Ordering::Less
                        } else {
                            Ordering::Greater
                        };
                    }
                }
            }
        }
    }
}

fn take_run(chars: &mut std::iter::Peekable<std::str::Chars<'_>>, digits: bool) -> String {
    let mut run = String::new();
    while let Some(next) = chars.peek().copied() {
        if next.is_ascii_digit() != digits {
            break;
        }
        run.push(next);
        chars.next();
    }
    run
}

fn compare_digit_runs(left: &str, right: &str) -> Ordering {
    let left_digits = left.trim_start_matches('0');
    let right_digits = right.trim_start_matches('0');
    let left_digits = if left_digits.is_empty() {
        "0"
    } else {
        left_digits
    };
    let right_digits = if right_digits.is_empty() {
        "0"
    } else {
        right_digits
    };
    match left_digits.len().cmp(&right_digits.len()) {
        Ordering::Equal => match left_digits.cmp(right_digits) {
            // 数值相等：前导零更多者靠前，与资源管理器观察到的顺序一致。
            Ordering::Equal => right.len().cmp(&left.len()),
            other => other,
        },
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::natural_compare;
    use std::cmp::Ordering;

    fn sorted(names: Vec<&str>) -> Vec<String> {
        let mut names = names;
        names.sort_by(|left, right| natural_compare(left, right));
        names.into_iter().map(str::to_string).collect()
    }

    #[test]
    fn keeps_leading_zero_before_plain_number() {
        assert_eq!(
            sorted(vec!["1-单页", "001-封面"]),
            vec!["001-封面", "1-单页"]
        );
    }

    #[test]
    fn sorts_numeric_segment_by_value() {
        assert_eq!(
            sorted(vec!["10.pdf", "9.pdf", "001.pdf"]),
            vec!["001.pdf", "9.pdf", "10.pdf"]
        );
    }

    #[test]
    fn falls_back_to_text_segments() {
        assert_eq!(
            sorted(vec!["002-b.docx", "002-a.docx"]),
            vec!["002-a.docx", "002-b.docx"]
        );
        assert_eq!(natural_compare("a.pdf", "a.pdf"), Ordering::Equal);
    }

    #[test]
    fn puts_numeric_segments_before_text() {
        assert_eq!(sorted(vec!["b.pdf", "1.pdf"]), vec!["1.pdf", "b.pdf"]);
    }
}
