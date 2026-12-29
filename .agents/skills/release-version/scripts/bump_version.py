#!/usr/bin/env python3
"""Bump PrintAssist app version across package and Tauri metadata files.

Updates only app version fields (never dependency versions or rust-version).

Usage:
  python .agents/skills/release-version/scripts/bump_version.py 1.0.0
  python .agents/skills/release-version/scripts/bump_version.py v1.0.0
"""

from __future__ import annotations

import argparse
import datetime
import re
import subprocess
from pathlib import Path

SEMVER_PATTERN = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.\-]+)?$")

# First "version" string in a JSON file (package.json / tauri.conf.json root).
FIRST_JSON_VERSION_PATTERN = re.compile(r'("version"\s*:\s*")[^"]*(")')

# package-lock packages[""].version only (stop before nested objects).
PACKAGES_EMPTY_VERSION_PATTERN = re.compile(
    r'("packages"\s*:\s*\{\s*""\s*:\s*\{[^}]*?"version"\s*:\s*")[^"]*(")',
    re.DOTALL,
)

# Cargo.toml [package] section only (not rust-version / deps).
CARGO_TOML_PACKAGE_VERSION_PATTERN = re.compile(
    r'(?ms)(^\[package\]\s*(?:(?!^\[).)*?^version\s*=\s*")[^"]*(")',
)

# Cargo.lock package block for this crate.
CARGO_LOCK_PRINT_ASSIST_PATTERN = re.compile(
    r'(name = "print-assist"\n)version = "[^"]*"'
)


def normalize_version(raw_version: str) -> str:
    version = raw_version.strip()
    if version.startswith(("v", "V")):
        version = version[1:]
    if not SEMVER_PATTERN.match(version):
        raise SystemExit(
            f"Invalid version '{raw_version}'. Expected semver like 1.0.0"
        )
    return version


def replace_first_json_version(path: Path, new_version: str) -> None:
    text = path.read_text(encoding="utf-8")
    updated, count = FIRST_JSON_VERSION_PATTERN.subn(
        rf"\g<1>{new_version}\g<2>",
        text,
        count=1,
    )
    if count != 1:
        raise SystemExit(f"No version field found in {path}")
    path.write_text(updated, encoding="utf-8", newline="\n")


def update_package_lock(path: Path, new_version: str) -> None:
    text = path.read_text(encoding="utf-8")

    updated, root_count = FIRST_JSON_VERSION_PATTERN.subn(
        rf"\g<1>{new_version}\g<2>",
        text,
        count=1,
    )
    if root_count != 1:
        raise SystemExit(f"No root version field found in {path}")

    updated, packages_count = PACKAGES_EMPTY_VERSION_PATTERN.subn(
        rf"\g<1>{new_version}\g<2>",
        updated,
        count=1,
    )
    if packages_count != 1:
        raise SystemExit('Could not find packages[""].version in ' + str(path))

    path.write_text(updated, encoding="utf-8", newline="\n")


def update_cargo_toml(path: Path, new_version: str) -> None:
    text = path.read_text(encoding="utf-8")
    updated, count = CARGO_TOML_PACKAGE_VERSION_PATTERN.subn(
        rf"\g<1>{new_version}\g<2>",
        text,
        count=1,
    )
    if count != 1:
        raise SystemExit(f"Could not find [package] version in {path}")
    path.write_text(updated, encoding="utf-8", newline="\n")


def update_cargo_lock(path: Path, new_version: str) -> None:
    text = path.read_text(encoding="utf-8")
    uses_crlf = "\r\n" in text
    normalized = text.replace("\r\n", "\n")
    updated, count = CARGO_LOCK_PRINT_ASSIST_PATTERN.subn(
        rf'\g<1>version = "{new_version}"',
        normalized,
        count=1,
    )
    if count != 1:
        raise SystemExit(
            f"Could not find print-assist package version in {path}"
        )
    if uses_crlf:
        updated = updated.replace("\n", "\r\n")
    path.write_text(updated, encoding="utf-8", newline="")



def regenerate_capabilities_manifest(root: Path) -> None:
    """Regenerate docs/capabilities.json so its metadata.version follows the bump.

    Equivalent to `npm run capabilities:gen`; runs node directly so the npm.cmd
    shim is not needed on Windows. The manifest is generated from
    src-tauri/src/capabilities.rs, so it must run after Cargo.toml is bumped.
    """
    script = root / "scripts" / "capabilities.mjs"
    if not script.is_file():
        raise SystemExit(f"Missing capability manifest generator: {script}")
    try:
        result = subprocess.run(
            ["node", str(script), "gen"],
            cwd=root,
            encoding="utf-8",
            errors="replace",
            capture_output=True,
        )
    except FileNotFoundError as error:
        raise SystemExit(
            "node is required to regenerate docs/capabilities.json: "
            f"{error}"
        )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()
        raise SystemExit(
            "Failed to regenerate docs/capabilities.json "
            "(node scripts/capabilities.mjs gen):\n"
            f"{detail}\n"
            "Fix the generator, then run `npm run capabilities:gen` manually."
        )


