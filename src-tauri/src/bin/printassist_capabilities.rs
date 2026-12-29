//! 输出能力清单 JSON 到标准输出，用于生成 docs/capabilities.json。
//!
//! 用法：cargo run --manifest-path src-tauri/Cargo.toml --bin printassist_capabilities
//! （通常通过 `npm run capabilities:gen` 调用）

use print_assist_lib::capabilities;

fn main() {
    let json = serde_json::to_string_pretty(&capabilities::manifest())
        .expect("capability manifest should serialize");
    println!("{json}");
}
