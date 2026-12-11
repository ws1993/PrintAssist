use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();

    #[cfg(windows)]
    if args.first().map(|arg| arg.as_str()) == Some("duplex") {
        return run_duplex_probe(&args[1..]);
    }

    #[cfg(windows)]
    if args.first().map(|arg| arg.as_str()) == Some("bins") {
        return run_bins_probe(&args[1..]);
    }

    #[cfg(windows)]
    if args.first().map(|arg| arg.as_str()) == Some("source") {
        return run_source_probe(&args[1..]);
    }

    #[cfg(windows)]
    if args.first().map(|arg| arg.as_str()) == Some("devmode") {
        return run_devmode_probe(&args[1..]);
    }

    #[cfg(windows)]
    if args.first().map(|arg| arg.as_str()) == Some("capabilities") {
        return run_capabilities_probe(&args[1..]);
    }

    match print_assist_lib::printers::list_system_printers_sync() {
        Ok(printers) => match serde_json::to_string_pretty(&printers) {
            Ok(json) => {
                println!("{json}");
                ExitCode::SUCCESS
            }
            Err(error) => {
                eprintln!("failed to serialize printer probe result: {error}");
                ExitCode::FAILURE
            }
        },
        Err(error) => {
            eprintln!("printer probe failed: {error}");
            ExitCode::FAILURE
        }
    }
}

/// Usage: printer_probe duplex ["printer name"] [simplex|long|short]
///
/// Reports whether the printer driver keeps the requested `dmDuplex` value
/// after validating the job DEVMODE. Omit the printer name to use the
/// system default printer.
#[cfg(windows)]
fn run_duplex_probe(args: &[String]) -> ExitCode {
    use print_assist_lib::documents::image_print::probe_duplex_devmode;
    use print_assist_lib::documents::PrintSides;

    let sides = match args.get(1).map(|value| value.as_str()) {
        Some("simplex") => PrintSides::Simplex,
        Some("short") => PrintSides::DuplexShortEdge,
        Some("long") | None => PrintSides::DuplexLongEdge,
        Some(other) => {
            eprintln!("未知双面模式：{other}（可用：simplex | long | short）");
            return ExitCode::FAILURE;
        }
    };

    let printer = match args.first() {
        Some(name) => name.clone(),
        None => match print_assist_lib::printers::list_system_printers_sync() {
            Ok(printers) => match printers.into_iter().find(|printer| printer.is_default) {
                Some(printer) => printer.name,
                None => {
                    eprintln!("未找到系统默认打印机，请显式指定打印机名称");
                    return ExitCode::FAILURE;
                }
            },
            Err(error) => {
                eprintln!("枚举打印机失败：{error}");
                return ExitCode::FAILURE;
            }
        },
    };

    match probe_duplex_devmode(&printer, sides) {
        Ok(report) => match serde_json::to_string_pretty(&report) {
            Ok(json) => {
                println!("{json}");
                if report.driver_honored_request {
                    println!("✅ 驱动接受双面设置，打印后应输出双面。");
                    ExitCode::SUCCESS
                } else {
                    println!(
                        "❌ 驱动把 dmDuplex 从 {} 改回了 {}，会静默降级为单面。",
                        report.requested_duplex, report.validated_duplex
                    );
                    ExitCode::FAILURE
                }
            }
            Err(error) => {
                eprintln!("序列化探针结果失败：{error}");
                ExitCode::FAILURE
            }
        },
        Err(error) => {
            eprintln!("双面 DEVMODE 探针失败：{error}");
            ExitCode::FAILURE
        }
    }
}

/// Usage: printer_probe bins ["printer name"]
///
/// 列出驱动报告的进纸盒：DMBIN 编号与本地化名称。
/// 省略打印机名称时使用系统默认打印机。
#[cfg(windows)]
fn run_bins_probe(args: &[String]) -> ExitCode {
    let printers = match print_assist_lib::printers::list_system_printers_sync() {
        Ok(printers) => printers,
        Err(error) => {
            eprintln!("枚举打印机失败：{error}");
            return ExitCode::FAILURE;
        }
    };

    let requested = args.first().map(|name| name.as_str());
    let targets: Vec<_> = match requested {
        Some(name) => printers
            .into_iter()
            .filter(|printer| printer.name.eq_ignore_ascii_case(name))
            .collect(),
        None => printers
            .into_iter()
            .filter(|printer| printer.is_default)
            .collect(),
    };

    if targets.is_empty() {
        match requested {
            Some(name) => eprintln!("找不到打印机：{name}"),
            None => eprintln!("未找到系统默认打印机，请显式指定打印机名称"),
        }
        return ExitCode::FAILURE;
    }

    for printer in &targets {
        println!(
            "打印机：{}（端口 {}）",
            printer.name,
            printer.port_name.as_deref().unwrap_or("未知")
        );
        if printer.paper_sources.is_empty() {
            println!("  纸盒数量：0（驱动未上报纸盒）");
        } else {
            println!("  纸盒数量：{}", printer.paper_sources.len());
            for source in &printer.paper_sources {
                println!("  - code={}  name={}", source.code, source.name);
            }
        }
        if let Some(error) = &printer.error {
            println!("  驱动告警：{error}");
        }
    }

    ExitCode::SUCCESS
}