def finalize_changelog(root: Path, new_version: str) -> None:
    """Lock the [未发布] section to [new_version] and open a fresh unreleased section."""
    path = root / "CHANGELOG.md"
    if not path.is_file():
        raise SystemExit("Missing CHANGELOG.md. Add the unreleased section before releasing.")
    text = path.read_text(encoding="utf-8")
    lines = text.replace("\r\n", "\n").split("\n")

    unreleased_index = None
    for index, line in enumerate(lines):
        if re.match(r"^##\s+\[(未发布|Unreleased)\]", line):
            unreleased_index = index
            break
    if unreleased_index is None:
        raise SystemExit("CHANGELOG.md has no [unreleased] section; cannot build release notes.")

    section_end = len(lines)
    for index in range(unreleased_index + 1, len(lines)):
        if re.match(r"^##\s+\[", lines[index]):
            section_end = index
            break

    section_lines = lines[unreleased_index + 1 : section_end]
    while section_lines and not section_lines[0].strip():
        section_lines.pop(0)
    while section_lines and not section_lines[-1].strip():
        section_lines.pop()
    has_body = any(line.strip() and not re.match(r"^###\s+", line) for line in section_lines)
    if not has_body:
        raise SystemExit("CHANGELOG.md unreleased section is empty; write the release notes first.")
    if re.search(rf"^##\s+\[{re.escape(new_version)}\]", text, flags=re.MULTILINE):
        raise SystemExit(f"CHANGELOG.md already has a section for {new_version}.")

    date = datetime.date.today().isoformat()
    fresh = [
        "## [未发布]",
        "",
        "### 新增",
        "",
        "### 修复",
        "",
        "### 优化",
        "",
        "### 调整",
        "",
    ]
    updated_lines = (
        lines[:unreleased_index]
        + fresh
        + [f"## [{new_version}] - {date}"]
        + section_lines
        + [""]
        + lines[section_end:]
    )
    path.write_text("\n".join(updated_lines), encoding="utf-8", newline="\n")


def repo_root_from_script() -> Path:
    """Locate the project root regardless of where this skill folder lives.

    Walks up from the script directory and returns the first ancestor that
    looks like the PrintAssist workspace (has package.json and src-tauri/).
    Falls back to the historical fixed depth for layouts without markers.
    """
    script_path = Path(__file__).resolve()
    for candidate in script_path.parents:
        if (candidate / "package.json").is_file() and (candidate / "src-tauri").is_dir():
            return candidate
    # Fallback: scripts/ -> release-version/ -> skills/ -> <dotdir>/ -> repo root
    return script_path.parents[4]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Bump PrintAssist app version in all version metadata files."
    )
    parser.add_argument(
        "version",
        help="Target semver, with or without leading v (e.g. 1.0.0 or v1.0.0)",
    )
    args = parser.parse_args(argv)

    new_version = normalize_version(args.version)
    root = repo_root_from_script()

    package_json = root / "package.json"
    package_lock = root / "package-lock.json"
    cargo_toml = root / "src-tauri" / "Cargo.toml"
    cargo_lock = root / "src-tauri" / "Cargo.lock"
    tauri_conf = root / "src-tauri" / "tauri.conf.json"

    for required_path in (
        package_json,
        package_lock,
        cargo_toml,
        cargo_lock,
        tauri_conf,
    ):
        if not required_path.is_file():
            raise SystemExit(f"Missing required file: {required_path}")

    finalize_changelog(root, new_version)
    replace_first_json_version(package_json, new_version)
    update_package_lock(package_lock, new_version)
    update_cargo_toml(cargo_toml, new_version)
    update_cargo_lock(cargo_lock, new_version)
    replace_first_json_version(tauri_conf, new_version)
    regenerate_capabilities_manifest(root)

    print(f"Bumped app version to {new_version} in:")
    print("  package.json")
    print("  package-lock.json")
    print("  src-tauri/Cargo.toml")
    print("  src-tauri/Cargo.lock")
    print("  src-tauri/tauri.conf.json")
    print("  docs/capabilities.json (regenerated via capabilities:gen)")
    print(f"Finalized CHANGELOG.md: [{new_version}] section created")
    print(f"Tag should be: v{new_version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())