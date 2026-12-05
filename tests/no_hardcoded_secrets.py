"""Fail when tracked source files contain live credential material."""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIX = "Put secrets in environment variables. Do not put them in source files."
SKIP_DIR_NAMES = {
    ".git",
    ".next",
    ".venv",
    "__pycache__",
    "coverage",
    "node_modules",
    "tests",
    "__tests__",
    "test",
}
SKIP_SUFFIXES = {
    ".lock",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".pdf",
    ".woff",
    ".woff2",
    ".ttf",
}
SKIP_NAMES = {
    "package-lock.json",
    "uv.lock",
    "pnpm-lock.yaml",
    "yarn.lock",
}
SCAN_SUFFIXES = {
    ".py",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".php",
    ".md",
    ".mdc",
    ".yml",
    ".yaml",
    ".sh",
    ".env",
    ".json",
    ".toml",
}
PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "PEM private key",
        re.compile(r"-----BEGIN (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----"),
    ),
    ("AWS access key", re.compile(r"AKIA[0-9A-Z]{16}")),
    ("OpenAI live key", re.compile(r"sk-live-[A-Za-z0-9]{20,}")),
    ("OpenAI project key", re.compile(r"(?<![A-Za-z0-9_-])sk-proj-[A-Za-z0-9_-]{40,}")),
    ("GitHub token", re.compile(r"ghp_[A-Za-z0-9]{36}")),
    ("GitHub pat", re.compile(r"github_pat_[A-Za-z0-9_]{20,}")),
    ("Slack bot token", re.compile(r"xoxb-[0-9A-Za-z-]{20,}")),
)


def should_scan(path: Path, repo_root: Path) -> bool:
    if path.is_symlink():
        return False
    try:
        rel_parts = path.relative_to(repo_root).parts
    except ValueError:
        return False
    if any(part in SKIP_DIR_NAMES for part in rel_parts):
        return False
    if path.name in SKIP_NAMES:
        return False
    lowered = path.name.lower()
    if "mock" in lowered or "fixture" in lowered:
        return False
    if lowered.startswith("jest.setup"):
        return False
    if path.suffix.lower() in SKIP_SUFFIXES:
        return False
    if path.suffix.lower() not in SCAN_SUFFIXES and path.name != ".env":
        return False
    if "example" in path.name.lower():
        return False
    if path.suffix == ".md" and "docs" in rel_parts:
        return False
    return True


def iter_files(repo_root: Path) -> list[Path]:
    files: list[Path] = []
    for path in repo_root.rglob("*"):
        if not path.is_file():
            continue
        if should_scan(path, repo_root):
            files.append(path)
    return sorted(files)


def evaluate_source(source: str, label: str) -> list[str]:
    reasons: list[str] = []
    for name, pattern in PATTERNS:
        if pattern.search(source):
            reasons.append(f"{label}: {name} found. {FIX}")
    return reasons


def evaluate_path(path: Path, repo_root: Path | None = None) -> list[str]:
    root = repo_root or ROOT
    rel = path.resolve().relative_to(root.resolve()).as_posix()
    try:
        text = path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return []
    return evaluate_source(text, rel)


def evaluate_repo(repo_root: Path | None = None) -> list[str]:
    root = repo_root or ROOT
    reasons: list[str] = []
    for path in iter_files(root):
        reasons.extend(evaluate_path(path, repo_root=root))
    return reasons


def main() -> int:
    reasons = evaluate_repo()
    if reasons:
        print("Hardcoded-secrets check failed.", file=sys.stderr)
        for reason in reasons:
            print(reason, file=sys.stderr)
        return 1
    print("Hardcoded-secrets check passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