/// Usage: printer_probe source ["printer name"]
///
/// 逐个纸盒验证驱动是否保留 `dmDefaultSource`。
/// 校验后的值被改写，说明该纸盒选择会被驱动静默忽略。
#[cfg(windows)]
fn run_source_probe(args: &[String]) -> ExitCode {
    use print_assist_lib::documents::image_print::probe_paper_source_devmode;

    let printers = match print_assist_lib::printers::list_system_printers_sync() {
        Ok(printers) => printers,
        Err(error) => {
            eprintln!("枚举打印机失败：{error}");
            return ExitCode::FAILURE;
        }
    };

    let requested = args.first().map(|name| name.as_str());
    let printer = match requested {
        Some(name) => printers
            .into_iter()
            .find(|printer| printer.name.eq_ignore_ascii_case(name)),
        None => printers.into_iter().find(|printer| printer.is_default),
    };
    let printer = match printer {
        Some(printer) => printer,
        None => {
            match requested {
                Some(name) => eprintln!("找不到打印机：{name}"),
                None => eprintln!("未找到系统默认打印机，请显式指定打印机名称"),
            }
            return ExitCode::FAILURE;
        }
    };

    if printer.paper_sources.is_empty() {
        println!("{}：驱动未上报任何纸盒，无法校验。", printer.name);
        return ExitCode::SUCCESS;
    }

    println!("打印机：{}", printer.name);
    let mut all_honored = true;
    for source in &printer.paper_sources {
        match probe_paper_source_devmode(&printer.name, source.code) {
            Ok(report) => {
                let mark = if report.driver_honored_request {
                    "✅"
                } else {
                    "❌"
                };
                println!(
                    "{mark} code={:<4}「{}」 默认={} 请求={} 校验后={}",
                    source.code,
                    source.name,
                    report.base_source,
                    report.requested_source,
                    report.validated_source
                );
                if !report.driver_honored_request {
                    all_honored = false;
                }
            }
            Err(error) => {
                println!(
                    "⚠️ code={:<4}「{}」 校验失败：{error}",
                    source.code, source.name
                );
                all_honored = false;
            }
        }
    }

    if all_honored {
        println!("结论：驱动接受全部纸盒编号，下发可用。");
        ExitCode::SUCCESS
    } else {
        println!("结论：存在被驱动改写的纸盒编号，选中这些纸盒会被忽略。");
        ExitCode::FAILURE
    }
}

/// Usage: printer_probe devmode ["printer name"]
///
/// 导出当前 DEVMODE 的公开字段与驱动私有区，用于确认纸盒与纸型映射是否存在。
#[cfg(windows)]
fn run_devmode_probe(args: &[String]) -> ExitCode {
    use print_assist_lib::documents::image_print::probe_devmode_dump;

    let printers = match print_assist_lib::printers::list_system_printers_sync() {
        Ok(printers) => printers,
        Err(error) => {
            eprintln!("枚举打印机失败：{error}");
            return ExitCode::FAILURE;
        }
    };

    let requested = args.first().map(|name| name.as_str());
    let printer = match requested {
        Some(name) => printers
            .into_iter()
            .find(|printer| printer.name.eq_ignore_ascii_case(name)),
        None => printers.into_iter().find(|printer| printer.is_default),
    };
    let printer = match printer {
        Some(printer) => printer.name,
        None => {
            match requested {
                Some(name) => eprintln!("找不到打印机：{name}"),
                None => eprintln!("未找到系统默认打印机，请显式指定打印机名称"),
            }
            return ExitCode::FAILURE;
        }
    };

    match probe_devmode_dump(&printer) {
        Ok(report) => match serde_json::to_string_pretty(&report) {
            Ok(json) => {
                println!("{json}");
                ExitCode::SUCCESS
            }
            Err(error) => {
                eprintln!("序列化探针结果失败：{error}");
                ExitCode::FAILURE
            }
        },
        Err(error) => {
            eprintln!("DEVMODE 探测失败：{error}");
            ExitCode::FAILURE
        }
    }
}

/// Usage: printer_probe capabilities ["printer name"]
///
/// 输出打印机 PrintCapabilities XML，用于确认纸盒与纸张尺寸是否有关联声明。
#[cfg(windows)]
fn run_capabilities_probe(args: &[String]) -> ExitCode {
    use print_assist_lib::documents::image_print::probe_print_capabilities;

    let printers = match print_assist_lib::printers::list_system_printers_sync() {
        Ok(printers) => printers,
        Err(error) => {
            eprintln!("枚举打印机失败：{error}");
            return ExitCode::FAILURE;
        }
    };

    let requested = args.first().map(|name| name.as_str());
    let printer = match requested {
        Some(name) => printers
            .into_iter()
            .find(|printer| printer.name.eq_ignore_ascii_case(name)),
        None => printers.into_iter().find(|printer| printer.is_default),
    };
    let printer = match printer {
        Some(printer) => printer.name,
        None => {
            match requested {
                Some(name) => eprintln!("找不到打印机：{name}"),
                None => eprintln!("未找到系统默认打印机，请显式指定打印机名称"),
            }
            return ExitCode::FAILURE;
        }
    };

    match probe_print_capabilities(&printer) {
        Ok(xml) => {
            eprintln!(
                "PrintCapabilities：{} 字符，打印机：{}",
                xml.chars().count(),
                printer
            );
            println!("{xml}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("PrintCapabilities 探测失败：{error}");
            ExitCode::FAILURE
        }
    }
}
